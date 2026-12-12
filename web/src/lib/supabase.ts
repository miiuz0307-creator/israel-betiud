"use client";
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

export function sb(): SupabaseClient {
  if (!client) {
    client = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );
  }
  return client;
}

export async function logActivity(action: string, entity?: string, entityId?: string, details: Record<string, unknown> = {}) {
  const { data } = await sb().auth.getUser();
  if (!data.user) return;
  await sb().from("activity_log").insert({ actor_id: data.user.id, action, entity, entity_id: entityId, details });
}
