import { sb, setting, saveSetting, log, setIntegration } from "./sb.js";
import { embed, vec, BudgetError, MissingKeyError } from "./ai.js";

const YT = "https://www.googleapis.com/youtube/v3";
const ytKey = () => {
  const k = process.env.YOUTUBE_API_KEY;
  if (!k) throw new MissingKeyError("YOUTUBE_API_KEY לא מוגדר בשרת");
  return k;
};

async function yt(path: string, params: Record<string, string>) {
  const qs = new URLSearchParams({ ...params, key: ytKey() });
  const r = await fetch(`${YT}/${path}?${qs}`);
  const j: any = await r.json();
  if (!r.ok) { await setIntegration("youtube", false, `HTTP ${r.status}: ${j?.error?.message ?? ""}`); throw new Error(`YouTube: ${j?.error?.message ?? r.status}`); }
  await setIntegration("youtube", true);
  return j;
}

export function youtubeId(url: string): string | null {
  const m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}

export function isoDur(s: string) {
  const m = s.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return null;
  return (+(m[1] ?? 0)) * 86400 + (+(m[2] ?? 0)) * 3600 + (+(m[3] ?? 0)) * 60 + (+(m[4] ?? 0));
}

/** Title, channel, date and duration for a list of YouTube ids (1 quota unit per 50). */
export async function youtubeMeta(ids: string[]) {
  const out: Record<string, any> = {};
  for (let i = 0; i < ids.length; i += 50) {
    const j = await yt("videos", { part: "snippet,contentDetails,status", id: ids.slice(i, i + 50).join(",") });
    for (const v of j.items ?? []) out[v.id] = {
      title: v.snippet?.title, description: v.snippet?.description, published_at: v.snippet?.publishedAt,
      channel_id: v.snippet?.channelId, channel_title: v.snippet?.channelTitle,
      duration_sec: isoDur(v.contentDetails?.duration ?? ""), embeddable: v.status?.embeddable,
      thumb_url: v.snippet?.thumbnails?.high?.url ?? v.snippet?.thumbnails?.default?.url,
      live: v.snippet?.liveBroadcastContent,
    };
  }
  return out;
}

async function resolveChannel(src: any): Promise<string> {
  if (src.external_id?.startsWith("UC")) return src.external_id;
  const url: string = src.url ?? "";
  let id = url.match(/channel\/(UC[\w-]{22})/)?.[1];
  if (!id) {
    const handle = url.match(/youtube\.com\/(@[\w.\-%]+)/)?.[1];
    if (!handle) throw new Error("לא זוהה ערוץ יוטיוב בקישור (צריך youtube.com/@שם או youtube.com/channel/UC…)");
    const j = await yt("channels", { part: "id", forHandle: decodeURIComponent(handle) });
    id = j.items?.[0]?.id;
  }
  if (!id) throw new Error("ערוץ היוטיוב לא נמצא");
  await sb.from("sources").update({ external_id: id }).eq("id", src.id);
  return id;
}

/** Insert videos; returns ids of newly created media rows. */
export async function insertVideos(src: any, items: { id: string; published_at?: string }[], priority: number, enqueue: (mediaId: string, prio: number) => Promise<void>) {
  if (!items.length) return 0;
  const meta = await youtubeMeta(items.map((i) => i.id));
  const rows = items.filter((i) => meta[i.id] && meta[i.id].live !== "upcoming" && meta[i.id].live !== "live").map((i) => {
    const m = meta[i.id];
    return {
      source_id: src.id, title: m.title ?? i.id, description: (m.description ?? "").slice(0, 4000),
      original_url: `https://www.youtube.com/watch?v=${i.id}`, published_at: m.published_at ?? i.published_at,
      kind: "video", status: "ready", duration_sec: m.duration_sec, editable: false,
      rights: "restricted", rights_notes: src.video_editable ? "ערוץ מורשה – הקובץ עצמו לא יורד מיוטיוב" : "ניתוח בלבד",
      analysis_status: "queued", metadata: { youtube_id: i.id, ...m },
    };
  });
  if (!rows.length) return 0;
  const { data, error } = await sb.from("media_items").upsert(rows, { onConflict: "url_hash", ignoreDuplicates: true }).select("id");
  if (error) throw new Error(error.message);
  for (const r of data ?? []) await enqueue(r.id, priority);
  return data?.length ?? 0;
}

