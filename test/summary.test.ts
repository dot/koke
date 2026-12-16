import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { MIN_SESSION_MINUTES } from '../src/shared/moss.ts'
import { summary } from '../src/worker/summary.ts'
import { call, newPc, newPhone, newUser } from './helpers.ts'

// Wednesday 2026-11-18, 12:00 JST. Its week starts on Monday 11-16.
const NOW = jst('2026-11-18 12:00')
const MIN = 60_000

function jst(at: string): number {
  return Date.parse(`${at.replace(' ', 'T')}:00+09:00`)
}

async function addSubject(userId: number, name: string, opts: { parent?: number; hidden?: boolean } = {}) {
  const row = await env.DB.prepare(
    'INSERT INTO subjects (user_id, parent_id, name, position, hidden, created_at) VALUES (?, ?, ?, 0, ?, 0) RETURNING subject_id',
  )
    .bind(userId, opts.parent ?? null, name, opts.hidden ? 1 : 0)
    .first<{ subject_id: number }>()
  return row!.subject_id
}

type SessionOpts = { subject?: number; ms?: number }

// A session recorded when it started, written straight to D1 so it can sit anywhere in time.
// `minutes` null leaves it running.
async function addSession(userId: number, start: string | number, minutes: number | null, opts: SessionOpts = {}) {
  const startedAt = typeof start === 'number' ? start : jst(start)
  const endedAt = minutes === null ? null : startedAt + minutes * MIN + (opts.ms ?? 0)
  const row = await env.DB.prepare('INSERT INTO sessions (user_id, created_at) VALUES (?, ?) RETURNING session_id')
    .bind(userId, startedAt)
    .first<{ session_id: number }>()
  const sessionId = row!.session_id
  await revise(sessionId, 1, userId, { subject: opts.subject, startedAt, endedAt })
  return sessionId
}

