import { mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { run, probe } from "./ffmpeg.js";
import { sb, log } from "./sb.js";
import { downloadMedia, uploadFile } from "./ingest.js";
import { notify } from "./notify.js";
import type { Segment } from "./ai.js";
import { BRAND, wordmark, sweep, chip, brandStyles } from "./brand.js";

export const ASSETS = process.env.ASSETS_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..", "assets");
const NAVY = "0x0b1f3a";
export const ENC = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-r", "30", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart"];

// ---------------------------------------------------------------- ASS subtitles
const t = (s: number) => {
  s = Math.max(0, s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = (s % 60).toFixed(2).padStart(5, "0");
  return `${h}:${String(m).padStart(2, "0")}:${sec}`;
};
// RLM at both ends of every line keeps Hebrew lines right-to-left even when they start or end with numbers or brackets
const RLM = "\u200F";
const esc = (s: string) => s.replace(/[{}]/g, (c) => (c === "{" ? "(" : ")")).replace(/\\/g, "/").split(/\r?\n/).map((l) => `${RLM}${l}${RLM}`).join("\\N");

function assDoc(W: number, H: number, vertical: boolean, events: string[]) {
  const base = Math.round(H / (vertical ? 30 : 22));
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,Heebo,${base},&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,${Math.max(2, Math.round(base / 14))},1,2,${Math.round(W * 0.06)},${Math.round(W * 0.06)},${vertical ? Math.round(H * 0.2) : Math.round(H * 0.06)},1
Style: Label,Heebo ExtraBold,${Math.round(base * 1.05)},&H00FFFFFF,&H00FFFFFF,&H003928D6,&H003928D6,0,0,0,0,100,100,0,0,3,${Math.round(base / 3)},0,${vertical ? 8 : 9},${Math.round(W * 0.04)},${Math.round(W * 0.04)},${vertical ? Math.round(H * 0.16) : Math.round(H * 0.05)},1
Style: Source,Heebo,${Math.round(base * 0.62)},&H00FFFFFF,&H00FFFFFF,&H003A1F0B,&H003A1F0B,0,0,0,0,100,100,0,0,3,${Math.round(base / 5)},0,${vertical ? 8 : 9},${Math.round(W * 0.04)},${Math.round(W * 0.04)},${vertical ? Math.round(H * 0.16 + base * 1.9) : Math.round(H * 0.05 + base * 1.9)},1
Style: Title,Heebo ExtraBold,${Math.round(base * 1.3)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,${Math.round(W * 0.08)},${Math.round(W * 0.08)},0,1
Style: Small,Heebo,${Math.round(base * 0.75)},&H00D8E1F0,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,${Math.round(W * 0.08)},${Math.round(W * 0.08)},0,1
${brandStyles(W, H, vertical)}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join("\n")}
`;
}
const ev = (a: number, b: number, style: string, text: string, extra = "") => `Dialogue: 0,${t(a)},${t(b)},${style},,0,0,0,,${extra}${esc(text)}`;

// ---------------------------------------------------------------- pieces
export type ClipSpec = { src: string; start: number; end: number; label: string; source: string; captions: Segment[] };

export async function buildClip(c: ClipSpec, W: number, H: number, vertical: boolean, out: string, dir: string, withChip = true) {
  const dur = Math.max(1, c.end - c.start);
  const al = withChip ? "" : "{\\an8}"; // split-screen halves: labels centred so the shared brand tag stays clear
  const events = [ev(0, dur, "Label", c.label, al), ev(0, dur, "Source", c.source, al), ...(withChip ? chip(0, dur, W, H, vertical) : [])];
  for (const s of c.captions) {
    const a = s.start - c.start, b = s.end - c.start;
    if (b <= 0 || a >= dur) continue;
    events.push(ev(Math.max(0, a), Math.min(dur, b), "Caption", s.text));
  }
  const ass = join(dir, `${Math.random().toString(36).slice(2)}.ass`);
  await writeFile(ass, assDoc(W, H, vertical, events));
  const hasAudio = !!(await probe(c.src)).audioCodec;
  const args = ["-y", "-ss", c.start.toFixed(2), "-t", dur.toFixed(2), "-i", c.src];
  if (!hasAudio) args.push("-f", "lavfi", "-t", dur.toFixed(2), "-i", "anullsrc=r=48000:cl=stereo");
  args.push("-filter_complex",
    `[0:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${NAVY},setsar=1,fps=30,subtitles=${ass}:fontsdir=${ASSETS}[vo]`,
    "-map", "[vo]", "-map", hasAudio ? "0:a:0" : "1:a", ...ENC, "-t", dur.toFixed(2), out);
  await run("ffmpeg", args, 15 * 60_000);
  return dur;
}

/** Branded card: animated wordmark + red sweep, then the lines. Used for every opening and closing. */
export async function buildCard(lines: { text: string; style: "Title" | "Small" }[], W: number, H: number, vertical: boolean, dur: number, out: string, dir: string) {
  const step = Math.round(H / (vertical ? 14 : 10));
  const big = Math.round(H / (vertical ? 16 : 11));
  const wy = Math.round(H * (vertical ? 0.36 : 0.32));
  const events = [
    ...wordmark(0, dur, W / 2 - Math.round(big * 0.45), wy, big, true),
    sweep(0.15, dur, W / 2, wy + Math.round(big * 0.85), Math.round(big * 7.2)),
    ...lines.map((l, i) => ev(0.7 + i * 0.25, dur, l.style, l.text, `{\\pos(${W / 2},${Math.round(wy + big * 2.2 + i * step)})\\fad(300,250)}`)),
  ];
  const ass = join(dir, `${Math.random().toString(36).slice(2)}.ass`);
  await writeFile(ass, assDoc(W, H, vertical, events));
  await run("ffmpeg", ["-y", "-f", "lavfi", "-i", `color=c=${NAVY}:s=${W}x${H}:d=${dur}:r=30`,
    "-f", "lavfi", "-t", String(dur), "-i", "anullsrc=r=48000:cl=stereo",
    "-filter_complex", `[0:v]subtitles=${ass}:fontsdir=${ASSETS},setsar=1[v]`,
    "-map", "[v]", "-map", "1:a", ...ENC, "-t", String(dur), out], 5 * 60_000);
}

export async function concat(parts: string[], out: string, dir: string) {
  const list = join(dir, `${Math.random().toString(36).slice(2)}.txt`);
  await writeFile(list, parts.map((p) => `file '${p}'`).join("\n"));
  await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", out], 10 * 60_000);
}

/** Older clip on the right, newer on the left (Hebrew reading order); each plays in turn while the other holds a frame. */
export async function sideBySide(a: ClipSpec, b: ClipSpec, out: string, dir: string) {
  const fa = join(dir, "sa.mp4"), fb = join(dir, "sb.mp4");
  const da = await buildClip(a, 960, 1080, false, fa, dir, false);
  const db = await buildClip(b, 960, 1080, false, fb, dir, false);
  const ass = join(dir, "sbs.ass");
  await writeFile(ass, assDoc(1920, 1080, false, chip(0, da + db, 1920, 1080, false, true)));
  await run("ffmpeg", ["-y", "-i", fa, "-i", fb, "-filter_complex",
    `[0:v]tpad=stop_mode=clone:stop_duration=${db.toFixed(2)}[a];[1:v]tpad=start_mode=clone:start_duration=${da.toFixed(2)}[b];[b][a]hstack=inputs=2,subtitles=${ass}:fontsdir=${ASSETS}[v];[0:a][1:a]concat=n=2:v=0:a=1[au]`,
    "-map", "[v]", "-map", "[au]", ...ENC, out], 15 * 60_000);
}

// ---------------------------------------------------------------- job
const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" }) : "תאריך לא ידוע");
const REL: Record<string, [string, string]> = {
  position_change: ["אז", "היום"], contradiction: ["אז", "היום"], consistent: ["אז", "היום"],
  promise_fulfilled: ["הבטיח", "ביצע"], promise_unfulfilled: ["הבטיח", "בפועל"], promise_in_progress: ["הבטיח", "עדכון"], public_work: ["אמר", "עשה"],
};

export async function renderContent(contentId: string) {
  const { data: c } = await sb.from("content_items").select("*, comparisons(*)").eq("id", contentId).single();
  if (!c) throw new Error("התוכן לא נמצא");
  if (!c.comparisons) return renderSingle(c);
  await sb.from("content_items").update({ render_status: "rendering" }).eq("id", contentId);
  const cmp = c.comparisons;
  const { data: sts } = await sb.from("statements").select("*, media_items(id, title, storage_path, published_at, editable, sources(name)), speakers(name)").in("id", [cmp.prior_statement_id, cmp.statement_id]);
  const prior = sts?.find((s: any) => s.id === cmp.prior_statement_id), cur = sts?.find((s: any) => s.id === cmp.statement_id);
  if (!prior || !cur) throw new Error("ההתבטאויות לא נמצאו");
  for (const s of [prior, cur]) if (!s.media_items?.editable || !s.media_items?.storage_path) {
    await sb.from("content_items").update({ render_status: "not_allowed" }).eq("id", contentId);
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "rd-"));
  try {
    const [lp, lc] = REL[cmp.relation] ?? ["אז", "היום"];
    const spec = async (s: any, label: string, name: string): Promise<ClipSpec> => {
      const f = join(dir, name);
      await downloadMedia(s.media_items.storage_path, f);
      const { data: tr } = await sb.from("transcripts").select("segments").eq("media_id", s.media_items.id).single();
      const p = await probe(f);
      const start = Math.max(0, (s.start_sec ?? 0) - 0.8);
      const end = Math.min(p.duration ?? (s.end_sec ?? 0) + 1, Math.max((s.end_sec ?? start + 10) + 0.8, start + 3), start + 75);
      return { src: f, start, end, label: `${label} · ${fmtDate(s.said_at)}`, source: `מקור: ${s.media_items.sources?.name ?? s.media_items.title}`.slice(0, 90), captions: (tr?.segments ?? []) as Segment[] };
    };
    const A = await spec(prior, lp, "a.src"), B = await spec(cur, lc, "b.src");
    const who = cur.speakers?.name ?? "";
    const headline = c.title.replace(`${who}: `, "");
    const outputs: { format: string; media_id: string }[] = [];

    for (const fmt of [{ key: "vertical", W: 1080, H: 1920 }, { key: "split", W: 1920, H: 1080 }] as const) {
      const v = fmt.key === "vertical";
      const intro = join(dir, `intro-${fmt.key}.mp4`), outro = join(dir, `outro-${fmt.key}.mp4`);
      await buildCard([{ text: who, style: "Title" }, { text: headline, style: "Small" }], fmt.W, fmt.H, v, 3, intro, dir);
      await buildCard([{ text: BRAND.slogan, style: "Small" }, { text: `${A.source} | ${B.source}`.slice(0, 120), style: "Small" }], fmt.W, fmt.H, v, 3, outro, dir);
      const body: string[] = [];
      if (v) {
        const a = join(dir, "va.mp4"), b = join(dir, "vb.mp4");
        await buildClip(A, fmt.W, fmt.H, true, a, dir); await buildClip(B, fmt.W, fmt.H, true, b, dir);
        body.push(a, b);
      } else {
        const sbs = join(dir, "sbs.mp4");
        await sideBySide(A, B, sbs, dir);
        body.push(sbs);
      }
      const out = join(dir, `${fmt.key}.mp4`);
      await concat([intro, ...body, outro], out, dir);
      const p = await probe(out);
      const path = `generated/${contentId}/${fmt.key}.mp4`;
      await uploadFile(path, out, "video/mp4");
      const { data: mi, error } = await sb.from("media_items").insert({
        title: `${c.title} (${v ? "אנכי" : "מסך מפוצל"})`, kind: "video", status: "ready", storage_path: path, generated: true, editable: true,
        rights: "authorized", duration_sec: p.duration, width: p.width, height: p.height, size_bytes: (await stat(out)).size, mime: "video/mp4",
        analysis_status: "skipped", metadata: { generated_for: contentId, format: fmt.key },
      }).select("id").single();
      if (error || !mi) throw new Error(error?.message ?? "שמירת פלט נכשלה");
      outputs.push({ format: fmt.key, media_id: mi.id });
    }
    await sb.from("content_items").update({ outputs, output_media_id: outputs[0].media_id, render_status: "done" }).eq("id", contentId);
    await log("video_rendered", "content_items", contentId, { title: c.title });
    await notify("סרטון חדש מוכן לאישור", c.title, `/item/${c.id}`);
  } catch (e) {
    await sb.from("content_items").update({ render_status: "failed" }).eq("id", contentId);
    await log("render_failed", "content_items", contentId, { title: c.title, error: (e as Error).message.slice(0, 300) });
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Current footage from a single rights-cleared source: branded opening, captioned clip, branded closing. */
async function renderSingle(c: any) {
  const { data: src } = await sb.from("content_sources").select("statement_id").eq("content_id", c.id).not("statement_id", "is", null).limit(1).single();
  const { data: s } = await sb.from("statements").select("*, media_items(id, title, storage_path, published_at, editable, sources(name)), speakers(name)").eq("id", src?.statement_id).single();
  if (!s?.media_items?.editable || !s.media_items.storage_path) { await sb.from("content_items").update({ render_status: "not_allowed" }).eq("id", c.id); return; }
  await sb.from("content_items").update({ render_status: "rendering" }).eq("id", c.id);
  const dir = await mkdtemp(join(tmpdir(), "rs-"));
  try {
    const f = join(dir, "src");
    await downloadMedia(s.media_items.storage_path, f);
    const { data: tr } = await sb.from("transcripts").select("segments").eq("media_id", s.media_items.id).single();
    const p = await probe(f);
    const start = Math.max(0, (s.start_sec ?? 0) - 1.5);
    const end = Math.min(p.duration ?? (s.end_sec ?? 0) + 2, Math.max((s.end_sec ?? start + 10) + 1.5, start + 4), start + 90);
    const spec: ClipSpec = { src: f, start, end, label: `תיעוד · ${fmtDate(s.said_at)}`, source: `מקור: ${s.media_items.sources?.name ?? s.media_items.title}`.slice(0, 90), captions: (tr?.segments ?? []) as Segment[] };
    const who = s.speakers?.name ?? "";
    const outputs: { format: string; media_id: string }[] = [];
    for (const fmt of [{ key: "vertical", W: 1080, H: 1920 }, { key: "horizontal", W: 1920, H: 1080 }] as const) {
      const v = fmt.key === "vertical";
      const intro = join(dir, `i-${fmt.key}.mp4`), outro = join(dir, `o-${fmt.key}.mp4`), body = join(dir, `b-${fmt.key}.mp4`), out = join(dir, `${fmt.key}.mp4`);
      await buildCard([{ text: who, style: "Title" }, { text: (s.normalized ?? "").slice(0, 110), style: "Small" }], fmt.W, fmt.H, v, 3, intro, dir);
      await buildClip(spec, fmt.W, fmt.H, v, body, dir);
      await buildCard([{ text: BRAND.slogan, style: "Small" }, { text: spec.source, style: "Small" }], fmt.W, fmt.H, v, 2.5, outro, dir);
      await concat([intro, body, outro], out, dir);
      const pr = await probe(out);
      const path = `generated/${c.id}/${fmt.key}.mp4`;
      await uploadFile(path, out, "video/mp4");
      const { data: mi } = await sb.from("media_items").insert({
        title: `${c.title} (${v ? "אנכי" : "רוחבי"})`.slice(0, 300), kind: "video", status: "ready", storage_path: path, generated: true, editable: true, rights: "authorized",
        duration_sec: pr.duration, width: pr.width, height: pr.height, size_bytes: (await stat(out)).size, mime: "video/mp4", analysis_status: "skipped",
        metadata: { generated_for: c.id, format: fmt.key },
      }).select("id").single();
      if (mi) outputs.push({ format: fmt.key, media_id: mi.id });
    }
    await sb.from("content_items").update({ outputs, output_media_id: outputs[0]?.media_id ?? null, render_status: "done" }).eq("id", c.id);
    await log("video_rendered", "content_items", c.id, { title: c.title });
    await notify("סרטון חדש מוכן לאישור", c.title, `/item/${c.id}`);
  } catch (e) {
    await sb.from("content_items").update({ render_status: "failed" }).eq("id", c.id);
    throw e;
  } finally { await rm(dir, { recursive: true, force: true }); }
}
