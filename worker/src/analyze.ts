import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sb, setting, log } from "./sb.js";
import { claudeJSON, geminiVideoJSON, embed, vec, transcribeFile, BudgetError, MissingKeyError, Segment, pipelineCtx } from "./ai.js";
import { protocolSegments } from "./knesset.js";
import { createContent, categoryForRelation } from "./content.js";
import { youtubeId, youtubeMeta, knessetPersonId, mkVote } from "./collect.js";
import { run } from "./ffmpeg.js";
import { downloadMedia } from "./ingest.js";
import { notify } from "./notify.js";

type Engine = { enabled: boolean; auto_render: boolean; min_confidence: number; max_analyses_per_day: number; triage: boolean };

const PUBLISHABLE: Record<string, string> = {
  vote_matches: "promised_vs_done", vote_contradicts: "then_and_now",
  position_change: "then_and_now", contradiction: "then_and_now", consistent: "then_and_now",
  promise_fulfilled: "promised_vs_done", promise_unfulfilled: "promised_vs_done", promise_in_progress: "promised_vs_done",
  public_work: "national_memory",
};

const norm = (s: string) => s.replace(/[֑-ׇ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase();
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" }) : "תאריך לא ידוע");

async function setStatus(id: string, analysis_status: string, analysis_error: string | null = null) {
  await sb.from("media_items").update({ analysis_status, analysis_error }).eq("id", id);
}

// ---------------------------------------------------------------- triage
async function triage(m: any) {
  const r = await claudeJSON<{ relevant: boolean; reason: string }>({
    fast: true, operation: "triage", mediaId: m.id, maxTokens: 300,
    system: "You screen videos for a non-partisan Israeli political-archive newsroom. Answer only with JSON.",
    prompt: `Is this video likely to contain on-record statements by Israeli public figures (politicians, ministers, MKs, candidates, senior officials) – e.g. speeches, interviews, debates, Knesset sessions, press conferences, campaign events, or reports of public actions/achievements?\nTitle: ${m.title}\nChannel: ${m.metadata?.channel_title ?? ""}\nDuration: ${Math.round((m.duration_sec ?? 0) / 60)} min\nDescription: ${(m.description ?? "").slice(0, 1500)}\n\nReturn {"relevant": true|false, "reason": "<short Hebrew reason>"}`,
  });
  return r;
}

// ---------------------------------------------------------------- transcript
async function getTranscript(m: any): Promise<Segment[]> {
  const { data: existing } = await sb.from("transcripts").select("segments,status").eq("media_id", m.id).maybeSingle();
  if (existing?.status === "done" && Array.isArray(existing.segments) && existing.segments.length) return existing.segments as Segment[];

  let segs: Segment[] = [];
  let engine = "";
  if (m.metadata?.knesset_doc) {
    segs = await protocolSegments(m);
    engine = "knesset-protocol";
  } else if (m.storage_path) {
    // we hold the file → accurate timestamps (needed for captions and cutting)
    const dir = await mkdtemp(join(tmpdir(), "tr-"));
    try {
      const src = join(dir, "src");
      await downloadMedia(m.storage_path, src);
      const audio = join(dir, "a.mp3");
      await run("ffmpeg", ["-y", "-i", src, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", audio], 30 * 60_000);
      const dur = m.duration_sec ?? 0;
      const CH = 1500;
      if (dur <= CH + 60) segs = await transcribeFile(audio, dur, 0, m.id);
      else {
        for (let off = 0; off < dur; off += CH) {
          const part = join(dir, `p${off}.mp3`);
          await run("ffmpeg", ["-y", "-ss", String(off), "-t", String(CH), "-i", audio, "-c", "copy", part], 5 * 60_000);
          if ((await stat(part)).size < 2000) continue;
          segs.push(...(await transcribeFile(part, Math.min(CH, dur - off), off, m.id)));
        }
      }
      engine = "openai-timestamps";
    } finally { await rm(dir, { recursive: true, force: true }); }
  } else if (youtubeId(m.original_url ?? "")) {
    // no file: let Gemini watch the public YouTube video (no download)
    const r = await geminiVideoJSON<{ segments: { start: number; end: number; speaker: string | null; text: string }[] }>({
      url: m.original_url, durationSec: m.duration_sec ?? 600, operation: "transcribe_video", mediaId: m.id,
      prompt: `תמלל את הסרטון בעברית, מילה במילה, בלי לסכם ובלי לתקן ניסוח. חלק לקטעים של עד 15 שניות.
לכל קטע ציין את שם הדובר רק אם הוא מופיע על המסך (כיתוב), נאמר במפורש בסרטון, או ברור לחלוטין מהקשר. אחרת כתוב null. אל תנחש.
החזר JSON בלבד: {"segments":[{"start":<שניות>,"end":<שניות>,"speaker":<שם או null>,"text":"<מה שנאמר>"}]}`,
    });
    segs = (r.segments ?? []).map((s) => ({ id: 0, start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text ?? "").trim(), speaker: s.speaker || null }));
    engine = "gemini-video";
  } else {
    throw new Error("אין גישה לתוכן: אין קובץ שמור וזה לא סרטון יוטיוב ציבורי");
  }
  segs = segs.filter((s) => s.text).map((s, i) => ({ ...s, id: i }));
  await sb.from("transcripts").upsert({ media_id: m.id, engine, language: "he", text: segs.map((s) => s.text).join(" "), segments: segs, status: "done" }, { onConflict: "media_id" });
  return segs;
}

// ---------------------------------------------------------------- statements
type Extracted = { segment_ids: number[]; quote: string; speaker: string | null; speaker_confidence: number; speaker_basis: string; kind: string; normalized: string; topics: string[]; newsworthiness?: number };

async function speakerId(name: string) {
  const n = name.trim();
  const { data } = await sb.from("speakers").select("id").ilike("name", n).limit(1);
  if (data?.[0]) return data[0].id as string;
  const { data: al } = await sb.from("speakers").select("id").contains("aliases", [n]).limit(1);
  if (al?.[0]) return al[0].id as string;
  const { data: created, error } = await sb.from("speakers").insert({ name: n }).select("id").single();
  if (error) { const { data: again } = await sb.from("speakers").select("id").ilike("name", n).limit(1); return again?.[0]?.id ?? null; }
  return created.id as string;
}

async function extractStatements(m: any, segs: Segment[]) {
  const official = !!m.metadata?.knesset_doc;
  const lineOf = (s: Segment) => official ? `[${s.id}] ${s.speaker}: ${s.text}` : `[${s.id}] (${mmss(s.start)})${s.speaker ? ` ${s.speaker}:` : ""} ${s.text}`;
  // chunk long inputs so every call stays in the cheap price tier
  const chunks: string[] = [];
  let cur = "";
  for (const s of segs.filter((x) => !official || x.text.length >= 120)) {
    const l = lineOf(s) + "\n";
    if (cur.length + l.length > 90_000 && cur) { chunks.push(cur); cur = ""; }
    cur += l;
  }
  if (cur) chunks.push(cur);
  const all: Extracted[] = [];
  for (const lines of chunks.slice(0, 8)) {
    const r = await claudeJSON<{ statements: Extracted[] }>({
      extract: true, operation: official ? "extract_protocol" : "extract_statements", mediaId: m.id, maxTokens: 6000,
      system: `You build a strictly non-partisan archive of on-record statements by Israeli public figures. Apply identical criteria to every person and party. Never invent quotes, names, dates or facts. Output JSON only.`,
      prompt: `${official ? "Official Knesset protocol" : "Video"}: "${m.title}" | ${official ? "session date" : "published"}: ${fmtDate(m.published_at)}
${official ? "" : `Channel: ${m.metadata?.channel_title ?? m.source_name ?? "?"}\nDescription: ${(m.description ?? "").slice(0, 800)}\n`}
${official ? "Protocol paragraphs (segment id, OFFICIAL speaker label from the protocol, text)" : "Transcript (segment id, time, optional on-screen speaker, text)"}:
${lines}

Extract up to 20 meaningful on-record statements: positions, promises/commitments, factual claims, reports of actions or achievements (public work), and references to votes. Include positive/constructive statements, not only controversial ones. Skip procedural remarks (agenda, thanks, time-keeping).
Rules:
- "quote" MUST be copied verbatim from the text, contiguous, 8–60 words. No paraphrase inside "quote".
- ${official ? '"speaker": copy the speaker label of that segment exactly.' : '"speaker": full name only if the transcript, on-screen label, title or description makes it clear; otherwise null. Do not guess.'}
- "speaker_confidence" 0–1 and "speaker_basis" (Hebrew, short).
- Skip quotes where the speaker is quoting/mocking someone else, and skip questions by interviewers or chairs managing the debate.
- "kind": promise | position | claim | achievement | vote_reference | other
- "normalized": one neutral Hebrew sentence stating what was said, without adjectives or judgement.
- "topics": 1–4 short Hebrew topic tags.
- "newsworthiness" 0–1: how significant and timely this is for a general Israeli news audience (new information, concrete decisions, commitments, results). Judge the content only, never the speaker's side.
Return {"statements":[{"segment_ids":[..],"quote":"..","speaker":..,"speaker_confidence":..,"speaker_basis":"..","kind":"..","normalized":"..","topics":[..],"newsworthiness":..}]}`,
    });
    all.push(...(r.statements ?? []));
  }
  const r = { statements: all };

  const byId = new Map(segs.map((s) => [s.id, s]));
  const full = norm(segs.map((s) => s.text).join(" "));
  const kept: any[] = [];
  for (const st of r.statements ?? []) {
    const ids = (st.segment_ids ?? []).filter((i) => byId.has(i)).sort((a, b) => a - b);
    const local = norm(ids.map((i) => byId.get(i)!.text).join(" "));
    const q = norm(st.quote ?? "");
    if (!q || q.split(" ").length < 4 || !(local.includes(q) || full.includes(q))) continue; // anti-fabrication: quote must exist in transcript
    const first = ids.length ? byId.get(ids[0])! : null, last = ids.length ? byId.get(ids[ids.length - 1])! : null;
    const ctxIds = ids.length ? [ids[0] - 2, ids[0] - 1, ...ids, ids[ids.length - 1] + 1, ids[ids.length - 1] + 2] : [];
    if (official) {
      const lbl = first?.speaker ?? null;
      st.speaker = lbl; st.speaker_confidence = lbl ? 0.99 : 0; st.speaker_basis = "פרוטוקול רשמי של הכנסת";
    }
    const confident = !!st.speaker && (st.speaker_confidence ?? 0) >= 0.85;
    kept.push({
      media_id: m.id,
      speaker_id: st.speaker ? await speakerId(st.speaker) : null,
      speaker_confidence: Math.max(0, Math.min(1, st.speaker_confidence ?? 0)),
      speaker_uncertain: !confident,
      quote_text: st.quote.trim(), normalized: st.normalized, kind: ["promise", "position", "claim", "achievement", "vote_reference", "other"].includes(st.kind) ? st.kind : "other",
      topics: (st.topics ?? []).slice(0, 4), segment_ids: ids, newsworthiness: Math.max(0, Math.min(1, Number(st.newsworthiness) || 0)),
      start_sec: first?.start ?? null, end_sec: last?.end ?? null, said_at: m.published_at,
      context_text: ctxIds.filter((i) => byId.has(i)).map((i) => byId.get(i)!.text).join(" "),
    });
  }
  if (!kept.length) return [];
  const vecs = await embed(kept.map((k) => `${k.normalized ?? ""} | ${k.topics.join(", ")} | ${k.quote_text}`), "embed_statements", m.id);
  kept.forEach((k, i) => (k.embedding = vec(vecs[i])));
  await sb.from("statements").delete().eq("media_id", m.id);
  const { data, error } = await sb.from("statements").insert(kept).select("id, speaker_id, speaker_uncertain, quote_text, normalized, kind, said_at, start_sec, end_sec, context_text, embedding, newsworthiness, topics");
  if (error) throw new Error(error.message);
  return data ?? [];
}

// ---------------------------------------------------------------- comparisons
type Verdict = { prior_id?: string; vote_id?: string; relation: string; confidence: number; explanation: string; context_check: string; headline: string };

async function compare(m: any, st: any, enqueueRender: (contentId: string) => Promise<void>) {
  const engine = await setting<Engine>("engine");
  const q = st.embedding;
  const { data: speaker } = await sb.from("speakers").select("name").eq("id", st.speaker_id).single();
  const { data: prior } = await sb.rpc("match_statements", { q, p_speaker: st.speaker_id, p_before: st.said_at, p_exclude_media: m.id, p_limit: 5, p_min: 0.72 });
  const candidates = (prior ?? []) as any[];
  const { data: priorRows } = candidates.length
    ? await sb.from("statements").select("id, context_text, media_id, speaker_uncertain, media_items(title, original_url, published_at, editable, storage_path)").in("id", candidates.map((c) => c.id))
    : { data: [] as any[] };
  const ctx = new Map((priorRows ?? []).map((p: any) => [p.id, p]));
  const usable = candidates.filter((c) => !ctx.get(c.id)?.speaker_uncertain);

  // this person's own recorded Knesset votes on semantically related items
  const myVotes: any[] = [];
  if (speaker?.name && ["position", "promise", "claim", "vote_reference"].includes(st.kind)) {
    const { data: votes } = await sb.rpc("match_votes", { q, p_limit: 4, p_min: 0.74 });
    if ((votes ?? []).length) {
      const pid = await knessetPersonId(st.speaker_id, speaker.name).catch(() => null);
      if (pid) for (const v of votes as any[]) {
        const { data: kv } = await sb.from("knesset_votes").select("knesset_vote_id, subject").eq("id", v.id).single();
        const res = kv ? await mkVote(pid, kv.knesset_vote_id).catch(() => null) : null;
        if (res) myVotes.push({ ...v, subject: kv?.subject, result: res, knesset_vote_id: kv?.knesset_vote_id });
      }
    }
  }
  if (!usable.length && !myVotes.length) return 0;

  // blind review: the judge never sees the speaker's name or party.
  // Stage 1: cheap model screens all candidates; Stage 2: Claude Sonnet re-checks only promising ones.
  const judge = async (fast: boolean, uu: any[], vv: any[]) => claudeJSON<{ verdicts: Verdict[] }>({
    fast, operation: fast ? "compare_screen" : "compare", mediaId: m.id, maxTokens: 3500,
    system: `You are a strict, non-partisan fact-checking editor. You compare statements and recorded votes of THE SAME anonymous public figure ("הדובר"). You do not know who they are or their party, and you must apply identical standards to everyone. Prefer "insufficient_context" over a weak claim. Never invent facts. Output JSON only.`,
    prompt: `NEW statement (${fmtDate(st.said_at)}), kind=${st.kind}:
"${st.quote_text}"
Context around it: "${(st.context_text ?? "").slice(0, 1200)}"
${uu.length ? `
EARLIER statements by the same person:
${uu.map((c) => `- prior_id=${c.id} (${fmtDate(c.said_at)}), kind=${c.kind}: "${c.quote_text}"\n  context: "${(ctx.get(c.id)?.context_text ?? "").slice(0, 800)}"`).join("\n")}` : ""}
${vv.length ? `
RECORDED Knesset plenum votes of the same person (official data):
${vv.map((v) => `- vote_id=${v.id} (${fmtDate(v.vote_date)}): "${v.title}" – motion: ${v.subject ?? "?"} – this person voted: ${v.result}`).join("\n")}` : ""}

For each earlier statement (prior_id) choose: consistent | position_change | contradiction | promise_fulfilled | promise_unfulfilled | promise_in_progress | public_work | insufficient_context | unrelated
For each recorded vote (vote_id) choose: vote_matches | vote_contradicts | insufficient_context | unrelated
Rules:
- contradiction / position_change / vote_contradicts only if the two cannot both hold, after checking the context (sarcasm, quoting others, conditional statements, changed circumstances, a procedural motion such as "transfer to committee" vs. the substance, different subject).
- promise_fulfilled only if EARLIER is a promise and NEW reports the concrete action/result.
- promise_unfulfilled only if NEW itself shows the promise was not kept. Absence of evidence = insufficient_context.
- public_work: NEW reports concrete public action that follows up EARLIER.
- For votes, read the motion type carefully; a vote on a procedural motion rarely proves a position.
- confidence 0–1. "explanation" in neutral Hebrew (2–3 sentences, no adjectives, no judgement of the person).
- "context_check": Hebrew, what you checked and any caveat.
- "headline": neutral Hebrew headline ≤ 12 words, factual, without the person's name.
Return {"verdicts":[{"prior_id"|"vote_id":"..","relation":"..","confidence":..,"explanation":"..","context_check":"..","headline":".."}]}`,
  });
  const screen = await judge(true, usable, myVotes);
  const promising = (screen.verdicts ?? []).filter((v) => PUBLISHABLE[v.relation] && (Number(v.confidence) || 0) >= 0.6);
  const r = promising.length
    ? await judge(false, usable.filter((c) => promising.some((p) => p.prior_id === c.id)), myVotes.filter((x) => promising.some((p) => p.vote_id === x.id)))
    : { verdicts: (screen.verdicts ?? []).map((v) => ({ ...v, confidence: Math.min(Number(v.confidence) || 0, 0.5) })) };

  let created = 0;
  for (const v of r.verdicts ?? []) {
    const p = v.prior_id ? usable.find((c) => c.id === v.prior_id) : null;
    const kv = v.vote_id ? myVotes.find((x) => x.id === v.vote_id) : null;
    if (!p && !kv) continue;
    const conf = Math.max(0, Math.min(1, Number(v.confidence) || 0));
    const row = { statement_id: st.id, prior_statement_id: p?.id ?? null, knesset_vote_id: kv?.id ?? null, relation: v.relation, confidence: conf, explanation: v.explanation, context_check: v.context_check };
    const { data: cmp, error } = p
      ? await sb.from("comparisons").upsert(row, { onConflict: "statement_id,prior_statement_id" }).select("id, content_id").single()
      : await sb.from("comparisons").insert(row).select("id, content_id").single();
    if (error || !cmp) continue;
    const section = PUBLISHABLE[v.relation];
    if (!section || cmp.content_id || conf < engine.min_confidence) continue;

    const pm = p ? ctx.get(p.id)?.media_items : null;
    const earlier = p
      ? `🔹 ${fmtDate(p.said_at)} – "${p.quote_text}"\nמקור: ${pm?.title ?? ""} ${pm?.original_url ?? ""}`
      : `🔹 ${fmtDate(kv.vote_date)} – הצבעה במליאת הכנסת: "${kv.title}" (${kv.subject ?? ""}). הצבעת הדובר: ${kv.result}\nמקור: המאגר הפתוח של הכנסת (הצבעה ${kv.knesset_vote_id})`;
    const body = `${v.explanation}\n\n${earlier}\n\n🔹 ${fmtDate(st.said_at)} – "${st.quote_text}"\nמקור: ${m.title} ${m.original_url ?? ""}\n\nבדיקת הקשר: ${v.context_check}\n\n* ${m.metadata?.knesset_doc ? "התאריך הוא תאריך הישיבה לפי פרוטוקול הכנסת" : "תאריכי ההתבטאויות הם תאריכי פרסום הסרטונים"}. הדובר: ${speaker?.name ?? "?"}.`;
    const canRender = !!p && engine.auto_render && m.editable && m.storage_path && pm?.editable && pm?.storage_path;
    const srcRows: any[] = [{ media_id: m.id, statement_id: st.id, url: m.original_url ?? null, note: "התבטאות חדשה" }];
    if (p) srcRows.unshift({ media_id: ctx.get(p.id)!.media_id, statement_id: p.id, url: pm?.original_url ?? null, note: "התבטאות קודמת" });
    else srcRows.unshift({ url: `https://knesset.gov.il/OdataV4/ParliamentInfo/KNS_PlenumVote(${kv.knesset_vote_id})`, note: `הצבעה בכנסת: ${kv.title}` });
    const contentId = await createContent({
      section, category: categoryForRelation(v.relation), title: `${speaker?.name ?? ""}: ${v.headline}`.trim(), body, sensitivity: "political", status: "pending_review",
      requires_review: true, comparison_id: cmp.id, render_status: canRender ? "queued" : "not_allowed", format: canRender ? "video" : "message",
    }, srcRows, `${speaker?.name ?? ""} ${v.headline} ${st.quote_text} ${p?.quote_text ?? kv?.title ?? ""}`);
    if (!contentId) continue;
    const content = { id: contentId };
    await sb.from("comparisons").update({ content_id: content.id }).eq("id", cmp.id);
    await log("comparison_found", "content_items", content.id, { title: v.headline, relation: v.relation, confidence: conf });
    created++;
    if (canRender) await enqueueRender(content.id);
    else await notify("ממתין לאישור: " + v.headline, `${speaker?.name ?? ""} · ${p ? "השוואה חדשה (ניתוח בלבד, בלי עריכת וידאו)" : "התבטאות מול הצבעה בכנסת"}`);
  }
  return created;
}

// ---------------------------------------------------------------- current news
/** One highlight per fresh source: the most newsworthy on-record statement, with its original source. */
async function newsHighlight(m: any, sts: any[], enqueueRender: (contentId: string) => Promise<void>) {
  const mix = await setting<any>("content_mix");
  const fresh = m.published_at && Date.now() - new Date(m.published_at).getTime() < 48 * 3600_000;
  if (!fresh) return 0;
  const best = sts.filter((s) => s.speaker_id && !s.speaker_uncertain && (s.newsworthiness ?? 0) >= (mix?.min_news_score ?? 0.75))
    .sort((a, b) => (b.newsworthiness ?? 0) - (a.newsworthiness ?? 0))[0];
  if (!best) return 0;
  const { data: sp } = await sb.from("speakers").select("name").eq("id", best.speaker_id).single();
  const official = !!m.metadata?.knesset_doc;
  const canRender = !official && m.editable && m.storage_path;
  const body = `🎙️ ${sp?.name ?? ""} · ${fmtDate(m.published_at)}\n«${best.quote_text}»\n\n${best.normalized ?? ""}\n\nמקור: ${m.title}${m.original_url ? `\n${m.original_url}` : ""}`;
  const id = await createContent({
    section: "breaking", category: "news", title: `${sp?.name ?? ""}: ${best.normalized ?? best.quote_text}`.slice(0, 300), body,
    sensitivity: "political", status: "pending_review", requires_review: true, format: canRender ? "video" : "message", render_status: canRender ? "queued" : "not_allowed",
  }, [{ media_id: m.id, statement_id: best.id, url: m.original_url ?? null, note: official ? "פרוטוקול הכנסת" : "המקור" }], `${sp?.name ?? ""} ${best.normalized ?? ""} ${best.quote_text}`);
  if (!id) return 0;
  if (canRender) await enqueueRender(id);
  else await notify("ממתין לאישור: חדשות", `${sp?.name ?? ""}: ${(best.normalized ?? best.quote_text).slice(0, 90)}`);
  return 1;
}

// ---------------------------------------------------------------- main
export async function analyzeMedia(mediaId: string, enqueueRender: (contentId: string) => Promise<void>) {
  const { data: m } = await sb.from("media_items").select("*, sources(name, video_editable)").eq("id", mediaId).single();
  if (!m) return;
  return pipelineCtx.run({ pipeline: m.kind === "article" ? "text" : "video" }, () => analyzeInner(m, enqueueRender));
}

async function analyzeInner(m: any, enqueueRender: (contentId: string) => Promise<void>) {
  m.source_name = m.sources?.name;
  const engine = await setting<Engine>("engine");
  const manual = !!m.metadata?.manual;
  try {
    // fill YouTube metadata for pasted links
    const yid = youtubeId(m.original_url ?? "");
    if (yid && (!m.duration_sec || !m.metadata?.youtube_id)) {
      const meta = (await youtubeMeta([yid]))[yid];
      if (!meta) throw new Error("הסרטון לא נמצא ביוטיוב או שאינו ציבורי");
      const patch: any = { duration_sec: meta.duration_sec, published_at: m.published_at ?? meta.published_at, description: meta.description?.slice(0, 4000), metadata: { ...m.metadata, youtube_id: yid, ...meta } };
      if (!m.title || m.title === m.original_url) patch.title = meta.title;
      await sb.from("media_items").update(patch).eq("id", m.id);
      Object.assign(m, patch);
    }
    if (!manual && !m.metadata?.knesset_doc) {
      const { count } = await sb.from("transcripts").select("*", { count: "exact", head: true }).gte("created_at", new Date(Date.now() - 86400_000).toISOString());
      if ((count ?? 0) >= engine.max_analyses_per_day) { await setStatus(m.id, "budget_wait", "הגעה למכסת ניתוחים יומית"); return; }
      if (engine.triage) {
        await setStatus(m.id, "triage");
        const t = await triage(m);
        if (!t.relevant) { await setStatus(m.id, "skipped", t.reason); return; }
      }
    }
    await setStatus(m.id, "transcribing");
    const segs = await getTranscript(m);
    if (!segs.length) { await setStatus(m.id, "skipped", "לא נמצא דיבור בסרטון"); return; }
    await setStatus(m.id, "extracting");
    const sts = await extractStatements(m, segs);
    await setStatus(m.id, "comparing");
    let found = 0;
    for (const st of sts) if (st.speaker_id && !st.speaker_uncertain) found += await compare(m, st, enqueueRender);
    found += await newsHighlight(m, sts, enqueueRender);
    await setStatus(m.id, "done");
    await log("media_analyzed", "media_items", m.id, { title: m.title, statements: sts.length, comparisons: found });
  } catch (e) {
    if (e instanceof BudgetError) { await setStatus(m.id, "budget_wait", e.message); throw e; }
    if (e instanceof MissingKeyError) { await setStatus(m.id, "queued", e.message); throw e; }
    await setStatus(m.id, "failed", (e as Error).message.slice(0, 500));
    await log("analysis_failed", "media_items", m.id, { title: m.title, error: (e as Error).message.slice(0, 300) });
    throw e;
  }
}
