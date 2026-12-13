import * as webpush from "web-push";
import { sb, setIntegration, workerId } from "./sb.js";

let ready = false;

/** Load (or create once) the VAPID key pair. The private key lives only in worker_secrets (worker-only RLS). */
export async function initPush() {
  if (ready) return true;
  const { data } = await sb.from("worker_secrets").select("value").eq("key", "vapid").maybeSingle();
  let keys: { publicKey: string; privateKey: string };
  if (data?.value) keys = JSON.parse(data.value);
  else {
    keys = webpush.generateVAPIDKeys();
    const { error } = await sb.from("worker_secrets").insert({ key: "vapid", value: JSON.stringify(keys) });
    if (error) { console.error("vapid save failed", error.message); return false; }
  }
  await sb.from("settings").upsert({ key: "webpush_public_key", value: keys.publicKey, updated_at: new Date().toISOString() });
  webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:admin@israel-betiud.app", keys.publicKey, keys.privateKey);
  ready = true;
  return true;
}

/** Push a notification to every admin / reviewer device. */
export async function notify(title: string, body: string, url = "/approvals", roles = ["admin", "reviewer"], onlyUser?: string) {
  if (!(await initPush())) return;
  let qy = sb.from("push_subscriptions").select("id, endpoint, p256dh, auth, user_id");
  if (onlyUser) qy = qy.eq("user_id", onlyUser);
  const { data: subs } = await qy;
  if (!subs?.length) return;
  const { data: profs } = await sb.from("profiles").select("id, role").in("id", [...new Set(subs.map((s) => s.user_id))]);
  const allowed = new Set((profs ?? []).filter((p) => onlyUser || roles.includes(p.role)).map((p) => p.id));
  let ok = 0, fail = "";
  for (const s of subs.filter((s) => allowed.has(s.user_id))) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title, body, url }), { TTL: 86400, urgency: "high" });
      ok++;
    } catch (e: any) {
      if (e.statusCode === 404 || e.statusCode === 410) await sb.from("push_subscriptions").delete().eq("id", s.id);
      else fail = `${e.statusCode ?? ""} ${e.body ?? e.message}`;
    }
  }
  if (ok) await setIntegration("webpush", true);
  else if (fail) await setIntegration("webpush", false, fail);
}

/** Alert the admin about a fault or anomaly; the same key is sent at most once every few hours. */
export async function alert(key: string, title: string, body: string, url = "/activity", everyHours = 3) {
  try {
    const { data } = await sb.from("settings").select("value").eq("key", "alert_state").single();
    const st = (data?.value ?? {}) as Record<string, string>;
    if (st[key] && Date.now() - new Date(st[key]).getTime() < everyHours * 3600_000) return;
    st[key] = new Date().toISOString();
    for (const k of Object.keys(st)) if (Date.now() - new Date(st[k]).getTime() > 48 * 3600_000) delete st[k];
    await sb.from("settings").update({ value: st, updated_at: new Date().toISOString() }).eq("key", "alert_state");
    await sb.from("activity_log").insert({ actor_id: workerId, action: "alert", entity: "system", entity_id: key, details: { title: `${title}: ${body}`.slice(0, 300) } });
    await notify(`⚠️ ${title}`, body, url, ["admin"]);
  } catch (e) { console.error("alert failed", (e as Error).message); }
}
