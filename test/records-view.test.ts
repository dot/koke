import { describe, expect, it } from 'vitest'
import { dayKey } from '../src/app/moss.ts'
import { PAGE_DAYS, groupByDay, pageOf, pageRange, subjectLabel, timeRange } from '../src/app/records.ts'

const MIN = 60_000
const jst = (at: string) => Date.parse(`${at.replace(' ', 'T')}:00+09:00`)
const day = (key: string) => Date.parse(`${key}T00:00:00Z`) / 86_400_000

const session = (start: string, minutes: number | null, subject_path: string[] | null = null, extraMs = 0) => ({
  started_at: jst(start),
  ended_at: minutes === null ? null : jst(start) + minutes * MIN + extraMs,
  subject_path,
})

describe('pages (L8)', () => {
  it('asks first for the 14 JST days ending today, then the 14 before them', () => {
    const today = day('2026-11-18')
    expect(PAGE_DAYS).toBe(14)
    expect(pageRange(today, 0)).toEqual({ from: jst('2026-11-05 00:00'), to: jst('2026-11-19 00:00') })
    expect(pageRange(today, 1)).toEqual({ from: jst('2026-10-22 00:00'), to: jst('2026-11-05 00:00') })
  })

  it('finds the page a start time falls on', () => {
    const today = day('2026-11-18')
    expect(pageOf(today, jst('2026-11-18 23:59'))).toBe(0)
    expect(pageOf(today, jst('2026-11-05 00:00'))).toBe(0)
    expect(pageOf(today, jst('2026-11-04 23:59'))).toBe(1)
  })
})

describe('days (L8)', () => {
  const NOW = jst('2026-11-18 12:00')

  it('groups newest-first sessions by the JST day they started, even past midnight', () => {
    const days = groupByDay(
      [session('2026-11-18 08:00', 30), session('2026-11-17 23:30', 60), session('2026-11-17 09:00', 15), session('2026-11-15 10:00', 5)],
      NOW,
    )
    expect(days.map((d) => [dayKey(d.day), d.rows.length])).toEqual([
      ['2026-11-18', 1],
      ['2026-11-17', 2],
      ['2026-11-15', 1],
    ])
  })

  it("adds a day's sessions up before rounding down, as the moss does", () => {
    const [d] = groupByDay([session('2026-11-17 10:00', 29, null, 30_000), session('2026-11-17 09:00', 30, null, 30_000)], NOW)
    expect(d.rows.map((r) => r.minutes)).toEqual([29, 30])
    expect(d.minutes).toBe(60)
  })

  it('counts a running session up to now, and one started after now as zero', () => {
    const [running] = groupByDay([session('2026-11-18 10:45', null)], NOW)
    expect(running.minutes).toBe(75)
    const [ahead] = groupByDay([session('2026-11-18 12:05', null)], NOW)
    expect(ahead.rows[0].minutes).toBe(0)
  })

  it('is empty without sessions', () => {
    expect(groupByDay([], NOW)).toEqual([])
  })
})

describe('rows (L8)', () => {
  it('names the subject, its parent first, or 教科なし', () => {
    expect([null, ['英語'], ['数学', '数I']].map(subjectLabel)).toEqual(['教科なし', '英語', '数学 › 数I'])
  })

  it('shows start and end in JST, 計測中 while running, and marks an end on a later day', () => {
    expect(timeRange(session('2026-11-17 09:05', 70))).toBe('9:05 – 10:15')
    expect(timeRange(session('2026-11-17 21:00', null))).toBe('21:00 – 計測中')
    expect(timeRange(session('2026-11-17 23:30', 45))).toBe('23:30 – 翌0:15')
    expect(timeRange(session('2026-11-17 23:30', 26 * 60))).toBe('23:30 – 11/19 1:30')
  })
})
