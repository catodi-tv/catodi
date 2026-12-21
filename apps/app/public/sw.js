// The app shell offline (products/video/downloads/spec.md "Offline"): pages and the app's files come from the
// network when it answers and from this cache when it does not, so the app opens on Downloads without the server.
// The API, capability links (/s/) and media are never cached here; downloads live in OPFS (src/device.web.ts).
const CACHE = "catodi-shell";
const NEVER = /^\/(api|s|link|mcp|tv)(\/|$)/;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || NEVER.test(url.pathname)) return;
  // Every app page is the same index.html: kept under "/".
  const key = req.mode === "navigate" ? "/" : req;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy)));
        }
        return res;
      })
      .catch(async () => (await caches.match(key)) ?? Response.error()),
  );
});
