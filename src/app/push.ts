// L6 on the phone: the service worker, the notification permission and the push subscription.

import { write } from './write.ts'
import { pushKey } from './notify.ts'

// The home-screen app; iOS offers push only there.
export const standalone = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

// A tap the service worker reports to an open window. iOS may deliver it as soon as the page has
// loaded, before the signed-in screen exists, so it is caught here and handed over when one listens.
const taps: number[] = []
let onTap: ((sessionId: number) => void) | null = null
if (pushSupported()) {
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
    const id = e.data?.notified
    if (!Number.isSafeInteger(id)) return
    if (onTap) onTap(id)
    else taps.push(id)
  })
}
export function listenForTaps(handler: (sessionId: number) => void): () => void {
  onTap = handler
  for (const id of taps.splice(0)) handler(id)
  return () => {
    onTap = null
  }
}

export function registerWorker() {
  if (pushSupported()) void navigator.serviceWorker.register('/sw.js').catch(() => {})
}

// Subscribes this phone (or reuses its subscription) and sends it to the server. Sent on every
// launch with permission: the server drops a subscription the push service has forgotten.
export async function syncSubscription(publicKey: string): Promise<boolean> {
  const reg = await navigator.serviceWorker.ready
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey(publicKey) }))
  const r = await write('/api/push-subscriptions', { ...sub.toJSON() })
  return r.ok
}
