import { readFile } from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";

/** Which production line the current work belongs to (for cost-per-item reporting). */
export const pipelineCtx = new AsyncLocalStorage<{ pipeline: "text" | "video" | "discovery" | "shared" }>();
import { sb, setting, setIntegration } from "./sb.js";

export class BudgetError extends Error {}
export class MissingKeyError extends Error {}

type Prices = Record<string, { in?: number; out?: number; per_min?: number }>;
type Models = { claude_analysis: string; claude_fast: string; claude_extract: string; gemini_video: string; gemini_embedding: string; transcribe_timestamps: string };

export const models = () => setting<Models>("ai_models", 60_000);
const prices = () => setting<Prices>("ai_prices", 60_000);

/** API keys: server environment first, else the write-only store the admin fills from the app (worker_secrets, worker-readable only). */
const secretCache: Record<string, string> = {};
export async function loadSecrets() {
  const { data } = await sb.from("worker_secrets").select("key, value").like("key", "env:%");
  for (const k of Object.keys(secretCache)) delete secretCache[k];
  for (const r of data ?? []) secretCache[r.key.slice(4)] = r.value;
}
export const hasKey = (name: string) => !!(process.env[name] || secretCache[name]);
export function key(name: string) {
  const v = process.env[name] || secretCache[name];
  if (!v) throw new MissingKeyError(`${name} לא מוגדר בשרת`);
  return v;
}

export async function spend() {
  const { data } = await sb.rpc("ai_spend");
  const row = Array.isArray(data) ? data[0] : data;
  return { today: Number(row?.today_usd ?? 0), month: Number(row?.month_usd ?? 0) };
}

type Budget = { monthly_ils: number; usd_ils: number; active_days_per_month: number; infra: { name: string; usd_month: number }[] };

/** Caps derived from the total monthly budget in ₪: AI gets what is left after infrastructure, paced per active day. */
export async function caps() {
  const b = await setting<Budget>("budget", 15_000);
  const s = await spend();
  const totalUsd = b.monthly_ils / b.usd_ils;
  const infraUsd = (b.infra ?? []).reduce((a, x) => a + Number(x.usd_month || 0), 0);
  const aiMonthly = Math.max(0, totalUsd - infraUsd);
  const il = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Jerusalem" }));
  const daysInMonth = new Date(il.getFullYear(), il.getMonth() + 1, 0).getDate();
  const remainingDays = daysInMonth - il.getDate() + 1;
  const activeRemaining = Math.max(1, remainingDays * (b.active_days_per_month / daysInMonth));
  const left = aiMonthly - (s.month - s.today);
  const daily = Math.max(0, Math.min(left, Math.max(aiMonthly * 0.02, left / activeRemaining)));
  return { totalUsd, infraUsd, aiMonthly, daily, spend: s, usdIls: b.usd_ils };
}

/** Throws BudgetError if spending `estimateUsd` more would cross today's paced cap or the monthly AI share. */
export async function budgetCheck(estimateUsd = 0) {
  const c = await caps();
  const ils = (u: number) => `₪${(u * c.usdIls).toFixed(1)}`;
  if (c.spend.today + estimateUsd > c.daily) throw new BudgetError(`תקרה יומית: הוצאו ${ils(c.spend.today)} מתוך ${ils(c.daily)} היום`);
  if (c.spend.month + estimateUsd > c.aiMonthly) throw new BudgetError(`תקרה חודשית ל-AI: הוצאו ${ils(c.spend.month)} מתוך ${ils(c.aiMonthly)}`);
  const t = await setting<any>("trial", 15_000);
  if (t?.status === "running" && t.max_ils) {
    const spent = await trialSpendUsd(t.started_at);
    if (spent + estimateUsd > t.max_ils / c.usdIls) throw new BudgetError(`תקרת הניסוי: הוצאו ₪${(spent * c.usdIls).toFixed(1)} מתוך ₪${t.max_ils}`);
  }
}

