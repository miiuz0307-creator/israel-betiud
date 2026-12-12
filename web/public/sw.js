// Minimal service worker so the admin app is installable as a PWA.
// It never caches API or data responses – everything stays live.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
