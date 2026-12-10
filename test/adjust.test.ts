import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { runL6 } from '../src/worker/l6.ts'
import { call, newPc, newPhone, newUser } from './helpers.ts'

const MIN = 60_000
const DAY = 86_400_000

type Session = {
  session_id: number
  rev: number
  subject_id: number | null
  recorded_at: number
  started_at: number
  ended_at: number | null
  away_at: number | null
  prompted_at: number | null
}
type Write = { applied: boolean; session: Session }

async function addSubject(userId: number, name: string, parent: number | null = null) {
  const row = await env.DB.prepare(
    'INSERT INTO subjects (user_id, parent_id, name, position, hidden, created_at) VALUES (?, ?, ?, 0, 0, 0) RETURNING subject_id',
  )
    .bind(userId, parent, name)
    .first<{ subject_id: number }>()
  return row!.subject_id
}

// A session recorded at `startedAt`, written straight to D1 so it can sit anywhere in the past.
async function addSession(userId: number, startedAt: number, endedAt: number | null, subject: number | null = null) {
  const row = await env.DB.prepare('INSERT INTO sessions (user_id, created_at) VALUES (?, ?) RETURNING session_id')
    .bind(userId, startedAt)
    .first<{ session_id: number }>()
  await env.DB.prepare(
    `INSERT INTO session_revisions (session_id, rev, user_id, subject_id, started_at, ended_at, deleted, source, created_at)
     VALUES (?, 1, ?, ?, ?, ?, 0, 'app', ?)`,
  )
    .bind(row!.session_id, userId, subject, startedAt, endedAt, startedAt)
    .run()
  return row!.session_id
}

async function adjust(cookie: string, sessionId: number, body: unknown) {
  const res = await call(`/api/sessions/${sessionId}/adjust`, { cookie, body })
  return { status: res.status, body: (await res.json()) as Write }
}

const revisions = async (sessionId: number) =>
  (
    await env.DB.prepare(
      'SELECT rev, source, subject_id, started_at, ended_at, away_at, prompted_at, deleted FROM session_revisions WHERE session_id = ? ORDER BY rev',
    )
      .bind(sessionId)
      .all()
  ).results

// An ended session from yesterday, an hour long.
async function ended(userId: number, subject: number | null = null) {
  const start = Date.now() - DAY
  return { id: await addSession(userId, start, start + 60 * MIN, subject), start }
}

describe('adjust (L8)', () => {
  it('changes the start, end and subject in one manual revision, keeping the rest', async () => {
    const phone = await newPhone()
    const math = await addSubject(phone.userId, 'math')
    const { id, start } = await ended(phone.userId)
    const { status, body } = await adjust(phone.cookie, id, {
      base_rev: 1,
      started_at: start + 10 * MIN,
      ended_at: start + 50 * MIN,
      subject_id: math,
    })
    expect(status).toBe(200)
    expect(body.applied).toBe(true)
    expect(body.session).toMatchObject({ rev: 2, subject_id: math, recorded_at: start, started_at: start + 10 * MIN, ended_at: start + 50 * MIN })
    expect((await revisions(id))[1]).toMatchObject({ rev: 2, source: 'manual', deleted: 0 })
  })

  it('changes only the fields sent', async () => {
    const phone = await newPhone()
    const math = await addSubject(phone.userId, 'math')
    const { id, start } = await ended(phone.userId, math)
    const { body } = await adjust(phone.cookie, id, { base_rev: 1, ended_at: start + 30 * MIN })
    expect(body.session).toMatchObject({ subject_id: math, started_at: start, ended_at: start + 30 * MIN })
  })

  it('makes a session uncategorized with a null subject', async () => {
    const phone = await newPhone()
    const math = await addSubject(phone.userId, 'math')
    const { id } = await ended(phone.userId, math)
    expect((await adjust(phone.cookie, id, { base_rev: 1, subject_id: null })).body.session.subject_id).toBeNull()
  })

  it('takes a child subject', async () => {
    const phone = await newPhone()
    const math = await addSubject(phone.userId, 'math')
    const math1 = await addSubject(phone.userId, 'math 1', math)
    const { id } = await ended(phone.userId)
    expect((await adjust(phone.cookie, id, { base_rev: 1, subject_id: math1 })).body.session.subject_id).toBe(math1)
  })

  it('deletes a session, which then answers 409 to any further fix', async () => {
    const phone = await newPhone()
    const { id } = await ended(phone.userId)
    const { status, body } = await adjust(phone.cookie, id, { base_rev: 1, deleted: true })
    expect(status).toBe(200)
    expect(body.applied).toBe(true)
    expect((await revisions(id)).at(-1)).toMatchObject({ rev: 2, source: 'manual', deleted: 1 })
    expect((await adjust(phone.cookie, id, { base_rev: 2, deleted: false })).status).toBe(409)
    expect((await adjust(phone.cookie, id, { base_rev: 2, subject_id: null })).status).toBe(409)
  })

  it('answers a stale base_rev with the head and writes nothing', async () => {
    const phone = await newPhone()
    const { id, start } = await ended(phone.userId)
    await adjust(phone.cookie, id, { base_rev: 1, ended_at: start + 30 * MIN })
    const { status, body } = await adjust(phone.cookie, id, { base_rev: 1, ended_at: start + 40 * MIN })
    expect(status).toBe(200)
    expect(body).toMatchObject({ applied: false, session: { rev: 2, ended_at: start + 30 * MIN } })
    expect(await revisions(id)).toHaveLength(2)
  })

  it('answers a stale base_rev with the head even on a deleted session', async () => {
    const phone = await newPhone()
    const { id } = await ended(phone.userId)
    await adjust(phone.cookie, id, { base_rev: 1, deleted: true })
    expect((await adjust(phone.cookie, id, { base_rev: 1, deleted: true })).body.applied).toBe(false)
  })
})

