import { sb, setting, saveSetting, log, setIntegration } from "./sb.js";
import { MissingKeyError } from "./ai.js";
import { insertVideos } from "./collect.js";

/**
 * Historical discovery: for public figures who spoke recently, search YouTube for OLDER videos about the same topics.
 * Videos from authorized channels go straight into the analysis queue; other channels become suggestions for the admin.
 * Uses only the free daily YouTube quota (search = 100 units).
 */
export async function discoveryRound(enqueue: (mediaId: string, prio: number) => Promise<void>) {
  const cfg = await setting<any>("discovery", 0);
  if (!cfg?.enabled) return 0;
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new MissingKeyError("YOUTUBE_API_KEY לא מוגדר בשרת");
  const today = new Date().toISOString().slice(0, 10);
  const st = (await setting<any>("discovery_state", 0)) ?? {};
  if (st.day !== today) { st.day = today; st.used = 0; st.done = []; }
  const left = (cfg.max_searches_per_day ?? 40) - (st.used ?? 0);
  if (left <= 0) return 0;

  // recent, confidently attributed statements → (speaker, topic) pairs not searched today
  const { data: recent } = await sb.from("statements").select("speaker_id, topics, said_at, speakers(name)").eq("speaker_uncertain", false).not("speaker_id", "is", null)
    .gte("created_at", new Date(Date.now() - 3 * 86400_000).toISOString()).order("created_at", { ascending: false }).limit(200);
  const pairs: { name: string; topic: string; before: string }[] = [];
  for (const r of (recent ?? []) as any[]) {
    const name = r.speakers?.name; const topic = r.topics?.[0];
    if (!name || !topic) continue;
    const k = `${name}|${topic}`;
    if (st.done.includes(k) || pairs.some((p) => `${p.name}|${p.topic}` === k)) continue;
    const before = new Date(new Date(r.said_at ?? Date.now()).getTime() - (cfg.lookback_days ?? 180) * 86400_000).toISOString();
    pairs.push({ name, topic, before });
    if (pairs.length >= Math.min(left, 10)) break;
  }
  if (!pairs.length) { await saveSetting("discovery_state", st); return 0; }

  const { data: srcs } = await sb.from("sources").select("*").eq("type", "youtube").eq("active", true).eq("is_authorized", true).not("external_id", "is", null);
  const byChannel = new Map((srcs ?? []).map((s) => [s.external_id, s]));
  let added = 0, suggested = 0;
  for (const p of pairs) {
    const qs = new URLSearchParams({ part: "snippet", type: "video", maxResults: "25", q: `"${p.name}" ${p.topic}`, publishedBefore: p.before, relevanceLanguage: "he", regionCode: "IL", key });
    const r = await fetch(`https://www.googleapis.com/youtube/v3/search?${qs}`);
    const j: any = await r.json();
    st.used = (st.used ?? 0) + 1; st.done.push(`${p.name}|${p.topic}`);
    if (!r.ok) { await setIntegration("youtube", false, `search HTTP ${r.status}: ${j?.error?.message ?? ""}`); break; }
    const byCh = new Map<string, any[]>();
    for (const it of j.items ?? []) { const c = it.snippet?.channelId; if (!c) continue; byCh.set(c, [...(byCh.get(c) ?? []), it]); }
    for (const [ch, items] of byCh) {
      const src = byChannel.get(ch);
      if (src) {
        added += await insertVideos(src, items.map((it: any) => ({ id: it.id.videoId, published_at: it.snippet.publishedAt })), 8, enqueue);
      } else {
        const { data: ex } = await sb.from("source_suggestions").select("id, hits, sample_titles, status").eq("platform", "youtube").eq("external_id", ch).maybeSingle();
        const titles = items.map((it: any) => it.snippet.title).slice(0, 3);
        if (ex) { if (ex.status === "new") await sb.from("source_suggestions").update({ hits: ex.hits + items.length, sample_titles: [...new Set([...titles, ...ex.sample_titles])].slice(0, 6) }).eq("id", ex.id); }
        else { await sb.from("source_suggestions").insert({ platform: "youtube", external_id: ch, name: items[0].snippet.channelTitle, url: `https://www.youtube.com/channel/${ch}`, hits: items.length, sample_titles: titles }); suggested++; }
      }
    }
  }
  await saveSetting("discovery_state", st);
  if (added || suggested) await log("discovery", "media_items", null, { title: `איתור היסטורי: ${added} סרטונים ממקורות מורשים, ${suggested} ערוצים חדשים להצעה` });
  return added;
}