export async function scanYouTube(src: any, enqueue: (mediaId: string, prio: number) => Promise<void>) {
  const channel = await resolveChannel(src);
  const uploads = "UU" + channel.slice(2);
  let added = 0;

  // 1) newest uploads – walk pages until we hit videos we already have
  let token: string | undefined;
  for (let page = 0; page < 3; page++) {
    const j = await yt("playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: "50", ...(token ? { pageToken: token } : {}) });
    const items = (j.items ?? []).map((it: any) => ({ id: it.contentDetails.videoId, published_at: it.contentDetails.videoPublishedAt }));
    const n = await insertVideos(src, items, 1, enqueue);
    added += n;
    if (n < items.length || !j.nextPageToken) break;
    token = j.nextPageToken;
  }

  // 2) historical backfill – a few pages per round, back to the chosen date
  if (src.backfill_from && !src.backfill_done) {
    let cursor: string | undefined = src.backfill_cursor ?? undefined;
    let done = false;
    const from = new Date(src.backfill_from).getTime();
    for (let page = 0; page < 4 && !done; page++) {
      const j = await yt("playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: "50", ...(cursor ? { pageToken: cursor } : {}) });
      const items = (j.items ?? []).map((it: any) => ({ id: it.contentDetails.videoId, published_at: it.contentDetails.videoPublishedAt }));
      const inRange = items.filter((i: any) => !i.published_at || new Date(i.published_at).getTime() >= from);
      added += await insertVideos(src, inRange, 10, enqueue);
      cursor = j.nextPageToken;
      if (!cursor || inRange.length < items.length) done = true;
    }
    await sb.from("sources").update({ backfill_cursor: cursor ?? null, backfill_done: done }).eq("id", src.id);
  }
  return added;
}

/** RSS / Atom feeds: only items that carry a video (enclosure / media:content) or a YouTube link. */
export async function scanRss(src: any, enqueue: (mediaId: string, prio: number) => Promise<void>, enqueueIngest: (mediaId: string) => Promise<void>) {
  const r = await fetch(src.url, { headers: { "user-agent": "IsraelBetiudBot/1.0 (+news archive)" } });
  if (!r.ok) throw new Error(`RSS HTTP ${r.status}`);
  const xml = await r.text();
  const items = xml.split(/<item[\s>]|<entry[\s>]/).slice(1);
  let added = 0;
  const yts: { id: string; published_at?: string }[] = [];
  for (const it of items.slice(0, 50)) {
    const get = (re: RegExp) => it.match(re)?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, "").trim();
    const title = get(/<title[^>]*>([\s\S]*?)<\/title>/) ?? "ללא כותרת";
    const link = get(/<link[^>]*>([\s\S]*?)<\/link>/) ?? it.match(/<link[^>]*href="([^"]+)"/)?.[1];
    const date = get(/<pubDate>([\s\S]*?)<\/pubDate>/) ?? get(/<published>([\s\S]*?)<\/published>/);
    const video = it.match(/<(?:enclosure|media:content)[^>]*url="([^"]+)"[^>]*type="video\/[^"]+"/)?.[1]
      ?? it.match(/<(?:enclosure|media:content)[^>]*type="video\/[^"]+"[^>]*url="([^"]+)"/)?.[1];
    const ytId = link ? youtubeId(link) : null;
    if (ytId) { yts.push({ id: ytId, published_at: date ? new Date(date).toISOString() : undefined }); continue; }
    if (!video) continue;
    const { data } = await sb.from("media_items").upsert({
      source_id: src.id, title, original_url: video, published_at: date ? new Date(date).toISOString() : null,
      kind: "video", editable: !!src.video_editable, rights: src.video_editable ? "authorized" : "restricted",
      analysis_status: "queued", metadata: { page_url: link },
    }, { onConflict: "url_hash", ignoreDuplicates: true }).select("id");
    for (const d of data ?? []) { added++; await enqueueIngest(d.id); }
  }
  if (yts.length) added += await insertVideos(src, yts, 1, enqueue);
  return added;
}

// ---------------- Knesset open data ----------------
function pick(o: any, names: string[]) { for (const n of names) if (o[n] !== undefined && o[n] !== null) return o[n]; return null; }

async function odata(path: string) {
  const cfg = await setting<any>("knesset", 60_000);
  const r = await fetch(`${cfg.odata_base}/${path}`, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`Knesset OData HTTP ${r.status}`);
  return (await r.json()) as any;
}

