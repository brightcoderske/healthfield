// The app's offline screen and its notifications. It never stores pages, prices or anything
// personal, so what a customer sees always comes fresh from the website.
//
// On a computer used as a till it also opens the till without internet. The till saves its own page and
// files in TILL (app/pos/till-connection.ts); a device that never opened the till has no such store, and
// for it nothing here changes.
const CACHE = "healthfield-offline-1";
const OFFLINE = "/offline.html";
const TILL = "healthfield-till";
const TILL_PAGES = ["/pos", "/staff/sales", "/admin/walk-in-sales"];
const TILL_FILES = ["/healthfield-logo-clean.png", "/healthfield-icon.png", "/pos.webmanifest", "/icons/pos-192.png"];

// Asked once and remembered, so that files are not held up on every request.
let tillSaved;
const isTill = () => (tillSaved ??= caches.has(TILL).catch(() => false));
self.addEventListener("message", (event) => { if (event.data === "till-saved") tillSaved = Promise.resolve(true); });

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([new Request(OFFLINE, { cache: "reload" }), "/icons/icon-192.png"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith("healthfield-") && name !== CACHE && name !== TILL) await caches.delete(name);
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

const fromTill = async (path) => (await isTill()) ? (await caches.open(TILL)).match(path) : undefined;

/** The till: from the website when it answers in time, else the saved one. */
async function openTill(event, path) {
  const fresh = (async () => (await event.preloadResponse) || fetch(event.request))();
  const saved = await fromTill("/pos").catch(() => undefined);
  if (!saved) return fresh;
  const page = await Promise.race([fresh.catch(() => null), new Promise((resolve) => setTimeout(resolve, 8000, null))]);
  if (page && page.status < 500) return page;
  return path === "/pos" ? saved : Response.redirect("/pos", 302);
}

/** A file whose name changes with its contents, so the saved one is always the right one. */
const openFile = async (event, path) => (await fromTill(path).catch(() => undefined)) || fetch(event.request);

/** Signing out clears the shop's figures off this computer. Sales the server does not have yet stay. */
async function signOut(event) {
  let answer;
  try { answer = await fetch(event.request); } catch (error) {
    // The app asks in the background and has to hear that it failed.
    const offline = event.request.mode === "navigate" && await caches.match(OFFLINE);
    if (offline) return offline;
    throw error;
  }
  if (answer.ok || answer.type === "opaqueredirect") await clearTill().catch(() => undefined);
  return answer;
}
function clearTill() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(TILL);
    // Not a till: opening would make an empty store, so that is called off.
    request.onupgradeneeded = () => request.transaction.abort();
    request.onerror = () => resolve();
    request.onsuccess = () => {
      const database = request.result;
      const work = database.transaction(["kept", "sales"], "readwrite");
      work.objectStore("kept").clear();
      work.objectStore("sales").openCursor().onsuccess = ({ target: { result: cursor } }) => {
        if (!cursor) return;
        // A code still being checked stays too: it says nothing about the customer, and may need correcting.
        if (cursor.value.status === "SENT" && cursor.value.paid !== false) cursor.delete();
        cursor.continue();
      };
      work.oncomplete = () => { database.close(); resolve(); };
      work.onabort = () => { database.close(); reject(work.error); };
    };
  });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/icons/icon-192.png") {
    event.respondWith(fetch(event.request).catch(() => caches.match("/icons/icon-192.png")));
    return;
  }
  if (url.pathname === "/api/auth/logout" && event.request.method === "POST") return event.respondWith(signOut(event));
  if (event.request.method !== "GET") return;
  if (url.pathname.startsWith("/_next/static/") || TILL_FILES.includes(url.pathname)) return event.respondWith(openFile(event, url.pathname));
  if (event.request.mode !== "navigate") return;
  if (TILL_PAGES.includes(url.pathname)) return event.respondWith(openTill(event, url.pathname));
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
