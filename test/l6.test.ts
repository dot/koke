import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { PROMPT_AFTER_MINUTES, PROMPT_WAIT_MINUTES } from '../src/worker/constants.ts'
import { runL6, type Push } from '../src/worker/l6.ts'
import { newPhone, newUser } from './helpers.ts'

const MIN = 60_000
const T0 = Date.UTC(2026, 10, 18, 0, 0)
const AFTER = PROMPT_AFTER_MINUTES * MIN
const WAIT = PROMPT_WAIT_MINUTES * MIN

type Head = { rev: number; started_at: number; ended_at: number | null; prompted_at: number | null; source: string }

// A running session started at `start`, written straight to D1 so it can sit anywhere in time.
async function running(userId: number, start = T0) {
  const row = await env.DB.prepare('INSERT INTO sessions (user_id, created_at) VALUES (?, ?) RETURNING session_id')
    .bind(userId, start)
    .first<{ session_id: number }>()
  await env.DB.prepare(
    `INSERT INTO session_revisions (session_id, rev, user_id, started_at, source, created_at) VALUES (?, 1, ?, ?, 'app', ?)`,
  )
    .bind(row!.session_id, userId, start, start)
    .run()
  return row!.session_id
}

// The next revision copying the head, with the given changes, as the API or the job would write it.
async function revise(sessionId: number, at: number, source: string, changes: Partial<Head> & { away_at?: number } = {}) {
  const h = await head(sessionId)
  const r = { ...h, ...changes }
  await env.DB.prepare(
    `INSERT INTO session_revisions (session_id, rev, user_id, started_at, ended_at, away_at, prompted_at, source, created_at)
     SELECT session_id, ?, user_id, ?, ?, ?, ?, ?, ? FROM sessions WHERE session_id = ?`,
  )
    .bind(h.rev + 1, r.started_at, r.ended_at, changes.away_at ?? null, r.prompted_at, source, at, sessionId)
    .run()
}

async function head(sessionId: number): Promise<Head> {
  return (await env.DB.prepare(
    'SELECT rev, started_at, ended_at, prompted_at, source FROM session_revisions WHERE session_id = ? ORDER BY rev DESC LIMIT 1',
  )
    .bind(sessionId)
    .first<Head>())!
}

