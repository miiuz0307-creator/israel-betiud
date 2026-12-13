import { NextResponse } from "next/server";
import { currentRole, mediaQueue } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Two test items (a message and a branded video card) to check the full chain: notification → approval → publishing → Groupush. */
export async function POST() {
  const { s, user, role } = await currentRole();
  if (!user || role !== "admin") return NextResponse.json({ error: "רק מנהל" }, { status: 403 });
  const q = mediaQueue();
  if (!q) return NextResponse.json({ error: "תור לא מוגדר" }, { status: 503 });
  const stamp = new Date().toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" });
  const { data: card } = await s.from("media_items").select("id").eq("generated", true).eq("metadata->>generated_for", "vote_card").order("created_at", { ascending: false }).limit(1).maybeSingle();
  const base = { section: "breaking", category: "news", sensitivity: "normal", status: "pending_review", requires_review: true, created_by: user.id };
  const { data: m, error } = await s.from("content_items").insert({ ...base, format: "message", title: `בדיקת הפצה ${stamp}`,
    body: `🧪 הודעת בדיקה – ישראל בתיעוד\nבודקים את שרשרת ההפצה: מערכת ← ערוץ השליטה ← Groupush ← קבוצת הניסיון.\n${stamp}` }).select("id").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  await s.from("content_sources").insert({ content_id: m.id, url: "https://main.knesset.gov.il", note: "קישור בדיקה" });
  const ids = [m.id];
  if (card) {
    const { data: v } = await s.from("content_items").insert({ ...base, format: "video", title: `בדיקת סרטון ${stamp}`, render_status: "done", outputs: [{ format: "vertical", media_id: card.id }], output_media_id: card.id,
      body: `🧪 סרטון בדיקה – ישראל בתיעוד\nכרטיס הצבעה מהמאגר הפתוח של הכנסת.\n${stamp}` }).select("id").single();
    if (v) { await s.from("content_sources").insert({ content_id: v.id, url: "https://knesset.gov.il/OdataV4/ParliamentInfo/KNS_PlenumVote(37689)", note: "המאגר הפתוח של הכנסת" }); ids.push(v.id); }
  }
  for (const id of ids) await q.add("notify_item", { contentId: id }, { removeOnComplete: true, removeOnFail: 20 });
  return NextResponse.json({ ok: true, ids });
}
