import { SHADE_STEPS } from '../shared/moss.ts'

// Days are JST calendar days whatever the device's time zone (docs/screens.md), so the moss
// counts in day numbers (days since 1970-01-01 in JST) and reads them back through UTC.
export const DAY = 86_400_000
const JST = 9 * 3_600_000
// 53 weeks: today and the 370 days before it, as GET /api/summary returns.
export const WINDOW_DAYS = 371

const WEEKDAYS = ['月', '火', '水', '木', '金', '土', '日']

const utc = (day: number) => new Date(day * DAY)

export const jstToday = (now: number) => Math.floor((now + JST) / DAY)
export const dayKey = (day: number) => utc(day).toISOString().slice(0, 10)
export const dayOf = (key: string) => Date.parse(`${key}T00:00:00Z`) / DAY
export const weekdayIndex = (day: number) => (utc(day).getUTCDay() + 6) % 7
export const mondayOf = (day: number) => day - weekdayIndex(day)
export const weekdayName = (day: number) => WEEKDAYS[weekdayIndex(day)]

export function firstOfMonth(day: number, addMonths = 0): number {
  const d = utc(day)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + addMonths, 1) / DAY
}

// The month as a Monday-first calendar: blanks before the 1st, then every day.
export function monthCells(first: number): (number | null)[] {
  const count = firstOfMonth(first, 1) - first
  return [...Array<null>(weekdayIndex(first)).fill(null), ...Array.from({ length: count }, (_, i) => first + i)]
}

export const monthDay = (day: number) => `${utc(day).getUTCMonth() + 1}/${utc(day).getUTCDate()}`
export const formatDay = (day: number) => `${utc(day).getUTCMonth() + 1}月${utc(day).getUTCDate()}日（${weekdayName(day)}）`

export function formatMinutes(m: number): string {
  if (m < 60) return `${m}分`
  const h = Math.floor(m / 60)
  return m % 60 === 0 ? `${h}時間` : `${h}時間${m % 60}分`
}

// 0 is no shade; 1–4 are the steps.
export const shadeLevel = (minutes: number) => SHADE_STEPS.filter((s) => minutes >= s).length

export type FilterChoice = { value: string; label: string }

// Hidden subjects stay, since their records stay; a parent with children counts them too.
// Structural, not api.ts's type: the tests import this file under the Worker's types.
type FilterSubject = { subject_id: number; parent_id: number | null; name: string }

export function filterChoices(subjects: FilterSubject[]): FilterChoice[] {
  const children = (id: number) => subjects.filter((s) => s.parent_id === id)
  return [
    { value: 'all', label: 'すべての教科' },
    ...subjects
      .filter((s) => s.parent_id === null)
      .flatMap((p) => {
        const kids = children(p.subject_id)
        return [
          { value: String(p.subject_id), label: kids.length ? `${p.name}（まとめて）` : p.name },
          ...kids.map((c) => ({ value: String(c.subject_id), label: `${p.name} › ${c.name}` })),
        ]
      }),
  ]
}