describe('adjust: times (L8)', () => {
  it('refuses a start or an end in the future', async () => {
    const phone = await newPhone()
    const { id } = await ended(phone.userId)
    const later = Date.now() + 5 * MIN
    expect((await adjust(phone.cookie, id, { base_rev: 1, ended_at: later })).status).toBe(400)
    expect((await adjust(phone.cookie, id, { base_rev: 1, started_at: later, ended_at: later })).status).toBe(400)
  })

  it('refuses an end before the start, whether the start or the end was moved', async () => {
    const phone = await newPhone()
    const { id, start } = await ended(phone.userId)
    expect((await adjust(phone.cookie, id, { base_rev: 1, ended_at: start - MIN })).status).toBe(400)
    expect((await adjust(phone.cookie, id, { base_rev: 1, started_at: start + 61 * MIN })).status).toBe(400)
    expect((await adjust(phone.cookie, id, { base_rev: 1, ended_at: start })).status).toBe(200)
  })

  it('moves the start at most 7 days from when the session was recorded, either way', async () => {
    const phone = await newPhone()
    const start = Date.now() - 8 * DAY
    const id = await addSession(phone.userId, start, start + 60 * MIN)
    expect((await adjust(phone.cookie, id, { base_rev: 1, started_at: start - 7 * DAY - 1 })).status).toBe(400)
    expect((await adjust(phone.cookie, id, { base_rev: 1, started_at: start + 60 * MIN, ended_at: start + 7 * DAY + 1 })).status).toBe(200)
    expect((await adjust(phone.cookie, id, { base_rev: 2, started_at: start + 7 * DAY + 1 })).status).toBe(400)
    expect((await adjust(phone.cookie, id, { base_rev: 2, started_at: start + 7 * DAY })).status).toBe(200)
    expect((await adjust(phone.cookie, id, { base_rev: 3, started_at: start - 7 * DAY })).status).toBe(200)
  })

  it('cannot clear the end of an ended session', async () => {
    const phone = await newPhone()
    const { id } = await ended(phone.userId)
    expect((await adjust(phone.cookie, id, { base_rev: 1, ended_at: null })).status).toBe(400)
  })
})

