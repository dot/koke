import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { addSubjects, allowExistingLearner, allowNewLearner } from '../src/admin/sql.ts'
import { call, newPhone, newUser, revoke, runAdminSql } from './helpers.ts'

describe('starting subjects from the admin (A1)', () => {
  it('creates the given subjects for a new learner, top-level and in the order given', async () => {
    const userId = await newUser()
    await runAdminSql(addSubjects(userId, ['国語', "it's", '英語'], Date.now()))
    const phone = await newPhone(userId)
    const subjects = (await (await call('/api/subjects', { cookie: phone.cookie })).json()) as { name: string; parent_id: number | null }[]
    expect(subjects.map((s) => [s.name, s.parent_id])).toEqual([['国語', null], ["it's", null], ['英語', null]])
  })
})

describe('letting a Google account in (A1, ADR 4)', () => {
  const googleRow = (userId: number) =>
    env.DB.prepare('SELECT email, sub FROM google_accounts WHERE user_id = ?').bind(userId).first()

  it('creates a new learner with the address, waiting for its first sign-in', async () => {
    const results = await runAdminSql(allowNewLearner('new@example.com', 'new learner', [], Date.now()))
    const userId = (results.at(-1)!.results[0] as { user_id: number }).user_id
    expect(await googleRow(userId)).toEqual({ email: 'new@example.com', sub: null })
    const user = await env.DB.prepare('SELECT display_name FROM users WHERE user_id = ?').bind(userId).first()
    expect(user).toEqual({ display_name: 'new learner' })
  })

  it('leaves no account behind when the address is already registered', async () => {
    await runAdminSql(allowNewLearner('twice@example.com', 'first', [], Date.now()))
    const users = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>())!.n
    const before = await users()
    await expect(runAdminSql(allowNewLearner('twice@example.com', 'second', ['国語'], Date.now()))).rejects.toThrow()
    expect(await users()).toBe(before)
  })

  it('gives a new learner the starting subjects in the same batch, or creates nothing', async () => {
    const results = await runAdminSql(allowNewLearner('subjects@example.com', 'subjects', ['国語', '数学'], Date.now()))
    const userId = (results.at(-1)!.results[0] as { user_id: number }).user_id
    const names = await env.DB.prepare('SELECT name FROM subjects WHERE user_id = ? ORDER BY position').bind(userId).all()
    expect(names.results).toEqual([{ name: '国語' }, { name: '数学' }])

    const users = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>())!.n
    const before = await users()
    // A repeated name fails on the unique index, as it would in the subjects tab.
    await expect(runAdminSql(allowNewLearner('repeat@example.com', 'repeat', ['国語', '国語'], Date.now()))).rejects.toThrow()
    expect(await users()).toBe(before)
    expect(await env.DB.prepare("SELECT 1 FROM google_accounts WHERE email = 'repeat@example.com'").first()).toBeNull()
  })

  it('links an address to an existing learner, and to no one when the learner does not exist', async () => {
    const userId = await newUser()
    const [linked] = await runAdminSql(allowExistingLearner(userId, 'existing@example.com', Date.now()))
    expect(linked.results).toEqual([{ user_id: userId }])
    expect(await googleRow(userId)).toEqual({ email: 'existing@example.com', sub: null })
    const [none] = await runAdminSql(allowExistingLearner(999_999, 'nobody@example.com', Date.now()))
    expect(none.results).toEqual([])
  })

  it('forgets the Google account when the learner is revoked', async () => {
    const userId = await newUser()
    await runAdminSql(allowExistingLearner(userId, 'revoked@example.com', Date.now()))
    await revoke.user(userId)
    expect(await googleRow(userId)).toBeNull()
  })
})
