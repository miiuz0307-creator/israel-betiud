import { NextResponse } from "next/server";
import { currentRole, engineQueue, renderQueue } from "@/lib/server";

export const dynamic = "force-dynamic";

/** "הפגנות הימין": run research now, or make an AI illustration for an uploaded request. Both go through the worker's caps. */
export async function POST(req: Request) {
  const { s, user, role } = await currentRole();
  if (!user || !role || !["admin", "editor"].includes(role)) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const b = (await req.json().catch(() => ({}))) as { action?: string; mediaId?: string };
  const { data: k } = await s.from("settings").select("value").eq("key", "kill_switch").single();
  if ((k?.value as any)?.active) return NextResponse.json({ error: "עצירת החירום פעילה" }, { status: 409 });
  if (b.action === "research") {
    const q = engineQueue(); if (!q) return NextResponse.json({ error: "התור לא זמין" }, { status: 503 });
    await q.add("rp_research_now", {}, { removeOnComplete: true, removeOnFail: 50, attempts: 1 });
  } else if (b.action === "illustrate" && b.mediaId) {
    const q = renderQueue(); if (!q) return NextResponse.json({ error: "התור לא זמין" }, { status: 503 });
    await q.add("rp_illustrate", { mediaId: b.mediaId }, { jobId: `ill-${b.mediaId}`, removeOnComplete: true, removeOnFail: 50, attempts: 1 });
  } else return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  await s.from("activity_log").insert({ actor_id: user.id, action: `rp_${b.action}`, entity: "rp_stories", details: { title: b.action === "research" ? "הופעל מחקר ידני" : "התבקש איור AI" } });
  return NextResponse.json({ ok: true });
}
