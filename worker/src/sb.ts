import { createClient, SupabaseClient } from "@supabase/supabase-js";

export const env = (k: string) => {
  const v = process.env[k];
  if (!v) { console.error(`missing env ${k}`); process.exit(1); }
  return v;
};

export const sb: SupabaseClient = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
  auth: { persistSession: false, autoRefreshToken: true },
});

export let workerId = "";

export async function login() {
  const { data, error } = await sb.auth.signInWithPassword({ email: env("WORKER_EMAIL"), password: env("WORKER_PASSWORD") });
  if (error || !data.user) throw new Error(`worker login failed: ${error?.message}`);
  workerId = data.user.id;
  const { data: prof } = await sb.from("profiles").select("role").eq("id", workerId).single();
  if (prof?.role !== "worker") throw new Error(`service account role is "${prof?.role}" – must be "worker"`);
}

const cache = new Map<string, { at: number; v: unknown }>();
export async function setting<T = any>(key: string, maxAgeMs = 30_000): Promise<T> {
  const c = cache.get(key);
  if (c && Date.now() - c.at < maxAgeMs) return c.v as T;
  const { data } = await sb.from("settings").select("value").eq("key", key).single();
  cache.set(key, { at: Date.now(), v: data?.value });
  return data?.value as T;
}
export async function saveSetting(key: string, value: unknown) {
  cache.delete(key);
  await sb.from("settings").upsert({ key, value, updated_at: new Date().toISOString() });
}

export async function log(action: string, entity: string | null, entityId: string | null, details: Record<string, unknown> = {}) {
  await sb.from("activity_log").insert({ actor_id: workerId, action, entity, entity_id: entityId, details });
}

export async function setIntegration(key: string, ok: boolean, err?: string) {
  if (!ok) {
    const { data: prev } = await sb.from("integrations").select("display_name, status").eq("key", key).single();
    if (prev?.status !== "failed") { const { alert } = await import("./notify.js"); await alert(`integration-${key}`, `תקלה בחיבור: ${prev?.display_name ?? key}`, (err ?? "").slice(0, 200), "/settings"); }
  }
  await sb.from("integrations").update({
    status: ok ? "tested_ok" : "failed", last_tested_at: new Date().toISOString(), last_error: ok ? null : (err ?? "").slice(0, 500),
  }).eq("key", key);
}
