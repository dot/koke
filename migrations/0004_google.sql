-- Google sign-in (ADR 4, #14). Login state, not session data: rows change in place.

-- One Google account per learner. email is what the admin registered, lower case, and only
-- matches while sub is empty; the first sign-in stores sub, which is what matches from then on.
CREATE TABLE google_accounts (
  user_id    INTEGER PRIMARY KEY REFERENCES users (user_id),
  email      TEXT    NOT NULL UNIQUE,
  sub        TEXT    UNIQUE,
  created_at INTEGER NOT NULL,
  linked_at  INTEGER
);

-- A PC signed in with Google has no phone it was paired from, which the old CHECK forbade.
-- SQLite cannot change a CHECK in place, so the table is rebuilt with its ids kept. It is
-- recreated under its own name and refilled, not renamed: dropping it leaves the references
-- from invitations and pairing_codes dangling until their rows come back, and only putting
-- them back clears the deferred violations; a rename would not, and COMMIT would fail.
PRAGMA defer_foreign_keys = true;

CREATE TABLE devices_copy AS SELECT * FROM devices;
DROP TABLE devices;
CREATE TABLE devices (
  device_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users (user_id),
  kind        TEXT    NOT NULL CHECK (kind IN ('phone', 'pc')),
  -- The phone a PC was paired from, if it was paired. Revoking that phone also shuts out the PC.
  paired_from INTEGER REFERENCES devices (device_id),
  label       TEXT    NOT NULL,
  token_hash  TEXT    NOT NULL UNIQUE,
  created_at  INTEGER NOT NULL,
  revoked_at  INTEGER,
  CHECK (kind = 'pc' OR paired_from IS NULL)
);
-- In id order, so a phone is back before any PC paired from it.
INSERT INTO devices (device_id, user_id, kind, paired_from, label, token_hash, created_at, revoked_at)
  SELECT device_id, user_id, kind, paired_from, label, token_hash, created_at, revoked_at
  FROM devices_copy ORDER BY device_id;
DROP TABLE devices_copy;
CREATE INDEX devices_by_user ON devices (user_id);
CREATE INDEX devices_by_paired_from ON devices (paired_from);
