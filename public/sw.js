// L6: "still studying?" (docs/api.md, "The L6 job"). Every push must show a notification: iOS
// revokes the subscription after silent pushes.

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {}
  event.waitUntil(
    self.registration.showNotification('まだ勉強してる？', {
      body: 'タップすると、そのまま記録を続けます',
      tag: `l6-${data.session_id}`,
      data: { session_id: data.session_id },
      icon: '/icon-192.png',
    }),
  )
})

// The extend is sent from here as well as from the page, so a tap counts even if the page is
// slow to start. Both are harmless twice: a second extend finds nothing to clear.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const id = event.notification.data?.session_id
  if (!Number.isSafeInteger(id)) return
  const extend = fetch(`/api/sessions/${id}/extend`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    credentials: 'same-origin',
  }).catch(() => {})
  // focus/openWindow are only allowed shortly after the tap, so they do not wait on the network.
  const show = (async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    if (wins.length > 0) {
      wins[0].postMessage({ notified: id })
      // The window may have closed since matchAll; then open a new one.
      const focused = await wins[0].focus().catch(() => null)
      if (focused) return
    }
    await self.clients.openWindow(`/?notified=${id}`)
  })()
  event.waitUntil(Promise.allSettled([show, extend]))
})
