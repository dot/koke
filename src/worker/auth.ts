import { COOKIE_NAME } from './constants.ts'
import { sha256 } from './crypto.ts'
import { readCookie } from './http.ts'

export type Device = { device_id: number; user_id: number; kind: 'phone' | 'pc'; token: string }

// A device is valid only while neither it nor the phone it was paired from is revoked.
export async function currentDevice(req: Request, db: D1Database): Promise<Device | null> {
  const token = readCookie(req, COOKIE_NAME)
  if (!token) return null
  const row = await db
    .prepare(
      `SELECT d.device_id, d.user_id, d.kind
       FROM devices d LEFT JOIN devices p ON p.device_id = d.paired_from
       WHERE d.token_hash = ? AND d.revoked_at IS NULL
         AND (d.paired_from IS NULL OR p.revoked_at IS NULL)`,
    )
    .bind(await sha256(token))
    .first<Omit<Device, 'token'>>()
  return row ? { ...row, token } : null
}

// POST /api/sign-out (L1): the same as the admin's revoke-device, for the device making the request.
// A phone's PCs stop through the paired_from check above; its codes and subscriptions go here.
export async function signOut(db: D1Database, deviceId: number, now: number): Promise<void> {
  await db.batch([
    db.prepare('UPDATE devices SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL').bind(now, deviceId),
    db.prepare('DELETE FROM push_subscriptions WHERE device_id = ?').bind(deviceId),
    db.prepare('UPDATE pairing_codes SET spent_at = ? WHERE device_id = ? AND spent_at IS NULL').bind(now, deviceId),
  ])
}
