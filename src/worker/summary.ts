import { MIN_STUDY_MINUTES } from '../shared/moss.ts'

// L7: minutes per JST day for the moss, with the week and month totals and the streak.
// The query is the one measured in docs/api.md "Query cost"; keep it off sessions_current.

const DAY = 86_400_000
const JST = 9 * 3_600_000
// 53 weeks: today and the 370 days before it.
const WINDOW_DAYS = 371
// L8 moves started_at at most this far from sessions.created_at, so the created_at range finds every session.
const MAX_SHIFT = 7 * DAY

export type Day = { date: string; minutes: number }
export type Summary = { today: string; days: Day[]; week_minutes: number; month_minutes: number; streak_days: number }

// D1 binds JS numbers as REAL, so now is cast back for the division to round down. A session
// started after now was taken (a start racing this read) counts as zero rather than negative.
const DAYS_SQL = `
WITH recent AS (
  SELECT s.session_id,
         (SELECT MAX(rev) FROM session_revisions x WHERE x.session_id = s.session_id) AS rev
  FROM sessions s
  WHERE s.user_id = ?1 AND s.created_at >= ?2 - ${MAX_SHIFT} AND s.created_at < ?3 + ${MAX_SHIFT}
)
SELECT date((h.started_at + ${JST}) / 1000, 'unixepoch') AS date,
       SUM(COALESCE(h.ended_at, MAX(CAST(?4 AS INTEGER), h.started_at)) - h.started_at) / 60000 AS minutes
FROM recent JOIN session_revisions h ON h.session_id = recent.session_id AND h.rev = recent.rev
WHERE h.deleted = 0 AND h.started_at >= ?2 AND h.started_at < ?3
  AND (?5 IS NULL OR h.subject_id IN (
        SELECT subject_id FROM subjects WHERE subject_id = ?5 OR parent_id = ?5))
GROUP BY date
HAVING minutes >= ${MIN_STUDY_MINUTES}
ORDER BY date`

// JST day number: days since 1970-01-01 in JST.
const jstDay = (at: number) => Math.floor((at + JST) / DAY)
const dayStart = (day: number) => day * DAY - JST
const isoDate = (day: number) => new Date(day * DAY).toISOString().slice(0, 10)

async function readDays(db: D1Database, userId: number, subject: number | null, fromDay: number, toDay: number, now: number) {
  const { results } = await db
    .prepare(DAYS_SQL)
    .bind(userId, dayStart(fromDay), dayStart(toDay + 1), now, subject)
    .all<Day>()
  return results
}

// null when the subject is not one of the learner's.
export async function summary(db: D1Database, userId: number, subject: number | null, now: number): Promise<Summary | null> {
  if (subject !== null) {
    const owned = await db
      .prepare('SELECT 1 FROM subjects WHERE subject_id = ? AND user_id = ? AND deleted_at IS NULL')
      .bind(subject, userId)
      .first()
    if (!owned) return null
  }

  const today = jstDay(now)
  let windowStart = today - WINDOW_DAYS + 1
  const days = await readDays(db, userId, subject, windowStart, today, now)

  const date = new Date(today * DAY)
  const monday = isoDate(today - ((date.getUTCDay() + 6) % 7))
  const firstOfMonth = isoDate(today - date.getUTCDate() + 1)
  const total = (from: string) => days.filter((d) => d.date >= from).reduce((sum, d) => sum + d.minutes, 0)

  // Counted from yesterday while today has nothing yet, so the streak lasts until the day is over.
  const studied = new Set(days.map((d) => d.date))
  let day = studied.has(isoDate(today)) ? today : today - 1
  let streak = 0
  for (;;) {
    if (day < windowStart) {
      // Every day of the window was studied: read the 53 weeks before it the same way.
      const earlier = await readDays(db, userId, subject, windowStart - WINDOW_DAYS, windowStart - 1, now)
      for (const d of earlier) studied.add(d.date)
      windowStart -= WINDOW_DAYS
    }
    if (!studied.has(isoDate(day))) break
    streak++
    day--
  }

  return { today: isoDate(today), days, week_minutes: total(monday), month_minutes: total(firstOfMonth), streak_days: streak }
}
