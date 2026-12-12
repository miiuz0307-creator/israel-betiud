import { mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sb, setting, log } from "./sb.js";
import { run, probe } from "./ffmpeg.js";
import { uploadFile } from "./ingest.js";
import { ASSETS } from "./render.js";
import { voteResults, factionAt, syncFactions } from "./knesset.js";

const NAVY = "0x0b1f3a";
const fmt = (d: string) => new Date(d).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" });
const esc = (s: string) => s.replace(/[{}]/g, "").replace(/\\/g, "/").replace(/\r?\n/g, " ");
const t = (s: number) => `0:${String(Math.floor(s / 60)).padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`;
const SUBSTANTIVE = /הצעת חוק|אי-?\s?אמון/;

/** One uniform rule for every faction: drop "led by …" suffixes and use common short names for very long official names. */
export function shortFaction(n: string) {
  let s = n.replace(/\s+/g, " ").trim().replace(/\s*[-–]?\s*בראשות.*$/, "").trim();
  if (/^התאחדות הספרדים שומרי תורה/.test(s)) s = 'ש"ס';
  return s;
}

type Tally = { for: number; against: number; abstain: number };
type VoteFacts = { vote: any; totals: Tally; factions: { name: string; t: Tally }[] };

export async function voteFacts(vote: any): Promise<VoteFacts | null> {
  const rows = await voteResults(vote.knesset_vote_id);
  const totals: Tally = { for: 0, against: 0, abstain: 0 };
  const byF = new Map<string, Tally>();
  for (const r of rows) {
    const k = r.result.includes("בעד") ? "for" : r.result.includes("נגד") ? "against" : r.result.includes("נמנע") ? "abstain" : null;
    if (!k) continue;
    totals[k]++;
    const f = shortFaction((await factionAt(r.mk, vote.vote_date)) ?? "ללא שיוך סיעתי");
    const x = byF.get(f) ?? { for: 0, against: 0, abstain: 0 };
    x[k]++; byF.set(f, x);
  }
  if (totals.for + totals.against + totals.abstain === 0) return null;
  const factions = [...byF.entries()].map(([name, t]) => ({ name, t })).sort((a, b) => (b.t.for + b.t.against + b.t.abstain) - (a.t.for + a.t.against + a.t.abstain));
  return { vote, totals, factions };
}

export function voteMessage(f: VoteFacts, prefix = "") {
  const { vote, totals } = f;
  return `${prefix}🗳️ הצבעה במליאת הכנסת · ${fmt(vote.vote_date)}
${vote.title}${vote.subject ? `\n(${vote.subject})` : ""}

בעד: ${totals.for} | נגד: ${totals.against} | נמנעים: ${totals.abstain}

לפי סיעות:
${f.factions.map((x) => `• ${x.name}: בעד ${x.t.for}, נגד ${x.t.against}, נמנעים ${x.t.abstain}`).join("\n")}

מקור: המאגר הפתוח של הכנסת (הצבעה מס' ${vote.knesset_vote_id}). הנתונים מוצגים כפי שנרשמו, בלי פרשנות.`;
}

