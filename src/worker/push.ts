// Push subscriptions (L1) and the sender the L6 job uses.

import type { Push } from './l6.ts'
import { b64urlEncode, sendPush, vapidPublicKey } from './webpush.ts'

const BASE64URL = /^[\w-]+$/

// POST /api/push-subscriptions: the PushSubscription JSON from the phone. Answers false for a body
// that is not one. The same endpoint subscribing again (a new key pair) replaces the row.
export async function saveSubscription(db: D1Database, userId: number, deviceId: number, body: Record<string, unknown>, now: number) {
  const { endpoint, keys } = body as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
  if (typeof endpoint !== 'string' || !URL.canParse(endpoint) || new URL(endpoint).protocol !== 'https:') return false
  const { p256dh, auth } = keys ?? {}
  if (typeof p256dh !== 'string' || !BASE64URL.test(p256dh) || typeof auth !== 'string' || !BASE64URL.test(auth)) return false
  await db
    .prepare(
      `INSERT INTO push_subscriptions (endpoint, user_id, device_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, device_id = excluded.device_id,
         p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at`,
    )
    .bind(endpoint, userId, deviceId, p256dh, auth, now)
    .run()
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
