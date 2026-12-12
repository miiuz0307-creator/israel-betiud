import { NextResponse } from "next/server";
import { currentRole, mediaQueue } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Re-run analysis for an existing media item. */
export async function POST(req: Request) {
  const { s, user, role } = await currentRole();
  if (!user || !role || !["editor", "admin"].includes(role)) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const { mediaId } = (await req.json().catch(() => ({}))) as { mediaId?: string };
  const q = mediaQueue();
  if (!q || !mediaId) return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  const { data: m } = await s.from("media_items").select("id, metadata").eq("id", mediaId).single();
  if (!m) return NextResponse.json({ error: "לא נמצא" }, { status: 404 });
  await s.from("media_items").update({ analysis_status: "queued", analysis_error: null, metadata: { ...(m.metadata ?? {}), manual: true } }).eq("id", mediaId);
  await q.remove(`analyze-${mediaId}`).catch(() => {});
  await q.add("analyze", { mediaId }, { attempts: 3, backoff: { type: "exponential", delay: 30_000 }, removeOnComplete: 1000, removeOnFail: 2000, priority: 1, jobId: `analyze-${mediaId}` });
  return NextResponse.json({ ok: true });
}
