import { NextResponse } from "next/server";
import { currentRole } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Check the publishing bot and that it can post in the control channel (sends one short test line). */
export async function POST(req: Request) {
  const { s, user, role } = await currentRole();
  if (!user || role !== "admin") return NextResponse.json({ error: "רק מנהל" }, { status: 403 });
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return NextResponse.json({ error: "TELEGRAM_BOT_TOKEN לא מוגדר בשרת" }, { status: 400 });
  const { chatId } = (await req.json().catch(() => ({}))) as { chatId?: string };
  const api = (m: string, b: object) => fetch(`https://api.telegram.org/bot${token}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
  const me = await api("getMe", {});
  if (!me.ok) return NextResponse.json({ error: `הבוט לא תקין: ${me.description}` }, { status: 400 });
  if (!chatId) return NextResponse.json({ ok: true, bot: me.result.username });
  const chat = await api("getChat", { chat_id: chatId });
  if (!chat.ok) return NextResponse.json({ error: `הבוט לא רואה את הערוץ: ${chat.description}. ודא שהוספת את @${me.result.username} כמנהל בערוץ.` }, { status: 400 });
  const sent = await api("sendMessage", { chat_id: chatId, text: "✅ בדיקת חיבור – ישראל בתיעוד. (הודעת בדיקה, אפשר למחוק)" });
  if (!sent.ok) return NextResponse.json({ error: `לא הצלחתי לפרסם בערוץ: ${sent.description}` }, { status: 400 });
  await s.from("integrations").update({ status: "tested_ok", last_tested_at: new Date().toISOString(), last_error: null }).eq("key", "telegram");
  return NextResponse.json({ ok: true, bot: me.result.username, title: chat.result.title });
}
