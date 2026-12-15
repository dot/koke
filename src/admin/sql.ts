// SQL for the admin steps (A1, ADR 2). scripts/admin.ts runs it with `cf d1 raw` as one batch of statements,
// which takes no bound parameters, so every value is a checked integer or an escaped string.

import { nameKey } from '../shared/subject-name.ts'

const int = (n: number) => {
  if (!Number.isSafeInteger(n)) throw new Error(`not an integer: ${n}`)
  return String(n)
}
const str = (s: string) => `'${s.replace(/'/g, "''")}'`

export function addUser(name: string, now: number): string {
  return `INSERT INTO users (display_name, created_at) VALUES (${str(name)}, ${int(now)}) RETURNING user_id;`
}

// A1: the subjects the admin names when creating the account, top-level in the order given.
// A repeated name fails the whole command on the unique index, as it would in the subjects tab.
export function addSubjects(userId: number, names: string[], now: number): string {
  return subjectInserts(int(userId), names, now)
}

// userSql is a checked integer or a subquery built here, never text from the command line.
function subjectInserts(userSql: string, names: string[], now: number): string {
  return names
    .map(
      (name, i) =>
        `INSERT INTO subjects (user_id, name, name_key, position, created_at) VALUES (${userSql}, ${str(name)}, ${str(nameKey(name))}, ${int(i + 1)}, ${int(now)});`,
    )
    .join('\n')
}

export function addInvitation(userId: number, codeHash: string, now: number, ttl: number): string {
  return `INSERT INTO invitations (user_id, code_hash, created_at, expires_at)
SELECT user_id, ${str(codeHash)}, ${int(now)}, ${int(now + ttl)} FROM users WHERE user_id = ${int(userId)}
RETURNING invitation_id;`
}

// A1: let a Google account in. The address only matches until its first sign-in stores Google's sub (ADR 4).
// A new learner's account and starting subjects are created in the same batch, so a duplicate address or a
// bad subject leaves nothing behind, and a learner who can sign in always has the subjects the admin gave.
export function allowNewLearner(email: string, name: string, subjects: string[], now: number): string {
  const user = `(SELECT user_id FROM google_accounts WHERE email = ${str(email)})`
  return [
    `INSERT INTO users (display_name, created_at) VALUES (${str(name)}, ${int(now)});`,
    `INSERT INTO google_accounts (user_id, email, created_at) VALUES (last_insert_rowid(), ${str(email)}, ${int(now)});`,
    subjectInserts(user, subjects, now),
    `SELECT ${user} AS user_id;`,
  ]
    .filter(Boolean)
    .join('\n')
}

export function allowExistingLearner(userId: number, email: string, now: number): string {
  return `INSERT INTO google_accounts (user_id, email, created_at)
SELECT user_id, ${str(email)}, ${int(now)} FROM users WHERE user_id = ${int(userId)}
RETURNING user_id;`
}

export function listDevices(userId: number): string {
  return `SELECT device_id, kind, paired_from, label,
  datetime(created_at / 1000, 'unixepoch', '+9 hours') AS created_jst,
  datetime(revoked_at / 1000, 'unixepoch', '+9 hours') AS revoked_jst
FROM devices WHERE user_id = ${int(userId)} ORDER BY device_id;`
}

// PCs paired from this phone stop working through the paired_from check; nothing else to touch.
export function revokeDevice(deviceId: number, now: number): string {
  return `UPDATE devices SET revoked_at = ${int(now)} WHERE device_id = ${int(deviceId)} AND revoked_at IS NULL;
DELETE FROM push_subscriptions WHERE device_id = ${int(deviceId)};
UPDATE pairing_codes SET spent_at = ${int(now)} WHERE device_id = ${int(deviceId)} AND spent_at IS NULL;`
}

// Shut every way in: devices, invitations not yet used, and the Google account, which would
// otherwise sign straight back in (ADR 4).
// Unused invitations expire at 0, not now: a handoff that took its time before this ran must still fail.
export function revokeUser(userId: number, now: number): string {
  const u = int(userId)
  return `UPDATE devices SET revoked_at = ${int(now)} WHERE user_id = ${u} AND revoked_at IS NULL;
DELETE FROM push_subscriptions WHERE device_id IN (SELECT device_id FROM devices WHERE user_id = ${u});
UPDATE pairing_codes SET spent_at = ${int(now)}
  WHERE spent_at IS NULL AND device_id IN (SELECT device_id FROM devices WHERE user_id = ${u});
UPDATE invitations SET expires_at = 0 WHERE user_id = ${u} AND used_at IS NULL;
DELETE FROM google_accounts WHERE user_id = ${u};`
}
