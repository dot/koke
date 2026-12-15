// Pure parts of the D1 backup and restore (#11). scripts/db-backup.ts and scripts/db-restore.ts do the I/O.

export type Meta = {
  database: string
  at: string
  migrations: string[]
  tables: string[]
  counts: Record<string, number>
}

// Restoring applies the migrations first, so their bookkeeping is not data, and neither is pairing_guard: a
// migration creates its one row, and a restored database may start its pairing limit afresh. The rest belong to
// SQLite or D1.
const NOT_DATA = ['d1_migrations', 'pairing_guard']

export function dataTables(names: string[]): string[] {
  return names.filter((n) => !/^(sqlite_|_cf_)/.test(n) && !NOT_DATA.includes(n)).sort()
}

const ident = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unexpected table name: ${name}`)
  return name
}

// One statement: `cf d1 raw` returns only the last statement's rows.
export function countsSql(tables: string[]): string {
  return `SELECT ${tables.map((t) => `(SELECT count(*) FROM ${ident(t)}) AS ${ident(t)}`).join(', ')}`
}

// Splits a SQL dump into statements on semicolons outside quotes, so a value holding ";" or a newline stays whole.
export function splitStatements(sql: string): string[] {
  const out: string[] = []
  let start = 0
  let quote: string | null = null
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === "'" || c === '"') {
      quote = c
    } else if (c === ';') {
      const s = sql.slice(start, i + 1).trim()
      if (s !== ';') out.push(s)
      start = i + 1
    }
  }
  if (quote) throw new Error('unterminated quote in the dump')
  const rest = sql.slice(start).trim()
  if (rest) out.push(rest)
  return out
}

// Tables in an order where each comes after the tables it references. The dump lists tables in creation order,
// which a migration that rebuilds a table (0004 rebuilt devices) puts after the tables that reference it.
// A table's references to itself are left to the dump, which lists its rows in id order.
export function dependencyOrder(references: Record<string, string[]>): string[] {
  const order: string[] = []
  const visiting = new Set<string>()
  const visit = (table: string) => {
    if (order.includes(table)) return
    if (visiting.has(table)) throw new Error(`foreign keys form a cycle through ${table}`)
    visiting.add(table)
    for (const parent of references[table] ?? []) if (parent !== table && parent in references) visit(parent)
    visiting.delete(table)
    order.push(table)
  }
  Object.keys(references).sort().forEach(visit)
  return order
}

// Reorders a dump's statements table by table into the given order, keeping each table's own order.
// Anything that is not an insert into one of these tables stays in front, as it was.
export function inTableOrder(statements: string[], order: string[]): string[] {
  const rank = (s: string) => order.indexOf(/^INSERT INTO "?([A-Za-z0-9_]+)"?[\s(]/.exec(s)?.[1] ?? '')
  return statements.map((s, i) => ({ s, i, r: rank(s) })).sort((a, b) => a.r - b.r || a.i - b.i).map(({ s }) => s)
}

// Groups statements, in order, into batches below maxBytes: each batch is one command-line argument to
// `cf d1 raw`, and Linux refuses a single argument over 128 KiB. Order is kept, so with inTableOrder a row's
// foreign keys are restored before it, even when they fall in an earlier batch.
const utf8 = new TextEncoder()

export function batches(statements: string[], maxBytes: number): string[] {
  const out: string[] = []
  let current: string[] = []
  let size = 0
  for (const s of statements) {
    const n = utf8.encode(s).length + 1
    if (n > maxBytes) throw new Error(`a statement of ${n} bytes does not fit in one batch`)
    if (size + n > maxBytes && current.length) {
      out.push(current.join('\n'))
      current = []
      size = 0
    }
    current.push(s)
    size += n
  }
  if (current.length) out.push(current.join('\n'))
  return out
}

// Rows per table in a dump, counted from its statements, so the counts in meta.json describe exactly the rows
// in data.sql. Matched on whole statements, never on lines: a value can hold a line break followed by text that
// looks like an INSERT.
export function insertCounts(statements: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const s of statements) {
    const m = /^INSERT INTO "?([A-Za-z0-9_]+)"?[\s(]/.exec(s)
    if (m) counts.set(m[1]!, (counts.get(m[1]!) ?? 0) + 1)
  }
  return counts
}

export function countDifferences(expected: Record<string, number>, actual: Record<string, number>): string[] {
  return Object.keys(expected).filter((t) => actual[t] !== expected[t])
}