/** Everything the trial has cost so far: AI as billed per call + measured infrastructure (estimate only for days not yet measured). */
export async function trialSpendUsd(startedAt: string) {
  const { data: ai } = await sb.from("ai_usage").select("cost_usd").gte("created_at", startedAt);
  const aiUsd = (ai ?? []).reduce((a, r) => a + Number(r.cost_usd ?? 0), 0);
  const startDay = startedAt.slice(0, 10);
  const { data: infra } = await sb.from("infra_usage").select("day, usd").gte("day", startDay);
  const measured = (infra ?? []).reduce((a, r) => a + Number(r.usd), 0);
  const measuredDays = new Set((infra ?? []).map((r) => r.day)).size;
  const days = Math.max(0, (Date.now() - new Date(startedAt).getTime()) / 86400_000);
  const b = await setting<Budget>("budget", 60_000);
  const perDay = (b?.infra ?? []).reduce((a, x) => a + Number(x.usd_month || 0), 0) / 30;
  return aiUsd + measured + Math.max(0, days - measuredDays) * perDay;
}

export async function tokenCost(model: string, inTok: number, outTok: number) {
  const p = (await prices())[model];
  if (!p) return null;
  return (inTok * (p.in ?? 0) + outTok * (p.out ?? 0)) / 1_000_000;
}
async function estimateTokens(model: string, inTok: number, outTok: number) {
  return (await tokenCost(model, inTok, outTok)) ?? 0;
}

export async function record(provider: string, model: string, operation: string, inU: number, outU: number, cost: number | null, mediaId?: string | null) {
  const pipeline = pipelineCtx.getStore()?.pipeline ?? "shared";
  await sb.from("ai_usage").insert({ provider, model, operation, input_units: inU, output_units: outU, cost_usd: cost, media_id: mediaId ?? null, pipeline });
}

export function parseJSON<T>(text: string): T {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = t.search(/[\[{]/);
  return JSON.parse(start > 0 ? t.slice(start) : t) as T;
}

// ---------------- Claude ----------------
export async function claudeJSON<T>(o: { model?: string; fast?: boolean; extract?: boolean; system: string; prompt: string; maxTokens?: number; operation: string; mediaId?: string | null }): Promise<T> {
  const m = await models();
  const model = o.model ?? (o.fast ? m.claude_fast : o.extract ? (m.claude_extract ?? m.claude_fast) : m.claude_analysis);
  const maxTokens = o.maxTokens ?? 4000;
  await budgetCheck(await estimateTokens(model, Math.ceil((o.system.length + o.prompt.length) / 2.5), maxTokens));
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: maxTokens, system: o.system, messages: [{ role: "user", content: o.prompt }] }),
  });
  const j: any = await r.json();
  if (!r.ok) { await setIntegration("claude", false, `HTTP ${r.status}: ${j?.error?.message ?? ""}`); throw new Error(`Claude: ${j?.error?.message ?? r.status}`); }
  const inT = j.usage?.input_tokens ?? 0, outT = j.usage?.output_tokens ?? 0;
  await record("anthropic", model, o.operation, inT, outT, await tokenCost(model, inT, outT), o.mediaId);
  const text = (j.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
  return parseJSON<T>(text);
}

// ---------------- Gemini ----------------
const GEM = "https://generativelanguage.googleapis.com/v1beta";

