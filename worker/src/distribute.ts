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
  if (data) return data.id as string;
  const { data: g } = await sb.from("distribution_groups").insert({ platform: "telegram", external_id: d.control_chat_id, name: d.control_title ?? "ערוץ השליטה של Groupush", active: true }).select("id").single();
  return g!.id as string;
}

/** Publish items whose slot has arrived into the Telegram control channel; Groupush copies them to the target groups. */
export async function publishDue() {
  const kill = await setting<any>("kill_switch", 0);
  if (kill?.active) return 0;
  const d = await setting<Dist>("distribution", 0);
  if (!d?.enabled || !d.control_chat_id) return 0;
  if ((await restNow()).rest) return 0;
  const { data: due } = await sb.from("content_items").select("*").eq("status", "scheduled").lte("slot_at", new Date().toISOString()).order("slot_at").limit(5);
  let n = 0;
  for (const c of due ?? []) {
    if ((await setting<any>("kill_switch", 0))?.active) break;
    const links = await sourceLinks(c.id);
    if (!links.length) {
      await sb.from("content_items").update({ status: "approved", slot_at: null }).eq("id", c.id);
      await alert(`nosource-${c.id}`, "פרסום נחסם: אין קישור למקור", c.title, "/approvals");
      continue;
    }
    const groupId = await controlGroupId(d);
    const body = withSources(c.body ?? c.title, links);
    const ids: Record<string, number> = {};
    try {
      if (c.format === "video" && c.output_media_id) {
        const { data: mi } = await sb.from("media_items").select("storage_path").eq("id", c.output_media_id).single();
        const dir = await mkdtemp(join(tmpdir(), "pub-"));
        try {
          const f = join(dir, "v.mp4");
          await downloadMedia(mi!.storage_path, f);
          const fits = body.length <= 1000;
          ids.video = await sendVideo(d.control_chat_id, f, fits ? body : `${c.title}\n\n🔗 מקור: ${links[0]}`);
          if (!fits) ids.text = await sendText(d.control_chat_id, body, ids.video);
        } finally { await rm(dir, { recursive: true, force: true }); }
      } else {
        ids.text = await sendText(d.control_chat_id, body);
      }
      const now = new Date().toISOString();
      await sb.from("distributions").upsert({ content_id: c.id, group_id: groupId, status: "sent", sent_at: now, external_ids: ids, kind: "original", attempts: 1 }, { onConflict: "content_id,group_id,kind,slot" });
      await sb.from("content_items").update({ status: "published", published_at: now }).eq("id", c.id);
      await log("published", "content_items", c.id, { title: c.title, channel: "telegram" });
      await setIntegration("telegram", true);
      n++;
    } catch (e) {
      if (e instanceof MissingKeyError) { await alert("tg-key", "הפרסום לא פועל", e.message, "/settings"); return n; }
      const msg = (e as Error).message;
      await setIntegration("telegram", false, msg);
      const { data: prev } = await sb.from("distributions").select("attempts").eq("content_id", c.id).eq("group_id", groupId).eq("kind", "original").maybeSingle();
      const attempts = (prev?.attempts ?? 0) + 1;
      await sb.from("distributions").upsert({ content_id: c.id, group_id: groupId, status: attempts >= 3 ? "failed" : "queued", error: msg, attempts, kind: "original" }, { onConflict: "content_id,group_id,kind,slot" });
      if (attempts >= 3) await sb.from("content_items").update({ status: "approved", slot_at: null }).eq("id", c.id);
      await alert(`pubfail-${c.id}`, "תקלה בפרסום", `${c.title}: ${msg}`.slice(0, 200), "/approvals");
    }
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
  const { data: rows } = await sb.from("distributions").select("*").eq("content_id", contentId).eq("kind", "original").eq("status", "sent");
  if (!c || !d?.control_chat_id) return;
  const links = await sourceLinks(contentId);
  for (const r of rows ?? []) {
    const ids = r.external_ids as Record<string, number>;
    try {
      if (mode === "edit") {
        const text = withSources(`✏️ עודכן: ${note}\n\n${c.body ?? c.title}`, links);
        if (ids.text) await editText(d.control_chat_id, ids.text, text);
        if (ids.video) await editCaption(d.control_chat_id, ids.video, ids.text ? `✏️ עודכן – ${c.title}` : text);
      } else {
        for (const id of Object.values(ids)) await deleteMsg(d.control_chat_id, id).catch((e: TgError) => { if (!/not found/i.test(e.message)) throw e; });
        const notice = await sendText(d.control_chat_id, `🔁 תיקון: פרסום קודם בנושא "${c.title}" הוסר.\n${note}`);
        await sb.from("distributions").insert({ content_id: contentId, group_id: r.group_id, status: "sent", sent_at: new Date().toISOString(), external_ids: { text: notice }, kind: "correction", slot: String(notice) });
      }
    } catch (e) {
      await alert(`correct-${contentId}`, "התיקון לא בוצע", `${c.title}: ${(e as Error).message}`.slice(0, 200), "/approvals");
      throw e;
    }
  }
  await log(mode === "edit" ? "publication_corrected" : "publication_removed", "content_items", contentId, { title: c.title, note });
}
