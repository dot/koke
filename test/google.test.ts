import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowExistingLearner, allowNewLearner } from '../src/admin/sql.ts'
import { call, cookieOf, newPhone, newUser, revoke, runAdminSql } from './helpers.ts'

const CLIENT_ID = 'test-client.apps.googleusercontent.com'
let subs = 0
const newSub = () => `sub-${Date.now()}-${++subs}`

afterEach(() => vi.restoreAllMocks())

type Claims = Record<string, unknown>
type SignIn = {
  email: string
  sub: string
  device?: string
  cookie?: string
  claims?: Claims
  state?: string
  token?: () => Promise<Response>
}

const encode = (o: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

// Runs /auth/google and its callback, with Google's token endpoint answering an ID token for this account.
// The addresses are on a Workspace domain (hd) unless a test says otherwise: Google vouches for those.
async function signIn({ email, sub, device = 'phone', cookie, claims = {}, state, token: answer }: SignIn) {
  const start = await call(`/auth/google?device=${device}`, { cookie })
  const location = new URL(start.headers.get('Location')!, 'https://koke.test')
  const oauth = start.headers.get('Set-Cookie')?.match(/__Host-koke-oauth=[^;]*/)?.[0]
  const token = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    if (answer) return answer()
    const idToken = [
      encode({ alg: 'none' }),
      encode({
        iss: 'https://accounts.google.com',
        aud: CLIENT_ID,
        exp: Math.floor(Date.now() / 1000) + 3600,
        nonce: location.searchParams.get('nonce'),
        sub,
        email,
        email_verified: true,
        hd: 'example.com',
        ...claims,
      }),
      'sig',
    ].join('.')
    return Response.json({ id_token: idToken })
  })
  const query = new URLSearchParams({ state: state ?? location.searchParams.get('state') ?? '', code: 'google-code' })
  const res = await call(`/auth/google/callback?${query}`, { cookie: [cookie, oauth].filter(Boolean).join('; ') })
  return { start, location, res, token }
}

const deviceRows = (userId: number) =>
  env.DB.prepare('SELECT kind, paired_from FROM devices WHERE user_id = ? ORDER BY device_id').bind(userId).all()

async function registered(email: string): Promise<number> {
  const userId = await newUser()
  await runAdminSql(allowExistingLearner(userId, email, Date.now()))
  return userId
}

describe('starting Google sign-in (ADR 4)', () => {
  it('sends the browser to Google with state, nonce and only the scopes it needs', async () => {
    const res = await call('/auth/google?device=phone')
    expect(res.status).toBe(302)
    const location = new URL(res.headers.get('Location')!)
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(location.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: 'https://koke.test/auth/google/callback',
      response_type: 'code',
      scope: 'openid email',
    })
    const cookie = res.headers.get('Set-Cookie')!
    expect(cookie).toMatch(/^__Host-koke-oauth=[\w-]+\.[\w-]+\.phone; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/)
    expect(cookie).toContain(location.searchParams.get('state'))
    expect(cookie).toContain(location.searchParams.get('nonce'))
  })

  it('keeps a signed-in device where it is', async () => {
    const phone = await newPhone()
    const res = await call('/auth/google?device=phone', { cookie: phone.cookie })
    expect(res.headers.get('Location')).toBe('/')
    expect(res.headers.get('Set-Cookie')).toBeNull()
  })
})

