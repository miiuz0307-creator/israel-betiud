import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { Worker, Job } from "bullmq";
import { Redis as IORedis } from "ioredis";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createServer } from "node:http";
import { ffmpegVersion, probe, thumbnail } from "./ffmpeg.js";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) { console.error(`missing env ${k}`); process.exit(1); }
  return v;
};
const SUPABASE_URL = env("SUPABASE_URL");
const SUPABASE_ANON_KEY = env("SUPABASE_ANON_KEY");
const WORKER_EMAIL = env("WORKER_EMAIL");
const WORKER_PASSWORD = env("WORKER_PASSWORD");
const REDIS_URL = env("REDIS_URL");
const MAX_BYTES = Number(process.env.MAX_UPLOAD_BYTES ?? 50 * 1024 * 1024);

const sb: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: true },
});
let workerId = "";

async function login() {
  const { data, error } = await sb.auth.signInWithPassword({ email: WORKER_EMAIL, password: WORKER_PASSWORD });
  if (!error && data.user) { workerId = data.user.id; return; }
  // first boot: create the service account. An admin must then grant it the "worker" role.
  const up = await sb.auth.signUp({ email: WORKER_EMAIL, password: WORKER_PASSWORD, options: { data: { full_name: "שרת עיבוד" } } });
  throw new Error(`worker login failed (${error?.message}). signup: ${up.error?.message ?? "created – needs confirmation + worker role"}`);
}

async function log(action: string, entityId: string | null, details: Record<string, unknown>) {
  await sb.from("activity_log").insert({ actor_id: workerId, action, entity: "media_items", entity_id: entityId, details });
}

async function setJob(id: string, patch: Record<string, unknown>) {
  await sb.from("video_jobs").update(patch).eq("id", id);
}

async function sha256(file: string) {
  const h = createHash("sha256");
  await pipeline(createReadStream(file), h);
  return h.digest("hex");
}

async function download(url: string, dest: string) {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok || !r.body) throw new Error(`הורדה נכשלה: HTTP ${r.status}`);
  const len = Number(r.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) throw new Error(`הקובץ גדול מדי (${Math.round(len / 1048576)}MB)`);
  const ct = r.headers.get("content-type") ?? "";
  if (ct && !/^(video|audio)\/|application\/octet-stream|binary/.test(ct)) throw new Error(`הקישור אינו קובץ וידאו ישיר (${ct})`);
  await pipeline(Readable.fromWeb(r.body as any), createWriteStream(dest));
  return ct;
}

