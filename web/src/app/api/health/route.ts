import { NextResponse } from "next/server";
import { redisConn } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function GET() {
  let redis = "not_configured";
  const c = redisConn();
  if (c) {
    try {
      redis = (await c.ping()) === "PONG" ? "ok" : "error";
    } catch (e) {
      redis = "error: " + (e as Error).message;
    }
  }
  return NextResponse.json({ ok: true, service: "israel-betiud-web", redis, time: new Date().toISOString() });
}
