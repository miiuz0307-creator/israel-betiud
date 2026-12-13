import { sb, setting, log } from "./sb.js";
import { embed, vec, BudgetError, MissingKeyError } from "./ai.js";
import { notify } from "./notify.js";

/**
 * The single entry point for new content. Before anything reaches the approval queue it is compared
 * (by meaning) with everything created in the last few days; the same event from a similar angle is not created again.
 */
export async function createContent(row: Record<string, any>, sources: Record<string, any>[], dedupeText: string): Promise<string | null> {
  const mix = await setting<any>("content_mix", 60_000);
  let embedding: string | undefined;
  try {
    const [v] = await embed([dedupeText.slice(0, 4000)], "embed_content");
    embedding = vec(v);
    const { data: hits } = await sb.rpc("match_content", { q: embedding, p_days: mix?.dedupe_days ?? 5, p_min: mix?.dedupe_similarity ?? 0.86 });
    const hit = (hits ?? [])[0] as any;
    if (hit) {
      await log("duplicate_skipped", "content_items", hit.id, { title: `לא נוצר שוב: "${row.title}" דומה ל-"${hit.title}" (${Math.round(hit.similarity * 100)}%)` });
      return null;
    }
  } catch (e) {
    if (!(e instanceof BudgetError || e instanceof MissingKeyError)) throw e; // no embedding → exact keys still protect
  }
  const { data, error } = await sb.from("content_items").insert({ ...row, ...(embedding ? { embedding } : {}) }).select("id").single();
  if (error) { if (/dedupe_key/.test(error.message)) return null; throw new Error(error.message); }
  if (sources.length) await sb.from("content_sources").insert(sources.map((s) => ({ ...s, content_id: data.id })));
  if (row.render_status !== "queued") {
    const kind = row.format === "video" ? "סרטון" : "הודעה";
    await notify(`${kind} חדש${row.format === "video" ? "" : "ה"} לאישור`, String(row.title).slice(0, 120), `/item/${data.id}`);
  }
  return data.id as string;
}

export const categoryForRelation = (r: string) =>
  r.startsWith("promise_") || r === "public_work" ? "promise" : "comparison";
