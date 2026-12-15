import { describe, expect, it } from 'vitest'
import { batches, countDifferences, countsSql, dataTables, dependencyOrder, inTableOrder, insertCounts, splitStatements } from '../src/admin/backup.ts'

describe('what a backup holds (#11)', () => {
  it('backs up the app tables and leaves out SQLite, D1 and migration bookkeeping and the pairing limit', () => {
    expect(dataTables(['users', '_cf_KV', 'd1_migrations', 'pairing_guard', 'sqlite_sequence', 'sessions'])).toEqual(['sessions', 'users'])
  })

  it('counts every table in one statement', () => {
    expect(countsSql(['sessions', 'users'])).toBe('SELECT (SELECT count(*) FROM sessions) AS sessions, (SELECT count(*) FROM users) AS users')
  })

  it('refuses a table name it would have to quote', () => {
    expect(() => countsSql(['users; DROP TABLE users'])).toThrow()
  })

  it('counts the rows a dump inserts into each table', () => {
    const sql = 'PRAGMA defer_foreign_keys=TRUE;\nINSERT INTO "users" VALUES(1);\nINSERT INTO "users" VALUES(2);\nINSERT INTO sessions VALUES(3);'
    expect(insertCounts(splitStatements(sql))).toEqual(new Map([['users', 2], ['sessions', 1]]))
  })

  it('does not take text inside a value for an insert, even after a line break', () => {
    const sql = `INSERT INTO "subjects" VALUES(1,'x\u2028INSERT INTO "secret" VALUES(1)\nINSERT INTO "other" VALUES(2)');`
    expect(insertCounts(splitStatements(sql))).toEqual(new Map([['subjects', 1]]))
  })

  it('names the tables whose restored count differs from the backup', () => {
    expect(countDifferences({ users: 2, sessions: 3 }, { users: 2, sessions: 1 })).toEqual(['sessions'])
  })
})

describe('restoring a dump in parts (#11)', () => {
  it('keeps a value holding a semicolon, a quote or a newline inside its statement', () => {
    const sql = "INSERT INTO \"users\" VALUES(1,'a;b');\nINSERT INTO \"users\" VALUES(2,'it''s\nfine;');\n"
    expect(splitStatements(sql)).toEqual(["INSERT INTO \"users\" VALUES(1,'a;b');", "INSERT INTO \"users\" VALUES(2,'it''s\nfine;');"])
  })

  it('refuses a dump that ends inside a quote', () => {
    expect(() => splitStatements("INSERT INTO users VALUES('a);")).toThrow()
  })

  it('groups statements in their order into batches below the limit', () => {
    const s = ['a'.repeat(39), 'b'.repeat(39), 'c'.repeat(39)]
    expect(batches(s, 80)).toEqual([`${s[0]}\n${s[1]}`, s[2]])
  })

  it('counts bytes, not characters, against the limit', () => {
    expect(batches(['苔'.repeat(10), '苔'.repeat(10)], 40)).toHaveLength(2)
  })

  it('refuses a statement larger than one batch', () => {
    expect(() => batches(['x'.repeat(100)], 50)).toThrow()
  })
})

describe('restoring rows after the rows they reference (#11)', () => {
  it('puts each table after the tables it references, ignoring references to itself', () => {
    const order = dependencyOrder({
      invitations: ['devices', 'users'],
      devices: ['users', 'devices'],
      users: [],
      d1_migrations: [],
    })
    expect(order.indexOf('users')).toBeLessThan(order.indexOf('devices'))
    expect(order.indexOf('devices')).toBeLessThan(order.indexOf('invitations'))
  })

  it('ignores references to tables that are not restored', () => {
    expect(dependencyOrder({ devices: ['pairing_guard'] })).toEqual(['devices'])
  })

  it('moves a rebuilt table ahead of the tables that reference it, keeping each table in its own order', () => {
    const dump = [
      'INSERT INTO "users" ("user_id") VALUES(1);',
      'INSERT INTO "invitations" ("device_id") VALUES(1);',
      'INSERT INTO "devices" ("device_id") VALUES(1);',
      'INSERT INTO "devices" ("device_id", "paired_from") VALUES(2,1);',
    ]
    expect(inTableOrder(dump, ['users', 'devices', 'invitations'])).toEqual([dump[0], dump[2], dump[3], dump[1]])
  })
})
