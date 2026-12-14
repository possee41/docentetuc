const CACHE = "docentetuc-v12";
const SHELL = ["/", "/manifest.webmanifest", "/brand/docentetuc-favicon.png", "/brand/docentetuc-icon-192.png", "/brand/docentetuc-icon-512.png", "/brand/docentetuc-maskable-512.png", "/brand/docentetuc-apple-touch.png", "/brand/docentetuc-notification-badge.png", "/brand/docentetuc-logo.webp", "/brand/docentetuc-logo-dark.webp", "/brand/docentetuc-icono.webp"];
self.addEventListener("install", (event) => event.waitUntil(caches.open(CACHE).then(async (cache) => {
  await Promise.all(SHELL.map(async (url) => {
    const response = await fetch(new Request(url, { cache: "reload" }));
    if (!response.ok) throw new Error(`No se pudo precargar ${url}`);
    await cache.put(url, response);
  }));
}).then(() => self.skipWaiting())));
self.addEventListener("activate", (event) => event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith("docentetuc-") && key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  event.respondWith(fetch(event.request, event.request.mode === "navigate" ? { signal: AbortSignal.timeout(15_000) } : undefined).then((response) => {
    if (response.ok) { const copy = response.clone(); event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy))); }
    return response;
  }).catch(async () => (await caches.match(event.request)) || (event.request.mode === "navigate" ? caches.match("/") : Response.error())));
});

self.addEventListener("push", (event) => {
  if (!event.data) return;
  let message;
  try { message = event.data.json(); } catch { message = { title: "DocenteTuc", body: event.data.text(), url: "/" }; }
  event.waitUntil(self.registration.showNotification(message.title || "DocenteTuc", {
    body: message.body || "Tenés una nueva alerta docente.",
    icon: "/brand/docentetuc-icon-192.png",
    badge: "/brand/docentetuc-notification-badge.png",
    tag: message.tag,
    data: { url: message.url || "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clients) => {
    const current = clients.find((client) => new URL(client.url).origin === self.location.origin);
    if (current) { if ("navigate" in current) await current.navigate(target); return current.focus(); }
    return self.clients.openWindow(target);
  }));
});
