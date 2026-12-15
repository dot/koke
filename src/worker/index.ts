import { currentDevice, signOut, type Device } from './auth.ts'
import { MAX_RANGE_DAYS } from './constants.ts'
import { clearDeviceCookie, deviceCookie, error, json, readJson, sameOrigin } from './http.ts'
import { finishGoogle, leaveGoogle, redirect, startGoogle, type GoogleEnv } from './google.ts'
import { CODE_HEADERS, inviteManifest, invitePage, spendInvitation } from './invite.ts'
import { issuePairingCode, pairWithCode } from './pairing.ts'
import { runL6 } from './l6.ts'
import { publicKey, pushSender, saveSubscription } from './push.ts'
import { listSessions } from './records.ts'
import { adjust, away, extend, pickSubject, screenState, start, stop, switchSubject, type WriteResult } from './sessions.ts'
import { addSubject, changeSubject, deleteSubject, listSubjects, reorderSubjects, type SubjectResult } from './subjects.ts'
import { summary } from './summary.ts'

export type Env = { DB: D1Database; ASSETS: Fetcher; VAPID_PRIVATE_JWK: string; VAPID_SUBJECT: string } & GoogleEnv

// Epoch milliseconds in a query string: digits only, so no sign, fraction or exponent slips through.
function epochParam(params: URLSearchParams, name: string): number | null {
  const v = params.get(name) ?? ''
  return /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null
}

// Invitation codes are randomToken(16) or longer: URL-safe base64.
const INVITATION_CODE = /^[\w-]{22,}$/

// Signed-in responses re-issue the cookie, so a device in use stays signed in past 400 days.
function signedIn(device: Device, res: Response): Response {
  res.headers.append('Set-Cookie', deviceCookie(device.token))
  return res
}

function writeResponse(result: WriteResult): Response {
  if (result.kind === 'ok') return json({ applied: result.applied, session: result.session })
  return error(result.kind)
}

function subjectResponse<T>(result: SubjectResult<T>): Response {
  return result.kind === 'ok' ? json(result.body) : error(result.kind)
}

