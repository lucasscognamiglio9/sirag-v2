const CACHE_NAME = "sirag-v2-offline-v5";

const PRECACHE_ASSETS = [
  "/",
  "/manifest.webmanifest",
  "/models/yolo11n.onnx",
  "/models/cow.obj",
  "/ort/ort-wasm-simd-threaded.wasm",
  "/ort/ort-wasm-simd-threaded.mjs",
  "/ort/ort-wasm-simd-threaded.jsep.wasm",
  "/ort/ort-wasm-simd-threaded.jsep.mjs",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        PRECACHE_ASSETS.map((asset) =>
          cache.add(asset).catch(() => {
            // Skip if an individual asset fails during install; runtime fetch caches it
          }),
        ),
      ),
    ),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept Next.js dev chunks on localhost so live CSS/JS never goes stale
  if (url.hostname === "localhost" && url.pathname.startsWith("/_next/")) {
    return;
  }

  // Cache-first for heavy immutable ML/3D assets (100% offline-ready in field)
  if (url.pathname.startsWith("/models/") || url.pathname.startsWith("/ort/")) {
    event.respondWith(
      caches.match(event.request).then(
        (cached) =>
          cached ||
          fetch(event.request).then((resp) => {
            if (resp.ok) {
              const copy = resp.clone();
              caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
            }
            return resp;
          }),
      ),
    );
    return;
  }

  // Network-first with full offline cache fallback for pages, CSS, and JS bundles
  event.respondWith(
    fetch(event.request)
      .then((resp) => {
        if (resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
        }
        return resp;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        if (event.request.mode === "navigate") {
          const home = await caches.match("/");
          if (home) return home;
        }
        return Response.error();
      }),
  );
});
