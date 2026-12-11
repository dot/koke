// Exports the production D1 (#11, docs/operations.md).
//
//   npm run db:backup [-- --out <dir>]
//
// Writes data.sql (the rows, restorable with db-restore.ts) and meta.json (migrations applied, row counts) into
// ~/data/koke/<timestamp>/ by default. Prints only row counts: the nightly run's log is public.

import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { type Meta, dataTables, insertCounts, splitStatements } from '../src/admin/backup.ts'
import { DATABASE, remote } from './d1.ts'

const { values } = parseArgs({ options: { out: { type: 'string' } } })
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')
const out = values.out ?? join(homedir(), 'data', 'koke', stamp)

const db = await remote()
const tables = dataTables((await db.rows("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => String(r.name)))
const migrations = (await db.rows('SELECT name FROM d1_migrations ORDER BY id')).map((r) => String(r.name))
const data = await db.exportData(tables)

const inserted = insertCounts(splitStatements(data))
// Only a count: names taken from the dump are data, and the nightly run's log is public.
const outside = [...inserted.keys()].filter((t) => !tables.includes(t)).length
if (outside) {
  console.error(`data.sql inserts into ${outside} table(s) outside the backup`)
  process.exit(1)
}
const counts = Object.fromEntries(tables.map((t) => [t, inserted.get(t) ?? 0]))

// Readable only by the admin: data.sql holds every learner's records.
mkdirSync(out, { recursive: true, mode: 0o700 })
writeFileSync(join(out, 'data.sql'), data, { mode: 0o600 })
const meta: Meta = { database: DATABASE, at: new Date().toISOString(), migrations, tables, counts }
writeFileSync(join(out, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 })
console.log(`backup written to ${out}`)
for (const t of tables) console.log(`  ${t}: ${counts[t]}`)