async function api(req: Request, env: Env, path: string, now: number): Promise<Response> {
  const writes = req.method !== 'GET' && req.method !== 'HEAD'
  if (writes && !sameOrigin(req)) return error('forbidden')
  const device = await currentDevice(req, env.DB)

  // The two ways in, usable without a cookie.
  if (path === '/api/handoff' && req.method === 'POST') {
    // A valid cookie wins: koke never switches accounts because of a code in the URL.
    if (device) return signedIn(device, json({ read_only: device.kind === 'pc' }))
    const code = (await readJson(req))?.code
    if (typeof code !== 'string' || !INVITATION_CODE.test(code)) return error('not_found')
    const token = await spendInvitation(env.DB, code, now)
    if (!token) return error('not_found')
    return json({ read_only: false }, { headers: { 'Set-Cookie': deviceCookie(token) } })
  }
  if (path === '/api/pair' && req.method === 'POST') {
    if (device) return signedIn(device, json({ read_only: device.kind === 'pc' }))
    // Anything typed goes through the same check, so a malformed code also counts and sees the pause.
    const code = (await readJson(req))?.code
    const result = await pairWithCode(env.DB, typeof code === 'string' ? code : '', now)
    if (result === null) return error('not_found')
    if (typeof result === 'object') return error('too_many_attempts', result)
    return json({ read_only: true }, { headers: { 'Set-Cookie': deviceCookie(result) } })
  }

  if (!device) return error('not_signed_in')
  // L1: a learner signs a device out themselves, PC included, so it comes before the view-only check.
  if (path === '/api/sign-out' && req.method === 'POST') {
    await signOut(env.DB, device.device_id, now)
    return new Response(null, { status: 204, headers: { 'Set-Cookie': clearDeviceCookie } })
  }
  // PC is view-only (L7).
  if (writes && device.kind === 'pc') return signedIn(device, error('forbidden'))

  if (path === '/api/state' && req.method === 'GET') {
    return signedIn(
      device,
      json({
        read_only: device.kind === 'pc',
        ...(await screenState(env.DB, device.user_id)),
        push_public_key: publicKey(env.VAPID_PRIVATE_JWK),
      }),
    )
  }
  if (path === '/api/summary' && req.method === 'GET') {
    const param = new URL(req.url).searchParams.get('subject')
    if (param !== 'all' && !/^[1-9]\d*$/.test(param ?? '')) return signedIn(device, error('bad_request'))
    const result = await summary(env.DB, device.user_id, param === 'all' ? null : Number(param), now)
    return signedIn(device, result ? json(result) : error('not_found'))
  }
  if (path === '/api/sessions' && req.method === 'GET') {
    const params = new URL(req.url).searchParams
    const from = epochParam(params, 'from')
    const to = epochParam(params, 'to')
    if (from === null || to === null || from >= to || to - from > MAX_RANGE_DAYS * 86_400_000)
      return signedIn(device, error('bad_request'))
    return signedIn(device, json({ sessions: await listSessions(env.DB, device.user_id, from, to) }))
  }
  if (path === '/api/sessions' && req.method === 'POST') {
    const body = await readJson(req)
    if (!body) return signedIn(device, error('bad_request'))
    const subjectId = body.subject_id ?? null
    if (subjectId !== null && !Number.isSafeInteger(subjectId)) return signedIn(device, error('bad_request'))
    return signedIn(device, writeResponse(await start(env.DB, device.user_id, subjectId as number | null, now)))
  }
  const write = path.match(/^\/api\/sessions\/(\d+)\/(stop|away|extend|subject|switch)$/)
  if (write && req.method === 'POST') {
    const sessionId = Number(write[1])
    // away also arrives from sendBeacon as text/plain; req.json() reads either.
    const body = await readJson(req)
    if (!body) return signedIn(device, error('bad_request'))
    const { base_rev } = body
    const run = {
      stop: () => stop(env.DB, device.user_id, sessionId, base_rev, body.ended_at, now),
      away: () => away(env.DB, device.user_id, sessionId, base_rev, body.away_at, now),
      extend: () => extend(env.DB, device.user_id, sessionId, now),
      subject: () => pickSubject(env.DB, device.user_id, sessionId, base_rev, body.subject_id, now),
      switch: () => switchSubject(env.DB, device.user_id, sessionId, base_rev, body.subject_id, now),
    }[write[2] as 'stop' | 'away' | 'extend' | 'subject' | 'switch']
    return signedIn(device, writeResponse(await run()))
  }
  const fix = path.match(/^\/api\/sessions\/(\d+)\/adjust$/)
  if (fix && req.method === 'POST') {
    const body = await readJson(req)
    if (!body) return signedIn(device, error('bad_request'))
    return signedIn(device, writeResponse(await adjust(env.DB, device.user_id, Number(fix[1]), body, now)))
  }
  if (path === '/api/push-subscriptions' && req.method === 'POST') {
    const body = await readJson(req)
    const saved = body !== null && (await saveSubscription(env.DB, device.user_id, device.device_id, body, now))
    return signedIn(device, saved ? new Response(null, { status: 204 }) : error('bad_request'))
  }
  if (path === '/api/subjects' && req.method === 'GET') {
    return signedIn(device, json(await listSubjects(env.DB, device.user_id)))
  }
  if (path === '/api/subjects' && req.method === 'POST') {
    const body = await readJson(req)
    if (!body) return signedIn(device, error('bad_request'))
    return signedIn(device, subjectResponse(await addSubject(env.DB, device.user_id, body, now)))
  }
  if (path === '/api/subjects/order' && req.method === 'PUT') {
    const body = await readJson(req)
    if (!body) return signedIn(device, error('bad_request'))
    return signedIn(device, subjectResponse(await reorderSubjects(env.DB, device.user_id, body.subject_ids)))
  }
  const subject = path.match(/^\/api\/subjects\/(\d+)$/)
  if (subject && req.method === 'PATCH') {
    const body = await readJson(req)
    if (!body) return signedIn(device, error('bad_request'))
    return signedIn(device, subjectResponse(await changeSubject(env.DB, device.user_id, Number(subject[1]), body)))
  }
  if (subject && req.method === 'DELETE') {
    return signedIn(device, subjectResponse(await deleteSubject(env.DB, device.user_id, Number(subject[1]), now)))
  }
  if (path === '/api/pairing-codes' && req.method === 'POST') {
    const result = await issuePairingCode(env.DB, device.device_id, now)
    if ('paused_until' in result) return signedIn(device, error('too_many_attempts', result))
    return signedIn(device, json(result))
  }
  return signedIn(device, error('not_found'))
}

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url)
    const now = Date.now()
    if (url.pathname.startsWith('/api/')) return api(req, env, url.pathname, now)

    // ADR 4. A valid cookie wins over a sign-in: koke never switches accounts implicitly.
    if (url.pathname === '/auth/google' && req.method === 'GET')
      return (await currentDevice(req, env.DB)) ? redirect('/') : startGoogle(req, env)
    if (url.pathname === '/auth/google/callback' && req.method === 'GET')
      return (await currentDevice(req, env.DB)) ? leaveGoogle() : finishGoogle(req, env, env.DB, now)
    if (url.pathname.startsWith('/auth/')) return new Response(null, { status: 404, headers: CODE_HEADERS })

    const invite = url.pathname.match(/^\/invite\/([\w-]+)$/)
    if (invite && req.method === 'GET') return invitePage(env.DB, invite[1], now)
    const manifest = url.pathname.match(/^\/manifest\/([\w-]+)$/)
    if (manifest && req.method === 'GET') return inviteManifest(manifest[1])
    // Anything else under these paths may still carry a code in its URL: never serve it from assets.
    if (/^\/(invite|manifest)\//.test(url.pathname)) return new Response(null, { status: 404, headers: CODE_HEADERS })

    return env.ASSETS.fetch(req)
  },

  async scheduled(_controller, env): Promise<void> {
    await runL6(env.DB, Date.now(), pushSender(env.VAPID_PRIVATE_JWK, env.VAPID_SUBJECT))
  },
} satisfies ExportedHandler<Env>
