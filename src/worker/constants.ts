// Fixed in v1 (ADR 2). Changing any of these means a deploy.
export const MINUTE = 60_000
export const INVITATION_TTL = 24 * 60 * MINUTE
export const PAIRING_CODE_TTL = 5 * MINUTE
export const PAIRING_MAX_FAILURES = 5
export const PAIRING_PAUSE = 15 * MINUTE
export const COOKIE_NAME = '__Host-koke'
export const COOKIE_MAX_AGE_SECONDS = 400 * 24 * 3600
// L5. Sent to the PWA in GET /api/state rather than built into it, so #22 can make it per learner.
export const AWAY_THRESHOLD_MINUTES = 30
// L9. A bound on what the learner types; any real subject name fits.
export const SUBJECT_NAME_MAX = 40
// L6. Minutes since the running session's latest revision before "still studying?", and minutes
// after that before the session ends at the time it asked. #22 may make them per learner.
export const PROMPT_AFTER_MINUTES = 90
export const PROMPT_WAIT_MINUTES = 30
// L8. The widest range GET /api/sessions reads at once, so one request's rows read stay bounded.
// The 記録 tab asks for 14 days at a time.
export const MAX_RANGE_DAYS = 31
// L8. How far a fix may move a session's start from when it was recorded. The summary and the
// records list find sessions by recording time within this bound, so it keeps them exact.
export const MAX_START_SHIFT = 7 * 24 * 60 * MINUTE
