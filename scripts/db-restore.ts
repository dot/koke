// Restores a backup taken by db-backup.ts (#11, docs/operations.md).
//
//   npm run db:restore -- <backup dir> --check    into a throwaway local D1, then compare row counts
//   npm run db:restore -- <backup dir> --local    into the local dev D1 (must be empty)
//   npm run db:restore -- <backup dir> --remote   into the D1 in cloudflare.config.ts (must be empty)
//
// A database with rows is refused: undoing recent changes in place is Time Travel's job.

import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  type Meta,
  batches,
  countDifferences,
  countsSql,
  dataTables,
  dependencyOrder,
  inTableOrder,
  splitStatements,
} from '../src/admin/backup.ts'
import { type Where, cfExecute, cfMigrate, cfRows } from './d1.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: 'boolean', default: false }, local: { type: 'boolean', default: false }, remote: { type: 'boolean', default: false } },
})
const dir = positionals[0]
if (!dir || [values.check, values.local, values.remote].filter(Boolean).length !== 1) {
  console.error('usage: db-restore <backup dir> (--check | --local | --remote)')
  process.exit(2)
}

const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as Meta
const scratch = values.check ? mkdtempSync(join(tmpdir(), 'koke-restore-')) : undefined
const where: Where = { remote: values.remote, persistTo: scratch }
const counts = (tables: string[]): Record<string, number> => {
  if (!tables.length) return {}
  const [row] = cfRows(where, countsSql(tables))
  return Object.fromEntries(tables.map((t) => [t, Number(row![t])]))
}

try {
  const repoMigrations = readdirSync(new URL('../migrations', import.meta.url)).filter((f) => f.endsWith('.sql'))
  // data.sql names its columns, so a checkout whose migrations only add tables or columns still takes an older backup.
  const unknown = meta.migrations.filter((m) => !repoMigrations.includes(m))
  if (unknown.length) throw new Error(`the backup was taken with migrations this checkout does not have: ${unknown.join(', ')}`)

  // Checked before migrating, so a database that is refused is also left as it was.
  const existing = dataTables(cfRows(where, "SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => String(r.name)))
  const nonEmpty = Object.entries(counts(existing)).filter(([, n]) => n > 0)
  if (nonEmpty.length) throw new Error(`the target is not empty (${nonEmpty.map(([t, n]) => `${t}: ${n}`).join(', ')}); use Time Travel instead`)
  cfMigrate(where)

  // The triggers guard live writes ("the previous session is over", "nothing new points at a deleted subject"),
  // which history loaded table by table cannot satisfy. They come off for the load and go back as the
  // migrations defined them; the target is empty, so nothing else writes meanwhile.
  const triggers = cfRows(where, "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name") as { name: string; sql: string }[]
  const dropped: typeof triggers = []
  try {
    for (const t of triggers) {
      cfExecute(where, `DROP TRIGGER "${t.name}"`, `dropping trigger ${t.name}`)
      dropped.push(t)
    }
    const tables = dataTables(cfRows(where, "SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => String(r.name)))
    const references = Object.fromEntries(
      tables.map((t) => [t, cfRows(where, `PRAGMA foreign_key_list(${t})`).map((r) => String(r.table))]),
    )
    const statements = inTableOrder(splitStatements(readFileSync(join(dir, 'data.sql'), 'utf8')), dependencyOrder(references))
    // Each batch is one command-line argument; Linux refuses one over 128 KiB.
    const parts = batches(statements, 100_000)
    parts.forEach((sql, i) => cfExecute(where, sql, `batch ${i + 1} of ${parts.length}`))
  } finally {
    for (const t of dropped) cfExecute(where, t.sql, `recreating trigger ${t.name}`)
  }

  const after = counts(meta.tables)
  for (const t of meta.tables) console.log(`  ${t}: ${after[t]} / ${meta.counts[t]}${after[t] === meta.counts[t] ? '' : '  <-- differs'}`)
  const diff = countDifferences(meta.counts, after)
  if (diff.length) throw new Error(`row counts differ: ${diff.join(', ')}`)
  console.log(values.check ? 'restore check passed' : 'restored')
} catch (e) {
  console.error((e as Error).message)
  process.exitCode = 1
} finally {
  if (scratch) rmSync(scratch, { recursive: true, force: true })
}