describe('finishing Google sign-in (L1, L7, A1)', () => {
  it('links a registered address on first sign-in and signs the phone in', async () => {
    const userId = await registered('first@example.com')
    const sub = newSub()
    const { res, token } = await signIn({ email: 'First@Example.com', sub })
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('/')
    expect(res.headers.get('Set-Cookie')).toMatch(/__Host-koke-oauth=; Path=\/; Max-Age=0/)
    const [, body] = token.mock.calls[0] as [string, RequestInit]
    expect(Object.fromEntries(body.body as URLSearchParams)).toMatchObject({
      code: 'google-code',
      client_secret: 'test-secret',
      redirect_uri: 'https://koke.test/auth/google/callback',
    })

    const state = await call('/api/state', { cookie: cookieOf(res) })
    expect(await state.json()).toMatchObject({ read_only: false })
    expect((await deviceRows(userId)).results).toEqual([{ kind: 'phone', paired_from: null }])
    const link = await env.DB.prepare('SELECT sub FROM google_accounts WHERE user_id = ?').bind(userId).first()
    expect(link).toEqual({ sub })
  })

  it('signs in by sub from then on, even after the address changes', async () => {
    await registered('before@example.com')
    const sub = newSub()
    await signIn({ email: 'before@example.com', sub })
    const { res } = await signIn({ email: 'after@example.com', sub })
    expect(res.headers.get('Location')).toBe('/')
  })

  it('does not let another Google account take a linked address', async () => {
    const userId = await registered('taken@example.com')
    await signIn({ email: 'taken@example.com', sub: newSub() })
    const { res } = await signIn({ email: 'taken@example.com', sub: newSub() })
    expect(res.headers.get('Location')).toBe('/?signin=unregistered')
    expect((await deviceRows(userId)).results).toHaveLength(1)
  })

  it('starts a learner the admin allowed before they had an account, with no subjects', async () => {
    const results = await runAdminSql(allowNewLearner('fresh@example.com', 'fresh', [], Date.now()))
    const userId = (results.at(-1)!.results[0] as { user_id: number }).user_id
    const { res } = await signIn({ email: 'fresh@example.com', sub: newSub() })
    const cookie = cookieOf(res)
    expect((await call('/api/state', { cookie })).status).toBe(200)
    expect(await (await call('/api/subjects', { cookie })).json()).toEqual([])
    expect((await deviceRows(userId)).results).toHaveLength(1)
  })

  it('signs a PC in read-only, with no phone to pair from', async () => {
    const userId = await registered('pc@example.com')
    const { res } = await signIn({ email: 'pc@example.com', sub: newSub(), device: 'pc' })
    const cookie = cookieOf(res)
    expect(await (await call('/api/state', { cookie })).json()).toMatchObject({ read_only: true })
    expect((await call('/api/sessions', { cookie, body: {} })).status).toBe(403)
    expect((await deviceRows(userId)).results).toEqual([{ kind: 'pc', paired_from: null }])
  })

  it('refuses an address nobody registered and stores nothing about it', async () => {
    const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM devices').first<{ n: number }>()
    const { res } = await signIn({ email: 'stranger@example.com', sub: newSub() })
    expect(res.headers.get('Location')).toBe('/?signin=unregistered')
    expect(res.headers.get('Set-Cookie')).not.toContain('__Host-koke=')
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM devices').first()).toEqual(before)
    expect(await env.DB.prepare("SELECT 1 FROM google_accounts WHERE email = 'stranger@example.com'").first()).toBeNull()
  })

  it('refuses a learner the admin revoked', async () => {
    const userId = await registered('gone@example.com')
    const sub = newSub()
    await signIn({ email: 'gone@example.com', sub })
    await revoke.user(userId)
    const { res } = await signIn({ email: 'gone@example.com', sub })
    expect(res.headers.get('Location')).toBe('/?signin=unregistered')
  })

  it.each([
    ['a state that does not match', { state: 'forged' }],
    ['a nonce that does not match', { claims: { nonce: 'forged' } }],
    ['a token for another client', { claims: { aud: 'other-client' } }],
    ['a token from another issuer', { claims: { iss: 'https://evil.example' } }],
    ['an expired token', { claims: { exp: Math.floor(Date.now() / 1000) - 1 } }],
    ['a failed code exchange', { token: async () => Response.json({ error: 'invalid_grant' }, { status: 400 }) }],
    ['a token endpoint that cannot be reached', { token: () => Promise.reject(new TypeError('network')) }],
    ['a token answer that is not JSON', { token: async () => new Response('<html>') }],
  ] as [string, Partial<SignIn>][])('refuses %s without creating a device', async (_, overrides) => {
    const userId = await registered(`refused-${++subs}@example.com`)
    const email = (await env.DB.prepare('SELECT email FROM google_accounts WHERE user_id = ?').bind(userId).first<{ email: string }>())!.email
    const { res } = await signIn({ email, sub: newSub(), ...overrides })
    expect(res.headers.get('Location')).toBe('/?signin=failed')
    expect((await deviceRows(userId)).results).toEqual([])
  })

  it.each([
    ['an address Google has not verified', { email_verified: false }],
    ['an address outside Gmail and Workspace, whose owner Google does not vouch for', { hd: undefined }],
  ])('does not match %s to a registered one', async (_, claims) => {
    const userId = await registered(`unvouched-${++subs}@example.com`)
    const email = (await env.DB.prepare('SELECT email FROM google_accounts WHERE user_id = ?').bind(userId).first<{ email: string }>())!.email
    const { res } = await signIn({ email, sub: newSub(), claims })
    expect(res.headers.get('Location')).toBe('/?signin=unregistered')
    expect((await deviceRows(userId)).results).toEqual([])
  })

  it('matches a Gmail address without a Workspace domain', async () => {
    const userId = await registered(`learner${++subs}@gmail.com`)
    const email = (await env.DB.prepare('SELECT email FROM google_accounts WHERE user_id = ?').bind(userId).first<{ email: string }>())!.email
    const { res } = await signIn({ email, sub: newSub(), claims: { hd: undefined } })
    expect(res.headers.get('Location')).toBe('/')
  })

  it('refuses a callback without the cookie set when sign-in started', async () => {
    const res = await call('/auth/google/callback?state=s&code=c')
    expect(res.headers.get('Location')).toBe('/?signin=failed')
  })

  it('never switches a signed-in device to another account', async () => {
    const phone = await newPhone()
    const other = await registered('other@example.com')
    const { res } = await signIn({ email: 'other@example.com', sub: newSub(), cookie: phone.cookie })
    expect(res.headers.get('Location')).toBe('/')
    expect((await deviceRows(other)).results).toEqual([])
    expect(await (await call('/api/state', { cookie: phone.cookie })).json()).toMatchObject({ read_only: false })
  })
})
