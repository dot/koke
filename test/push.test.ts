import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { call, newPc, newPhone, revoke } from './helpers.ts'

const subscription = (endpoint = `https://web.push.apple.com/${crypto.randomUUID()}`) => ({
  endpoint,
  expirationTime: null,
  keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' },
})

const stored = async (endpoint: string) =>
  env.DB.prepare('SELECT user_id, device_id, p256dh, auth FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).first()

describe('push subscriptions (L1)', () => {
  it("stores the phone's subscription with its learner and device", async () => {
    const phone = await newPhone()
    const sub = subscription()
    const res = await call('/api/push-subscriptions', { cookie: phone.cookie, body: sub })
    expect(res.status).toBe(204)
    expect(await stored(sub.endpoint)).toEqual({ user_id: phone.userId, device_id: phone.deviceId, ...sub.keys })
  })

  it('replaces the keys when the same endpoint subscribes again', async () => {
    const phone = await newPhone()
    const sub = subscription()
    await call('/api/push-subscriptions', { cookie: phone.cookie, body: sub })
    const renewed = { ...sub, keys: { ...sub.keys, auth: 'AAAAAAAAAAAAAAAAAAAAAA' } }
    expect((await call('/api/push-subscriptions', { cookie: phone.cookie, body: renewed })).status).toBe(204)
    expect(await stored(sub.endpoint)).toMatchObject({ auth: 'AAAAAAAAAAAAAAAAAAAAAA' })
  })

  it('refuses a PC, which never receives the question', async () => {
    const phone = await newPhone()
    const pc = await newPc(phone.cookie)
    const sub = subscription()
    expect((await call('/api/push-subscriptions', { cookie: pc, body: sub })).status).toBe(403)
    expect(await stored(sub.endpoint)).toBeNull()
  })

  it.each([
    ['a non-https endpoint', { ...subscription(), endpoint: 'http://push.example/x' }],
    ['an endpoint that is not a URL', { ...subscription(), endpoint: 'push' }],
    ['missing keys', { endpoint: 'https://push.example/x' }],
    ['keys that are not base64url', { ...subscription(), keys: { p256dh: 'not base64!', auth: 'x' } }],
  ])('refuses %s', async (_, body) => {
    const phone = await newPhone()
    expect((await call('/api/push-subscriptions', { cookie: phone.cookie, body })).status).toBe(400)
  })

  it('is deleted with its device', async () => {
    const phone = await newPhone()
    const sub = subscription()
    await call('/api/push-subscriptions', { cookie: phone.cookie, body: sub })
    await revoke.device(phone.deviceId)
    expect(await stored(sub.endpoint)).toBeNull()
  })
})

describe('push key', () => {
  it('gives the phone the public key to subscribe with', async () => {
    const phone = await newPhone()
    const state = (await (await call('/api/state', { cookie: phone.cookie })).json()) as { push_public_key: string }
    expect(state.push_public_key).toMatch(/^[\w-]{87}$/)
  })
})
