import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sb, setting, log, setIntegration } from "./sb.js";
import { alert } from "./notify.js";
import { downloadMedia } from "./ingest.js";
import { sendText, sendVideo, editText, editCaption, deleteMsg, TgError } from "./telegram.js";
import { MissingKeyError } from "./ai.js";
import { restNow } from "./shabbat.js";

type Dist = { enabled: boolean; channel: "telegram"; control_chat_id: string | null; control_title?: string | null };

/** Every publication carries a link to its source; without one it is not published. */
async function sourceLinks(contentId: string) {
  const { data } = await sb.from("content_sources").select("url, note, media_items(original_url)").eq("content_id", contentId);
  const links = new Set<string>();
  for (const s of (data ?? []) as any[]) { const u = s.url ?? s.media_items?.original_url; if (u && /^https?:\/\//.test(u)) links.add(u); }
  return [...links];
}

function withSources(text: string, links: string[]) {
  const missing = links.filter((l) => !text.includes(l));
  return missing.length ? `${text}\n\n🔗 מקור: ${missing.join("\n")}` : text;
}

async function controlGroupId(d: Dist) {
  const { data } = await sb.from("distribution_groups").select("id").eq("platform", "telegram").eq("external_id", d.control_chat_id!).maybeSingle();
  if (data) { await sb.from("distribution_groups").update({ mode: "control" }).eq("id", data.id); return data.id as string; }
  const { data: g } = await sb.from("distribution_groups").insert({ platform: "telegram", external_id: d.control_chat_id, name: d.control_title ?? "ערוץ השליטה של Groupush", active: true, mode: "control" }).select("id").single();
  return g!.id as string;
}

/** Where a publication goes: the Groupush control channel (copied onward by Groupush) + Telegram chats the bot posts to directly. */
async function targets(d: Dist) {
  const out: { id: string; chat: string; name: string }[] = [];
  if (d.control_chat_id) out.push({ id: await controlGroupId(d), chat: d.control_chat_id, name: "ערוץ השליטה" });
  const { data } = await sb.from("distribution_groups").select("id, external_id, name").eq("platform", "telegram").eq("mode", "telegram_direct").eq("active", true);
  for (const g of data ?? []) if (g.external_id && g.external_id !== d.control_chat_id) out.push({ id: g.id, chat: g.external_id, name: g.name });
  return out;
}

/** Publish items whose slot has arrived (or one item right now) to every target. */
export async function publishDue(onlyId?: string) {
  const kill = await setting<any>("kill_switch", 0);
  if (kill?.active) return 0;
  const d = await setting<Dist>("distribution", 0);
  if (!d?.enabled) return 0;
  if ((await restNow()).rest) { if (onlyId) await alert(`rest-${onlyId}`, "הפרסום המיידי ממתין", "שבת / חג – יפורסם במוצאי שבת או החג", "/"); return 0; }
  const tg = await targets(d);
  if (!tg.length) { await alert("no-targets", "אין יעד להפצה", "לא הוגדר ערוץ שליטה ולא קבוצת טלגרם ישירה", "/groups"); return 0; }
  let q = sb.from("content_items").select("*").eq("status", "scheduled").lte("slot_at", new Date().toISOString()).order("slot_at").limit(5);
  if (onlyId) q = sb.from("content_items").select("*").eq("id", onlyId).in("status", ["scheduled", "approved"]).limit(1);
  const { data: due } = await q;
  let n = 0;
  for (const c of due ?? []) {
    if ((await setting<any>("kill_switch", 0))?.active) break;
    const links = await sourceLinks(c.id);
    if (!links.length) {
      await sb.from("content_items").update({ status: "approved", slot_at: null }).eq("id", c.id);
      await alert(`nosource-${c.id}`, "פרסום נחסם: אין קישור למקור", c.title, `/item/${c.id}`);
      continue;
    }
    const body = withSources(c.body ?? c.title, links);
    let videoFile: string | null = null, dir: string | null = null;
    let okCount = 0;
    try {
      if (c.format === "video" && c.output_media_id) {
        const { data: mi } = await sb.from("media_items").select("storage_path").eq("id", c.output_media_id).single();
        dir = await mkdtemp(join(tmpdir(), "pub-"));
        videoFile = join(dir, "v.mp4");
        await downloadMedia(mi!.storage_path, videoFile);
      }
      for (const t of tg) {
        const { data: done } = await sb.from("distributions").select("status, attempts").eq("content_id", c.id).eq("group_id", t.id).eq("kind", "original").maybeSingle();
        if (done?.status === "sent") { okCount++; continue; }
        const ids: Record<string, number> = {};
        try {
          if (videoFile) {
            const fits = body.length <= 1000;
            ids.video = await sendVideo(t.chat, videoFile, fits ? body : `${c.title}\n\n🔗 מקור: ${links[0]}`);
            if (!fits) ids.text = await sendText(t.chat, body, ids.video);
          } else ids.text = await sendText(t.chat, body);
          await sb.from("distributions").upsert({ content_id: c.id, group_id: t.id, status: "sent", sent_at: new Date().toISOString(), external_ids: ids, kind: "original", slot: "main", attempts: (done?.attempts ?? 0) + 1, error: null }, { onConflict: "content_id,group_id,kind,slot" });
          okCount++;
        } catch (e) {
          if (e instanceof MissingKeyError) throw e;
          const msg = (e as Error).message;
          await sb.from("distributions").upsert({ content_id: c.id, group_id: t.id, status: "failed", error: msg, kind: "original", slot: "main", attempts: (done?.attempts ?? 0) + 1 }, { onConflict: "content_id,group_id,kind,slot" });
          await setIntegration("telegram", false, msg);
          await alert(`pubfail-${c.id}-${t.id}`, "תקלה בפרסום", `${t.name}: ${msg}`.slice(0, 200), `/item/${c.id}`);
        }
      }
      if (okCount) {
        const now = new Date().toISOString();
        await sb.from("content_items").update({ status: "published", published_at: now }).eq("id", c.id);
        await log("published", "content_items", c.id, { title: c.title, targets: okCount });
        await setIntegration("telegram", true);
        n++;
      }
    } catch (e) {
      if (e instanceof MissingKeyError) { await alert("tg-key", "הפרסום לא פועל", e.message, "/settings"); return n; }
      await alert(`pubfail-${c.id}`, "תקלה בפרסום", `${c.title}: ${(e as Error).message}`.slice(0, 200), `/item/${c.id}`);
    } finally { if (dir) await rm(dir, { recursive: true, force: true }); }
  }
  return n;
}

/**
 * Correct or remove a published item. Edits and deletions in the control channel are mirrored by Groupush
 * to every copy; a short correction notice is posted when an item is removed.
 */
export async function correctPublished(contentId: string, mode: "edit" | "delete", note: string) {
  const d = await setting<Dist>("distribution", 0);
  const { data: c } = await sb.from("content_items").select("*").eq("id", contentId).single();
  const { data: rows } = await sb.from("distributions").select("*, distribution_groups(external_id)").eq("content_id", contentId).eq("kind", "original").eq("status", "sent");
  if (!c || !d) return;
  const links = await sourceLinks(contentId);
  for (const r of (rows ?? []) as any[]) {
    const ids = r.external_ids as Record<string, number>;
    const chat = r.distribution_groups?.external_id as string;
    if (!chat) continue;
    try {
      if (mode === "edit") {
        const text = withSources(`✏️ עודכן: ${note}\n\n${c.body ?? c.title}`, links);
        if (ids.text) await editText(chat, ids.text, text);
        if (ids.video) await editCaption(chat, ids.video, ids.text ? `✏️ עודכן – ${c.title}` : text);
      } else {
        for (const id of Object.values(ids)) await deleteMsg(chat, id).catch((e: TgError) => { if (!/not found/i.test(e.message)) throw e; });
        const notice = await sendText(chat, `🔁 תיקון: פרסום קודם בנושא "${c.title}" הוסר.\n${note}`);
        await sb.from("distributions").insert({ content_id: contentId, group_id: r.group_id, status: "sent", sent_at: new Date().toISOString(), external_ids: { text: notice }, kind: "correction", slot: String(notice) });
      }
    } catch (e) {
      await alert(`correct-${contentId}`, "התיקון לא בוצע", `${c.title}: ${(e as Error).message}`.slice(0, 200), "/approvals");
      throw e;
    }
  }
  await log(mode === "edit" ? "publication_corrected" : "publication_removed", "content_items", contentId, { title: c.title, note });
}
