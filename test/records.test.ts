import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { MIN_SESSION_MINUTES } from '../src/shared/moss.ts'
import { MAX_RANGE_DAYS } from '../src/worker/constants.ts'
import { call, newPc, newPhone, newUser } from './helpers.ts'

const MIN = 60_000
const DAY = 86_400_000

function jst(at: string): number {
  return Date.parse(`${at.replace(' ', 'T')}:00+09:00`)
}

async function addSubject(userId: number, name: string, parent: number | null = null) {
  const row = await env.DB.prepare(
    'INSERT INTO subjects (user_id, parent_id, name, position, hidden, created_at) VALUES (?, ?, ?, 0, 0, 0) RETURNING subject_id',
  )
    .bind(userId, parent, name)
    .first<{ subject_id: number }>()
  return row!.subject_id
}

type Rev = { subject?: number | null; startedAt: number; endedAt: number | null; deleted?: boolean }

async function revise(sessionId: number, rev: number, userId: number, r: Rev) {
  await env.DB.prepare(
    `INSERT INTO session_revisions (session_id, rev, user_id, subject_id, started_at, ended_at, deleted, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(sessionId, rev, userId, r.subject ?? null, r.startedAt, r.endedAt, r.deleted ? 1 : 0, rev === 1 ? 'app' : 'manual', r.startedAt)
    .run()
}

// A session recorded when it started, written straight to D1 so it can sit anywhere in time.
// `minutes` null leaves it running.
async function addSession(userId: number, start: string, minutes: number | null, subject?: number, ms = 0) {
  const startedAt = jst(start)
  const row = await env.DB.prepare('INSERT INTO sessions (user_id, created_at) VALUES (?, ?) RETURNING session_id')
    .bind(userId, startedAt)
    .first<{ session_id: number }>()
  const sessionId = row!.session_id
  await revise(sessionId, 1, userId, { subject, startedAt, endedAt: minutes === null ? null : startedAt + minutes * MIN + ms })
  return sessionId
}

type Listed = { session_id: number; rev: number; started_at: number; ended_at: number | null; subject_path: string[] | null }

async function list(cookie: string, from: number, to: number) {
  const res = await call(`/api/sessions?from=${from}&to=${to}`, { cookie })
  expect(res.status).toBe(200)
  return ((await res.json()) as { sessions: Listed[] }).sessions
}

const ids = (sessions: Listed[]) => sessions.map((s) => s.session_id)

describe('GET /api/sessions (L8)', () => {
  it('lists the sessions started in [from, to), newest first', async () => {
    const phone = await newPhone()
    const before = await addSession(phone.userId, '2026-11-09 23:59', 10)
    const first = await addSession(phone.userId, '2026-11-10 00:00', 10)
    const second = await addSession(phone.userId, '2026-11-12 09:00', 10)
    const last = await addSession(phone.userId, '2026-11-23 23:59', 10)
    const after = await addSession(phone.userId, '2026-11-24 00:00', 10)
    const sessions = await list(phone.cookie, jst('2026-11-10 00:00'), jst('2026-11-24 00:00'))
    expect(ids(sessions)).toEqual([last, second, first])
    expect(ids(sessions)).not.toContain(before)
    expect(ids(sessions)).not.toContain(after)
  })

  it("answers each session's current revision with when it was recorded", async () => {
    const phone = await newPhone()
    const id = await addSession(phone.userId, '2026-11-10 09:00', 60)
    await revise(id, 2, phone.userId, { startedAt: jst('2026-11-10 09:15'), endedAt: jst('2026-11-10 10:00') })
    const [s] = await list(phone.cookie, jst('2026-11-10 00:00'), jst('2026-11-11 00:00'))
    expect(s).toEqual({
      session_id: id,
      rev: 2,
      subject_id: null,
      recorded_at: jst('2026-11-10 09:00'),
      started_at: jst('2026-11-10 09:15'),
      ended_at: jst('2026-11-10 10:00'),
      away_at: null,
      prompted_at: null,
      subject_path: null,
    })
  })

  it('leaves deleted sessions out', async () => {
    const phone = await newPhone()
    const kept = await addSession(phone.userId, '2026-11-10 09:00', 30)
    const removed = await addSession(phone.userId, '2026-11-10 10:00', 30)
    await revise(removed, 2, phone.userId, { startedAt: jst('2026-11-10 10:00'), endedAt: jst('2026-11-10 10:30'), deleted: true })
    expect(ids(await list(phone.cookie, jst('2026-11-10 00:00'), jst('2026-11-11 00:00')))).toEqual([kept])
  })

  it('follows a fix that moved the start into or out of the range, up to 7 days away', async () => {
    const phone = await newPhone()
    const movedIn = await addSession(phone.userId, '2026-11-03 09:00', 30)
    await revise(movedIn, 2, phone.userId, { startedAt: jst('2026-11-10 08:00'), endedAt: jst('2026-11-10 08:30') })
    const movedOut = await addSession(phone.userId, '2026-11-10 12:00', 30)
    await revise(movedOut, 2, phone.userId, { startedAt: jst('2026-11-09 12:00'), endedAt: jst('2026-11-09 12:30') })
    const movedBack = await addSession(phone.userId, '2026-11-17 23:00', 30)
    await revise(movedBack, 2, phone.userId, { startedAt: jst('2026-11-10 23:30'), endedAt: jst('2026-11-11 00:00') })
    const sessions = await list(phone.cookie, jst('2026-11-10 00:00'), jst('2026-11-11 00:00'))
    expect(ids(sessions)).toEqual([movedBack, movedIn])
  })

  it('finds a session moved exactly 7 days, from either edge of the range', async () => {
    const phone = await newPhone()
    const toStart = await addSession(phone.userId, '2026-11-03 00:00', 30)
    await revise(toStart, 2, phone.userId, { startedAt: jst('2026-11-10 00:00'), endedAt: jst('2026-11-10 00:30') })
    const toEnd = await addSession(phone.userId, '2026-11-17 23:59', 30)
    await revise(toEnd, 2, phone.userId, { startedAt: jst('2026-11-10 23:59'), endedAt: jst('2026-11-11 00:29') })
    const sessions = await list(phone.cookie, jst('2026-11-10 00:00'), jst('2026-11-11 00:00'))
    expect(ids(sessions)).toEqual([toEnd, toStart])
  })

  it('leaves out the running session until it ends', async () => {
    const phone = await newPhone()
    const start = Date.now() - 20 * MIN
    const row = await env.DB.prepare('INSERT INTO sessions (user_id, created_at) VALUES (?, ?) RETURNING session_id')
      .bind(phone.userId, start)
      .first<{ session_id: number }>()
    await revise(row!.session_id, 1, phone.userId, { startedAt: start, endedAt: null })
    const sessions = await list(phone.cookie, start - DAY, start + DAY)
    expect(sessions).toEqual([])
  })

  it(`leaves out a session that ended before ${MIN_SESSION_MINUTES} minutes`, async () => {
    const phone = await newPhone()
    const counted = await addSession(phone.userId, '2026-11-10 09:00', MIN_SESSION_MINUTES)
    await addSession(phone.userId, '2026-11-10 10:00', MIN_SESSION_MINUTES - 1, undefined, 59_000)
    const sessions = await list(phone.cookie, jst('2026-11-10 00:00'), jst('2026-11-11 00:00'))
    expect(ids(sessions)).toEqual([counted])
  })

  it(`leaves out a session fixed to last less than ${MIN_SESSION_MINUTES} minutes`, async () => {
    const phone = await newPhone()
    const shortened = await addSession(phone.userId, '2026-11-10 09:00', 30)
    await revise(shortened, 2, phone.userId, { startedAt: jst('2026-11-10 09:00'), endedAt: jst('2026-11-10 09:01') })
    expect(await list(phone.cookie, jst('2026-11-10 00:00'), jst('2026-11-11 00:00'))).toEqual([])
  })

  it('names the subject with its parent first, and null when there is none', async () => {
    const phone = await newPhone()
    const math = await addSubject(phone.userId, '数学')
    const math1 = await addSubject(phone.userId, '数I', math)
    await addSession(phone.userId, '2026-11-10 09:00', 10, math)
    await addSession(phone.userId, '2026-11-10 10:00', 10, math1)
    await addSession(phone.userId, '2026-11-10 11:00', 10)
    const sessions = await list(phone.cookie, jst('2026-11-10 00:00'), jst('2026-11-11 00:00'))
    expect(sessions.map((s) => s.subject_path)).toEqual([null, ['数学', '数I'], ['数学']])
  })

  it("never lists another learner's sessions", async () => {
    const phone = await newPhone()
    const other = await newUser()
    await addSession(other, '2026-11-10 09:00', 30)
    expect(await list(phone.cookie, jst('2026-11-10 00:00'), jst('2026-11-11 00:00'))).toEqual([])
  })

  it('answers a paired PC too, since it only reads', async () => {
    const phone = await newPhone()
    const id = await addSession(phone.userId, '2026-11-10 09:00', 30)
    const pc = await newPc(phone.cookie)
    expect(ids(await list(pc, jst('2026-11-10 00:00'), jst('2026-11-11 00:00')))).toEqual([id])
  })

  it('needs a signed-in device', async () => {
    expect((await call('/api/sessions?from=0&to=1')).status).toBe(401)
  })

  it(`takes a range of up to ${MAX_RANGE_DAYS} days`, async () => {
    const phone = await newPhone()
    const from = jst('2026-11-01 00:00')
    expect((await call(`/api/sessions?from=${from}&to=${from + MAX_RANGE_DAYS * DAY}`, { cookie: phone.cookie })).status).toBe(200)
    expect((await call(`/api/sessions?from=${from}&to=${from + MAX_RANGE_DAYS * DAY + 1}`, { cookie: phone.cookie })).status).toBe(400)
  })

  it('answers 400 when from or to is missing, not a whole number, or out of order', async () => {
    const phone = await newPhone()
    const from = jst('2026-11-01 00:00')
    const to = from + DAY
    for (const q of [
      '',
      `?from=${from}`,
      `?to=${to}`,
      `?from=&to=${to}`,
      `?from=${from}&to=abc`,
      `?from=${from}.5&to=${to}`,
      '?from=-1&to=1000',
      `?from=${from}&to=1e20`,
      `?from=9007199254740993&to=9007199254740994`,
      `?from=${to}&to=${from}`,
      `?from=${from}&to=${from}`,
    ])
      expect((await call(`/api/sessions${q}`, { cookie: phone.cookie })).status, q).toBe(400)
  })
})
