import { mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, probe } from "./ffmpeg.js";
import { sb, log } from "./sb.js";
import { downloadMedia, uploadFile } from "./ingest.js";
import { notify } from "./notify.js";
import { createContent } from "./content.js";
import { ASSETS, ENC } from "./render.js";
import type { Segment } from "./ai.js";

/**
 * "הפגנות הימין / עדכונים" – fixed TikTok template, 1080x1920:
 * black background, glowing red frame around the footage and glowing red lines, white titles,
 * the two-line brand at the top of every video, date + place + source under the footage.
 * Only footage the uploader declared rights for reaches this renderer.
 */
export type RpRequest = {
  brand: "right_protests"; headline: string; headline_red?: string | null; subtitle?: string | null;
  event_date?: string | null; location?: string | null;
  credit: string; source_url?: string | null; caption?: string | null; trim_start?: number | null; trim_end?: number | null;
  rights_basis: string; historical?: boolean; still_seconds?: number | null; ai_illustration?: boolean; ai_prompt?: string | null; story_id?: string | null;
};

const W = 1080, H = 1920, RED = "&H002A1EE8", DARK = "&H00000000", RED_FF = "0xE81E2A";
const RLM = "\u200F";
const t = (s: number) => { s = Math.max(0, s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h}:${String(m).padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`; };
const esc = (s: string) => s.replace(/[{}]/g, (c) => (c === "{" ? "(" : ")")).replace(/\\/g, "/").split(/\r?\n/).map((l) => `${RLM}${l}${RLM}`).join("\\N");
const ALL = "0:00:00.00,9:00:00.00";
const shape = (layer: number, x: number, y: number, path: string, colour = RED, extra = "") => `Dialogue: ${layer},${ALL},Fx,,0,0,0,,{\\an7\\pos(${x},${y})\\p1\\bord0\\shad0\\c${colour}${extra}}${path}{\\p0}`;
const rect = (w: number, h: number) => `m 0 0 l ${w} 0 l ${w} ${h} l 0 ${h}`;
const text = (layer: number, style: string, x: number, y: number, s: string, extra = "") => `Dialogue: ${layer},${ALL},${style},,0,0,0,,{\\an5\\pos(${x},${y})${extra}}${esc(s)}`;
/** Size a line so it fills (but never exceeds) the given width. Heebo ExtraBold Hebrew ≈ 0.56 em per character. */
const fit = (s: string, width: number, max: number, min = 40) => Math.round(Math.max(min, Math.min(max, width / (Math.max(1, s.length) * 0.33))));

/** Break a line into at most 2 balanced lines. */
function wrap2(s: string, max: number): string[] {
  s = s.trim(); if (s.length <= max) return [s];
  const words = s.split(/\s+/); let best = [s], score = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" "), b = words.slice(i).join(" "); const sc = Math.max(a.length, b.length);
    if (sc < score) { score = sc; best = [a, b]; }
  }
  return best;
}

function styles() {
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: X,Heebo ExtraBold,80,&H00FFFFFF,&H00FFFFFF,${DARK},&H90000000,0,0,0,0,100,100,0,0,1,0,4,5,0,0,0,1
Style: L,Heebo,46,&H00FFFFFF,&H00FFFFFF,${DARK},&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
Style: Cap,Heebo ExtraBold,50,&H00FFFFFF,&H00FFFFFF,&H00000000,&HA0000000,0,0,0,0,100,100,0,0,3,10,0,2,70,70,0,1
Style: Fx,Heebo,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
}

const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric" }) : "");
const IMG = /\.(jpe?g|png|webp|gif|bmp)$/i;

/**
 * Layout (from the page's own reference video): brand block with red bracket at the top, big white headline,
 * second headline line on a slanted red banner, white sub-line(s), the footage in a glowing red frame,
 * a small date/place/source line, and "הפגנות הימין • עדכונים" between red rules at the bottom.
 */
export async function renderRp(src: string, req: RpRequest, out: string, dir: string, captions: Segment[] = [], isImage = IMG.test(src)) {
  const p = await probe(src);
  if (!p.width || !p.height) throw new Error("לא נמצא וידאו או תמונה בקובץ");
  const still = isImage || !p.duration || p.duration < 0.5;
  const start = still ? 0 : Math.max(0, req.trim_start ?? 0);
  const full = still ? Math.min(60, Math.max(5, req.still_seconds ?? 15)) : (p.duration ?? 600);
  const end = Math.min(full, !still && req.trim_end && req.trim_end > start ? req.trim_end : full, start + 180);
  const dur = Math.max(1, end - start);

  // ---- text block heights
  const ev: string[] = [];
  // brand block + bracket
  ev.push(text(4, "X", W / 2, 84, "הפגנות הימין", "\\fs140"));
  ev.push(text(4, "L", W / 2, 178, "ע ד כ ו נ י ם", "\\fs62"));
  ev.push(shape(3, 206, 112, rect(6, 72)), shape(3, 868, 112, rect(6, 72)));
  ev.push(shape(3, 206, 178, rect(170, 6)), shape(3, 704, 178, rect(170, 6)));
  let y = 236;
  // headline (white)
  const head = wrap2(req.headline, 22);
  const hs = Math.min(...head.map((l) => fit(l, 990, head.length > 1 ? 165 : 220, 90)));
  for (const l of head) { ev.push(text(4, "X", W / 2, y + hs * 0.55, l, `\\fs${hs}`)); y += hs * 0.9; }
  // red banner line
  if (req.headline_red?.trim()) {
    const r = req.headline_red.trim(), rs = fit(r, 860, 205, 80), bh = Math.round(rs * 1.18), by = Math.round(y + 4);
    const sk = Math.round(bh * 0.18);
    ev.push(shape(2, 56 + 8, by + 10, `m ${sk} 0 l 960 0 l ${960 - sk} ${bh} l 0 ${bh}`, "&H00000000", "\\alpha&H60&\\blur6"));
    ev.push(shape(3, 56, by, `m ${sk} 0 l 968 0 l ${968 - sk} ${bh} l 0 ${bh}`));
    ev.push(shape(3, 56, by, `m ${sk} 0 l 968 0 l ${968 - sk * 0.5} ${bh * 0.5} l ${sk * 0.5} ${bh * 0.5}`, "&H00FFFFFF", "\\alpha&HE0&"));
    ev.push(text(4, "X", W / 2, by + bh / 2 + 2, r, `\\fs${rs}`));
    y = by + bh;
  }
  // sub-lines
  if (req.subtitle?.trim()) {
    y += 26;
    const sub = wrap2(req.subtitle, 24); const ss = Math.min(...sub.map((l) => fit(l, 1010, 92, 56)));
    for (const l of sub) { ev.push(text(4, "X", W / 2, y + ss * 0.55, l, `\\fs${ss}\\shad2`)); y += ss * 1.06; }
  }
  // ---- footage frame: full width, height from the footage's shape within what is left
  const top = Math.round(y + 44), floor = 1650;
  const ar = p.width / p.height;
  let fh = Math.round(Math.min(floor - top, Math.max(560, 1016 / ar)));
  let fw = ar >= 1 ? 1016 : Math.round(Math.min(1016, Math.max(fh * ar, 680)));
  fw -= fw % 2; fh -= fh % 2;
  const vx = Math.round((W - fw) / 2), vy = top + Math.max(0, Math.round((floor - top - fh) / 2.4));
  const bottom = vy + fh;
  // date / place / source under the frame
  const d = fmtDate(req.event_date);
  const meta = req.ai_illustration
    ? ["איור AI – לא תיעוד", d, `מקור הידיעה: ${req.credit}`].filter(Boolean).join(" · ")
    : [d && (req.historical ? `תיעוד מ-${d}` : d), req.location, `מקור: ${req.credit}`].filter(Boolean).join(" · ");
  ev.push(text(4, "L", W / 2, bottom + 44, meta.slice(0, 80), `\\fs${fit(meta, 980, 46, 30)}\\c&H00C8C8C8&`));
  // bottom brand line
  // bottom: "הפגנות הימין" on the right of a red dot, "עדכונים" on its left, centred as a group
  const bw1 = 12 * 82 * 0.34, bw2 = 7 * 82 * 0.34, gap = 56, gx = W / 2 + (bw1 - bw2) / 2;
  ev.push(text(4, "X", gx + gap / 2 + bw1 / 2, 1786, "הפגנות הימין", "\\fs82\\shad0"));
  ev.push(text(4, "X", gx - gap / 2 - bw2 / 2, 1786, "עדכונים", "\\fs82\\shad0"));
  ev.push(shape(4, gx - 11, 1780, "m 11 0 b 17 0 22 5 22 11 b 22 17 17 22 11 22 b 5 22 0 17 0 11 b 0 5 5 0 11 0"));
  ev.push(shape(3, 30, 1788, rect(170, 6)), shape(3, W - 200, 1788, rect(170, 6)));

  const staticAss = join(dir, "rp-static.ass");
  await writeFile(staticAss, styles() + ev.join("\n") + "\n");
  // static layer drawn once: background art + glowing frame + all texts
  const bg = join(dir, "rp-layer.png");
  const fx = vx - 7, fy = vy - 7, fW = fw + 14, fH = fh + 14;
  await run("ffmpeg", ["-y", "-i", join(ASSETS, "rp-bg.png"), "-f", "lavfi", "-i", `color=c=black:s=${W / 4}x${H / 4}:d=0.1`,
    "-filter_complex",
    `[0:v]format=gbrp[k];[1:v]format=gbrp,drawbox=x=${fx / 4}:y=${fy / 4}:w=${fW / 4}:h=${fH / 4}:color=${RED_FF}:t=4,boxblur=6:2,scale=${W}:${H}[g];` +
    `[k][g]blend=all_mode=addition,format=rgb24,drawbox=x=${fx}:y=${fy}:w=${fW}:h=${fH}:color=${RED_FF}:t=7,subtitles=${staticAss}:fontsdir=${ASSETS}`,
    "-frames:v", "1", bg], 120_000);

  const hasAudio = !still && !!p.audioCodec;
  const args = ["-y", "-loop", "1", "-framerate", "30", "-i", bg];
  if (still) args.push("-loop", "1", "-framerate", "30", "-t", dur.toFixed(2), "-i", src);
  else args.push("-ss", start.toFixed(2), "-t", dur.toFixed(2), "-i", src);
  if (!hasAudio) args.push("-f", "lavfi", "-t", dur.toFixed(2), "-i", "anullsrc=r=48000:cl=stereo");
  // footage fills the frame (cover); a still gets a slow push-in so the video is not frozen
  const cover = `scale=${fw}:${fh}:force_original_aspect_ratio=increase,crop=${fw}:${fh}`;
  const media = still
    ? `[1:v]scale=${Math.round(fw * 1.08 / 2) * 2}:${Math.round(fh * 1.08 / 2) * 2}:force_original_aspect_ratio=increase,crop=${fw}:${fh}:(iw-${fw})/2*(1-t/${dur.toFixed(2)}):(ih-${fh})/2,setsar=1,fps=30[v]`
    : `[1:v]${cover},setsar=1,fps=30[v]`;
  let vf = `${media};[0:v][v]overlay=${vx}:${vy}:shortest=1`;
  if (captions.length && !still) {
    const capAss = join(dir, "rp-cap.ass");
    const lines = captions.map((s) => ({ a: s.start - start, b: s.end - start, text: s.text })).filter((s) => s.b > 0 && s.a < dur)
      .map((s) => `Dialogue: 5,${t(Math.max(0, s.a))},${t(Math.min(dur, s.b))},Cap,,0,0,0,,{\\an2\\pos(${W / 2},${bottom - 30})}${esc(s.text)}`);
    await writeFile(capAss, styles() + lines.join("\n") + "\n");
    vf += `,subtitles=${capAss}:fontsdir=${ASSETS}`;
  }
  args.push("-filter_complex", `${vf}[vo]`, "-map", "[vo]", "-map", hasAudio ? "1:a:0" : "2:a", ...ENC, "-t", dur.toFixed(2), out);
  await run("ffmpeg", args, 20 * 60_000);
  return dur;
}

/** Caption text for TikTok: headline, date/place, source (always), the uploader's own text, the brand tag. */
export function rpCaption(r: RpRequest) {
  const d = fmtDate(r.event_date);
  return [
    [r.headline, r.headline_red].filter(Boolean).join(" "),
    r.subtitle?.trim() || null,
    [d && (r.historical ? `תיעוד מ-${d}` : d), r.location].filter(Boolean).join(" · "),
    r.caption?.trim() || null,
    r.ai_illustration ? "(התמונה: איור שנוצר ב-AI, לא תיעוד)" : null,
    `מקור: ${r.credit}${r.source_url ? ` – ${r.source_url}` : ""}`,
    "#הפגנות_הימין #עדכונים",
  ].filter(Boolean).join("\n");
}

/** Worker job: footage uploaded for "הפגנות הימין" → branded MP4 → item waiting for Michael's approval (never auto-published). */
export async function processRp(mediaId: string) {
  const { data: m } = await sb.from("media_items").select("*").eq("id", mediaId).single();
  const req = m?.brand_request as RpRequest | null;
  if (!m || !req || !m.storage_path) throw new Error("חסרים פרטי הסרטון");
  if (!m.editable) { await log("rp_blocked", "media_items", mediaId, { title: `לא נערך: אין אישור זכויות לסרטון "${m.title}"` }); return; }
  const dir = await mkdtemp(join(tmpdir(), "rp-"));
  try {
    const ext = (m.storage_path.match(/\.[a-z0-9]{2,5}$/i)?.[0] ?? "").toLowerCase();
    const src = join(dir, `src${ext}`), out = join(dir, "rp.mp4");
    await downloadMedia(m.storage_path, src);
    const { data: tr } = await sb.from("transcripts").select("segments").eq("media_id", mediaId).maybeSingle();
    await renderRp(src, req, out, dir, (tr?.segments ?? []) as Segment[], /^image\//.test(m.mime ?? "") || IMG.test(m.storage_path));
    const p = await probe(out);
    const path = `generated/rp/${mediaId}.mp4`;
    await uploadFile(path, out, "video/mp4");
    const { data: mi, error } = await sb.from("media_items").insert({
      title: `הפגנות הימין: ${req.headline}`.slice(0, 300), kind: "video", status: "ready", storage_path: path, generated: true, editable: true, rights: m.rights,
      duration_sec: p.duration, width: p.width, height: p.height, size_bytes: (await stat(out)).size, mime: "video/mp4", analysis_status: "skipped",
      metadata: { generated_for: "right_protests", from_media: mediaId },
    }).select("id").single();
    if (error || !mi) throw new Error(error?.message ?? "שמירת הסרטון נכשלה");
    const id = await createContent({
      brand: "right_protests", section: "field_footage", category: "news", sensitivity: "political", status: "pending_review", requires_review: true,
      title: req.headline.slice(0, 300), body: rpCaption(req), format: "video", dedupe_key: `rp:${mediaId}`,
      outputs: [{ format: "vertical", media_id: mi.id }], output_media_id: mi.id, render_status: "done",
    }, [{ media_id: mediaId, url: req.source_url ?? null, note: `${req.credit} · זכויות: ${req.rights_basis}` }], `${req.headline} ${req.location ?? ""} ${req.event_date ?? ""}`);
    if (id && req.story_id) await sb.from("rp_stories").update({ status: "used", used_media_id: mediaId }).eq("id", req.story_id);
    if (!id) await notify("הפגנות הימין: לא נוצר", `"${req.headline}" דומה מאוד לסרטון שכבר הוכן השבוע`, "/approvals");
    await log("rp_rendered", "media_items", mediaId, { title: req.headline });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
