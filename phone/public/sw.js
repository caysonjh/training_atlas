// Keeps the app and your last downloaded atlas on the phone, so both open
// without a signal. Map backgrounds still need a connection.
//
// Each version is saved whole, in a cache of its own, before it is used. Until
// then the phone keeps opening the version it already has, so an update that
// arrives on a weak signal can't leave half an app.

// Both filled in by the build (see build/offline.ts).
const VERSION = "dev";
const FILES = [];

const PREFIX = "atlas-shell-";
const SHELL = PREFIX + VERSION;
const DATA = "atlas-data";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      // All or nothing: if one file fails, none are saved and the browser tries again later.
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "no-cache" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => {
        // An atlas that is open right now still runs the version before this one, and may need its files.
        const before = names.filter((name) => name.startsWith(PREFIX) && name !== SHELL).at(-1);
        return Promise.all(
          names.filter((name) => name !== SHELL && name !== DATA && name !== before).map((name) => caches.delete(name)),
        );
      })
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

async function savedFirst(request) {
  const cache = await caches.open(SHELL);
  const saved =
    (await cache.match(request.mode === "navigate" ? "./" : request)) ??
    // Only files named after their contents may come from another version.
    (new URL(request.url).pathname.startsWith("/assets/") ? await caches.match(request) : undefined);
  return saved ?? fetch(request);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname === "/api/atlas") event.respondWith(networkFirst(request, DATA));
  else if (url.pathname.startsWith("/api/")) return;
  else event.respondWith(savedFirst(request));
});
