/* BWD Meeting Hub — service worker for installing the app (PWA).
 * Privacy rule: this worker caches ONLY public, static files listed in SHELL.
 * It never caches meeting data, Supabase responses, signed URLs, PDFs or any
 * request to another origin. Pages are always loaded from the network so that
 * a new release appears immediately; the cached offline page is used only when
 * the network is unavailable.
 */
const CACHE = "bwd-meeting-hub-shell-v1";
const SHELL = [
  "./offline.html",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-32.png",
  "./manifest.webmanifest"
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith("bwd-meeting-hub-") && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Never touch other origins (Supabase, CDN, Google Fonts, Drive) or anything with credentials.
  if (url.origin !== self.location.origin) return;
  if (request.headers.has("authorization")) return;

  if (request.mode === "navigate") {
    // Network first, no caching of pages; fall back to the offline notice.
    event.respondWith(fetch(request).catch(() => caches.match("./offline.html")));
    return;
  }

  // Only the fixed shell files are served from cache; everything else goes to the network untouched.
  const shellPath = SHELL.map(path => new URL(path, self.location.href).pathname);
  if (shellPath.includes(url.pathname)) {
    event.respondWith(caches.match(request, {ignoreSearch: true}).then(hit => hit || fetch(request)));
  }
});
