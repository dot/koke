// L6 on the phone: the service worker, the notification permission and the push subscription.

import { write } from './write.ts'
import { pushKey } from './notify.ts'

// The home-screen app; iOS offers push only there.
export const standalone = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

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
