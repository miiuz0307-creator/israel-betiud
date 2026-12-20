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
  brand: "right_protests"; headline: string; event_date?: string | null; location?: string | null;
  credit: string; source_url?: string | null; caption?: string | null; trim_start?: number | null; trim_end?: number | null;
  rights_basis: string; historical?: boolean;
};

const W = 1080, H = 1920, RED = "&H003C28FF", RED_FF = "0xFF283C";
const RLM = "\u200F";
const t = (s: number) => { s = Math.max(0, s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h}:${String(m).padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`; };
const esc = (s: string) => s.replace(/[{}]/g, (c) => (c === "{" ? "(" : ")")).replace(/\\/g, "/").split(/\r?\n/).map((l) => `${RLM}${l}${RLM}`).join("\\N");
const line = (y: number, w: number, h: number) => `{\\an7\\pos(${(W - w) / 2},${y})\\p1\\bord0\\shad0\\c${RED}}m 0 0 l ${w} 0 l ${w} ${h} l 0 ${h}{\\p0}`;
const glowLine = (y: number, w: number, h: number) => [
  `Dialogue: 0,0:00:00.00,9:00:00.00,Fx,,0,0,0,,{\\blur14\\alpha&H30&}${line(y - 4, w, h + 8)}`,
  `Dialogue: 1,0:00:00.00,9:00:00.00,Fx,,0,0,0,,${line(y, w, h)}`,
];
const glowText = (style: string, x: number, y: number, text: string, layer = 2) => [
  `Dialogue: ${layer},0:00:00.00,9:00:00.00,${style},,0,0,0,,{\\an8\\pos(${x},${y})\\3c${RED}\\bord10\\blur16\\1a&HFF&}${esc(text)}`,
  `Dialogue: ${layer + 1},0:00:00.00,9:00:00.00,${style},,0,0,0,,{\\an8\\pos(${x},${y})\\bord0}${esc(text)}`,
];

/** Break a headline into at most 2 balanced lines. */
function wrap(s: string, max = 22): string {
  const words = s.trim().split(/\s+/);
  if (s.length <= max) return s.trim();
  let best = s, score = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" "), b = words.slice(i).join(" ");
    const sc = Math.max(a.length, b.length);
    if (sc < score) { score = sc; best = `${a}\n${b}`; }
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
Style: Brand,Heebo ExtraBold,118,&H00FFFFFF,&H00FFFFFF,${RED},&H00000000,0,0,0,0,100,100,0,0,1,0,0,8,0,0,0,1
Style: Sub,Heebo ExtraBold,62,&H00FFFFFF,&H00FFFFFF,${RED},&H00000000,0,0,0,0,100,100,0,0,1,0,0,8,0,0,0,1
Style: Head,Heebo ExtraBold,64,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,8,60,60,0,1
Style: Meta,Heebo ExtraBold,44,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,8,60,60,0,1
Style: Credit,Heebo,34,&H00C8C8C8,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,8,60,60,0,1
Style: Cap,Heebo ExtraBold,50,&H00FFFFFF,&H00FFFFFF,&H00000000,&HA0000000,0,0,0,0,100,100,0,0,3,10,0,2,70,70,0,1
Style: Fx,Heebo,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
}

const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric" }) : "");

/** Box the footage may occupy (between the headline and the date line). */
const BOX = { x: 60, y: 580, w: 960, h: 1060 };

export async function renderRp(src: string, req: RpRequest, out: string, dir: string, captions: Segment[] = []) {
  const p = await probe(src);
  if (!p.width || !p.height) throw new Error("לא נמצא וידאו בקובץ");
  const start = Math.max(0, req.trim_start ?? 0);
  const end = Math.min(p.duration ?? 600, req.trim_end && req.trim_end > start ? req.trim_end : (p.duration ?? 600), start + 180);
  const dur = Math.max(1, end - start);
  // footage fitted inside the box, frame drawn tight around it
  const sc = Math.min(BOX.w / p.width, BOX.h / p.height);
  const vw = Math.round((p.width * sc) / 2) * 2, vh = Math.round((p.height * sc) / 2) * 2;
  // footage + date/source lines are centred together in the space between the headline and the bottom line
  const vx = Math.round((W - vw) / 2), vy = Math.round(Math.max(BOX.y, 340 + 210 + (1820 - 340 - (210 + vh + 170)) / 2));
  const headY = vy - 210;
  const bottom = vy + vh;

  const dateTxt = fmtDate(req.event_date);
  const meta = [req.historical && dateTxt ? `תיעוד מ-${dateTxt}` : dateTxt, req.location].filter(Boolean).join(" · ");
  const ev = [
    ...glowText("Brand", W / 2, 70, "הפגנות הימין"),
    ...glowText("Sub", W / 2, 205, "עדכונים"),
    ...glowLine(300, 820, 6),
    `Dialogue: 4,0:00:00.00,9:00:00.00,Head,,0,0,0,,{\\an8\\pos(${W / 2},${headY})}${esc(wrap(req.headline))}`,
    ...(meta ? [`Dialogue: 4,0:00:00.00,9:00:00.00,Meta,,0,0,0,,{\\an8\\pos(${W / 2},${bottom + 40})}${esc(meta)}`] : []),
    `Dialogue: 4,0:00:00.00,9:00:00.00,Credit,,0,0,0,,{\\an8\\pos(${W / 2},${bottom + (meta ? 105 : 40)})}${esc(`מקור: ${req.credit}`.slice(0, 70))}`,
    ...glowLine(1840, 820, 6),
  ];
  const staticAss = join(dir, "rp-static.ass");
  await writeFile(staticAss, styles() + ev.join("\n") + "\n");
  // static layer drawn once: glowing frame (blurred red box added onto black) + all titles and lines
  const bg = join(dir, "rp-bg.png");
  const fx = vx - 8, fy = vy - 8, fw = vw + 16, fh = vh + 16;
  await run("ffmpeg", ["-y", "-f", "lavfi", "-i", `color=c=black:s=${W}x${H}:d=0.1`, "-f", "lavfi", "-i", `color=c=black:s=${W / 4}x${H / 4}:d=0.1`,
    "-filter_complex",
    `[0:v]format=gbrp[k];[1:v]format=gbrp,drawbox=x=${fx / 4}:y=${fy / 4}:w=${fw / 4}:h=${fh / 4}:color=${RED_FF}:t=5,boxblur=7:2,scale=${W}:${H}[g];` +
    `[k][g]blend=all_mode=addition,format=rgb24,drawbox=x=${fx}:y=${fy}:w=${fw}:h=${fh}:color=${RED_FF}:t=6,subtitles=${staticAss}:fontsdir=${ASSETS}`,
    "-frames:v", "1", bg], 120_000);

  const hasAudio = !!p.audioCodec;
  const args = ["-y", "-loop", "1", "-framerate", "30", "-i", bg, "-ss", start.toFixed(2), "-t", dur.toFixed(2), "-i", src];
  if (!hasAudio) args.push("-f", "lavfi", "-t", dur.toFixed(2), "-i", "anullsrc=r=48000:cl=stereo");
  let vf = `[1:v]scale=${vw}:${vh},setsar=1,fps=30[v];[0:v][v]overlay=${vx}:${vy}:shortest=1`;
  if (captions.length) {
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
    r.headline,
    [d && (r.historical ? `תיעוד מ-${d}` : d), r.location].filter(Boolean).join(" · "),
    r.caption?.trim() || null,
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
    const src = join(dir, "src"), out = join(dir, "rp.mp4");
    await downloadMedia(m.storage_path, src);
    const { data: tr } = await sb.from("transcripts").select("segments").eq("media_id", mediaId).maybeSingle();
    await renderRp(src, req, out, dir, (tr?.segments ?? []) as Segment[]);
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
    if (!id) await notify("הפגנות הימין: לא נוצר", `"${req.headline}" דומה מאוד לסרטון שכבר הוכן השבוע`, "/approvals");
    await log("rp_rendered", "media_items", mediaId, { title: req.headline });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
