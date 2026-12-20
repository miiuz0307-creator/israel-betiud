import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { Queue } from "bullmq";
import { Redis as IORedis } from "ioredis";

export async function serverSb() {
  const store = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => store.getAll(),
        setAll: (list) => {
          try { list.forEach(({ name, value, options }) => store.set(name, value, options)); } catch { /* read-only in some contexts */ }
        },
      },
    }
  );
}

/** Returns the signed-in user's role or null */
export async function currentRole() {
  const s = await serverSb();
  const { data: { user } } = await s.auth.getUser();
  if (!user) return { s, user: null, role: null as string | null };
  const { data } = await s.from("profiles").select("role").eq("id", user.id).single();
  return { s, user, role: (data?.role as string) ?? null };
}

let queue: Queue | null = null;
let redis: IORedis | null = null;
export function redisConn(): IORedis | null {
  if (!process.env.REDIS_URL) return null;
  if (!redis) redis = new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null, family: 0 });
  return redis;
}
export function mediaQueue(): Queue | null {
  const conn = redisConn();
  if (!conn) return null;
  if (!queue) queue = new Queue("media", { connection: conn });
  return queue;
}

let engineQ: Queue | null = null;
export function engineQueue(): Queue | null {
  const conn = redisConn();
  if (!conn) return null;
  if (!engineQ) engineQ = new Queue("engine", { connection: conn });
  return engineQ;
}

let renderQ: Queue | null = null;
export function renderQueue(): Queue | null {
  const conn = redisConn();
  if (!conn) return null;
  if (!renderQ) renderQ = new Queue("render", { connection: conn });
  return renderQ;
}
