// Push subscriptions (L1) and the sender the L6 job uses.

import type { Push } from './l6.ts'
import { b64urlEncode, sendPush, vapidPublicKey } from './webpush.ts'

// The job POSTs to every stored endpoint, so only the browsers' push services are accepted.
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/]

// p256dh is an uncompressed P-256 point (65 bytes) and auth a 16-byte secret (RFC 8291): 87 and 22
// characters of unpadded base64url.
const P256DH = /^[\w-]{87}$/
const AUTH = /^[\w-]{22}$/

// POST /api/push-subscriptions: the PushSubscription JSON from the phone. Answers false for a body
// that is not one. A device keeps one subscription, so a phone that subscribed again is asked once.
export async function saveSubscription(db: D1Database, userId: number, deviceId: number, body: Record<string, unknown>, now: number) {
  const { endpoint, keys } = body as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
  if (typeof endpoint !== 'string' || !URL.canParse(endpoint)) return false
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || !PUSH_HOSTS.some((host) => host.test(url.hostname))) return false
  const { p256dh, auth } = keys ?? {}
  if (typeof p256dh !== 'string' || !P256DH.test(p256dh) || typeof auth !== 'string' || !AUTH.test(auth)) return false
  await db.batch([
    db.prepare('DELETE FROM push_subscriptions WHERE device_id = ? AND endpoint <> ?').bind(deviceId, endpoint),
    // Only for a device still valid: a revoke that ran after this request signed in has already
    // deleted the device's subscriptions, and must not see one come back.
    db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, user_id, device_id, p256dh, auth, created_at)
         SELECT ?, user_id, device_id, ?, ?, ? FROM devices WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL
         ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, device_id = excluded.device_id,
           p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at`,
      )
      .bind(endpoint, p256dh, auth, now, deviceId, userId),
  ])
  return true
}

// The applicationServerKey the PWA subscribes with.
export const publicKey = (privateJwk: string) => b64urlEncode(vapidPublicKey(JSON.parse(privateJwk)))

export function pushSender(privateJwk: string, subject: string): Push {
  const jwk = JSON.parse(privateJwk) as JsonWebKey
  return async (sub, payload, ttl) => {
    const res = await sendPush({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), jwk, {
      ttl,
      urgency: 'high',
      subject,
    })
    return res.status
  }
}
