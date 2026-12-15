// Admin steps for A1 (ADR 2, ADR 4). There is no admin screen in v1; this wraps `cf d1 raw`.
//
//   npm run admin -- [--remote] allow <google address> [--name <display name>] [--subjects 国語,数学,英語]
//   npm run admin -- [--remote] allow <google address> --user <user_id>
//   npm run admin -- [--remote] user add <display name> [--subjects 国語,数学,英語]
//   npm run admin -- [--remote] invite <user_id>          prints the invitation URL
//   npm run admin -- [--remote] devices <user_id>
//   npm run admin -- [--remote] revoke-device <device_id>
//   npm run admin -- [--remote] revoke-user <user_id>
//
// Without --remote it acts on the local database used by `npm run dev`.
// KOKE_ORIGIN sets the origin printed in invitation URLs (default http://localhost:5173).

import { execFileSync } from 'node:child_process'
import config from '../cloudflare.config.ts'
import {
  addInvitation,
  addSubjects,
  addUser,
  allowExistingLearner,
  allowNewLearner,
  listDevices,
  revokeDevice,
  revokeUser,
} from '../src/admin/sql.ts'
import { emailKey } from '../src/shared/email.ts'
import { nameKey } from '../src/shared/subject-name.ts'
import { INVITATION_TTL, SUBJECT_NAME_MAX } from '../src/worker/constants.ts'
import { randomToken, sha256 } from '../src/worker/crypto.ts'

const args = process.argv.slice(2)
const remote = args[0] === '--remote'
const [command, ...rest] = remote ? args.slice(1) : args

// `cf d1 raw`, not `cf d1 query`: query has no local equivalent. Several statements run as one atomic
// batch and only the last statement's rows come back, so a query whose rows are read must be a single statement.
// The SQL holds only hashes, never a code, so passing it as an argument is safe.
function execute(sql: string): Record<string, unknown>[] {
  // `cf d1` names the database by ID; the binding is the one place that records it.
  const databaseId = config.worker.env.DB.id
  if (!databaseId) throw new Error('cloudflare.config.ts: the DB binding has no id')
  let out: string
  try {
    out = execFileSync('npx', ['cf', 'd1', 'raw', databaseId, ...(remote ? [] : ['--local']), '--sql', sql], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    })
  } catch {
    // cf has already printed the reason. The thrown error would repeat the command, and with it the SQL,
    // which can hold a learner's address.
    process.exit(1)
  }
  const results = JSON.parse(out) as { results: { columns: string[]; rows: unknown[][] } }[]
  return results.flatMap(({ results: { columns, rows } }) =>
    rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]]))),
  )
}

function id(value: string | undefined, what: string): number {
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n <= 0) {
    console.error(`${what} must be a positive integer`)
    process.exit(1)
  }
  return n
}

// Starting subjects (A1): the learner can change them later in the subjects tab.
function parseSubjects(list: string | undefined): string[] | null {
  const subjects = (list ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  if (subjects.length === 0 || subjects.some((s) => [...s].length > SUBJECT_NAME_MAX) ||
    new Set(subjects.map(nameKey)).size !== subjects.length) return null
  return subjects
}

// --flag value pairs after the positional arguments; null when any flag is unknown or has no value.
function flags(list: string[], known: string[]): Record<string, string> | null {
  const out: Record<string, string> = {}
  for (let i = 0; i < list.length; i += 2) {
    const [flag, value] = [list[i], list[i + 1]]
    if (!known.includes(flag) || value === undefined || flag in out) return null
    out[flag] = value
  }
  return out
}

const now = Date.now()
switch (command) {
  case 'allow': {
    const usage = 'usage: allow <google address> [--name <display name>] [--subjects 国語,数学,英語] | allow <google address> --user <user_id>'
    const email = emailKey(rest[0] ?? '')
    const opts = flags(rest.slice(1), ['--name', '--subjects', '--user'])
    const subjects = opts?.['--subjects'] === undefined ? [] : parseSubjects(opts['--subjects'])
    if (!/^[^@\s]+@[^@\s]+$/.test(email) || !opts || !subjects ||
      ('--user' in opts && ('--name' in opts || '--subjects' in opts))) {
      console.error(usage)
      process.exit(1)
    }
    if ('--user' in opts) {
      const userId = id(opts['--user'], 'user_id')
      if (execute(allowExistingLearner(userId, email, now)).length === 0) {
        console.error(`no user ${userId}`)
        process.exit(1)
      }
      console.log({ user_id: userId })
      break
    }
    // The display name is only for the admin; the address is a fine default.
    const [user] = execute(allowNewLearner(email, opts['--name']?.trim() || email, subjects, now)) as { user_id: number }[]
    console.log({ user_id: user.user_id, subjects })
    console.log('They can sign in with this Google account now.')
    break
  }
  case 'user': {
    // Optional starting subjects (A1): the learner can change them later in the subjects tab.
    const flag = rest.indexOf('--subjects')
    const subjects = flag === -1 ? [] : (rest[flag + 1] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    const name = (flag === -1 ? rest.slice(1) : rest.slice(1, flag)).join(' ').trim()
    if (rest[0] !== 'add' || !name || (flag !== -1 && (subjects.length === 0 || rest.length !== flag + 2)) ||
      subjects.some((s) => [...s].length > SUBJECT_NAME_MAX) ||
      new Set(subjects.map(nameKey)).size !== subjects.length) {
      console.error('usage: user add <display name> [--subjects 国語,数学,英語]')
      process.exit(1)
    }
    const [user] = execute(addUser(name, now)) as { user_id: number }[]
    if (subjects.length > 0) execute(addSubjects(user.user_id, subjects, now))
    console.log({ user_id: user.user_id, subjects })
    break
  }
  case 'invite': {
    const userId = id(rest[0], 'user_id')
    const code = randomToken(16)
    const rows = execute(addInvitation(userId, await sha256(code), now, INVITATION_TTL))
    if (rows.length === 0) {
      console.error(`no user ${userId}`)
      process.exit(1)
    }
    const origin = process.env.KOKE_ORIGIN ?? 'http://localhost:5173'
    console.log(`${origin}/invite/${code}`)
    console.log('Single use, valid for 24 hours. Hand it to the learner directly.')
    break
  }
  case 'devices':
    console.table(execute(listDevices(id(rest[0], 'user_id'))))
    break
  case 'revoke-device':
    execute(revokeDevice(id(rest[0], 'device_id'), now))
    console.log('revoked')
    break
  case 'revoke-user':
    execute(revokeUser(id(rest[0], 'user_id'), now))
    console.log('revoked every device, pairing code, unused invitation and the Google account of this user')
    break
  default:
    console.error('commands: allow <address> [--name n] [--subjects a,b] | allow <address> --user <id> | user add <name> [--subjects a,b] | invite <user_id> | devices <user_id> | revoke-device <id> | revoke-user <id>')
    process.exit(1)
}
