// L8: the learner's sessions for the 記録 tab, read-only. Finds sessions the way the summary does
// (docs/api.md "Query cost"), so the rows read depend on the range, never on the whole history.

import { MIN_SESSION_MINUTES } from '../shared/moss.ts'
import { MAX_START_SHIFT } from './constants.ts'
import type { Session } from './sessions.ts'

// A record has always ended.
export type ListedSession = Session & { ended_at: number; subject_path: string[] | null }

type Row = Session & { ended_at: number; parent_name: string | null; subject_name: string | null }

// D1 binds JS numbers as REAL; the casts keep the comparisons on the integer columns' indexes.
const LIST_SQL = `
WITH recent AS (
  SELECT s.session_id, s.created_at,
         (SELECT MAX(rev) FROM session_revisions x WHERE x.session_id = s.session_id) AS rev
  FROM sessions s
  WHERE s.user_id = ?1
    AND s.created_at >= CAST(?2 AS INTEGER) - ${MAX_START_SHIFT} AND s.created_at < CAST(?3 AS INTEGER) + ${MAX_START_SHIFT}
)
SELECT h.session_id, h.rev, h.subject_id, recent.created_at AS recorded_at,
       h.started_at, h.ended_at, h.away_at, h.prompted_at,
       p.name AS parent_name, c.name AS subject_name
FROM recent JOIN session_revisions h ON h.session_id = recent.session_id AND h.rev = recent.rev
LEFT JOIN subjects c ON c.subject_id = h.subject_id
LEFT JOIN subjects p ON p.subject_id = c.parent_id
WHERE h.deleted = 0 AND h.started_at >= CAST(?2 AS INTEGER) AND h.started_at < CAST(?3 AS INTEGER)
  AND h.ended_at - h.started_at >= ${MIN_SESSION_MINUTES * 60_000}
ORDER BY h.started_at DESC, h.session_id DESC`

// GET /api/sessions?from=&to= : current heads of non-deleted sessions started in [from, to), newest first.
// Only records, as the summary counts them (L7): a running session is not listed until it ends.
export async function listSessions(db: D1Database, userId: number, from: number, to: number): Promise<ListedSession[]> {
  const { results } = await db.prepare(LIST_SQL).bind(userId, from, to).all<Row>()
  return results.map(({ parent_name, subject_name, ...s }) => ({
    ...s,
    subject_path: subject_name === null ? null : parent_name === null ? [subject_name] : [parent_name, subject_name],
  }))
}
