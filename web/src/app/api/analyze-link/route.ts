import { NextResponse } from "next/server";
import { currentRole, mediaQueue } from "@/lib/server";

export const dynamic = "force-dynamic";

const ytId = (u: string) => u.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/)?.[1] ?? null;
const EDITABLE_RIGHTS = ["authorized", "licensed", "public_domain"];

/** Paste any link: YouTube → analysis by viewing (no download); direct video file → ingest then analyze. */
export async function POST(req: Request) {
  const { s, user, role } = await currentRole();
  if (!user || !role || !["editor", "admin"].includes(role)) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const b = (await req.json().catch(() => ({}))) as { url?: string; title?: string; rights?: string; rightsNotes?: string; sourceId?: string; publishedAt?: string };
  let url = (b.url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) return NextResponse.json({ error: "קישור לא תקין" }, { status: 400 });
  const q = mediaQueue();
  if (!q) return NextResponse.json({ error: "תור העיבוד לא מוגדר" }, { status: 503 });

  const yid = ytId(url);
  if (yid) url = `https://www.youtube.com/watch?v=${yid}`;
  const directFile = !yid;
  const rights = b.rights ?? "unknown";
  const editable = directFile && EDITABLE_RIGHTS.includes(rights);

  const { data: m, error } = await s.from("media_items").insert({
    title: b.title || url, original_url: url, source_id: b.sourceId || null, kind: "video",
    published_at: b.publishedAt ? new Date(b.publishedAt).toISOString() : null,
    status: yid ? "ready" : "received", editable, rights: yid ? "restricted" : rights,
    rights_notes: yid ? "יוטיוב – ניתוח בצפייה בלבד, ללא הורדה" : b.rightsNotes || null,
    analysis_status: "queued", created_by: user.id, metadata: { manual: true, ...(yid ? { youtube_id: yid } : {}) },
  }).select("id").single();
  if (error) return NextResponse.json({ error: error.message.includes("url_hash") ? "הקישור הזה כבר נמצא בארכיון" : error.message }, { status: 409 });

  const opts = { attempts: 3, backoff: { type: "exponential" as const, delay: 30_000 }, removeOnComplete: 1000, removeOnFail: 2000, priority: 1 };
  if (yid) await q.add("analyze", { mediaId: m.id }, { ...opts, jobId: `analyze-${m.id}` });
  else await q.add("ingest", { mediaId: m.id }, { ...opts, jobId: `ingest-${m.id}` });

  await s.from("activity_log").insert({ actor_id: user.id, action: "link_submitted", entity: "media_items", entity_id: m.id, details: { title: b.title || url, editable } });
  return NextResponse.json({ ok: true, mediaId: m.id, mode: yid ? "youtube_analysis" : editable ? "file_editable" : "file_analysis" });
}
