import { readFile } from "node:fs/promises";
import { sb, setting, setIntegration } from "./sb.js";

export class BudgetError extends Error {}
export class MissingKeyError extends Error {}

type Prices = Record<string, { in?: number; out?: number; per_min?: number }>;
type Models = { claude_analysis: string; claude_fast: string; gemini_video: string; gemini_embedding: string; transcribe_timestamps: string };

export const models = () => setting<Models>("ai_models", 60_000);
const prices = () => setting<Prices>("ai_prices", 60_000);

function key(name: string) {
  const v = process.env[name];
  if (!v) throw new MissingKeyError(`${name} לא מוגדר בשרת`);
  return v;
}

export async function spend() {
  const { data } = await sb.rpc("ai_spend");
  const row = Array.isArray(data) ? data[0] : data;
  return { today: Number(row?.today_usd ?? 0), month: Number(row?.month_usd ?? 0) };
}

/** Throws BudgetError if spending `estimateUsd` more would cross the daily or monthly cap. */
export async function budgetCheck(estimateUsd = 0) {
  const b = await setting<{ daily_usd: number; monthly_usd: number }>("ai_budget", 15_000);
  const s = await spend();
  if (s.today + estimateUsd > b.daily_usd) throw new BudgetError(`תקרה יומית: הוצאו $${s.today.toFixed(2)} מתוך $${b.daily_usd}`);
  if (s.month + estimateUsd > b.monthly_usd) throw new BudgetError(`תקרה חודשית: הוצאו $${s.month.toFixed(2)} מתוך $${b.monthly_usd}`);
}

async function tokenCost(model: string, inTok: number, outTok: number) {
  const p = (await prices())[model];
  if (!p) return null;
  return (inTok * (p.in ?? 0) + outTok * (p.out ?? 0)) / 1_000_000;
}
async function estimateTokens(model: string, inTok: number, outTok: number) {
  return (await tokenCost(model, inTok, outTok)) ?? 0;
}

async function record(provider: string, model: string, operation: string, inU: number, outU: number, cost: number | null, mediaId?: string | null) {
  await sb.from("ai_usage").insert({ provider, model, operation, input_units: inU, output_units: outU, cost_usd: cost, media_id: mediaId ?? null });
}

function parseJSON<T>(text: string): T {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = t.search(/[\[{]/);
  return JSON.parse(start > 0 ? t.slice(start) : t) as T;
}

// ---------------- Claude ----------------
export async function claudeJSON<T>(o: { model?: string; fast?: boolean; system: string; prompt: string; maxTokens?: number; operation: string; mediaId?: string | null }): Promise<T> {
  const m = await models();
  const model = o.model ?? (o.fast ? m.claude_fast : m.claude_analysis);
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
