// Service worker YurRouter: push notification + cache aset statis
// stale-while-revalidate. HANYA aset statis same-origin yang di-cache
// (/_next/static/ ber-hash, /icons/, font/gambar). /api/ dan navigasi
// HTML tidak pernah di-cache: halaman terautentikasi dan respons API
// (termasuk SSE) selalu langsung dari network.

const STATIC_CACHE = 'yurrouter-static-v1'

const STATIC_PREFIXES = ['/_next/static/', '/icons/']
const STATIC_EXTENSIONS = /\.(?:woff2?|ttf|otf|png|jpe?g|gif|webp|avif|svg|ico)$/i

function isCacheableStatic(url) {
  if (url.pathname === '/sw.js' || url.pathname === '/manifest.webmanifest') return false
  if (STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return true
  return STATIC_EXTENSIONS.test(url.pathname)
}

self.addEventListener('install', function () {
  // Tidak precache apa pun: nama chunk ber-hash tidak diketahui di sini,
  // cache terisi runtime lewat stale-while-revalidate di bawah.
  self.skipWaiting()
})

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== STATIC_CACHE).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', function (event) {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // Network-only (tanpa respondWith = browser langsung ke network,
  // tidak menyentuh cache SW): API, navigasi HTML, dan semua yang
  // bukan aset statis. Ini juga menjaga stream SSE /api/ tetap utuh.
  if (url.pathname.startsWith('/api/') || request.mode === 'navigate') return
  if (!isCacheableStatic(url)) return

  // Stale-while-revalidate: sajikan cache bila ada, segarkan di latar.
  event.respondWith(
    caches.open(STATIC_CACHE).then(async (cache) => {
      const cached = await cache.match(request)
      const network = fetch(request)
        .then(async (response) => {
          if (response.ok && response.status === 200 && response.type === 'basic') {
            await cache.put(request, response.clone())
          }
          return response
        })
        .catch(() => cached)
      if (cached) {
        event.waitUntil(network.catch(() => {}))
        return cached
      }
      const response = await network
      if (response) return response
      return new Response('', { status: 504, statusText: 'Gateway Timeout' })
    })
  )
})

self.addEventListener('push', function (event) {
  if (event.data) {
    const data = event.data.json()
    const options = {
      body: data.body,
      icon: data.icon || '/icons/icon-192.svg',
      badge: '/icons/icon-192.svg',
      vibrate: [100, 50, 100],
      data: {
        dateOfArrival: Date.now(),
        primaryKey: '2',
      },
    }
    event.waitUntil(self.registration.showNotification(data.title, options))
  }
})

self.addEventListener('notificationclick', function (event) {
  console.log('Notification click received.')
  event.notification.close()
  event.waitUntil(clients.openWindow('/'))
})
