// Only for the phone. It opens the app also when the computer is off, and shows messages.
const cacheName = 'control-center'
const isPage = url => url.origin === location.origin && !/^\/(api|local|bridge|health)(\/|$)/.test(url.pathname)

self.addEventListener('install', event => {
  self.skipWaiting()
  event.waitUntil(fetch('/').then(keepPage))
})
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || !isPage(url)) return
  event.respondWith(event.request.mode === 'navigate' ? openPage(event) : openFile(event.request))
})

/** A sleeping computer does not answer at all, so the wait is short. */
async function openPage(event) {
  const fresh = fetch(event.request)
  event.waitUntil(fresh.then(response => response.ok && keepPage(response.clone())).catch(() => {}))
  const quick = await Promise.race([fresh.catch(() => null), new Promise(resolve => setTimeout(resolve, 4000, null))])
  return quick?.ok ? quick : (await caches.match('/', { cacheName })) ?? fresh
}

/** A new version has other file names. The files of the old version go away only when all new files are here. */
async function keepPage(response) {
  const files = [...(await response.clone().text()).matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1])
  const cache = await caches.open(cacheName)
  const known = await Promise.all(files.map(file => cache.match(file)))
  const isNew = known.includes(undefined)
  const old = isNew ? await cache.keys() : []
  if (isNew) await cache.addAll(files)
  await cache.put('/', response)
  await Promise.all(old.filter(key => ![...files, '/'].includes(new URL(key.url).pathname)).map(key => cache.delete(key)))
}

async function openFile(request) {
  const cache = await caches.open(cacheName)
  const kept = await cache.match(request)
  if (kept && new URL(request.url).pathname.startsWith('/assets/')) return kept
  try {
    const response = await fetch(request)
    if (response.ok) await cache.put(request, response.clone())
    return response
  } catch (error) {
    if (kept) return kept
    throw error
  }
}

self.addEventListener('push', event => {
  const { title, body, cardId } = event.data.json()
  event.waitUntil(self.registration.showNotification(title, { body, tag: cardId || 'many', renotify: true, icon: '/icon-192.png', badge: '/badge.png', data: { cardId } }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const { cardId } = event.notification.data
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(async ([open]) => {
    if (!open) return self.clients.openWindow(cardId ? `/?card=${encodeURIComponent(cardId)}` : '/')
    await open.focus()
    open.postMessage({ cardId })
  }))
})
