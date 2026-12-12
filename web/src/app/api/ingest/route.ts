import { NextResponse } from "next/server";
import { currentRole, mediaQueue } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Queue a real processing job for a media item that was already uploaded or registered by URL. */
export async function POST(req: Request) {
  const { s, user, role } = await currentRole();
  if (!user || !role || !["editor", "admin"].includes(role)) {
    return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  }
  const { mediaId } = (await req.json().catch(() => ({}))) as { mediaId?: string };
  if (!mediaId) return NextResponse.json({ error: "חסר מזהה מדיה" }, { status: 400 });

  const { data: media, error: mErr } = await s.from("media_items").select("id,title").eq("id", mediaId).single();
  if (mErr || !media) return NextResponse.json({ error: "פריט המדיה לא נמצא" }, { status: 404 });

  const q = mediaQueue();
  if (!q) return NextResponse.json({ error: "תור העיבוד (Redis) לא מוגדר בשרת" }, { status: 503 });

  const { data: job, error } = await s
    .from("video_jobs")
    .insert({ type: "ingest", media_id: mediaId, status: "queued" })
    .select("id")
    .single();
  if (error || !job) return NextResponse.json({ error: error?.message ?? "שגיאה ביצירת משימה" }, { status: 500 });

  await q.add("ingest", { jobId: job.id, mediaId }, {
    jobId: job.id,
    attempts: 3,
    backoff: { type: "exponential", delay: 10_000 },
    removeOnComplete: 500,
    removeOnFail: 1000,
  });

  await s.from("activity_log").insert({
    actor_id: user.id, action: "media_queued", entity: "media_items", entity_id: mediaId,
    details: { title: media.title, job_id: job.id },
  });

  return NextResponse.json({ ok: true, jobId: job.id });
}
