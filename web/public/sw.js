// Service worker: installable PWA + push notifications. Never caches data.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: "ישראל בתיעוד", body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "ישראל בתיעוד", {
    body: d.body || "", icon: "/icon.svg", badge: "/icon.svg", dir: "rtl", lang: "he",
    data: { url: d.url || "/approvals" }, tag: d.tag, renotify: !!d.tag,
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/";
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) { if ("focus" in c) { await c.navigate(url); return c.focus(); } }
    return self.clients.openWindow(url);
  })());
});