/** 14-second vertical data card rendered from official numbers only. */
export async function renderVoteCard(f: VoteFacts, prefix: string, out: string, dir: string) {
  const W = 1080, H = 1920, D = 14;
  const rows = f.factions.slice(0, 10);
  const maxRow = Math.max(1, ...rows.map((r) => r.t.for + r.t.against + r.t.abstain));
  const barRight = 980, barMax = 560, rowH = 88, top = 860;
  const ev: string[] = [];
  const line = (y: number, size: number, text: string, bold = false, color = "&H00FFFFFF", an = 8, x = W / 2, delay = 0) =>
    ev.push(`Dialogue: 0,${t(delay)},${t(D)},Base,,0,0,0,,{\\an${an}\\pos(${x},${y})\\fs${size}\\b${bold ? 1 : 0}\\c${color}\\fad(300,200)}${esc(text)}`);
  line(170, 44, `${prefix}הצבעה במליאת הכנסת`, true, "&H003928D6");
  line(235, 40, fmt(f.vote.date ?? f.vote.vote_date));
  ev.push(`Dialogue: 0,${t(0.2)},${t(D)},Base,,90,90,0,,{\\an8\\pos(${W / 2},310)\\fs52\\b1\\q0\\fad(300,200)}${esc(f.vote.title).slice(0, 170)}`);
  if (f.vote.subject) line(560, 36, `(${f.vote.subject})`.slice(0, 70), false, "&H00D8E1F0");
  line(660, 64, `בעד ${f.totals.for}   ·   נגד ${f.totals.against}   ·   נמנעים ${f.totals.abstain}`, true, "&H00FFFFFF", 8, W / 2, 0.6);
  line(780, 34, "לפי סיעות", false, "&H00D8E1F0", 8, W / 2, 0.9);
  const boxes: string[] = [];
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    line(y, 32, r.name.slice(0, 32), true, "&H00FFFFFF", 9, barRight, 1 + i * 0.12);
    line(y + 44, 24, `בעד ${r.t.for} · נגד ${r.t.against}${r.t.abstain ? ` · נמנעים ${r.t.abstain}` : ""}`, false, "&H00D8E1F0", 7, 90, 1 + i * 0.12);
    let x = barRight;
    for (const [n, col] of [[r.t.for, "0x2E9E6B"], [r.t.against, "0xD62839"], [r.t.abstain, "0x8A96A8"]] as [number, string][]) {
      const w = Math.round((n / maxRow) * barMax);
      if (w <= 0) continue;
      x -= w;
      boxes.push(`drawbox=x=${x}:y=${y + 40}:w=${w}:h=30:color=${col}:t=fill:enable='gte(t,${(1 + i * 0.12).toFixed(2)})'`);
    }
  });
  line(top + rows.length * rowH + 20, 28, "ירוק – בעד · אדום – נגד · אפור – נמנעים", false, "&H00D8E1F0", 8, W / 2, 1.5);
  line(1885, 28, `מקור: המאגר הפתוח של הכנסת · הצבעה ${f.vote.knesset_vote_id}`, false, "&H00D8E1F0", 2, W / 2);
  const ass = join(dir, "card.ass");
  await writeFile(ass, `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Base,Heebo,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,8,90,90,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${ev.join("\n")}
`);
  await run("ffmpeg", ["-y", "-f", "lavfi", "-i", `color=c=${NAVY}:s=${W}x${H}:d=${D}:r=30`, "-loop", "1", "-framerate", "30", "-t", String(D), "-i", join(ASSETS, "logo.png"),
    "-f", "lavfi", "-t", String(D), "-i", "anullsrc=r=48000:cl=stereo",
    "-filter_complex", `[0:v]${boxes.length ? boxes.join(",") + "," : ""}subtitles=${ass}:fontsdir=${ASSETS}[bg];[1:v]scale=120:-1[lg];[bg][lg]overlay=(W-w)/2:30,setsar=1[v]`,
    "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", "-t", String(D), out], 5 * 60_000);
}

