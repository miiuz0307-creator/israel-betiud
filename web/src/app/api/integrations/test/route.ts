import { NextResponse } from "next/server";
import { currentRole, redisConn } from "@/lib/server";

export const dynamic = "force-dynamic";

type Result = { ok: boolean; detail: string };

async function testKey(key: string): Promise<Result | null> {
  switch (key) {
    case "redis": {
      const c = redisConn();
      if (!c) return { ok: false, detail: "REDIS_URL לא מוגדר" };
      const pong = await c.ping();
      return { ok: pong === "PONG", detail: `PING → ${pong}` };
    }
    case "claude": {
      const k = process.env.ANTHROPIC_API_KEY;
      if (!k) return { ok: false, detail: "ANTHROPIC_API_KEY לא מוגדר" };
      const r = await fetch("https://api.anthropic.com/v1/models", {
        headers: { "x-api-key": k, "anthropic-version": "2023-06-01" },
      });
      return { ok: r.ok, detail: `HTTP ${r.status}` };
    }
    case "gemini": {
      const k = process.env.GEMINI_API_KEY;
      if (!k) return { ok: false, detail: "GEMINI_API_KEY לא מוגדר" };
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
        headers: { "x-goog-api-key": k },
      });
      return { ok: r.ok, detail: `HTTP ${r.status}` };
    }
    case "transcription": {
      const k = process.env.OPENAI_API_KEY;
      if (!k) return { ok: false, detail: "OPENAI_API_KEY לא מוגדר (או שרת ivrit.ai)" };
      const r = await fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${k}` } });
      return { ok: r.ok, detail: `HTTP ${r.status}` };
    }
    case "telegram": {
      const k = process.env.TELEGRAM_BOT_TOKEN;
      if (!k) return { ok: false, detail: "TELEGRAM_BOT_TOKEN לא מוגדר" };
      const r = await fetch(`https://api.telegram.org/bot${k}/getMe`);
      return { ok: r.ok, detail: `HTTP ${r.status}` };
    }
    case "youtube": {
      const k = process.env.YOUTUBE_API_KEY;
      if (!k) return { ok: false, detail: "YOUTUBE_API_KEY לא מוגדר" };
      const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=id&id=dQw4w9WgXcQ&key=${k}`);
      return { ok: r.ok, detail: `HTTP ${r.status}` };
    }
    default:
      return null;
  }
}

export async function POST(req: Request) {
  const { s, user, role } = await currentRole();
  if (!user || role !== "admin") return NextResponse.json({ error: "רק מנהל יכול לבדוק חיבורים" }, { status: 403 });
  const { key } = (await req.json().catch(() => ({}))) as { key?: string };
  if (!key) return NextResponse.json({ error: "חסר מפתח" }, { status: 400 });

  let res: Result | null;
  if (key === "supabase") {
    const { error } = await s.from("settings").select("key").limit(1);
    res = { ok: !error, detail: error ? error.message : "שאילתה הצליחה" };
  } else {
    try { res = await testKey(key); } catch (e) { res = { ok: false, detail: (e as Error).message }; }
  }
  if (!res) return NextResponse.json({ error: "החיבור הזה נבדק על ידי שרת העיבוד או טרם נבנה" }, { status: 400 });

  const notConfigured = res.detail.includes("לא מוגדר");
  await s.from("integrations").update({
    status: res.ok ? "tested_ok" : notConfigured ? "not_configured" : "failed",
    last_tested_at: new Date().toISOString(),
    last_error: res.ok ? null : res.detail,
  }).eq("key", key);
  await s.from("activity_log").insert({ actor_id: user.id, action: "integration_test", entity: "integrations", entity_id: key, details: res });
  return NextResponse.json(res);
}