describe('adjust: the running session (L8)', () => {
  async function running(cookie: string) {
    const res = await call('/api/sessions', { cookie, body: {} })
    return ((await res.json()) as Write).session
  }

  it('changes its start or subject and keeps it running', async () => {
    const phone = await newPhone()
    const math = await addSubject(phone.userId, 'math')
    const s = await running(phone.cookie)
    const { body } = await adjust(phone.cookie, s.session_id, { base_rev: 1, started_at: s.started_at - 30 * MIN, subject_id: math })
    expect(body.session).toMatchObject({ started_at: s.started_at - 30 * MIN, subject_id: math, ended_at: null })
    const state = (await (await call('/api/state', { cookie: phone.cookie })).json()) as { running: Session | null }
    expect(state.running).toMatchObject({ session_id: s.session_id, rev: 2 })
  })

  it('refuses a start in the future', async () => {
    const phone = await newPhone()
    const s = await running(phone.cookie)
    expect((await adjust(phone.cookie, s.session_id, { base_rev: 1, started_at: Date.now() + 5 * MIN })).status).toBe(400)
  })

  it('stops it when an end is set', async () => {
    const phone = await newPhone()
    const s = await running(phone.cookie)
    const end = Date.now()
    const { body } = await adjust(phone.cookie, s.session_id, { base_rev: 1, ended_at: end })
    expect(body.session.ended_at).toBe(end)
    const state = (await (await call('/api/state', { cookie: phone.cookie })).json()) as { running: Session | null }
    expect(state.running).toBeNull()
  })

  it('accepts an empty end on the running session, which leaves it running', async () => {
    const phone = await newPhone()
    const s = await running(phone.cookie)
    const { status, body } = await adjust(phone.cookie, s.session_id, { base_rev: 1, ended_at: null, started_at: s.started_at - MIN })
    expect(status).toBe(200)
    expect(body.session.ended_at).toBeNull()
  })

  it('keeps the question asked while it runs', async () => {
    const phone = await newPhone()
    const start = Date.now() - 120 * MIN
    const id = await addSession(phone.userId, start, null)
    await runL6(env.DB, Date.now(), async () => 201)
    const asked = (await revisions(id)).at(-1) as { rev: number; prompted_at: number }
    expect(asked.prompted_at).not.toBeNull()
    const { body } = await adjust(phone.cookie, id, { base_rev: asked.rev, started_at: start + MIN })
    expect(body.session.prompted_at).toBe(asked.prompted_at)
  })

  it('deletes it, leaving the learner free to start again', async () => {
    const phone = await newPhone()
    const s = await running(phone.cookie)
    const { body } = await adjust(phone.cookie, s.session_id, { base_rev: 1, deleted: true })
    expect(body.applied).toBe(true)
    const state = (await (await call('/api/state', { cookie: phone.cookie })).json()) as { running: Session | null }
    expect(state.running).toBeNull()
    expect((await call('/api/sessions', { cookie: phone.cookie, body: {} })).status).toBe(200)
  })
})

describe('adjust: who and what (L8)', () => {
  it("answers 404 for another learner's session, and writes nothing", async () => {
    const phone = await newPhone()
    const { id } = await ended(await newUser())
    expect((await adjust(phone.cookie, id, { base_rev: 1, deleted: true })).status).toBe(404)
    expect(await revisions(id)).toHaveLength(1)
  })

  it("answers 404 for another learner's subject or a deleted one", async () => {
    const phone = await newPhone()
    const theirs = await addSubject(await newUser(), 'theirs')
    const gone = await addSubject(phone.userId, 'gone')
    await env.DB.prepare('UPDATE subjects SET deleted_at = 1 WHERE subject_id = ?').bind(gone).run()
    const { id } = await ended(phone.userId)
    expect((await adjust(phone.cookie, id, { base_rev: 1, subject_id: theirs })).status).toBe(404)
    expect((await adjust(phone.cookie, id, { base_rev: 1, subject_id: gone })).status).toBe(404)
  })

  it('refuses a fix from a paired PC', async () => {
    const phone = await newPhone()
    const { id } = await ended(phone.userId)
    const pc = await newPc(phone.cookie)
    expect((await call(`/api/sessions/${id}/adjust`, { cookie: pc, body: { base_rev: 1, deleted: true } })).status).toBe(403)
  })

  it('answers 400 to a malformed body', async () => {
    const phone = await newPhone()
    const { id, start } = await ended(phone.userId)
    for (const body of [
      { started_at: start },
      { base_rev: '1', started_at: start },
      { base_rev: 1 },
      { base_rev: 1, started_at: null },
      { base_rev: 1, started_at: start + 0.5 },
      { base_rev: 1, ended_at: 'later' },
      { base_rev: 1, subject_id: '3' },
      { base_rev: 1, deleted: 1 },
      { base_rev: 1, deleted: false },
      { base_rev: 1, deleted: true, ended_at: start + 30 * MIN },
      { base_rev: 1, deleted: true, subject_id: null },
    ])
      expect((await adjust(phone.cookie, id, body)).status, JSON.stringify(body)).toBe(400)
    expect(await revisions(id)).toHaveLength(1)
  })
})