async function revise(
  sessionId: number,
  rev: number,
  userId: number,
  r: { subject?: number; startedAt: number; endedAt: number | null; deleted?: boolean },
) {
  await env.DB.prepare(
    `INSERT INTO session_revisions (session_id, rev, user_id, subject_id, started_at, ended_at, deleted, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(sessionId, rev, userId, r.subject ?? null, r.startedAt, r.endedAt, r.deleted ? 1 : 0, rev === 1 ? 'app' : 'manual', r.startedAt)
    .run()
}

const all = (userId: number, now = NOW) => summary(env.DB, userId, null, now)
const dayMap = (days: { date: string; minutes: number }[]) => Object.fromEntries(days.map((d) => [d.date, d.minutes]))

describe('days (L7)', () => {
  it("adds a day's sessions up before rounding down to whole minutes", async () => {
    const user = await newUser()
    await addSession(user, '2026-11-10 09:00', 30, { ms: 30_000 })
    await addSession(user, '2026-11-10 10:00', 29, { ms: 30_000 })
    expect((await all(user))!.days).toEqual([{ date: '2026-11-10', minutes: 60 }])
  })

  it('counts a session on the JST day it started, even when it ran past midnight', async () => {
    const user = await newUser()
    await addSession(user, '2026-11-10 23:30', 90)
    await addSession(user, '2026-11-12 08:00', 10) // 11-11 23:00 UTC
    expect(dayMap((await all(user))!.days)).toEqual({ '2026-11-10': 90, '2026-11-12': 10 })
  })

  it("follows each session's current revision and leaves deleted sessions out", async () => {
    const user = await newUser()
    const moved = await addSession(user, '2026-11-10 09:00', 60)
    await revise(moved, 2, user, { startedAt: jst('2026-11-11 09:00'), endedAt: jst('2026-11-11 09:45') })
    const removed = await addSession(user, '2026-11-12 09:00', 60)
    await revise(removed, 2, user, { startedAt: jst('2026-11-12 09:00'), endedAt: jst('2026-11-12 10:00'), deleted: true })
    expect((await all(user))!.days).toEqual([{ date: '2026-11-11', minutes: 45 }])
  })

  it('leaves a running session out until it ends, however long it has run', async () => {
    const user = await newUser()
    await addSession(user, '2026-11-18 09:00', 5)
    await addSession(user, NOW - 90 * MIN, null)
    const s = (await all(user))!
    expect(s.days).toEqual([{ date: '2026-11-18', minutes: 5 }])
    expect(s.week_minutes).toBe(5)
  })

  it('covers today and the 370 days before it', async () => {
    const user = await newUser()
    await addSession(user, '2025-11-12 23:00', 10) // 371 days before today
    await addSession(user, '2025-11-13 00:00', 20) // 370 days before today
    expect((await all(user))!.days).toEqual([{ date: '2025-11-13', minutes: 20 }])
  })

  it(`leaves a session that ended before ${MIN_SESSION_MINUTES} minutes out of the days, the totals and the streak`, async () => {
    const user = await newUser()
    await addSession(user, '2026-11-17 09:00', MIN_SESSION_MINUTES)
    await addSession(user, '2026-11-18 09:00', MIN_SESSION_MINUTES - 1, { ms: 59_000 })
    const s = (await all(user))!
    expect(s.days).toEqual([{ date: '2026-11-17', minutes: MIN_SESSION_MINUTES }])
    expect(s.week_minutes).toBe(MIN_SESSION_MINUTES)
    expect(s.streak_days).toBe(1)
  })

  it(`leaves a short session out of a day that has others, and never adds short ones up`, async () => {
    const user = await newUser()
    await addSession(user, '2026-11-17 09:00', 30)
    await addSession(user, '2026-11-17 10:00', 1)
    await addSession(user, '2026-11-18 09:00', 2)
    await addSession(user, '2026-11-18 10:00', 2)
    expect((await all(user))!.days).toEqual([{ date: '2026-11-17', minutes: 30 }])
  })

  it("never counts another learner's sessions", async () => {
    const user = await newUser()
    const other = await newUser()
    await addSession(other, '2026-11-10 09:00', 60)
    expect((await all(user))!.days).toEqual([])
  })
})

describe('subject filter (L7)', () => {
  it('counts a parent with its children, a child alone, and uncategorized sessions only under all', async () => {
    const user = await newUser()
    const math = await addSubject(user, 'math')
    const algebra = await addSubject(user, 'algebra', { parent: math })
    const english = await addSubject(user, 'english')
    await addSession(user, '2026-11-10 09:00', 10, { subject: math })
    await addSession(user, '2026-11-10 10:00', 20, { subject: algebra })
    await addSession(user, '2026-11-10 11:00', 40, { subject: english })
    await addSession(user, '2026-11-10 12:00', 80)
    const minutes = async (subject: number | null) => (await summary(env.DB, user, subject, NOW))!.days[0]?.minutes
    expect(await minutes(null)).toBe(150)
    expect(await minutes(math)).toBe(30)
    expect(await minutes(algebra)).toBe(20)
    expect(await minutes(english)).toBe(40)
  })

  it('still counts a hidden subject, under all and on its own', async () => {
    const user = await newUser()
    const old = await addSubject(user, 'old', { hidden: true })
    await addSession(user, '2026-11-10 09:00', 15, { subject: old })
    expect((await all(user))!.days[0]?.minutes).toBe(15)
    expect((await summary(env.DB, user, old, NOW))!.days[0]?.minutes).toBe(15)
  })

  it("answers null for a subject that is not the learner's", async () => {
    const user = await newUser()
    const theirs = await addSubject(await newUser(), 'theirs')
    expect(await summary(env.DB, user, theirs, NOW)).toBeNull()
  })
})

describe('today (L7)', () => {
  it("names the server's JST today, so the client's calendar matches the totals", async () => {
    const user = await newUser()
    expect((await all(user, jst('2026-11-30 23:59')))!.today).toBe('2026-11-30')
    expect((await all(user, jst('2026-12-01 00:00')))!.today).toBe('2026-12-01')
  })
})

describe('totals (L7)', () => {
  it('totals the week from Monday and the month from the 1st, in JST', async () => {
    const user = await newUser()
    await addSession(user, '2026-10-31 20:00', 10)
    await addSession(user, '2026-11-01 08:00', 20) // 10-31 23:00 UTC
    await addSession(user, '2026-11-15 20:00', 40) // Sunday
    await addSession(user, '2026-11-16 08:00', 80) // Monday, 11-15 23:00 UTC
    await addSession(user, '2026-11-18 09:00', 160)
    const s = (await all(user))!
    expect(s.week_minutes).toBe(240)
    expect(s.month_minutes).toBe(300)
  })
})

describe('streak (L7)', () => {
  it('counts back from today when today has study', async () => {
    const user = await newUser()
    for (const day of ['2026-11-14', '2026-11-16', '2026-11-17', '2026-11-18']) await addSession(user, `${day} 09:00`, 5)
    expect((await all(user))!.streak_days).toBe(3)
  })

  it('counts back from yesterday while today has nothing yet', async () => {
    const user = await newUser()
    for (const day of ['2026-11-15', '2026-11-16', '2026-11-17']) await addSession(user, `${day} 09:00`, 5)
    expect((await all(user))!.streak_days).toBe(3)
  })

  it('is zero when neither today nor yesterday has study', async () => {
    const user = await newUser()
    await addSession(user, '2026-11-16 09:00', 5)
    expect((await all(user))!.streak_days).toBe(0)
  })

  it('reads further back when every day of the 53 weeks was studied', async () => {
    const user = await newUser()
    const days = 400
    for (let i = days - 1; i >= 0; i--) await addSession(user, NOW - i * 86_400_000 - 60 * MIN, 5)
    const s = (await all(user))!
    expect(s.streak_days).toBe(days)
    expect(s.days).toHaveLength(371)
  })
})

describe('GET /api/summary', () => {
  it('needs a signed-in device', async () => {
    expect((await call('/api/summary?subject=all')).status).toBe(401)
  })

  it('answers a phone and a paired PC with the same moss', async () => {
    const phone = await newPhone()
    await addSession(phone.userId, Date.now() - 60 * MIN, 30)
    const pc = await newPc(phone.cookie)
    const fromPhone = await (await call('/api/summary?subject=all', { cookie: phone.cookie })).json()
    const fromPc = await (await call('/api/summary?subject=all', { cookie: pc })).json()
    expect(fromPhone).toMatchObject({ week_minutes: expect.any(Number), month_minutes: expect.any(Number), streak_days: 1 })
    expect(fromPc).toEqual(fromPhone)
  })

  it('takes a subject id of the learner', async () => {
    const phone = await newPhone()
    const math = await addSubject(phone.userId, 'math')
    expect((await call(`/api/summary?subject=${math}`, { cookie: phone.cookie })).status).toBe(200)
  })

  it("answers 404 for another learner's subject", async () => {
    const phone = await newPhone()
    const theirs = await addSubject(await newUser(), 'theirs')
    expect((await call(`/api/summary?subject=${theirs}`, { cookie: phone.cookie })).status).toBe(404)
  })

  it('answers 400 when the subject is missing or malformed', async () => {
    const phone = await newPhone()
    for (const q of ['', '?subject=', '?subject=0', '?subject=math', '?subject=1.5'])
      expect((await call(`/api/summary${q}`, { cookie: phone.cookie })).status).toBe(400)
  })
})
