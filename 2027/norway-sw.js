// Norway trip offline cache.
// Published next to norway.html as 2027/norway-sw.js (scope: /2027/).
// Strategy for the page itself: network-first with a short timeout, so a
// fresh version wins whenever GitHub Pages is reachable, and the last
// successfully downloaded version is served when there is no network, the
// network hangs (airport captive portals), or GitHub Pages is unreachable.
const CACHE = 'norway-offline-v1'
const PAGE = new URL('norway.html', self.registration.scope).href
const META = new URL('__norway_cached_at__', self.registration.scope).href
const NETWORK_TIMEOUT_MS = 3500

async function putPage(cache, response) {
  await cache.put(PAGE, response.clone())
  await cache.put(META, new Response(String(Date.now()), {
    headers: { 'Content-Type': 'text/plain' },
  }))
}

async function cachedAt(cache) {
  try {
    const r = await cache.match(META)
    return r ? Number(await r.text()) || null : null
  } catch { return null }
}

async function notifyOffline(reason, at) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  for (const c of clients) c.postMessage({ type: 'norway-offline', reason, cachedAt: at })
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    try {
      const res = await fetch(PAGE, { cache: 'reload' })
      if (res.ok) await putPage(cache, res)
    } catch { /* first page load already happened; next online visit fills it */ }
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('norway-offline-') && key !== CACHE) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)

  // Google Fonts: stale-while-revalidate so text keeps its font offline.
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE)
      const hit = await cache.match(req)
      const network = fetch(req).then(res => {
        if (res.ok || res.type === 'opaque') cache.put(req, res.clone())
        return res
      }).catch(() => hit || new Response('', {
        // No cached font and no network: empty CSS / empty font file,
        // the page just falls back to system fonts instead of erroring.
        status: 200,
        headers: { 'Content-Type': req.destination === 'style' ? 'text/css' : 'application/octet-stream' },
      }))
      return hit || network
    })())
    return
  }

  if (url.origin !== self.location.origin) return // Sheets sync etc.: untouched
  if (url.pathname.endsWith('/norway-sw.js')) return // let the browser update the SW itself
  // The in-page update check uses cache:'no-store' on purpose: never answer
  // it from cache, or the page would think the server is reachable offline.
  if (req.cache === 'no-store') return

  const isPage = req.mode === 'navigate' &&
    (url.pathname.endsWith('/norway.html') || url.pathname.endsWith('/2027/'))
  if (!isPage) return

  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const network = fetch(req).then(async res => {
      if (res.ok) await putPage(cache, res.clone())
      return res
    })
    // Keep the cache fresh even if we answer from cache after the timeout.
    event.waitUntil(network.catch(() => {}))

    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), NETWORK_TIMEOUT_MS) })
    try {
      const winner = await Promise.race([network, timeout])
      clearTimeout(timer)
      if (winner !== 'timeout' && winner.ok) return winner
      const hit = await cache.match(PAGE)
      if (hit) {
        event.waitUntil(notifyOffline(winner === 'timeout' ? 'timeout' : 'server-error', await cachedAt(cache)))
        return hit
      }
      if (winner !== 'timeout') return winner
      return await network // nothing cached yet: wait for the real network
    } catch (err) {
      clearTimeout(timer)
      const hit = await cache.match(PAGE)
      if (hit) {
        event.waitUntil(notifyOffline('no-network', await cachedAt(cache)))
        return hit
      }
      throw err
    }
  })())
})
