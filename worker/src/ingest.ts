import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Job } from "bullmq";
import { sb, log } from "./sb.js";
import { probe, thumbnail } from "./ffmpeg.js";

const MAX_BYTES = Number(process.env.MAX_UPLOAD_BYTES ?? 50 * 1024 * 1024);

async function sha256(file: string) {
  const h = createHash("sha256");
  await pipeline(createReadStream(file), h);
  return h.digest("hex");
}

export async function download(url: string, dest: string, limit = MAX_BYTES) {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok || !r.body) throw new Error(`הורדה נכשלה: HTTP ${r.status}`);
  const len = Number(r.headers.get("content-length") ?? 0);
  if (len > limit) throw new Error(`הקובץ גדול מדי (${Math.round(len / 1048576)}MB)`);
  const ct = r.headers.get("content-type") ?? "";
  if (ct && !/^(video|audio)\/|application\/octet-stream|binary/.test(ct)) throw new Error(`הקישור אינו קובץ וידאו ישיר (${ct})`);
  await pipeline(Readable.fromWeb(r.body as any), createWriteStream(dest));
  return ct;
}

export async function downloadMedia(storagePath: string, dest: string) {
  const { data, error } = await sb.storage.from("media").createSignedUrl(storagePath, 900);
  if (error || !data) throw new Error("לא ניתן לגשת לקובץ באחסון: " + error?.message);
  await download(data.signedUrl, dest, 10 * 1024 ** 3);
}

export async function uploadFile(path: string, file: string, contentType: string) {
  const up = await sb.storage.from("media").upload(path, await readFile(file), { contentType, upsert: true });
  if (up.error) throw new Error("שמירה באחסון נכשלה: " + up.error.message);
}

const setJob = (id: string, patch: Record<string, unknown>) => sb.from("video_jobs").update(patch).eq("id", id);

export async function processIngest(job: Job, onReady: (mediaId: string) => Promise<void>) {
  const { jobId, mediaId } = job.data as { jobId?: string; mediaId: string };
  const dir = await mkdtemp(join(tmpdir(), "ib-"));
  try {
    if (jobId) await setJob(jobId, { status: "running", started_at: new Date().toISOString(), progress: 5, attempts: job.attemptsMade + 1, error: null });
    const { data: m, error } = await sb.from("media_items").select("*").eq("id", mediaId).single();
    if (error || !m) throw new Error("פריט המדיה לא נמצא");
    await sb.from("media_items").update({ status: "processing", error: null }).eq("id", mediaId);

    const src = join(dir, "src");
    let storagePath: string = m.storage_path;
    let mime: string | null = m.mime;
    if (storagePath) await downloadMedia(storagePath, src);
    else if (m.original_url) mime = await download(m.original_url, src);
    else throw new Error("אין קובץ ואין קישור");
    if (jobId) await setJob(jobId, { progress: 30 });

    const size = (await stat(src)).size;
    const hash = await sha256(src);
    const { data: dup } = await sb.from("media_items").select("id,title").eq("sha256", hash).neq("id", mediaId).maybeSingle();
    if (dup) {
      await sb.from("media_items").update({ status: "failed", error: `כפילות – הקובץ כבר קיים בארכיון: "${dup.title}"`, size_bytes: size, analysis_status: "skipped" }).eq("id", mediaId);
      if (jobId) await setJob(jobId, { status: "done", progress: 100, finished_at: new Date().toISOString(), result: { duplicate_of: dup.id } });
      await log("media_duplicate", "media_items", mediaId, { title: m.title, duplicate_of: dup.title });
      return;
    }
    const p = await probe(src);
    if (!p.width || !p.height) throw new Error("לא נמצא ערוץ וידאו תקין בקובץ");
    if (jobId) await setJob(jobId, { progress: 65 });

    if (!storagePath) {
      storagePath = `uploads/${mediaId}/original.mp4`;
      await uploadFile(storagePath, src, mime || "video/mp4");
    }
    const thumbFile = join(dir, "thumb.jpg");
    await thumbnail(src, thumbFile, Math.min(3, (p.duration ?? 2) / 2));
    const thumbPath = `thumbs/${mediaId}.jpg`;
    await uploadFile(thumbPath, thumbFile, "image/jpeg");

    const { error: uErr } = await sb.from("media_items").update({
      status: "ready", storage_path: storagePath, thumbnail_path: thumbPath, sha256: hash, size_bytes: size,
      duration_sec: p.duration, width: p.width, height: p.height, mime: mime || m.mime,
      metadata: { ...(m.metadata ?? {}), probe: p }, updated_at: new Date().toISOString(),
    }).eq("id", mediaId);
    if (uErr) throw new Error(uErr.message);
    if (jobId) await setJob(jobId, { status: "done", progress: 100, finished_at: new Date().toISOString(), result: { duration: p.duration, width: p.width, height: p.height } });
    await log("media_processed", "media_items", mediaId, { title: m.title, duration: p.duration, resolution: `${p.width}x${p.height}` });
    if (m.analysis_status === "queued") await onReady(mediaId);
  } catch (e) {
    const msg = (e as Error).message;
    const final = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    if (jobId) await setJob(jobId, { status: final ? "failed" : "queued", error: msg, finished_at: final ? new Date().toISOString() : null });
    if (final) {
      await sb.from("media_items").update({ status: "failed", error: msg }).eq("id", mediaId);
      await log("media_failed", "media_items", mediaId, { error: msg });
    }
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
