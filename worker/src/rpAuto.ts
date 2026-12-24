import { mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, probe } from "./ffmpeg.js";
import { sb, log } from "./sb.js";
import { uploadFile } from "./ingest.js";
import { createContent } from "./content.js";
import { ASSETS } from "./render.js";
import { renderRp, rpCaption, type RpRequest } from "./rp.js";
import { notify } from "./notify.js";

/**
 * Stories written by the scheduled research (Michael's Claude subscription) arrive in rp_stories with verified facts and
 * up to 3 key numbers. Without rights-cleared footage, the frame shows an original data graphic of those numbers – no
 * footage of others, no AI imagery. Result: an MP4 in the fixed template, waiting for Michael's approval. Free (FFmpeg only).
 */
const RLM = "\u200F";
const esc = (s: string) => `${RLM}${String(s).replace(/[{}\\]/g, "")}${RLM}`;

export async function statsClip(stats: { n: string; label: string }[], note: string, out: string, dir: string, dur = 15) {
  const W = 1016, H = 720, s = stats.slice(0, 3);
  const cols = s.length || 1, cw = W / cols;
  const ev: string[] = [];
  s.forEach((x, i) => {
    const cx = Math.round(W - cw * (i + 0.5)); // right to left
    const t0 = (0.3 + i * 0.9).toFixed(2);
    const fs = String(x.n).length > 4 ? 200 : cols === 3 ? 260 : 330;
    ev.push(`Dialogue: 1,0:00:${t0.padStart(5, "0")},0:00:${dur}.00,N,,0,0,0,,{\\pos(${cx},250)\\fs${fs}\\fad(300,0)\\fscx60\\fscy60\\t(0,400,\\fscx100\\fscy100)}${esc(x.n)}`);
    ev.push(`Dialogue: 1,0:00:${(Number(t0) + 0.3).toFixed(2).padStart(5, "0")},0:00:${dur}.00,T,,0,0,0,,{\\pos(${cx},440)\\fs${cols === 3 ? 56 : 72}\\fad(300,0)}${esc(x.label)}`);
    if (i > 0) ev.push(`Dialogue: 0,0:00:00.00,0:00:${dur}.00,S,,0,0,0,,{\\an7\\pos(${Math.round(W - cw * i) - 2},90)\\p1\\bord0\\shad0\\c&H002A1EE8&}m 0 0 l 4 0 l 4 380 l 0 380{\\p0}`);
  });
  if (note) ev.push(`Dialogue: 1,0:00:03.00,0:00:${dur}.00,S,,0,0,0,,{\\pos(${W / 2},600)\\fad(400,0)}${esc(note.slice(0, 60))}`);
  const ass = join(dir, "stats.ass");
  await writeFile(ass, `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: N,Heebo ExtraBold,330,&H002A1EE8,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
Style: T,Heebo ExtraBold,72,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
Style: S,Heebo,46,&H00C8C8C8,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${ev.join("\n")}
`);
  await run("ffmpeg", ["-y", "-f", "lavfi", "-i", `color=c=0x0a0a0a:s=${W}x${H}:d=${dur}:r=30`, "-vf", `subtitles=${ass}:fontsdir=${ASSETS}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-an", out], 120_000);
}

export async function rpAutoRound() {
  const since = new Date(Date.now() - 3 * 86400_000).toISOString();
  const { data: stories } = await sb.from("rp_stories").select("*").eq("status", "review").is("used_media_id", null).gte("created_at", since).limit(3);
  for (const st of stories ?? []) {
    const stats = (st.checks?.stats ?? []) as { n: string; label: string }[];
    if (!st.headline || !stats.length) continue; // nothing to draw – stays as a story for Michael to attach footage
    const credit = (st.sources ?? []).map((x: any) => x.outlet_name || x.outlet).filter(Boolean).slice(0, 3).join(", ") || "ראה מקורות";
    const req: RpRequest = {
      brand: "right_protests", headline: st.headline, headline_red: st.headline_red, subtitle: st.subtitle, event_date: st.event_date, location: st.location,
      credit, source_url: st.sources?.[0]?.url ?? null, caption: st.caption, rights_basis: "גרפיקה מקורית של נתונים מדווחים", story_id: st.id,
    };
    const dir = await mkdtemp(join(tmpdir(), "rpa-"));
    try {
      const clip = join(dir, "stats.mp4"), out = join(dir, "rp.mp4");
      await statsClip(stats, st.checks?.stats_note ?? "", clip, dir);
      await renderRp(clip, req, out, dir, [], false);
      const p = await probe(out);
      const { data: mi, error } = await sb.from("media_items").insert({
        title: `הפגנות הימין: ${req.headline}`.slice(0, 300), kind: "video", status: "ready", storage_path: null, generated: true, editable: true, rights: "authorized",
        duration_sec: p.duration, width: p.width, height: p.height, size_bytes: (await stat(out)).size, mime: "video/mp4", analysis_status: "skipped",
        metadata: { generated_for: "right_protests", story_id: st.id },
      }).select("id").single();
      if (error || !mi) throw new Error(error?.message);
      const path = `generated/rp/story-${st.id}.mp4`;
      await uploadFile(path, out, "video/mp4");
      await sb.from("media_items").update({ storage_path: path }).eq("id", mi.id);
      const sources = (st.sources ?? []).map((x: any) => `${x.outlet_name || x.outlet}: ${x.url}`).join("\n");
      const id = await createContent({
        brand: "right_protests", section: "field_footage", category: "news", sensitivity: "political", status: "pending_review", requires_review: true,
        title: req.headline.slice(0, 300), body: `${rpCaption(req)}${sources ? `\n\nמקורות:\n${sources}` : ""}`, format: "video", dedupe_key: `rp-story:${st.id}`,
        outputs: [{ format: "vertical", media_id: mi.id }], output_media_id: mi.id, render_status: "done",
      }, (st.sources ?? []).map((x: any) => ({ media_id: null, url: x.url, note: x.outlet_name || x.outlet })), `${st.title} ${st.event_date ?? ""}`);
      await sb.from("rp_stories").update({ status: id ? "used" : "rejected", used_media_id: mi.id }).eq("id", st.id);
      await log("rp_auto", "rp_stories", st.id, { title: id ? `פוסט מוכן לאישור: ${req.headline}` : `דומה מדי לפוסט קודם: ${req.headline}` });
      if (!id) await notify("הפגנות הימין", `"${req.headline}" דומה לפוסט שכבר הוכן – לא נוצר`, "/protests");
    } catch (e) {
      await log("rp_auto_failed", "rp_stories", st.id, { title: `הכנת פוסט נכשלה: ${(e as Error).message.slice(0, 200)}` });
      await sb.from("rp_stories").update({ status: "failed", checks: { ...(st.checks ?? {}), render_error: (e as Error).message.slice(0, 300) } }).eq("id", st.id);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}
