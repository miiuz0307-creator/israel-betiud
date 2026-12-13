import { Worker, Queue, Job, DelayedError } from "bullmq";
import { Redis as IORedis } from "ioredis";
import { createServer } from "node:http";
import { ffmpegVersion } from "./ffmpeg.js";
import { sb, login, workerId, setting, saveSetting, log, setIntegration } from "./sb.js";
import { processIngest } from "./ingest.js";
import { analyzeMedia } from "./analyze.js";
import { renderContent } from "./render.js";
import { scanYouTube, scanRss, knessetSync } from "./collect.js";
import { budgetCheck, BudgetError, MissingKeyError, caps } from "./ai.js";
import { restNow } from "./shabbat.js";
import { notify, initPush } from "./notify.js";
import { protocolsRound, odata, protocolText, parseProtocol } from "./knesset.js";
import { dataCardsRound } from "./cards.js";
import { fillSlots } from "./publish.js";
import { discoveryRound } from "./discovery.js";
import { trialCheck } from "./trial.js";

const REDIS_URL = process.env.REDIS_URL!;
const connection = new IORedis(REDIS_URL, { maxRetriesPerRequest: null, family: 0 });
const mediaQ = new Queue("media", { connection });
const renderQ = new Queue("render", { connection });
const engineQ = new Queue("engine", { connection });

const opts = { attempts: 3, backoff: { type: "exponential" as const, delay: 30_000 }, removeOnComplete: 1000, removeOnFail: 2000 };
export const enqueueAnalyze = async (mediaId: string, priority = 5) => { await mediaQ.add("analyze", { mediaId }, { ...opts, jobId: `analyze-${mediaId}`, priority }); };
const enqueueIngest = async (mediaId: string) => { await mediaQ.add("ingest", { mediaId }, { ...opts, jobId: `ingest-${mediaId}`, priority: 2 }); };
const enqueueRender = async (contentId: string) => { await renderQ.add("render", { contentId }, { ...opts, attempts: 2, jobId: `render-${contentId}` }); };

/** On budget / missing key: park the job (delay) instead of failing it. */
async function park(job: Job, token: string | undefined, e: unknown) {
  if (e instanceof BudgetError) {
    const s = await setting<any>("engine_state", 0);
    if (s?.paused_reason !== e.message) {
      await saveSetting("engine_state", { ...s, paused_reason: e.message, at: new Date().toISOString() });
      await log("budget_reached", "settings", "ai_budget", { title: e.message });
      await notify("המנוע נעצר: תקרת תקציב AI", e.message, "/costs", ["admin"]);
    }
    await job.moveToDelayed(Date.now() + 3 * 3600_000, token);
    throw new DelayedError();
  }
  if (e instanceof MissingKeyError) {
    await job.moveToDelayed(Date.now() + 30 * 60_000, token);
    throw new DelayedError();
  }
  throw e;
}

async function tick() {
  await trialCheck().catch((e) => console.error("trial", e.message));
  const engine = await setting<any>("engine", 0);
  if (!engine?.enabled) return;
  try { await budgetCheck(0); } catch (e) { if (e instanceof BudgetError) return; throw e; }
  const st = await setting<any>("engine_state", 0);
  if (st?.paused_reason) { await saveSetting("engine_state", { ...st, paused_reason: null }); await log("engine_resumed", "settings", "engine_state", { title: "התקציב התפנה – המנוע חזר לפעול" }); }

  const { data: sources } = await sb.from("sources").select("*").eq("active", true).eq("is_authorized", true).in("type", ["youtube", "rss"]);
  for (const s of sources ?? []) {
    const due = !s.last_scanned_at || Date.now() - new Date(s.last_scanned_at).getTime() > (s.scan_every_min ?? 30) * 60_000;
    if (!due) continue;
    try {
      const n = s.type === "youtube" ? await scanYouTube(s, enqueueAnalyze) : await scanRss(s, enqueueAnalyze, enqueueIngest);
      await sb.from("sources").update({ last_scanned_at: new Date().toISOString(), last_error: null }).eq("id", s.id);
      if (n) await log("source_scanned", "sources", s.id, { title: `${s.name}: ${n} סרטונים חדשים` });
    } catch (e) {
      await sb.from("sources").update({ last_scanned_at: new Date().toISOString(), last_error: (e as Error).message.slice(0, 300) }).eq("id", s.id);
      if (e instanceof MissingKeyError) break;
    }
  }
  const { data: waiting } = await sb.from("media_items").select("id").eq("analysis_status", "budget_wait").order("published_at", { ascending: false }).limit(10);
  for (const w of waiting ?? []) {
    await sb.from("media_items").update({ analysis_status: "queued" }).eq("id", w.id);
    await mediaQ.remove(`analyze-${w.id}`).catch(() => {});
    await enqueueAnalyze(w.id, 3);
  }
}

/** One-off check on real official data, no AI: parse the newest committee protocol and build one vote card. */
async function probeOfficial() {
  const st = await setting<any>("probe_state", 0);
  if (st?.done) return;
  const out: Record<string, unknown> = {};
  try {
    const j = await odata(`KNS_DocumentCommitteeSession?$filter=${encodeURIComponent("GroupTypeID eq 23")}&$orderby=Id desc&$top=3`);
    for (const d of j.value ?? []) {
      try {
        const text = await protocolText(d.FilePath);
        const segs = parseProtocol(text);
        const speakers = [...new Set(segs.map((s) => s.speaker))];
        out.protocol = { name: d.DocumentName, url: d.FilePath, chars: text.length, segments: segs.length, speakers: speakers.slice(0, 12), sample: segs[1]?.text.slice(0, 200) };
        if (segs.length) break;
      } catch (e) { out.protocol_error = (e as Error).message; }
    }
  } catch (e) { out.protocol_error = (e as Error).message; }
  try {
    const { dataCardsRound } = await import("./cards.js");
    const cfg = await setting<any>("data_cards", 0);
    await saveSetting("data_cards", { ...cfg, enabled: true, per_day: 1 });
    out.cards_made = await dataCardsRound();
    await saveSetting("data_cards", cfg);
  } catch (e) { out.cards_error = (e as Error).message; }
  await saveSetting("probe_state", { done: true, at: new Date().toISOString(), ...out });
  await log("probe", "worker", null, { title: "בדיקת מקורות רשמיים", ...out });
}