/** Map a speaker to a Knesset person id (exact first+last name match only). */
export async function knessetPersonId(speakerId: string, name: string): Promise<number | null> {
  const { data: sp } = await sb.from("speakers").select("knesset_person_id").eq("id", speakerId).single();
  if (sp?.knesset_person_id) return sp.knesset_person_id;
  const parts = name.replace(/["'׳״]/g, "").trim().split(/\s+/);
  if (parts.length < 2) return null;
  for (let i = 1; i < parts.length; i++) {
    const first = parts.slice(0, i).join(" "), last = parts.slice(i).join(" ");
    const j = await odata(`KNS_Person?$filter=${encodeURIComponent(`FirstName eq '${first}' and LastName eq '${last}'`)}&$top=2`);
    if ((j.value ?? []).length === 1) {
      const id = j.value[0].Id ?? j.value[0].PersonID;
      await sb.from("speakers").update({ knesset_person_id: id }).eq("id", speakerId);
      return id;
    }
  }
  return null;
}

/** How a specific MK voted in a specific plenum vote: "בעד" / "נגד" / "נמנע" / null. */
export async function mkVote(personId: number, voteId: number): Promise<string | null> {
  const j = await odata(`KNS_PlenumVoteResult?$filter=${encodeURIComponent(`MkId eq ${personId} and VoteID eq ${voteId}`)}&$top=1`);
  return j.value?.[0]?.ResultDesc ?? null;
}

export async function knessetSync() {
  const cfg = await setting<any>("knesset", 0);
  if (!cfg?.enabled) return 0;
  let total = 0;
  try {
    for (let round = 0; round < 30; round++) {
      const filter = cfg.cursor ? `Id gt ${cfg.cursor}` : `VoteDateTime ge ${cfg.since}T00:00:00Z`;
      const url = `${cfg.odata_base}/KNS_PlenumVote?$filter=${encodeURIComponent(filter)}&$orderby=Id&$top=100`;
      const r = await fetch(url, { headers: { accept: "application/json" } });
      if (!r.ok) throw new Error(`Knesset OData HTTP ${r.status} (${url})`);
      const j: any = await r.json();
      const rows = (j.value ?? []).map((v: any) => ({
        knesset_vote_id: pick(v, ["Id", "VoteID", "VoteId"]),
        knesset_num: pick(v, ["KnessetNum"]),
        vote_date: pick(v, ["VoteDateTime", "VoteDate"]),
        title: pick(v, ["VoteTitle", "ItemTitle", "SessionItemTitle", "Title"]),
        subject: pick(v, ["VoteSubject", "Subject", "TypeDesc"]),
        for_count: pick(v, ["ForOptionCount", "TotalFor", "AcceptedCount"]),
        against_count: pick(v, ["AgainstOptionCount", "TotalAgainst"]),
        abstain_count: pick(v, ["AbstainOptionCount", "TotalAbstain"]),
        is_accepted: null,
        raw: v,
      })).filter((x: any) => x.knesset_vote_id);
      if (!rows.length) break;
      const rawCount = rows.length;
      const seen = new Set();
      for (let i = rows.length - 1; i >= 0; i--) { if (seen.has(rows[i].knesset_vote_id)) rows.splice(i, 1); else seen.add(rows[i].knesset_vote_id); }
      try {
        const vecs = await embed(rows.map((x: any) => [x.title, x.subject].filter(Boolean).join(" – ") || "הצבעה"), "embed_votes");
        rows.forEach((x: any, i: number) => (x.embedding = vec(vecs[i])));
      } catch (e) { if (!(e instanceof BudgetError || e instanceof MissingKeyError)) throw e; }
      const { error } = await sb.from("knesset_votes").upsert(rows, { onConflict: "knesset_vote_id" });
      if (error) throw new Error(error.message);
      total += rows.length;
      cfg.cursor = Math.max(...rows.map((x: any) => Number(x.knesset_vote_id)));
      await saveSetting("knesset", cfg);
      if (rawCount < 100) break;
    }
    // embeddings for votes stored before a Gemini key existed
    try {
      const { data: missing } = await sb.from("knesset_votes").select("id, title, subject").is("embedding", null).limit(300);
      if (missing?.length) {
        const vecs = await embed(missing.map((x) => [x.title, x.subject].filter(Boolean).join(" – ") || "הצבעה"), "embed_votes");
        for (let i = 0; i < missing.length; i++) await sb.from("knesset_votes").update({ embedding: vec(vecs[i]) }).eq("id", missing[i].id);
      }
    } catch (e) { if (!(e instanceof BudgetError || e instanceof MissingKeyError)) throw e; }
    await setIntegration("knesset", true);
    if (total) await log("knesset_sync", "knesset_votes", null, { title: `${total} הצבעות נקלטו` });
  } catch (e) {
    await setIntegration("knesset", false, (e as Error).message);
    throw e;
  }
  return total;
}
