"use client";
import { useEffect, useState } from "react";
import { sb } from "@/lib/supabase";

function b64ToBytes(b64: string) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Bell button: subscribes this device to push notifications. */
export default function PushButton() {
  const [state, setState] = useState<"unsupported" | "off" | "on" | "denied" | "busy">("busy");

  useEffect(() => {
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return setState("unsupported");
      if (Notification.permission === "denied") return setState("denied");
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      setState(sub ? "on" : "off");
    })().catch(() => setState("unsupported"));
  }, []);

  async function enable() {
    setState("busy");
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") return setState(perm === "denied" ? "denied" : "off");
      const reg = await navigator.serviceWorker.ready;
      const { data: k } = await sb().from("settings").select("value").eq("key", "webpush_public_key").single();
      if (!k?.value) throw new Error("שרת העיבוד עדיין לא הכין מפתח התראות");
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(k.value as string) });
      const j = sub.toJSON() as any;
      const { data: u } = await sb().auth.getUser();
      const { error } = await sb().from("push_subscriptions").upsert({ user_id: u.user!.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }, { onConflict: "endpoint" });
      if (error) throw new Error(error.message);
      await fetch("/api/push-test", { method: "POST" });
      setState("on");
    } catch (e) { alert("הפעלת התראות נכשלה: " + (e as Error).message); setState("off"); }
  }

  if (state === "unsupported") return null;
  const label = state === "on" ? "התראות פעילות" : state === "denied" ? "התראות חסומות בדפדפן" : state === "busy" ? "…" : "הפעל התראות";
  return (
    <button className={`btn sm ${state === "on" ? "ghost" : "red"}`} style={{ marginInlineStart: "auto" }} disabled={state !== "off"} onClick={enable} title={state === "denied" ? "יש לאפשר התראות בהגדרות הדפדפן לאתר הזה" : ""}>
      🔔 {label}
    </button>
  );
}
