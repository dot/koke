# koke data model and HTTP API

This is the contract between the PWA (#4, #5, #7, #9), the scheduled job (#6) and the login (#13). The schema is `migrations/0001_init.sql`, with the login tables in `migrations/0002_login.sql` and Google sign-in in `migrations/0004_google.sql`. Use cases are referred to by their ids in `docs/use-cases.md`.

## Data model

All times are UTC epoch milliseconds. Days are JST calendar days, worked out in queries.

| Table | Changes | Purpose |
|---|---|---|
| `users` | insert; `display_name` may change | One row per learner. Every other row hangs off `user_id`. |
| `subjects` | edited in place | A learner's subject list (L9): `name`, `position`, `hidden`, and `parent_id` for a subject grouped under another. Hidden subjects keep their sessions. A deleted subject keeps its row with `deleted_at` set, because old revisions still point at it. |
| `sessions` | **insert only** | Fixes a session's owner and the order sessions were created in. Always inserted in the same D1 batch as the session's rev 1. |
| `session_revisions` | **insert only** | The history of each session (below). |
| `push_subscriptions` | insert and delete | Where to send "still studying?" (L6). One per subscribing device. |

Login tables (ADR 2, ADR 4) are login state, not session data, so their rows are updated in place:

| Table | Changes | Purpose |
|---|---|---|
| `devices` | insert; `revoked_at` set | One row per signed-in phone or PC. Holds the SHA-256 of the device token, never the token. A `pc` row names the phone it was paired from, if it was paired; one signed in with Google names none. |
| `google_accounts` | insert; `sub`, `linked_at` set; deleted by `revoke-user` | At most one Google account per learner: the address the admin registered (lower case) and, from the first sign-in on, Google's `sub`. The address matches only while `sub` is empty. |
| `invitations` | insert; `used_at`, `device_id` set | Single-use invitation codes (hashed), valid for 24 hours. |
| `pairing_codes` | insert; `spent_at` set | 6-digit codes (hashed) a phone shows for pairing a PC, valid for 5 minutes. A partial unique index keeps codes in force from colliding. |
| `pairing_guard` | one row, updated | The service-wide count of wrong pairing attempts and the pause that follows. |

### Revisions

A session is a stack of rows in `session_revisions` sharing a `session_id`. Each row is a full snapshot: `subject_id`, `started_at`, `ended_at`, `away_at`, `prompted_at`, `deleted`. The row with the highest `rev` is the session's current state. Nothing is ever updated or deleted; triggers in the schema refuse both.

| Event | New revision | `source` |
|---|---|---|
| Start (L2) | rev 1, `ended_at` null | `app` |
| Phone goes away (L5) | `away_at` = when the page was hidden | `away` |
| Stop (L4), or "not studying" after an absence (L5) | `ended_at` = now, or the `away_at` the learner confirmed | `app` |
| Pick a subject for an uncategorized running session (L3) | `subject_id` set; nothing else changes, so it applies from the start | `app` |
| Switch subject (L3) | stop this session, start a new one | `app` |
| "Still studying?" sent (L6) | `prompted_at` = send time | `prompt` |
| Notification tapped (L6) | `prompted_at` cleared | `extend` |
| No answer in time (L6) | `ended_at` = `prompted_at` | `timeout` |
| Fix a record (L8) | changed `started_at` / `ended_at` / `subject_id`, or `deleted` = 1 | `manual` |

A session is **running** when its current revision has `ended_at` null and `deleted` = 0. It belongs to the JST day of its current `started_at`, even if it ran past midnight. A **record** is a session that has ended, is not deleted and lasted at least 3 minutes (`MIN_SESSION_MINUTES`). The moss, its totals and the 記録 list read records only (L7, L8): a running session joins them when it ends, and a shorter one never does, although its revisions stay.

### Rules the schema enforces

- A revision's `user_id` must own both the session and the subject. A bug in the API cannot write across learners.
- `rev` must be exactly one more than the current head. Otherwise the insert is **ignored, not failed**: a double-fired request from the client changes nothing, and the API reports `applied: false` with the current head. The API does not retry.
- Checks run in a fixed order inside one trigger, so a stale insert is always ignored, never failed by a later check.
- An ended or deleted session cannot be reopened.
- **Only a learner's latest session can be running.** A `sessions` row can be inserted only when the learner's latest session has revisions and is ended or deleted; rev 1 can be written only to the learner's latest session; ended sessions stay ended. So the running session, if any, is always the learner's highest `session_id`. The L6 job relies on this (see "Query cost"). A `sessions` row without rev 1 would block the learner's next start, which is why the two are always inserted in one batch.
- `INSERT OR REPLACE` cannot rewrite a `sessions` row.
- `ended_at` ≥ `started_at`.
- Subjects nest one level deep: a parent never has a parent, a subject with children never gets one, and a parent belongs to the same learner. A subject's id and owner never change, and `INSERT OR REPLACE` cannot rewrite one.

### Rules the API enforces

- `started_at` and `ended_at` are never in the future.
- When an end time comes from a recorded moment rather than from the learner (`away_at` for "not studying" in L5, `prompted_at` for a timeout in L6), it is raised to `started_at` if it is earlier. This happens when a fix moved the start after that moment. An `ended_at` the learner typed in L8 that is before `started_at` is refused with `400`.
- A fix (L8) moves `started_at` at most 7 days away from the session's `sessions.created_at`. The summary query finds sessions by creation time, and this bound keeps it exact. A learner fixing a session normally moves it by minutes or hours.

## Requests and authorisation

- Every request is identified by the device cookie (ADR 2): cookie → device → `user_id`. The client never sends a `user_id`.
- Any `session_id`, `subject_id` or `parent_id` in a request must belong to that `user_id`. Otherwise the answer is `404`, the same as for an id that does not exist.
- `pc` devices are read-only. Any request that changes state returns `403`.
- Requests that change state must carry an `Origin` header equal to koke's own origin; otherwise `403`.
- Bodies are JSON. `away` also accepts `text/plain` holding JSON, because `navigator.sendBeacon` cannot set a JSON content type without a preflight.
- Errors are `{"error": "<code>"}` with a matching status: `400 bad_request`, `401 not_signed_in`, `403 forbidden`, `404 not_found`, `409 conflict`, and `429 too_many_attempts` for pairing while it is paused (with `paused_until`).
- Every response to a signed-in device re-issues its cookie with a fresh `Max-Age`, so a device in use stays signed in.

A session in a response looks like:

```json
{ "session_id": 812, "rev": 3, "subject_id": 4, "recorded_at": 1794650000000,
  "started_at": 1794650000000, "ended_at": null, "away_at": 1794651200000, "prompted_at": null }
```

`recorded_at` is `sessions.created_at` and never changes. The L8 editor uses it to show the 7-day limit on moving the start before saving.

Write requests on an existing session send `base_rev`, the `rev` the client last saw, and get back:

```json
{ "applied": true, "session": { … current head … } }
```

`applied: false` means another request got there first; the client shows the returned head and moves on. The one exception is "not studying" after an absence (L5): it is the learner's answer, not a tap that may have fired twice, so the client sends the stop once more on the returned head if that session is still running.

## Endpoints

### Login (A1, L1, L7)

Google sign-in follows ADR 4; invitations and pairing follow ADR 2. The ways in work without a cookie; the `POST`s still check `Origin`.

| Request | Body | Notes |
|---|---|---|
| `GET /auth/google?device=phone\|pc` | – | Redirects to Google with scopes `openid email`, a random `state` and `nonce`, and `redirect_uri` `<origin>/auth/google/callback`. Sets `__Host-koke-oauth` (`state.nonce.kind`, 10 minutes). The home-screen app asks for `phone`; anything else signs in a read-only `pc`. With a valid device cookie it redirects to `/` and changes nothing. |
| `GET /auth/google/callback` | – | Checks `state` against the cookie, exchanges the code with the client secret, and checks the ID token's issuer, audience, expiry and `nonce`. A known `sub`, or a registered address with no `sub` yet (which then stores the `sub`; only a verified Gmail address or one with a Workspace `hd` counts), issues a device in one D1 batch, sets the cookie and redirects to `/`. Otherwise it redirects to `/?signin=unregistered` (nobody registered this account; nothing is stored) or `/?signin=failed`, and issues nothing. Clears `__Host-koke-oauth` either way. With a valid device cookie it redirects to `/` and changes nothing. Sends `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. |
| `GET /invite/:code` | – | HTML with the add-to-home-screen steps, linking `/manifest/:code`. Changes nothing. A used, expired or unknown code shows "ask the admin for a new link" with `404`. Sends `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. |
| `GET /manifest/:code` | – | The invitation's manifest, with `start_url` `/?handoff=<code>`. Changes nothing. Same headers. Other pages use the static `/manifest.webmanifest` (`start_url` `/`). |
| `POST /api/handoff` | `{ "code": "…" }` | Sent by the PWA on launch when it has no valid cookie. Spends the invitation and issues a `phone` device in one D1 batch, and sets the cookie. With a valid cookie it changes nothing and answers for that device: koke never switches accounts. A used, expired or unknown code is `404`. |
| `POST /api/pairing-codes` | `{}` | Phone only. `{ "code": "482913", "expires_at": … }`. Spends any code this phone showed before. While pairing is paused, `429`. |
| `POST /api/pair` | `{ "code": "482913" }` | From a PC without a cookie. If the code is in force and its phone is valid, issues a `pc` device paired from that phone, spends the code and sets the cookie. A wrong, used or expired code is `404` and counts as a wrong attempt. The fifth wrong attempt across koke spends every code in force and pauses pairing for 15 minutes; during the pause every attempt is `429`. |

`/api/handoff` and `/api/pair` answer only `{ "read_only": … }`; the PWA then reads `GET /api/state`.

`POST /api/sign-out` (L1), body `{}`, from any signed-in device, PC included: does what `revoke-device` does for this device and clears the cookie. `204`.

The launch URL `/?handoff=` is served as a static file and never reaches the Worker, so it cannot change state. Its `Referrer-Policy` and `Cache-Control` come from `public/_headers`.

### Screen state

`GET /api/state` → `{ "read_only": false, "running": <session> | null, "running_subject_path": ["数学", "数I"] | null, "subjects": [...], "away_threshold_minutes": 30, "push_public_key": "BNcR…" }`

Without a valid cookie it is `401`; the PWA then exchanges a `handoff` code if it has one, and otherwise shows the signed-out screen (`docs/screens.md`).

The PWA calls this on open to pick its screen (#4). `read_only` is true for a `pc` device, which shows only the moss (L7); the cookie is `HttpOnly`, so the page cannot tell by itself. `subjects` are the visible ones in the learner's order, each with its `parent_id`. A child of a hidden parent is left out. `running_subject_path` names the running session's subject (with its parent first, for a child) even when it or its parent is hidden, so the running screen keeps its label; it is null for an uncategorized session.

`away_threshold_minutes` is how long koke must have been away before the PWA asks "were you still studying?" (L5). It is 30, a constant on the server; the PWA has none of its own, so a per-learner setting (#22) changes only the server. Each `away_at` is judged once, on the return that follows it.

`push_public_key` is the VAPID public key (base64url) the PWA passes to `pushManager.subscribe` as `applicationServerKey`. The server derives it from the `VAPID_PRIVATE_JWK` secret.

Writes to a session that has already ended or been deleted (stop, away, extend, subject, switch) answer `409`, so a second stop cannot move a session's end. A stale `base_rev` is checked first and answers `applied: false` with the head, as for every write that takes one.

### Sessions

| Request | Body | Notes |
|---|---|---|
| `POST /api/sessions` | `{}` for "start", or `{ "subject_id": 4 }` | L2. Inserts the `sessions` row and rev 1 in one D1 batch. `409` if a session is running (the schema refuses the `sessions` row). Returns `{ "applied": true, "session": … }`. |
| `POST /api/sessions/:id/stop` | `{ "base_rev": 3, "ended_at"?: … }` | L4. `ended_at` defaults to now. For "not studying" after an absence (L5), it is the `away_at` the client recorded. |
| `POST /api/sessions/:id/away` | `{ "base_rev": 3, "away_at": … }` | L5, sent with `sendBeacon` when the page is hidden. Never ends the session. |
| `POST /api/sessions/:id/extend` | `{}` | L6, sent when the learner opens koke from the notification. Clears `prompted_at`. Unlike the other writes it takes no `base_rev`: it only says the learner is there, so it applies to the current head even if another write came after the question. If `prompted_at` is already null (nothing was asked, or a double-fired extend), answers `applied: false` with the head and writes nothing. |
| `POST /api/sessions/:id/subject` | `{ "base_rev": 3, "subject_id": 5 }` | L3, picking a subject for an uncategorized running session. A stale `base_rev` is checked first and answers `applied: false` like any other write, so a double-fired request is not a conflict. Only when `base_rev` is the head and that head has ended or already has a subject is the answer `409`; those go through switch or adjust. |
| `POST /api/sessions/:id/switch` | `{ "base_rev": 3, "subject_id": 5 }` | L3. Stops this session and starts a new one in one D1 batch (below). Returns `{ "applied": …, "session": <new, or the current head if not applied> }`. |
| `POST /api/sessions/:id/adjust` | `{ "base_rev": 6, "started_at"?, "ended_at"?, "subject_id"?, "deleted"? }` | L8. Any non-empty subset, in one `manual` revision (below). |
| `GET /api/sessions?from=&to=` | – | L8 list: current heads of non-deleted sessions started in `[from, to)`, newest first (below). PC may read it too. |

`GET /api/sessions` answers `{ "sessions": [ … ] }`: each is a session as above plus `subject_path`, named like `running_subject_path` in `/api/state` (`["数学", "数I"]`, `["英語"]`, or null for an uncategorized session). Only records are listed, so `ended_at` is never null.

- `from` and `to` are epoch milliseconds, digits only, with `from` < `to` and at most 31 days apart (`MAX_RANGE_DAYS`); anything else is `400`. The bound keeps one request's rows read small; the 記録 tab asks for 14 JST days at a time.
- Sessions are found the way the summary finds them (see "Query cost"): by `sessions.created_at` within 7 days either side of the range, then by each one's current `started_at`.

`adjust` takes the learner's fix as given, within these rules:

- A stale `base_rev` answers `applied: false` with the head, as for every write. On the head, a deleted session answers `409`: deleting is final.
- `started_at` and `ended_at` are epoch milliseconds, `subject_id` is a subject id or null (uncategorized), and `deleted` can only be `true` and comes alone. A body with none of them is `400`.
- Checked on the session as it would be after the fix, each `400`: a start or end in the future, an end before the start, and a start more than 7 days from `recorded_at`. The end the learner typed is never raised to the start, unlike a recorded moment.
- `ended_at: null` is accepted only on a running session, where it changes nothing; on an ended session it would reopen it and is `400`.
- A subject that is not the learner's, or is deleted, is `404`.
- On the running session, a new start or subject keeps it running, and an `ended_at` stops it. `away_at` and `prompted_at` are kept as they are, as `stop` keeps them. Like any revision, an adjust restarts the L6 interval.
- Deleting the running session writes `deleted = 1` and leaves `ended_at` null. A deleted session counts as over everywhere: `/api/state` shows nothing running, the L6 job skips it, and the schema lets the learner start the next session.

The switch batch has three statements. The second and third are `INSERT … SELECT … WHERE`, so they insert nothing when the stop was ignored:

1. The stop revision at `base_rev + 1`, with `ended_at` and `created_at` = now.
2. The new `sessions` row, only if statement 1 was applied: `WHERE changes() = 1`. An ignored insert reports 0 changes. Comparing the revision at `base_rev + 1` with the stop's values would not do: a `/stop` with the same `base_rev` in the same millisecond writes an identical row, and the switch would start a session although its own stop was ignored.
3. Rev 1 of the new session, only if the learner's latest session was created at now and has no revisions yet.

`POST /api/sessions` uses statements 2 and 3 without the condition on a stop.

### Moss

`GET /api/summary?subject=all|<subject_id>` → 

```json
{ "today": "2026-11-18", "days": [{ "date": "2026-11-14", "minutes": 135 }, …],
  "week_minutes": 410, "month_minutes": 1620, "streak_days": 6 }
```

- `subject` is required: `all`, or the id of one of the learner's subjects (hidden ones included). Anything else is `400`; a subject that is not the learner's is `404`.
- `today` is the JST date the totals were computed for. The client lays out its views from it rather than from the device's clock, so the calendar and the totals always name the same week and month.
- `days` covers the last 53 weeks: from JST 00:00 of the day 370 days before today, through today. Days without records are left out. Only records count, in the days, the totals and the streak, so every listed day has at least 3 minutes.
- `subject=all` includes uncategorised sessions. A subject never does (L7).
- A parent subject counts itself and its children; a child counts only itself.
- Weeks start on Monday (JST). `streak_days` counts back from today; if nothing has been studied yet today, it counts back from yesterday, so the streak does not break until the day is over. If every day back to the start of the 53 weeks was studied, the API reads the 53 weeks before that with the same query, and so on until it finds a day without study. Only a streak longer than a year costs a second read.
- Hidden subjects still count under `all`.

### Subjects (L9)

| Request | Body |
|---|---|
| `GET /api/subjects` | – (all, including hidden, in order) |
| `POST /api/subjects` | `{ "name": "math", "parent_id"?: 3 }` → appended at the end |
| `PATCH /api/subjects/:id` | `{ "name"?, "hidden"? }` |
| `PUT /api/subjects/order` | `{ "subject_ids": [3, 1, 2] }` (must list every subject of the learner; children are shown in this order under their parent) |
| `DELETE /api/subjects/:id` | – |

A subject in a response is `{ "subject_id": 3, "parent_id": null, "name": "math", "hidden": false, "used": true }`. `POST` and `PATCH` return the subject; `GET`, `PUT` and `DELETE` return the whole list.

- `name` is trimmed and must be 1 to 20 characters; otherwise `400`.
- Names are unique among siblings: top-level subjects among themselves, and the children of one parent among themselves. Two names are the same when they differ only in surrounding spaces, full- and half-width forms (NFKC) or letter case. Hidden subjects count. A duplicate on `POST` or `PATCH` is `409`. The API stores that comparison key in `name_key`, and a unique index on the learner, the parent and `name_key` among live subjects refuses a duplicate even when two requests pass the check together.
- `parent_id` must be one of the learner's top-level subjects. Another learner's subject or an unknown id is `404`; a child is `400`, since subjects nest one level.
- `PATCH` with neither field, or a `hidden` that is not a boolean, is `400`. Another learner's subject is `404`.
- `PUT /api/subjects/order` is `400` unless the list names each of the learner's subjects exactly once.
- `used` is true when the current revision of the running session or of a record points at the subject. Old revisions do not count, nor do sessions too short to be records: a subject picked and then corrected away, used only by a deleted record, or used only by a start tapped by mistake, is not used.
- `DELETE` is `409` for a used subject or a parent that still has children. It sets `deleted_at` rather than removing the row, since old revisions still point at the subject and D1 enforces foreign keys. From then on the subject is absent everywhere: lists, `/api/state`, the moss filter, and any request naming it (`404`). Its name is free again. The schema refuses a new revision that points at a deleted subject, and a child under a deleted parent; a session write or a child that loses that race answers `404`. `session_revisions (subject_id)` is indexed so the `used` check reads only the revisions that point at the subject.
- A subject never moves to another parent.

### Push (L1, L6)

`POST /api/push-subscriptions` with the `PushSubscription` JSON (phone only, like every write). Answers `204`; `400` unless `endpoint` is an `https:` URL on a browser push service (Apple, Google, Mozilla, Microsoft) and `keys.p256dh` and `keys.auth` are base64url of 65 and 16 bytes. The job POSTs to every stored endpoint, which is why other hosts are refused. A device keeps one subscription: subscribing again replaces it. A device revoked while its request was in flight gets none. Stored with the `user_id` and the `device_id` of the phone that sent it. Revoking a device deletes its subscriptions (#13), so a lost phone stops receiving pushes. Subscriptions that the push service answers with `404` or `410` are deleted; any other failure keeps the subscription and is not retried, because the session times out on its own.

The Worker signs pushes with two secrets: `VAPID_PRIVATE_JWK` (a P-256 private key as a JWK) and `VAPID_SUBJECT` (the contact URL push services may use, RFC 8292).

## The L6 job

Every minute, a Cron Trigger:

1. Finds each learner's running session (query below).
2. If the latest revision of the session was created at least the fixed interval ago and `prompted_at` is null, it appends a `prompt` revision. Only if that insert was applied (`RETURNING` gives a row) does it send "still studying?", with a TTL equal to the wait, to every subscription of the learner. The payload is `{ "session_id", "rev" }` of the `prompt` revision. A learner with no subscription is still prompted and timed out, so a forgotten session cannot run on unseen. An ignored insert means the learner acted at the same moment, and nothing is sent.
3. If `prompted_at` is at least the fixed wait old, it appends a `timeout` revision ending the session at `prompted_at` (raised to `started_at` if earlier, see "Rules the API enforces").

Interval and wait are constants in code (use cases, "Fixed in v1"): 90 minutes and 30 minutes (`PROMPT_AFTER_MINUTES`, `PROMPT_WAIT_MINUTES` in `src/worker/constants.ts`). The interval counts from the latest revision, so an `away` revision (the phone locked or koke left) restarts it. A learner studying on paper with the phone locked is asked 90 minutes after locking it.

## Query cost

D1 bills rows scanned (ADR 1). The two hot queries were measured on synthetic histories built with `scripts/seed-synthetic.mjs`. The data was 5 learners, 5 sessions a day and about 8 revisions per session: 1 year was 72,823 revisions and 3 years was 218,434.

The 1-year history was loaded into a temporary remote D1 database, and `rows_read` was taken from the query results' metadata. Both 1- and 3-year histories were also measured locally with SQLite's scan statistics, which show whether the cost grows with history. For the summary, D1 reported about 1,800 rows more than the local count, close to the number of sessions in the window; the likely source is the `GROUP BY` sort, which the local count leaves out. Plan with D1's figure.

| Query | D1 `rows_read`, 1 year | Rows visited locally, 1 year / 3 years | Per day |
|---|---|---|---|
| L6 job: running session per learner | 30 | 30 / 30 | 1,440 runs ≈ 43,000 rows |
| L7 summary for one learner | 7,301 | ≈ 5,500 / ≈ 5,700 | about 680 views fit in the 5 million free rows |
| L8 records list, 14 days (31 days) | 451 (867), see below | 451 / 451 (867 / 870) | about 11,000 reads of 14 days fit in the 5 million free rows |

The L8 list was measured later with the local D1 that `cf d1 raw --local` runs, whose `rows_read` gave exactly D1's 7,301 for the summary on the same 1-year history; its "1 year / 3 years" column is that figure. The range ended on the last seeded day, so every day held sessions.

The job's cost depends only on the number of learners. The list's depends only on the sessions within 7 days of its range. The summary's depends only on the sessions in its 53-week window. None grows with total history.

The L6 job query:

```sql
WITH latest AS (
  SELECT (SELECT MAX(session_id) FROM sessions s WHERE s.user_id = u.user_id) AS session_id
  FROM users u
), heads AS (
  SELECT session_id,
         (SELECT MAX(rev) FROM session_revisions x WHERE x.session_id = latest.session_id) AS rev
  FROM latest WHERE session_id IS NOT NULL
)
SELECT r.*
FROM heads JOIN session_revisions r ON r.session_id = heads.session_id AND r.rev = heads.rev
WHERE r.ended_at IS NULL AND r.deleted = 0;
```

The summary query (for `?from` = JST 00:00 of the day 370 days before today and `?to` = JST 00:00 tomorrow; the streak's second read uses the same query for the 53 weeks before `?from`):

```sql
WITH recent AS (
  SELECT s.session_id,
         (SELECT MAX(rev) FROM session_revisions x WHERE x.session_id = s.session_id) AS rev
  FROM sessions s
  WHERE s.user_id = ?user AND s.created_at >= ?from - 7 * 86400000 AND s.created_at < ?to + 7 * 86400000
)
SELECT date((h.started_at + 9 * 3600000) / 1000, 'unixepoch') AS day,
       SUM(h.ended_at - h.started_at) / 60000 AS minutes
FROM recent JOIN session_revisions h ON h.session_id = recent.session_id AND h.rev = recent.rev
WHERE h.deleted = 0 AND h.started_at >= ?from AND h.started_at < ?to
  AND h.ended_at - h.started_at >= 3 * 60000
  AND (?subject IS NULL OR h.subject_id IN (
        SELECT subject_id FROM subjects WHERE subject_id = ?subject OR parent_id = ?subject))
GROUP BY day ORDER BY day;
```

On the 3-year history its result matched a full scan of `sessions_current` for every day in the window. Filtering by a parent adds two index lookups on `subjects` and was checked the same way.

The L8 list query (for `?from` and `?to` of the request):

```sql
WITH recent AS (
  SELECT s.session_id, s.created_at,
         (SELECT MAX(rev) FROM session_revisions x WHERE x.session_id = s.session_id) AS rev
  FROM sessions s
  WHERE s.user_id = ?user AND s.created_at >= ?from - 7 * 86400000 AND s.created_at < ?to + 7 * 86400000
)
SELECT h.*, recent.created_at AS recorded_at, p.name AS parent_name, c.name AS subject_name
FROM recent JOIN session_revisions h ON h.session_id = recent.session_id AND h.rev = recent.rev
LEFT JOIN subjects c ON c.subject_id = h.subject_id
LEFT JOIN subjects p ON p.subject_id = c.parent_id
WHERE h.deleted = 0 AND h.started_at >= ?from AND h.started_at < ?to
  AND h.ended_at - h.started_at >= 3 * 60000
ORDER BY h.started_at DESC, h.session_id DESC;
```

Avoid `sessions_current` in the API: it scans every revision.

## Reading the records directly (A2)

The admin reads the production database with `npx cf d1 raw <database id> --sql "…"`. The database ID is the `DB` binding's `id` in `cloudflare.config.ts`.

Current sessions of one learner:

```sql
SELECT * FROM sessions_current WHERE user_id = 1 ORDER BY started_at DESC LIMIT 20;
```

The full history of one session, oldest first:

```sql
SELECT rev, source, datetime(created_at / 1000, 'unixepoch', '+9 hours') AS at_jst,
       subject_id, started_at, ended_at, away_at, prompted_at, deleted
FROM session_revisions WHERE session_id = 812 ORDER BY rev;
```

`sessions_current` scans every revision, which is fine for an occasional manual read but counts toward the daily free rows.

## Letting learners in and revoking (A1)

`scripts/admin.ts` wraps `cf d1 raw`. Add `--remote` for production; without it, it acts on the local database that `npm run dev` uses. The SQL it runs is in `src/admin/sql.ts`.

```sh
npm run admin -- --remote allow <address> --name "Hanako" --subjects 国語,数学   # a new learner; prints the user_id
npm run admin -- --remote allow <address> --user 1   # an existing learner
npm run admin -- --remote user add "Hanako"          # prints the new user_id
KOKE_ORIGIN=https://<koke origin> npm run admin -- --remote invite 1
npm run admin -- --remote devices 1                  # device_id, kind, paired_from, times (JST)
npm run admin -- --remote revoke-device 3
npm run admin -- --remote revoke-user 1
```

- `allow` registers the Google address a learner signs in with (ADR 4). Without `--user` it creates the account in the same batch, so the learner starts from their first sign-in; `--name` defaults to the address and only the admin sees it. A registered address fails the whole command.
- `invite` prints the invitation URL once and stores only its hash. Hand the URL to the learner directly; it is single use and lasts 24 hours.
- `revoke-device` shuts out one device, every PC paired from it and the pairing codes it showed, and deletes its push subscriptions.
- `revoke-user` does that for every device of the learner, cancels invitations not yet used and forgets the Google account. To let the learner back in, `allow` the address again with `--user`.

**New phone:** nothing for the admin. The learner signs out on the old phone and signs in with Google on the new one.

**Lost phone:** `revoke-device` for it; the learner signs in on the next phone.

**Leaked invitation link:** `revoke-user`, then `allow` or `invite` again for the same `user_id`. The records carry on.

**The learner added koke to the home screen from the wrong page** (the app says it cannot be used and asks for a new link): delete the home-screen icon, `invite` again, and have the learner add koke from the new invitation page. This was tried on a real iPhone after revoking its device: the new icon signed in to the same `user_id`.
