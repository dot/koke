import { emailKey } from '../shared/email.ts'
import { randomToken, sha256 } from './crypto.ts'
import { deviceCookie, readCookie } from './http.ts'

// Sign in with Google (ADR 4): the authorization code flow, with state and nonce in a short-lived cookie.

export type GoogleEnv = { GOOGLE_CLIENT_ID: string; GOOGLE_CLIENT_SECRET: string }
type Kind = 'phone' | 'pc'

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
const OAUTH_COOKIE = '__Host-koke-oauth'
const OAUTH_MAX_AGE_SECONDS = 600

const oauthCookie = (value: string, maxAge: number) =>
  `${OAUTH_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`
const clearOauthCookie = oauthCookie('', 0)

const callbackUrl = (req: Request) => `${new URL(req.url).origin}/auth/google/callback`

// The callback URL carries Google's code: keep it out of Referer and caches.
export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  for (const cookie of cookies) headers.append('Set-Cookie', cookie)
  return new Response(null, { status: 302, headers })
}

// GET /auth/google?device=phone|pc. Anything but phone signs in a read-only PC (L7).
export function startGoogle(req: Request, env: GoogleEnv): Response {
  const kind: Kind = new URL(req.url).searchParams.get('device') === 'phone' ? 'phone' : 'pc'
  const state = randomToken(16)
  const nonce = randomToken(16)
  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: callbackUrl(req),
    response_type: 'code',
    scope: 'openid email',
    state,
    nonce,
    prompt: 'select_account',
  }).toString()
  // randomToken is URL-safe base64, which has no dots.
  return redirect(url.toString(), [oauthCookie(`${state}.${nonce}.${kind}`, OAUTH_MAX_AGE_SECONDS)])
}

type IdToken = {
  iss?: unknown
  aud?: unknown
  exp?: unknown
  nonce?: unknown
  sub?: unknown
  email?: unknown
  email_verified?: unknown
  hd?: unknown
}

function idTokenClaims(idToken: unknown): IdToken | null {
  if (typeof idToken !== 'string') return null
  const payload = idToken.split('.')[1]
  if (!payload) return null
  try {
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
    const claims: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0))))
    return claims !== null && typeof claims === 'object' ? (claims as IdToken) : null
  } catch {
    return null
  }
}

// The ID token comes straight from Google's token endpoint over TLS, in exchange for the client secret,
// so its signature is not checked (OpenID Connect Core 3.1.3.7); its claims still are.
async function verifiedAccount(req: Request, env: GoogleEnv, code: string, nonce: string, now: number) {
  const claims = await exchange(req, env, code)
  if (
    !claims ||
    !ISSUERS.includes(claims.iss as string) ||
    claims.aud !== env.GOOGLE_CLIENT_ID ||
    typeof claims.exp !== 'number' ||
    claims.exp * 1000 <= now ||
    claims.nonce !== nonce ||
    typeof claims.sub !== 'string'
  )
    return null
  // Google vouches for an address's current owner only for Gmail and its Workspace domains (hd). Any other
  // address may have changed hands since Google verified it, so it never matches a registered address.
  const email =
    claims.email_verified === true &&
    typeof claims.email === 'string' &&
    (emailKey(claims.email).endsWith('@gmail.com') || typeof claims.hd === 'string')
      ? claims.email
      : null
  return { sub: claims.sub, email }
}

// A network failure or a malformed answer is a failed sign-in, not an error page.
async function exchange(req: Request, env: GoogleEnv, code: string): Promise<IdToken | null> {
  try {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: callbackUrl(req),
        grant_type: 'authorization_code',
      }),
    })
    if (!res.ok) return null
    return idTokenClaims(((await res.json()) as { id_token?: unknown }).id_token)
  } catch {
    return null
  }
}

// Links the address the admin registered to Google's sub on first sign-in, then issues a device,
// in one batch. Returns the device token, or null when the account is not registered.
async function signInDevice(db: D1Database, sub: string, email: string | null, kind: Kind, now: number): Promise<string | null> {
  const token = randomToken(32)
  const [, inserted] = await db.batch([
    // Only an address not yet linked matches, so a changed or recycled address cannot take over an account.
    db
      .prepare(
        `UPDATE google_accounts SET sub = ?, linked_at = ?
         WHERE email = ? AND sub IS NULL AND NOT EXISTS (SELECT 1 FROM google_accounts WHERE sub = ?)`,
      )
      .bind(sub, now, email === null ? null : emailKey(email), sub),
    db
      .prepare(
        `INSERT INTO devices (user_id, kind, label, token_hash, created_at)
         SELECT user_id, ?, ?, ?, ? FROM google_accounts WHERE sub = ?`,
      )
      .bind(kind, kind === 'phone' ? 'iPhone' : 'PC', await sha256(token), now, sub),
  ])
  return inserted.meta.changes === 1 ? token : null
}

// GET /auth/google/callback. Every outcome lands on /; the PWA reads ?signin= to say what went wrong.
export async function finishGoogle(req: Request, env: GoogleEnv, db: D1Database, now: number): Promise<Response> {
  const failed = (reason: 'failed' | 'unregistered') => redirect(`/?signin=${reason}`, [clearOauthCookie])
  const params = new URL(req.url).searchParams
  const [state, nonce, kind] = (readCookie(req, OAUTH_COOKIE) ?? '').split('.')
  const code = params.get('code')
  if (!state || !nonce || (kind !== 'phone' && kind !== 'pc') || params.get('state') !== state || !code)
    return failed('failed')
  const account = await verifiedAccount(req, env, code, nonce, now)
  if (!account) return failed('failed')
  const token = await signInDevice(db, account.sub, account.email, kind, now)
  if (!token) return failed('unregistered')
  return redirect('/', [clearOauthCookie, deviceCookie(token)])
}

export const leaveGoogle = () => redirect('/', [clearOauthCookie])