async function main() {
  await login();
  const ver = await ffmpegVersion();
  await setIntegration("ffmpeg", true);
  await connection.ping();
  await setIntegration("redis", true);
  await initPush();

  const media = new Worker("media", async (job, token) => {
    try {
      if (job.name === "ingest") return await processIngest(job, (id) => enqueueAnalyze(id, 2));
      if (job.name === "analyze") return await analyzeMedia(job.data.mediaId, enqueueRender);
      if (job.name === "push_test") return await notify("ההתראות פעילות ✅", "מכשיר זה יקבל התראה בכל פעם שסרטון מוכן לאישור.", "/", [], job.data.userId);
      throw new Error(`unknown job ${job.name}`);
    } catch (e) { return park(job, token, e); }
  }, { connection, concurrency: Number(process.env.CONCURRENCY ?? 2) });

  const render = new Worker("render", async (job) => renderContent(job.data.contentId), { connection, concurrency: 1 });

  const gated = async (fn: () => Promise<unknown>) => {
    const engine = await setting<any>("engine", 0);
    if (!engine?.enabled) return;
    try { await fn(); } catch (e) { if (!(e instanceof BudgetError || e instanceof MissingKeyError)) throw e; }
  };
  const engine = new Worker("engine", async (job) => {
    if (job.name === "tick") return tick();
    if (job.name === "knesset") return knessetSync().catch((e) => { if (!(e instanceof BudgetError)) throw e; });
    if (job.name === "protocols") return gated(() => protocolsRound(enqueueAnalyze));
    if (job.name === "cards") return gated(() => dataCardsRound());
    if (job.name === "discovery") return gated(() => discoveryRound(enqueueAnalyze));
    if (job.name === "slots") return fillSlots();
    if (job.name === "probe") return probeOfficial();
  }, { connection, concurrency: 1 });

  for (const w of [media, render, engine]) w.on("failed", (j, e) => console.error(w.name, "failed", j?.id, e.message));
  await engineQ.upsertJobScheduler("tick", { every: 5 * 60_000 }, { name: "tick" });
  await engineQ.upsertJobScheduler("knesset", { every: 3600_000 }, { name: "knesset" });
  await engineQ.add("knesset", {}, { jobId: `knesset-boot-${Date.now()}`, removeOnComplete: true, removeOnFail: 20 });
  await engineQ.upsertJobScheduler("protocols", { every: 30 * 60_000 }, { name: "protocols" });
  await engineQ.upsertJobScheduler("cards", { every: 60 * 60_000 }, { name: "cards" });
  await engineQ.upsertJobScheduler("discovery", { every: 2 * 3600_000 }, { name: "discovery" });
  await engineQ.upsertJobScheduler("slots", { every: 5 * 60_000 }, { name: "slots" });
  await engineQ.add("probe", {}, { jobId: "probe-official-1", removeOnComplete: true, removeOnFail: 5, delay: 120_000 });

  // Shabbat / Yom Tov: pause everything, resume after havdalah
  let resting = false;
  const checkRest = async () => {
    try {
      const r = await restNow();
      if (r.rest && !resting) {
        resting = true;
        await Promise.all([media.pause(), render.pause(), engine.pause()]);
        await log("engine_rest", "worker", null, { title: `שבת / חג – המערכת במנוחה עד ${r.until?.toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" })}` });
      } else if (!r.rest && resting) {
        resting = false;
        media.resume(); render.resume(); engine.resume();
        await log("engine_resume", "worker", null, { title: "המערכת חזרה לפעול" });
      }
    } catch (e) { console.error("rest check", (e as Error).message); }
  };
  await checkRest();
  setInterval(checkRest, 60_000);

  // budget alert at threshold (once a day)
  setInterval(async () => {
    try {
      const c = await caps(); const s = c.spend; const b = await setting<any>("ai_budget", 0) ?? {};
      const pct = Math.max(c.daily ? s.today / c.daily : 0, c.aiMonthly ? s.month / c.aiMonthly : 0) * 100;
      const st = await setting<any>("engine_state", 0);
      const mark = new Date().toISOString().slice(0, 10);
      if (pct >= (b.alert_at_pct ?? 80) && st?.alert_day !== mark) {
        await saveSetting("engine_state", { ...st, alert_day: mark });
        await notify("התראת תקציב AI", `נוצלו ${Math.round(pct)}% מהתקרה (היום ₪${(s.today * c.usdIls).toFixed(1)}, החודש ₪${(s.month * c.usdIls).toFixed(1)})`, "/costs", ["admin"]);
      }
    } catch { /* ignore */ }
  }, 10 * 60_000);

  await sb.from("activity_log").insert({ actor_id: workerId, action: "worker_started", entity: "worker", details: { title: ver } });
  console.log("worker ready:", ver);

  createServer((_, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, resting })); }).listen(Number(process.env.PORT ?? 8080));
  const stop = async () => { await Promise.all([media.close(), render.close(), engine.close()]); process.exit(0); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}

main().catch(async (e) => {
  console.error("fatal:", e.message);
  try { await setIntegration("ffmpeg", false, e.message); } catch { /* ignore */ }
  process.exit(1);
});
