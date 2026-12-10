// The L6 job (docs/api.md): every minute, ask about running sessions that have been quiet for
// the interval, and end those whose question went unanswered for the wait.

import { MINUTE, PROMPT_AFTER_MINUTES, PROMPT_WAIT_MINUTES } from './constants.ts'

export type Subscription = { endpoint: string; p256dh: string; auth: string }
// Sends one push and answers with the push service's HTTP status.
export type Push = (sub: Subscription, payload: { session_id: number; rev: number }, ttlSeconds: number) => Promise<number>

type Running = { session_id: number; rev: number; user_id: number; prompted_at: number | null; created_at: number }

// Relies on the schema's rule that a learner's running session is always their highest session_id.
const RUNNING_SQL = `
WITH latest AS (
  SELECT (SELECT MAX(session_id) FROM sessions s WHERE s.user_id = u.user_id) AS session_id
  FROM users u
), heads AS (
  SELECT session_id,
         (SELECT MAX(rev) FROM session_revisions x WHERE x.session_id = latest.session_id) AS rev
  FROM latest WHERE session_id IS NOT NULL
)
SELECT r.session_id, r.rev, r.user_id, r.prompted_at, r.created_at
FROM heads JOIN session_revisions r ON r.session_id = heads.session_id AND r.rev = heads.rev
WHERE r.ended_at IS NULL AND r.deleted = 0`

// The next revision of a session read at `rev`. A revision the learner wrote since makes the
// schema ignore it (RAISE(IGNORE)), so RETURNING gives no row and the job does nothing more.
function next(db: D1Database, s: Running, source: 'prompt' | 'timeout', now: number) {
  const changes = source === 'prompt' ? 'ended_at, away_at, ?' : 'MAX(prompted_at, started_at), away_at, prompted_at'
  return db
    .prepare(
      `INSERT INTO session_revisions
         (session_id, rev, user_id, subject_id, started_at, ended_at, away_at, prompted_at, deleted, source, created_at)
       SELECT session_id, rev + 1, user_id, subject_id, started_at, ${changes}, deleted, ?, ?
       FROM session_revisions WHERE session_id = ? AND rev = ?
       RETURNING session_id, rev, user_id`,
    )
    .bind(...(source === 'prompt' ? [now] : []), source, now, s.session_id, s.rev)
}

export async function runL6(db: D1Database, now: number, push: Push): Promise<void> {
  const { results } = await db.prepare(RUNNING_SQL).all<Running>()
  const prompt = results.filter((s) => s.prompted_at === null && now - s.created_at >= PROMPT_AFTER_MINUTES * MINUTE)
  const timeout = results.filter((s) => s.prompted_at !== null && now - s.prompted_at >= PROMPT_WAIT_MINUTES * MINUTE)
  const writes = [...prompt.map((s) => next(db, s, 'prompt', now)), ...timeout.map((s) => next(db, s, 'timeout', now))]
  if (writes.length === 0) return
  const applied = await db.batch<{ session_id: number; rev: number; user_id: number }>(writes)
  const asked = applied.slice(0, prompt.length).flatMap((r) => r.results)
  if (asked.length === 0) return

  const users = [...new Set(asked.map((a) => a.user_id))]
  const { results: subs } = await db
    .prepare('SELECT endpoint, p256dh, auth, user_id FROM push_subscriptions WHERE user_id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(users))
    .all<Subscription & { user_id: number }>()
  const gone: string[] = []
  await Promise.all(
    asked.flatMap((a) =>
      subs
        .filter((sub) => sub.user_id === a.user_id)
        .map(async (sub) => {
          const status = await push(sub, { session_id: a.session_id, rev: a.rev }, PROMPT_WAIT_MINUTES * 60).catch(() => 0)
          // The push service forgot the subscription (the learner removed koke or turned notifications off).
          if (status === 404 || status === 410) gone.push(sub.endpoint)
        }),
    ),
  )
  if (gone.length > 0) {
    await db.batch(gone.map((endpoint) => db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint)))
  }
}
