// I/O shared by db-backup.ts and db-restore.ts (#11, docs/operations.md).
//
// Production is read through the D1 API with CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, because `cf` has no export command and
// its login cannot be handed to other programs. Restores go through `cf`, which needs no login for --local.

import { execFileSync } from 'node:child_process'
import config from '../cloudflare.config.ts'

const id = config.worker.env.DB.id
if (!id) throw new Error('cloudflare.config.ts: the DB binding has no id')
export const DATABASE: string = id

type Rows = Record<string, unknown>[]
type RawResult = { results: { columns: string[]; rows: unknown[][] } }[]

const toRows = (results: RawResult): Rows =>
  results.flatMap(({ results: { columns, rows } }) => rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]]))))

export async function remote() {
  const token = process.env.CLOUDFLARE_API_TOKEN
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is not set (docs/operations.md)')
  const api = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    })
    const body = (await res.json()) as { success: boolean; errors: { message: string }[]; result: T }
    if (!body.success) throw new Error(`${init?.method ?? 'GET'} ${path.replace(/[0-9a-f]{32}/g, '<account>')}: ${res.status} ${body.errors.map((e) => e.message).join('; ')}`)
    return body.result
  }
  // From the environment, not this file: the repository is public.
  const account = process.env.CLOUDFLARE_ACCOUNT_ID
  if (!account) throw new Error('CLOUDFLARE_ACCOUNT_ID is not set (docs/operations.md)')
  const db = `/accounts/${account}/d1/database/${DATABASE}`

  return {
    // A single statement: only the last statement's rows come back.
    async rows(sql: string): Promise<Rows> {
      return toRows(await api<RawResult>(`${db}/raw`, { method: 'POST', body: JSON.stringify({ sql }) }))
    },
    // The export API is asynchronous: repeat the request with the bookmark until the dump is ready.
    async exportData(tables: string[]): Promise<string> {
      type Export = { status: 'active' | 'complete' | 'error'; at_bookmark: string; error?: string; result?: { signed_url: string } }
      const request = (bookmark?: string) =>
        api<Export>(`${db}/export`, {
          method: 'POST',
          body: JSON.stringify({ output_format: 'polling', current_bookmark: bookmark, dump_options: { no_schema: true, tables } }),
        })
      let e = await request()
      for (let i = 0; e.status === 'active'; i++) {
        if (i === 60) throw new Error('the export did not finish within a minute')
        await new Promise((r) => setTimeout(r, 1000))
        e = await request(e.at_bookmark)
      }
      if (e.status !== 'complete' || !e.result) throw new Error(`export failed: ${e.error ?? e.status}`)
      const res = await fetch(e.result.signed_url)
      if (!res.ok) throw new Error(`downloading the export: ${res.status}`)
      return res.text()
    },
  }
}

// Where a restore goes: production (the DB binding), the local dev database, or a throwaway local one.
export type Where = { remote: boolean; persistTo?: string }

function cf(where: Where, args: string[]): string {
  const flags = where.remote ? [] : ['--local', ...(where.persistTo ? ['--persist-to', where.persistTo] : [])]
  return execFileSync('npx', ['cf', ...args, ...flags], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
}

export const cfRows = (where: Where, sql: string): Rows => toRows(JSON.parse(cf(where, ['d1', 'raw', DATABASE, '--sql', sql])) as RawResult)

export function cfMigrate(where: Where): void {
  cf(where, ['d1', 'migrations', 'apply', DATABASE])
}

// The output and error of a failed batch can quote the rows, and the nightly run's log is public.
export function cfExecute(where: Where, sql: string, label: string): void {
  try {
    cf(where, ['d1', 'raw', DATABASE, '--sql', sql])
  } catch (e) {
    if (!process.env.CI) console.error((e as { stderr?: string }).stderr)
    throw new Error(`${label} failed`)
  }
}
