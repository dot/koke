import { describe, expect, it } from 'vitest'
import {
  dayKey,
  filterChoices,
  firstOfMonth,
  formatDay,
  formatMinutes,
  jstToday,
  mondayOf,
  monthCells,
  shadeLevel,
} from '../src/app/moss.ts'

const day = (key: string) => Date.parse(`${key}T00:00:00Z`) / 86_400_000

describe('JST days (L7)', () => {
  it('turns over at JST midnight, whatever the device time zone', () => {
    expect(dayKey(jstToday(Date.parse('2026-11-17T14:59:59Z')))).toBe('2026-11-17')
    expect(dayKey(jstToday(Date.parse('2026-11-17T15:00:00Z')))).toBe('2026-11-18')
  })

  it('starts weeks on Monday and months on the 1st', () => {
    expect(dayKey(mondayOf(day('2026-11-18')))).toBe('2026-11-16')
    expect(dayKey(mondayOf(day('2026-11-16')))).toBe('2026-11-16')
    expect(dayKey(mondayOf(day('2026-11-22')))).toBe('2026-11-16')
    expect(dayKey(firstOfMonth(day('2026-11-18')))).toBe('2026-11-01')
  })

  it('lays a month out Monday first, blank before the 1st', () => {
    const cells = monthCells(day('2026-11-01')) // a Sunday
    expect(cells.slice(0, 6)).toEqual([null, null, null, null, null, null])
    expect(dayKey(cells[6]!)).toBe('2026-11-01')
    expect(cells).toHaveLength(6 + 30)
  })

  it('names a day the way the month view shows it', () => {
    expect(formatDay(day('2026-11-10'))).toBe('11月10日（火）')
  })
})

describe('shades (L7)', () => {
  it('has no shade below 3 minutes, then steps up from 3, 30, 60 and 120', () => {
    expect([0, 2, 3, 29, 30, 59, 60, 119, 120, 600].map(shadeLevel)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4])
  })
})

describe('formatMinutes', () => {
  it('writes minutes, whole hours, and hours with minutes', () => {
    expect([45, 60, 94].map(formatMinutes)).toEqual(['45分', '1時間', '1時間34分'])
  })
})

describe('filter choices (L7)', () => {
  const subject = (subject_id: number, name: string, parent_id: number | null = null, hidden = false) => ({
    subject_id,
    parent_id,
    name,
    hidden,
    used: true,
  })

  it('lists every subject in order, a parent with children as a group, hidden ones included', () => {
    const choices = filterChoices([
      subject(1, '数学'),
      subject(2, '英語', null, true),
      subject(3, '数I', 1),
      subject(4, '数A', 1, true),
    ])
    expect(choices).toEqual([
      { value: 'all', label: 'すべての教科' },
      { value: '1', label: '数学（まとめて）' },
      { value: '3', label: '数学 › 数I' },
      { value: '4', label: '数学 › 数A' },
      { value: '2', label: '英語' },
    ])
  })
})
