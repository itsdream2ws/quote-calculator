// Lets phones and laptops install the app, and opens it when the connection is poor.
// Asks the server first, past the browser's own 10 minute copy (files with ?v= get a new address instead). Invoices are never stored here.
const CACHE = 'invoices-v16';
self.addEventListener('install', () => self.skipWaiting());
// Copies of the app from before version 14 couldn't update themselves, so any that are still open are reloaded once.
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  const past = (await caches.keys()).filter((k) => /^invoices-v\d+$/.test(k) && k !== CACHE);
  await Promise.all(past.map((k) => caches.delete(k)));
  await clients.claim();
  if (!past.some((k) => Number(k.slice(10)) < 14)) return;
  for (const c of await clients.matchAll({ type: 'window' })) if (!/pay\.html/.test(c.url)) c.navigate(c.url).catch(() => {});
})()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.endsWith('/pay.html')) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try { const r = await fetch(e.request, url.searchParams.has('v') ? {} : { cache: 'no-cache' }); if (r.ok) cache.put(e.request, r.clone()); return r; }
    catch (err) { const hit = await cache.match(e.request, { ignoreSearch: true }); if (hit) return hit; throw err; }
  })());
});