async function processIngest(job: Job) {
  const { jobId, mediaId } = job.data as { jobId: string; mediaId: string };
  const dir = await mkdtemp(join(tmpdir(), "ib-"));
  try {
    await setJob(jobId, { status: "running", started_at: new Date().toISOString(), progress: 5, attempts: job.attemptsMade + 1, error: null });
    const { data: m, error } = await sb.from("media_items").select("*").eq("id", mediaId).single();
    if (error || !m) throw new Error("פריט המדיה לא נמצא");
    await sb.from("media_items").update({ status: "processing", error: null }).eq("id", mediaId);

    const src = join(dir, "src");
    let storagePath: string = m.storage_path;
    let mime: string | null = m.mime;
    if (storagePath) {
      const { data: signed, error: sErr } = await sb.storage.from("media").createSignedUrl(storagePath, 600);
      if (sErr || !signed) throw new Error("לא ניתן לגשת לקובץ באחסון: " + sErr?.message);
      await download(signed.signedUrl, src);
    } else if (m.original_url) {
      mime = await download(m.original_url, src);
    } else {
      throw new Error("אין קובץ ואין קישור");
    }
    await setJob(jobId, { progress: 30 });

    const size = (await stat(src)).size;
    const hash = await sha256(src);
    const { data: dup } = await sb.from("media_items").select("id,title").eq("sha256", hash).neq("id", mediaId).maybeSingle();
    if (dup) {
      await sb.from("media_items").update({ status: "failed", error: `כפילות – הקובץ כבר קיים בארכיון: "${dup.title}"`, size_bytes: size }).eq("id", mediaId);
      await setJob(jobId, { status: "done", progress: 100, finished_at: new Date().toISOString(), result: { duplicate_of: dup.id } });
      await log("media_duplicate", mediaId, { title: m.title, duplicate_of: dup.title });
      return;
    }
    await setJob(jobId, { progress: 45 });

    const p = await probe(src);
    if (!p.width || !p.height) throw new Error("לא נמצא ערוץ וידאו תקין בקובץ");
    await setJob(jobId, { progress: 65 });

    if (!storagePath) {
      storagePath = `uploads/${mediaId}/original.mp4`;
      const up = await sb.storage.from("media").upload(storagePath, await readFile(src), { contentType: mime || "video/mp4", upsert: true });
      if (up.error) throw new Error("שמירה באחסון נכשלה: " + up.error.message);
    }
    await setJob(jobId, { progress: 80 });

    const thumbFile = join(dir, "thumb.jpg");
    await thumbnail(src, thumbFile, Math.min(3, (p.duration ?? 2) / 2));
    const thumbPath = `thumbs/${mediaId}.jpg`;
    const tu = await sb.storage.from("media").upload(thumbPath, await readFile(thumbFile), { contentType: "image/jpeg", upsert: true });
    if (tu.error) throw new Error("שמירת תמונה ממוזערת נכשלה: " + tu.error.message);

    const { error: uErr } = await sb.from("media_items").update({
      status: "ready", storage_path: storagePath, thumbnail_path: thumbPath, sha256: hash, size_bytes: size,
      duration_sec: p.duration, width: p.width, height: p.height, mime: mime || m.mime,
      metadata: { ...(m.metadata ?? {}), probe: p }, updated_at: new Date().toISOString(),
    }).eq("id", mediaId);
    if (uErr) throw new Error(uErr.message);

    await setJob(jobId, { status: "done", progress: 100, finished_at: new Date().toISOString(), result: { duration: p.duration, width: p.width, height: p.height } });
    await log("media_processed", mediaId, { title: m.title, duration: p.duration, resolution: `${p.width}x${p.height}` });
  } catch (e) {
    const msg = (e as Error).message;
    const final = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    await setJob(jobId, { status: final ? "failed" : "queued", error: msg, finished_at: final ? new Date().toISOString() : null });
    if (final) {
      await sb.from("media_items").update({ status: "failed", error: msg }).eq("id", mediaId);
      await log("media_failed", mediaId, { error: msg });
    }
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  await login();
  const { data: prof } = await sb.from("profiles").select("role").eq("id", workerId).single();
  if (prof?.role !== "worker") throw new Error(`service account role is "${prof?.role}" – must be "worker"`);

  const ver = await ffmpegVersion();
  await sb.from("integrations").update({ status: "tested_ok", last_tested_at: new Date().toISOString(), last_error: null }).eq("key", "ffmpeg");
  console.log("ffmpeg ok:", ver);

  const connection = new IORedis(REDIS_URL, { maxRetriesPerRequest: null, family: 0 });
  await connection.ping();
  await sb.from("integrations").update({ status: "tested_ok", last_tested_at: new Date().toISOString(), last_error: null }).eq("key", "redis");

  const w = new Worker("media", async (job) => {
    if (job.name === "ingest") return processIngest(job);
    throw new Error(`unknown job ${job.name}`);
  }, { connection, concurrency: Number(process.env.CONCURRENCY ?? 2) });
  w.on("failed", (j, e) => console.error("job failed", j?.id, e.message));
  w.on("completed", (j) => console.log("job done", j.id));

  await sb.from("activity_log").insert({ actor_id: workerId, action: "worker_started", entity: "worker", details: { title: ver } });
  console.log("worker ready");

  const port = Number(process.env.PORT ?? 8080);
  createServer((_, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, running: w.isRunning() })); }).listen(port);

  const stop = async () => { await w.close(); process.exit(0); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}

main().catch(async (e) => {
  console.error("fatal:", e.message);
  try { await sb.from("integrations").update({ status: "failed", last_error: e.message, last_tested_at: new Date().toISOString() }).eq("key", "ffmpeg"); } catch {}
  process.exit(1);
});
