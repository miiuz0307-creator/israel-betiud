import { NextResponse } from "next/server";
import { currentRole, engineQueue } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Urgent: approve (if needed) and publish right now, outside the regular slots. */
export async function POST(req: Request) {
  const { s, user, role } = await currentRole();
  if (!user || !role || !["admin", "reviewer"].includes(role)) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const { contentId } = (await req.json().catch(() => ({}))) as { contentId?: string };
  const q = engineQueue();
  if (!q || !contentId) return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  const { data: c } = await s.from("content_items").select("status, render_status, approved_by, brand").eq("id", contentId).single();
  if (!c) return NextResponse.json({ error: "לא נמצא" }, { status: 404 });
  if (c.brand !== "israel_betiud") return NextResponse.json({ error: "פריט של \"הפגנות הימין\" לא מופץ אוטומטית – מורידים ומעלים לטיקטוק" }, { status: 409 });
  if (["queued", "rendering"].includes(c.render_status)) return NextResponse.json({ error: "הסרטון עדיין בעריכה" }, { status: 409 });
  if (!["pending_review", "approved", "scheduled"].includes(c.status)) return NextResponse.json({ error: "אי אפשר לפרסם פריט במצב הזה" }, { status: 409 });
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { status: "scheduled", slot_at: now, scheduled_at: now };
  if (!c.approved_by) { patch.approved_by = user.id; patch.approved_at = now; }
  const { error } = await s.from("content_items").update(patch).eq("id", contentId);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  await q.add("publish_now", { contentId }, { removeOnComplete: true, removeOnFail: 50 });
  await s.from("activity_log").insert({ actor_id: user.id, action: "publish_now", entity: "content_items", entity_id: contentId, details: {} });
  return NextResponse.json({ ok: true });
}
