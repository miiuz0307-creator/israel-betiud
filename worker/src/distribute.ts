import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sb, setting, log, setIntegration } from "./sb.js";
import { alert } from "./notify.js";
import { downloadMedia } from "./ingest.js";
import { sendText, sendVideo, editText, editCaption, deleteMsg, TgError } from "./telegram.js";
import { MissingKeyError } from "./ai.js";
import { restNow } from "./shabbat.js";
import { waSendText, waSendVideo, waEdit, waDelete, waReady } from "./wa.js";

type Dist = { enabled: boolean; channel: "telegram" | "whatsapp"; control_chat_id: string | null; control_title?: string | null; control_jid?: string | null };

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

async function groupRow(platform: "telegram" | "whatsapp", chat: string, name: string, mode: string) {
  const { data } = await sb.from("distribution_groups").select("id").eq("platform", platform).eq("external_id", chat).maybeSingle();
  if (data) { await sb.from("distribution_groups").update({ mode }).eq("id", data.id); return data.id as string; }
  const { data: g } = await sb.from("distribution_groups").insert({ platform, external_id: chat, name, active: true, mode }).select("id").single();
  return g!.id as string;
}

type Target = { id: string; chat: string; name: string; platform: "telegram" | "whatsapp" };

/** Where a publication goes: the Groupush control group/channel (copied onward by Groupush) + Telegram chats the bot posts to directly. */
async function targets(d: Dist) {
  const out: Target[] = [];
  if (d.channel === "whatsapp" && d.control_jid) out.push({ id: await groupRow("whatsapp", d.control_jid, d.control_title ?? "קבוצת השליטה של Groupush", "control"), chat: d.control_jid, name: "קבוצת השליטה", platform: "whatsapp" });
  if (d.channel === "telegram" && d.control_chat_id) out.push({ id: await groupRow("telegram", d.control_chat_id, d.control_title ?? "ערוץ השליטה של Groupush", "control"), chat: d.control_chat_id, name: "ערוץ השליטה", platform: "telegram" });
  const { data } = await sb.from("distribution_groups").select("id, external_id, name").eq("platform", "telegram").eq("mode", "telegram_direct").eq("active", true);
  for (const g of data ?? []) if (g.external_id && g.external_id !== d.control_chat_id) out.push({ id: g.id, chat: g.external_id, name: g.name, platform: "telegram" });
  return out;
}

async function sendTo(t: Target, body: string, title: string, link: string, videoFile: string | null) {
  const ids: Record<string, unknown> = {};
  const fits = body.length <= 1000;
  if (t.platform === "whatsapp") {
    if (!waReady()) throw new Error("מספר הוואטסאפ של המערכת לא מחובר");
    if (videoFile) { ids.video = await waSendVideo(t.chat, videoFile, fits ? body : `${title}\n\n🔗 מקור: ${link}`); if (!fits) ids.text = await waSendText(t.chat, body); }
    else ids.text = await waSendText(t.chat, body);
  } else {
    if (videoFile) { ids.video = await sendVideo(t.chat, videoFile, fits ? body : `${title}\n\n🔗 מקור: ${link}`); if (!fits) ids.text = await sendText(t.chat, body, ids.video as number); }
    else ids.text = await sendText(t.chat, body);
  }
  return ids;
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
  let q = sb.from("content_items").select("*").eq("status", "scheduled").eq("brand", "israel_betiud").lte("slot_at", new Date().toISOString()).order("slot_at").limit(5);
  if (onlyId) q = sb.from("content_items").select("*").eq("id", onlyId).eq("brand", "israel_betiud").in("status", ["scheduled", "approved"]).limit(1);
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
        try {
          const ids = await sendTo(t, body, c.title, links[0], videoFile);
          await sb.from("distributions").upsert({ content_id: c.id, group_id: t.id, status: "sent", sent_at: new Date().toISOString(), external_ids: ids, kind: "original", slot: "main", attempts: (done?.attempts ?? 0) + 1, error: null }, { onConflict: "content_id,group_id,kind,slot" });
          okCount++;
        } catch (e) {
          if (e instanceof MissingKeyError) throw e;
          const msg = (e as Error).message;
          await sb.from("distributions").upsert({ content_id: c.id, group_id: t.id, status: "failed", error: msg, kind: "original", slot: "main", attempts: (done?.attempts ?? 0) + 1 }, { onConflict: "content_id,group_id,kind,slot" });
          await setIntegration(t.platform === "whatsapp" ? "wa_sender" : "telegram", false, msg);
          await alert(`pubfail-${c.id}-${t.id}`, "תקלה בפרסום", `${t.name}: ${msg}`.slice(0, 200), `/item/${c.id}`);
        }
      }
      if (okCount) {
        const now = new Date().toISOString();
        await sb.from("content_items").update({ status: "published", published_at: now }).eq("id", c.id);
        await log("published", "content_items", c.id, { title: c.title, targets: okCount });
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
  const { data: rows } = await sb.from("distributions").select("*, distribution_groups(external_id, platform)").eq("content_id", contentId).eq("kind", "original").eq("status", "sent");
  if (!c || !d) return;
  const links = await sourceLinks(contentId);
  for (const r of (rows ?? []) as any[]) {
    const ids = r.external_ids as Record<string, any>;
    const chat = r.distribution_groups?.external_id as string;
    if (!chat) continue;
    if (r.distribution_groups?.platform === "whatsapp") {
      try {
        if (mode === "edit") {
          const text = withSources(`✏️ עודכן: ${note}\n\n${c.body ?? c.title}`, links);
          if (ids.text) await waEdit(chat, ids.text, text);
          else if (ids.video) await waEdit(chat, ids.video, text.slice(0, 1000));
        } else {
          for (const k of Object.values(ids)) await waDelete(chat, k);
          const notice = await waSendText(chat, `🔁 תיקון: פרסום קודם בנושא "${c.title}" הוסר.\n${note}`);
          await sb.from("distributions").insert({ content_id: contentId, group_id: r.group_id, status: "sent", sent_at: new Date().toISOString(), external_ids: { text: notice }, kind: "correction", slot: notice?.id ?? String(Date.now()) });
        }
      } catch (e) { await alert(`correct-${contentId}`, "התיקון לא בוצע", `${c.title}: ${(e as Error).message}`.slice(0, 200), `/item/${contentId}`); throw e; }
      continue;
    }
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
