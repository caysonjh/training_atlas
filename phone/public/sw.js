// Keeps the app and your last downloaded atlas on the phone, so both open
// without a signal. Map backgrounds still need a connection.
const SHELL = "atlas-shell-v1";
const DATA = "atlas-data";
const SLOW_MS = 1500;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== SHELL && name !== DATA).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const saved = await cache.match(request);
    if (saved) return saved;
    throw error;
  }
}

// With one bar, a request can hang for a minute. Open what is saved instead, and
// let the request finish in the background for next time.
async function savedIfSlow(event) {
  const network = networkFirst(event.request, SHELL);
  event.waitUntil(network.catch(() => {}));
  const saved = await (await caches.open(SHELL)).match(event.request);
  if (!saved) return network;
  return Promise.race([network, new Promise((resolve) => setTimeout(resolve, SLOW_MS, saved))]);
}

async function cacheFirst(request) {
  const cache = await caches.open(SHELL);
  const saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname === "/api/atlas") event.respondWith(networkFirst(request, DATA));
  else if (url.pathname.startsWith("/api/")) return;
  else if (url.pathname.startsWith("/assets/")) event.respondWith(cacheFirst(request));
  else event.respondWith(savedIfSlow(event));
});
