// Lets phones and laptops install the app, and opens it when the connection is poor.
// Files with ?v= and the libraries come from this device at once, and are fetched again in the background. The page itself is
// always asked for first, past the browser's own 10 minute copy, so a new version shows straight away. Invoices are never stored here.
const CACHE = 'invoices-v35';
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
  if (!url.searchParams.has('v') && /\/(pay|shared|config)\.js$|\/styles\.css$/.test(url.pathname)) return; // the payment page's own files: straight from the site
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (url.searchParams.has('v') || url.pathname.includes('/vendor/')) {
      const hit = await cache.match(e.request), get = fetch(e.request, { cache: 'no-cache' }).then(async (r) => { if (r.ok) await cache.put(e.request, r.clone()); return r; });
      if (!hit) return get;
      e.waitUntil(get.catch(() => {})); return hit;
    }
    try { const r = await fetch(e.request, { cache: 'no-cache' }); if (r.ok) cache.put(e.request, r.clone()); return r; }
    catch (err) { const hit = await cache.match(e.request, { ignoreSearch: true }); if (hit) return hit; throw err; }
  })());
});
