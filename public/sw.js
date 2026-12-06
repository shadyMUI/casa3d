/*
 * Service worker di Casa 3D.
 *
 * Serve a due cose: rendere l'app installabile (Chrome/Edge chiedono un service
 * worker con un gestore di fetch) e tenere il guscio dell'editor disponibile anche
 * senza rete — progetto, 3D e foto realistica girano tutti nel browser.
 *
 * Le chiamate /api/* NON si mettono in cache: senza il server il riconoscimento AI
 * dice che serve il server, invece di restituire una risposta vecchia.
 */

const VERSION = 'casa3d-v4'
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  // il riconoscimento AI ha bisogno del server: niente cache, niente risposte finte
  if (url.pathname.startsWith('/api/')) return

  // navigazione: prima la rete (così esce subito la versione nuova), poi la copia locale
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone()
          void caches.open(VERSION).then((cache) => cache.put('/index.html', copy))
          return response
        })
        .catch(() => caches.match('/index.html').then((hit) => hit || caches.match('/'))),
    )
    return
  }

  // asset: il build mette un hash nel nome, quindi sono immutabili → prima la cache
  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit) return hit
      return fetch(request).then((response) => {
        const cacheable =
          response.ok &&
          (url.pathname.startsWith('/assets/') ||
            url.pathname.startsWith('/icon') ||
            url.pathname.endsWith('.webmanifest'))
        if (cacheable) {
          const copy = response.clone()
          void caches.open(VERSION).then((cache) => cache.put(request, copy))
        }
        return response
      })
    }),
  )
})
