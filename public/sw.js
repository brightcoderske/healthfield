// The app's offline screen and its notifications. It never stores pages, prices or anything
// personal, so what a customer sees always comes fresh from the website.
const CACHE = "healthfield-offline-1";
const OFFLINE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([new Request(OFFLINE, { cache: "reload" }), "/icons/icon-192.png"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith("healthfield-") && name !== CACHE) await caches.delete(name);
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

async function openPage(event) {
  try {
    const page = (await event.preloadResponse) || (await fetch(event.request));
    // The host's own error page (the website restarting) is replaced by ours.
    if ([502, 503, 504].includes(page.status)) return (await caches.match(OFFLINE)) || page;
    // Android treats a "not found" answer as an app fault, so the website's own page for it is shown as a normal page.
    if (page.status === 404) return new Response(page.body, { status: 200, headers: page.headers });
    return page;
  } catch (error) {
    const offline = await caches.match(OFFLINE);
    if (offline) return offline;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/icons/icon-192.png") {
    event.respondWith(fetch(event.request).catch(() => caches.match("/icons/icon-192.png")));
    return;
  }
  if (event.request.mode !== "navigate" || event.request.method !== "GET") return;
  // The back office is left exactly as it is.
  if (/^\/(admin|staff|pos|api)(\/|$)/.test(url.pathname)) return;
  event.respondWith(openPage(event));
});

self.addEventListener("push", (event) => {
  let note = {};
  try { note = event.data.json(); } catch { /* shown with the general text below */ }
  event.waitUntil(self.registration.showNotification(note.title || "Healthfield Pharmacy", {
    body: note.body || "You have an update.",
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    tag: note.tag || "healthfield",
    renotify: true,
    data: { path: typeof note.path === "string" && /^\/(?!\/)/.test(note.path) ? note.path : "/account" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.path || "/account", self.location.origin).href;
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: false });
    if (open) {
      try { await open.focus(); await open.navigate(target); return; } catch { /* open a fresh window instead */ }
    }
    await self.clients.openWindow(target);
  })());
});