async function subscribe(userId: number, deviceId: number, endpoint = `https://push.example/${crypto.randomUUID()}`) {
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, user_id, device_id, p256dh, auth, created_at) VALUES (?, ?, ?, 'k', 'a', 0)`,
  )
    .bind(endpoint, userId, deviceId)
    .run()
  return endpoint
}

// Records what would have been pushed, and answers with the given status.
function pushes(status = 201) {
  const sent: { endpoint: string; payload: unknown; ttl: number }[] = []
  const push: Push = async (sub, payload, ttl) => {
    sent.push({ endpoint: sub.endpoint, payload, ttl })
    return status
  }
  return { sent, push }
}

describe('prompt (L6)', () => {
  it('asks once the latest revision is older than the interval, and not before', async () => {
    const phone = await newPhone()
    const endpoint = await subscribe(phone.userId, phone.deviceId)
    const id = await running(phone.userId)
    const { sent, push } = pushes()

    await runL6(env.DB, T0 + AFTER - 1, push)
    expect(sent).toEqual([])
    expect((await head(id)).prompted_at).toBeNull()

    await runL6(env.DB, T0 + AFTER, push)
    expect(await head(id)).toMatchObject({ rev: 2, source: 'prompt', prompted_at: T0 + AFTER, ended_at: null })
    expect(sent).toEqual([{ endpoint, payload: { session_id: id, rev: 2 }, ttl: PROMPT_WAIT_MINUTES * 60 }])
  })

  it('counts the interval from the latest activity, such as the phone going away', async () => {
    const user = await newUser()
    const id = await running(user)
    await revise(id, T0 + 60 * MIN, 'away', { away_at: T0 + 60 * MIN })
    const { push } = pushes()
    await runL6(env.DB, T0 + AFTER, push)
    expect((await head(id)).prompted_at).toBeNull()
    await runL6(env.DB, T0 + 60 * MIN + AFTER, push)
    expect((await head(id)).prompted_at).toBe(T0 + 60 * MIN + AFTER)
  })

  it('asks only once, and sends to every subscription of the learner', async () => {
    const phone = await newPhone()
    const other = await newPhone(phone.userId)
    await subscribe(phone.userId, phone.deviceId)
    await subscribe(phone.userId, other.deviceId)
    const id = await running(phone.userId)
    const { sent, push } = pushes()
    await runL6(env.DB, T0 + AFTER, push)
    await runL6(env.DB, T0 + AFTER + MIN, push)
    expect(sent).toHaveLength(2)
    expect((await head(id)).rev).toBe(2)
  })

  it("never asks about an ended session or another learner's subscriptions", async () => {
    const phone = await newPhone()
    const other = await newPhone()
    await subscribe(other.userId, other.deviceId)
    const id = await running(phone.userId)
    await revise(id, T0 + MIN, 'app', { ended_at: T0 + MIN })
    const { sent, push } = pushes()
    await runL6(env.DB, T0 + 10 * AFTER, push)
    expect(sent).toEqual([])
    expect((await head(id)).rev).toBe(2)
  })

  it("sends each learner's question only to that learner", async () => {
    const a = await newPhone()
    const b = await newPhone()
    const toA = await subscribe(a.userId, a.deviceId)
    const toB = await subscribe(b.userId, b.deviceId)
    const idA = await running(a.userId)
    const idB = await running(b.userId)
    const { sent, push } = pushes()
    await runL6(env.DB, T0 + AFTER, push)
    expect(sent.map((s) => [s.endpoint, (s.payload as { session_id: number }).session_id]).sort()).toEqual(
      [[toA, idA], [toB, idB]].sort(),
    )
  })

  it('still sends to the other subscriptions when one send fails outright', async () => {
    const phone = await newPhone()
    const other = await newPhone(phone.userId)
    const broken = await subscribe(phone.userId, phone.deviceId)
    const gone = await subscribe(phone.userId, other.deviceId)
    await running(phone.userId)
    await runL6(env.DB, T0 + AFTER, async (sub) => {
      if (sub.endpoint === broken) throw new Error('network')
      return 410
    })
    const left = await env.DB.prepare('SELECT endpoint FROM push_subscriptions WHERE endpoint IN (?, ?)').bind(broken, gone).all()
    expect(left.results).toEqual([{ endpoint: broken }])
  })

  it('still asks a learner who has no subscription, so the session cannot run on unseen', async () => {
    const user = await newUser()
    const id = await running(user)
    const { sent, push } = pushes()
    await runL6(env.DB, T0 + AFTER, push)
    expect(sent).toEqual([])
    expect((await head(id)).prompted_at).toBe(T0 + AFTER)
  })

  it('forgets a subscription the push service no longer knows', async () => {
    const phone = await newPhone()
    const endpoint = await subscribe(phone.userId, phone.deviceId)
    await running(phone.userId)
    await runL6(env.DB, T0 + AFTER, pushes(410).push)
    const left = await env.DB.prepare('SELECT 1 FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).first()
    expect(left).toBeNull()
  })

  it('keeps a subscription when the push service fails for a while', async () => {
    const phone = await newPhone()
    const endpoint = await subscribe(phone.userId, phone.deviceId)
    await running(phone.userId)
    await runL6(env.DB, T0 + AFTER, pushes(503).push)
    const left = await env.DB.prepare('SELECT 1 FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).first()
    expect(left).not.toBeNull()
  })
})

describe('timeout (L6)', () => {
  it('ends the session at the time it asked, once the wait is over, and not before', async () => {
    const user = await newUser()
    const id = await running(user)
    const { push } = pushes()
    await runL6(env.DB, T0 + AFTER, push)
    await runL6(env.DB, T0 + AFTER + WAIT - 1, push)
    expect((await head(id)).ended_at).toBeNull()
    await runL6(env.DB, T0 + AFTER + WAIT, push)
    expect(await head(id)).toMatchObject({ rev: 3, source: 'timeout', ended_at: T0 + AFTER })
  })

  it('raises the end to the start when a fix moved the start past the question', async () => {
    const user = await newUser()
    const id = await running(user)
    const { push } = pushes()
    await runL6(env.DB, T0 + AFTER, push)
    await revise(id, T0 + AFTER + MIN, 'manual', { started_at: T0 + AFTER + MIN })
    await runL6(env.DB, T0 + AFTER + WAIT, push)
    expect(await head(id)).toMatchObject({ source: 'timeout', ended_at: T0 + AFTER + MIN })
  })

  it('does not end a session the learner extended', async () => {
    const user = await newUser()
    const id = await running(user)
    const { push } = pushes()
    await runL6(env.DB, T0 + AFTER, push)
    await revise(id, T0 + AFTER + MIN, 'extend', { prompted_at: null })
    await runL6(env.DB, T0 + AFTER + WAIT, push)
    expect(await head(id)).toMatchObject({ source: 'extend', ended_at: null, prompted_at: null })
  })
})
