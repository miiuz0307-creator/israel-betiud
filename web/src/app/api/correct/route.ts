import { NextResponse } from "next/server";
import { currentRole, mediaQueue } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Correct (edit) or remove a published item everywhere it went out. */
export async function POST(req: Request) {
  const { s, user, role } = await currentRole();
  if (!user || !role || !["admin", "reviewer"].includes(role)) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const { contentId, mode, note, body } = (await req.json().catch(() => ({}))) as { contentId?: string; mode?: "edit" | "delete"; note?: string; body?: string };
  if (!contentId || !mode || !note?.trim()) return NextResponse.json({ error: "חובה לבחור פעולה ולכתוב מה תוקן" }, { status: 400 });
  const q = mediaQueue();
  if (!q) return NextResponse.json({ error: "תור לא מוגדר" }, { status: 503 });
  const patch: Record<string, unknown> = { correction_note: note };
  if (mode === "edit" && body?.trim()) patch.body = body;
  if (mode === "delete") patch.status = "retracted";
  const { error } = await s.from("content_items").update(patch).eq("id", contentId);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  await q.add("correct", { contentId, mode, note }, { attempts: 3, backoff: { type: "exponential", delay: 10_000 }, priority: 1, removeOnComplete: 200, removeOnFail: 200 });
  await s.from("activity_log").insert({ actor_id: user.id, action: mode === "edit" ? "correction_requested" : "removal_requested", entity: "content_items", entity_id: contentId, details: { note } });
  return NextResponse.json({ ok: true });
}