async function createVoteItems(vote: any, kind: "fresh" | "otd", withVideo: boolean) {
  const key = `${kind}-${vote.knesset_vote_id}-${new Date().toISOString().slice(0, 10)}`;
  const { data: exists } = await sb.from("content_items").select("id").in("dedupe_key", [`msg-${kind === "fresh" ? vote.knesset_vote_id : key}`, `card-${kind === "fresh" ? vote.knesset_vote_id : key}`]);
  if ((exists ?? []).length) return 0;
  const f = await voteFacts(vote);
  if (!f) return 0;
  const years = new Date().getFullYear() - new Date(vote.vote_date).getFullYear();
  const prefix = kind === "otd" ? `📅 היום לפני ${years} ${years === 1 ? "שנה" : "שנים"}\n` : "";
  const section = kind === "otd" ? "archive" : "breaking";
  const base = { section, sensitivity: "political", status: "pending_review", requires_review: true, data_only: true, title: `${kind === "otd" ? `היום לפני ${years} שנים: ` : ""}${vote.title}`.slice(0, 300) };
  const { data: msg } = await sb.from("content_items").insert({ ...base, format: "message", body: voteMessage(f, prefix), dedupe_key: `msg-${kind === "fresh" ? vote.knesset_vote_id : key}` }).select("id").single();
  if (msg) await sb.from("content_sources").insert({ content_id: msg.id, url: `https://knesset.gov.il/OdataV4/ParliamentInfo/KNS_PlenumVote(${vote.knesset_vote_id})`, note: "המאגר הפתוח של הכנסת" });
  let n = msg ? 1 : 0;
  if (!withVideo) return n;
  const dir = await mkdtemp(join(tmpdir(), "card-"));
  try {
    const out = join(dir, "card.mp4");
    await renderVoteCard(f, prefix.replace("\n", " · "), out, dir);
    const path = `generated/cards/${key}.mp4`;
    await uploadFile(path, out, "video/mp4");
    const p = await probe(out);
    const { data: mi } = await sb.from("media_items").insert({
      title: `כרטיס הצבעה: ${vote.title}`.slice(0, 300), kind: "video", status: "ready", storage_path: path, generated: true, editable: true, rights: "authorized",
      duration_sec: p.duration, width: p.width, height: p.height, size_bytes: (await stat(out)).size, mime: "video/mp4", analysis_status: "skipped",
      metadata: { generated_for: "vote_card", knesset_vote_id: vote.knesset_vote_id },
    }).select("id").single();
    if (!mi) return n;
    const { data: card } = await sb.from("content_items").insert({
      ...base, format: "video", body: voteMessage(f, prefix), dedupe_key: `card-${kind === "fresh" ? vote.knesset_vote_id : key}`,
      outputs: [{ format: "vertical", media_id: mi.id }], output_media_id: mi.id, render_status: "done",
    }).select("id").single();
    if (card) { await sb.from("content_sources").insert({ content_id: card.id, url: `https://knesset.gov.il/OdataV4/ParliamentInfo/KNS_PlenumVote(${vote.knesset_vote_id})`, note: "המאגר הפתוח של הכנסת" }); n++; }
  } finally { await rm(dir, { recursive: true, force: true }); }
  return n;
}

/** Data items from official Knesset votes: fresh votes first, then "on this day" from the archive. No AI cost. */
export async function dataCardsRound() {
  const cfg = await setting<any>("data_cards", 0);
  if (!cfg?.enabled) return 0;
  await syncFactions();
  const since = new Date(Date.now() - 86400_000).toISOString();
  const { count } = await sb.from("content_items").select("*", { count: "exact", head: true }).eq("data_only", true).eq("format", "video").gte("created_at", since);
  let budget = Math.max(0, (cfg.per_day ?? 30) - (count ?? 0));
  if (!budget) return 0;
  let made = 0;
  const { data: fresh } = await sb.from("knesset_votes").select("*").gte("vote_date", new Date(Date.now() - 3 * 86400_000).toISOString()).order("vote_date", { ascending: false }).limit(40);
  for (const v of (fresh ?? []).filter((x) => SUBSTANTIVE.test(`${x.title} ${x.subject}`))) {
    if (budget <= 0) break;
    const n = await createVoteItems(v, "fresh", true).catch((e) => { console.error("card", e.message); return 0; });
    if (n) { made += n; budget--; }
  }
  if (budget > 0) {
    const { data: otd } = await sb.rpc("votes_on_this_day", { p_limit: Math.min(budget, 6) });
    for (const v of (otd ?? []) as any[]) {
      if (budget <= 0) break;
      const n = await createVoteItems(v, "otd", true).catch((e) => { console.error("otd", e.message); return 0; });
      if (n) { made += n; budget--; }
    }
  }
  if (made) await log("data_cards", "content_items", null, { title: `${made} פריטי נתונים מהכנסת הוכנו לאישור` });
  return made;
}
