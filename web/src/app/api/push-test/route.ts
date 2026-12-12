import { NextResponse } from "next/server";
import { currentRole, mediaQueue } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Ask the worker to send a test push to the caller's devices (keys live only on the worker). */
export async function POST() {
  const { user, role } = await currentRole();
  if (!user || !role || role === "pending") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const q = mediaQueue();
  if (!q) return NextResponse.json({ error: "תור לא מוגדר" }, { status: 503 });
  await q.add("push_test", { userId: user.id }, { removeOnComplete: true, removeOnFail: 50, priority: 1 });
  return NextResponse.json({ ok: true });
}
