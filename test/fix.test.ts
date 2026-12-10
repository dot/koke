import { describe, expect, it } from 'vitest'
import { fixBody, fixErrors, fromPicker, subjectChoices, toPicker, type FixForm } from '../src/app/fix.ts'

const MIN = 60_000
const DAY = 86_400_000
const jst = (at: string) => Date.parse(`${at.replace(' ', 'T')}:00+09:00`)

// An ended session recorded at 9:00, with seconds the pickers cannot show.
const session = {
  session_id: 7,
  rev: 3,
  subject_id: 4,
  recorded_at: jst('2026-11-17 09:00'),
  started_at: jst('2026-11-17 09:00') + 20_000,
  ended_at: jst('2026-11-17 10:00') + 40_000,
}
const NOW = jst('2026-11-18 12:00')
const form = (patch: Partial<FixForm> = {}): FixForm => ({
  subject: '4',
  start: toPicker(session.started_at),
  end: toPicker(session.ended_at),
  ...patch,
})

describe('pickers (L8)', () => {
  it('shows and reads times as JST to the minute, whatever the device time zone', () => {
    expect(toPicker(jst('2026-11-17 09:05') + 59_000)).toBe('2026-11-17T09:05')
    expect(fromPicker('2026-11-17T23:30')).toBe(jst('2026-11-17 23:30'))
    expect(fromPicker('')).toBeNull()
  })
})

describe('errors (L8)', () => {
  const errors = (f: FixForm, s: { started_at: number; ended_at: number | null; recorded_at: number } = session) =>
    fixErrors(s, f, NOW)

  it('has none for the session as it is', () => {
    expect(errors(form())).toEqual({ start: null, end: null })
  })

  it('refuses a time in the future', () => {
    expect(errors(form({ end: '2026-11-18T12:01' })).end).toBe('未来の時刻は入れられません')
    expect(errors(form({ start: '2026-11-18T12:01', end: '' }), { ...session, ended_at: null }).start).toBe('未来の時刻は入れられません')
  })

  it('refuses an end before the start, but not one equal to it', () => {
    expect(errors(form({ end: '2026-11-17T08:59' })).end).toBe('終了が開始より前です')
    expect(errors(form({ start: '2026-11-17T09:30', end: '2026-11-17T09:30' })).end).toBeNull()
  })

  it('refuses an empty start, and an empty end on an ended session only', () => {
    expect(errors(form({ start: '' })).start).toBe('開始を入れてください')
    expect(errors(form({ end: '' })).end).toBe('終わった記録の終了は空にできません')
    expect(errors(form({ end: '' }), { ...session, ended_at: null }).end).toBeNull()
  })

  it('keeps the start within 7 days of when the session was recorded, naming the limit crossed', () => {
    const recorded = jst('2026-11-10 09:00')
    const s = { started_at: recorded, ended_at: recorded + 60 * MIN, recorded_at: recorded }
    expect(errors(form({ start: toPicker(recorded - 7 * DAY), end: toPicker(recorded) }), s).start).toBeNull()
    expect(errors(form({ start: toPicker(recorded - 7 * DAY - MIN), end: toPicker(recorded) }), s).start).toBe('開始は 11/3 9:00 以降にしてください')
    expect(errors(form({ start: toPicker(recorded + 7 * DAY), end: '2026-11-18T00:00' }), s).start).toBeNull()
    expect(errors(form({ start: toPicker(recorded + 7 * DAY + MIN), end: '2026-11-18T00:00' }), s).start).toBe('開始は 11/17 9:00 までにしてください')
  })

  it('names a limit the minute pickers can reach when the session was recorded mid-minute', () => {
    const recorded = jst('2026-11-10 09:00') + 20_000
    const s = { started_at: recorded, ended_at: recorded + 60 * MIN, recorded_at: recorded }
    expect(errors(form({ start: '2026-11-03T09:00', end: '2026-11-10T09:00' }), s).start).toBe('開始は 11/3 9:01 以降にしてください')
    expect(errors(form({ start: '2026-11-03T09:01', end: '2026-11-10T09:00' }), s).start).toBeNull()
    expect(errors(form({ start: '2026-11-17T09:01', end: '2026-11-18T00:00' }), s).start).toBe('開始は 11/17 9:00 までにしてください')
  })
})

describe('body (L8)', () => {
  it('sends nothing when nothing changed, so seconds the pickers hide are kept', () => {
    expect(fixBody(session, form())).toBeNull()
  })

  it('sends only what changed, with base_rev', () => {
    expect(fixBody(session, form({ subject: 'none' }))).toEqual({ base_rev: 3, subject_id: null })
    expect(fixBody(session, form({ subject: '5', start: '2026-11-17T08:30' }))).toEqual({
      base_rev: 3,
      subject_id: 5,
      started_at: jst('2026-11-17 08:30'),
    })
    expect(fixBody(session, form({ end: '2026-11-17T09:45' }))).toEqual({ base_rev: 3, ended_at: jst('2026-11-17 09:45') })
  })

  it('stops a running session when an end is filled in, and leaves an empty end out', () => {
    const running = { ...session, ended_at: null }
    expect(fixBody(running, form({ end: '' }))).toBeNull()
    expect(fixBody(running, form({ end: '2026-11-17T10:00' }))).toEqual({ base_rev: 3, ended_at: jst('2026-11-17 10:00') })
  })
})

describe('subject choices (L8)', () => {
  it('offers 教科なし and every subject, children under their parent as 数学 › 数I, hidden ones marked', () => {
    const subjects = [
      { subject_id: 1, parent_id: null, name: '数学', hidden: false },
      { subject_id: 3, parent_id: null, name: '英語', hidden: true },
      { subject_id: 2, parent_id: 1, name: '数I', hidden: false },
    ]
    expect(subjectChoices(subjects)).toEqual([
      { value: 'none', label: '教科なし' },
      { value: '1', label: '数学' },
      { value: '2', label: '数学 › 数I' },
      { value: '3', label: '英語（隠しています）' },
    ])
  })
})
