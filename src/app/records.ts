import { DAY, jstToday, monthDay } from './moss.ts'

// L8: the 記録 tab. Days are JST calendar days, as on the moss, and a session belongs to the day it started.
const JST = 9 * 3_600_000
const MIN = 60_000
export const PAGE_DAYS = 14

// Structural, not api.ts's type: the tests import this file under the Worker's types.
type ListedSession = { started_at: number; ended_at: number | null; subject_path: string[] | null }

export type RecordRow<S> = { session: S; minutes: number }
export type RecordDay<S> = { day: number; minutes: number; rows: RecordRow<S>[] }

const dayStart = (day: number) => day * DAY - JST

// Page 0 is the PAGE_DAYS days ending today; each further page is the PAGE_DAYS days before it.
export function pageRange(today: number, page: number): { from: number; to: number } {
  const last = today - page * PAGE_DAYS
  return { from: dayStart(last - PAGE_DAYS + 1), to: dayStart(last + 1) }
}

// The page whose range holds `at`, so a fix can re-read just that page.
export const pageOf = (today: number, at: number) => Math.floor((today - jstToday(at)) / PAGE_DAYS)

// A running session counts up to now; one that started after now (a skewed clock) counts zero.
const duration = (s: ListedSession, now: number) => (s.ended_at ?? Math.max(now, s.started_at)) - s.started_at

// Sessions arrive newest first. A day's total adds its sessions up before rounding down, as the moss does,
// so it can be a minute more than its rows' minutes added up.
export function groupByDay<S extends ListedSession>(sessions: S[], now: number): RecordDay<S>[] {
  const days: { day: number; ms: number; rows: RecordRow<S>[] }[] = []
  for (const session of sessions) {
    const day = jstToday(session.started_at)
    let group = days.at(-1)
    if (group?.day !== day) {
      group = { day, ms: 0, rows: [] }
      days.push(group)
    }
    const ms = duration(session, now)
    group.ms += ms
    group.rows.push({ session, minutes: Math.floor(ms / MIN) })
  }
  return days.map(({ day, ms, rows }) => ({ day, minutes: Math.floor(ms / MIN), rows }))
}

export const subjectLabel = (path: string[] | null) => (path === null ? '教科なし' : path.join(' › '))

export function clock(at: number): string {
  const d = new Date(at + JST)
  return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

// "9:00 – 10:15"; an end on the next day is "翌0:15", and a later one names its date.
export function timeRange(s: ListedSession): string {
  if (s.ended_at === null) return `${clock(s.started_at)} – 計測中`
  const days = jstToday(s.ended_at) - jstToday(s.started_at)
  const end = days === 0 ? clock(s.ended_at) : days === 1 ? `翌${clock(s.ended_at)}` : `${monthDay(jstToday(s.ended_at))} ${clock(s.ended_at)}`
  return `${clock(s.started_at)} – ${end}`
}
