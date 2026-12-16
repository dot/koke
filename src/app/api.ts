export type ApiResult<T> = { ok: true; body: T } | { ok: false; status: number; body: { error: string; paused_until?: number } }

export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<ApiResult<T>> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  })
  // 204 (a stored push subscription) has no body.
  const json = res.status === 204 ? null : await res.json()
  return res.ok ? { ok: true, body: json as T } : { ok: false, status: res.status, body: json }
}

export type Session = {
  session_id: number
  rev: number
  subject_id: number | null
  recorded_at: number
  started_at: number
  ended_at: number | null
  away_at: number | null
  prompted_at: number | null
}

// GET /api/sessions (L8): a record (an ended session) with its subject named, parent first; null when uncategorized.
export type ListedSession = Session & { ended_at: number; subject_path: string[] | null }

export type Subject = { subject_id: number; parent_id: number | null; name: string }

// GET /api/subjects: every subject, hidden ones included, for the subjects tab (L9).
export type SubjectSetting = Subject & { hidden: boolean; used: boolean }

// GET /api/summary (L7): minutes per JST day over 53 weeks; sessions under MIN_SESSION_MINUTES are left out.
export type Summary = {
  // The server's JST today: the client lays out its calendar from this, not from the device clock.
  today: string
  days: { date: string; minutes: number }[]
  week_minutes: number
  month_minutes: number
  streak_days: number
}

export type State = {
  read_only: boolean
  running: Session | null
  // [parent, child] or [subject]; kept even when the subject is hidden.
  running_subject_path: string[] | null
  subjects: Subject[]
  away_threshold_minutes: number
  // VAPID public key (base64url) for pushManager.subscribe (L6).
  push_public_key: string
}