/** Analyze a public YouTube video by URL (no download). */
export async function geminiVideoJSON<T>(o: { url: string; prompt: string; durationSec: number; operation: string; mediaId?: string | null; maxTokens?: number }): Promise<T> {
  const model = (await models()).gemini_video;
  const maxTokens = o.maxTokens ?? 60000;
  // low media resolution ≈ 100 tokens per second of video (frames + audio)
  await budgetCheck(await estimateTokens(model, Math.ceil(o.durationSec * 100), Math.min(maxTokens, Math.ceil(o.durationSec * 6))));
  const r = await fetch(`${GEM}/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": key("GEMINI_API_KEY"), "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ file_data: { file_uri: o.url } }, { text: o.prompt }] }],
      generationConfig: { responseMimeType: "application/json", maxOutputTokens: maxTokens, mediaResolution: "MEDIA_RESOLUTION_LOW", temperature: 0 },
    }),
  });
  const j: any = await r.json();
  if (!r.ok) { await setIntegration("gemini", false, `HTTP ${r.status}: ${j?.error?.message ?? ""}`); throw new Error(`Gemini: ${j?.error?.message ?? r.status}`); }
  const inT = j.usageMetadata?.promptTokenCount ?? 0, outT = (j.usageMetadata?.candidatesTokenCount ?? 0) + (j.usageMetadata?.thoughtsTokenCount ?? 0);
  await record("google", model, o.operation, inT, outT, await tokenCost(model, inT, outT), o.mediaId);
  const text = (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("");
  if (!text) throw new Error(`Gemini לא החזיר תוכן (${j.candidates?.[0]?.finishReason ?? "?"})`);
  return parseJSON<T>(text);
}

export async function embed(texts: string[], operation = "embed", mediaId?: string | null): Promise<number[][]> {
  if (!texts.length) return [];
  const model = (await models()).gemini_embedding;
  const tok = Math.ceil(texts.reduce((s, t) => s + t.length, 0) / 2.5);
  await budgetCheck(await estimateTokens(model, tok, 0));
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 90) {
    const chunk = texts.slice(i, i + 90);
    const r = await fetch(`${GEM}/models/${model}:batchEmbedContents`, {
      method: "POST",
      headers: { "x-goog-api-key": key("GEMINI_API_KEY"), "content-type": "application/json" },
      body: JSON.stringify({ requests: chunk.map((t) => ({ model: `models/${model}`, content: { parts: [{ text: t.slice(0, 6000) }] }, outputDimensionality: 768, taskType: "SEMANTIC_SIMILARITY" })) }),
    });
    const j: any = await r.json();
    if (!r.ok) { await setIntegration("gemini", false, `embed HTTP ${r.status}: ${j?.error?.message ?? ""}`); throw new Error(`Gemini embed: ${j?.error?.message ?? r.status}`); }
    for (const e of j.embeddings ?? []) {
      const v: number[] = e.values;
      const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
      out.push(v.map((x) => x / n));
    }
  }
  const t2 = Math.ceil(texts.reduce((s, t) => s + t.length, 0) / 2.5);
  await record("google", model, operation, t2, 0, await tokenCost(model, t2, 0), mediaId);
  return out;
}
export const vec = (v: number[]) => `[${v.join(",")}]`;

// ---------------- Transcription (timestamps) ----------------
export type Segment = { id: number; start: number; end: number; text: string; speaker?: string | null };

export async function transcribeFile(file: string, durationSec: number, offset: number, mediaId?: string | null): Promise<Segment[]> {
  const model = (await models()).transcribe_timestamps;
  const p = (await prices())[model];
  const est = ((p?.per_min ?? 0.006) * durationSec) / 60;
  await budgetCheck(est);
  const fd = new FormData();
  fd.append("file", new Blob([await readFile(file)], { type: "audio/mpeg" }), "audio.mp3");
  fd.append("model", model);
  fd.append("language", "he");
  fd.append("response_format", "verbose_json");
  fd.append("timestamp_granularities[]", "segment");
  const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${key("OPENAI_API_KEY")}` }, body: fd });
  const j: any = await r.json();
  if (!r.ok) { await setIntegration("transcription", false, `HTTP ${r.status}: ${j?.error?.message ?? ""}`); throw new Error(`תמלול: ${j?.error?.message ?? r.status}`); }
  const dur = Number(j.duration ?? durationSec);
  await record("openai", model, "transcribe", dur / 60, 0, ((p?.per_min ?? 0.006) * dur) / 60, mediaId);
  return (j.segments ?? []).map((s: any) => ({ id: 0, start: s.start + offset, end: s.end + offset, text: String(s.text ?? "").trim() }));
}
