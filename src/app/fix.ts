import { DAY, jstToday, monthDay } from './moss.ts'
import { clock } from './records.ts'

// L8: "記録を直す". The pickers show JST wall-clock times, whatever the device's time zone,
// to the minute; a time left untouched keeps its seconds.
const JST = 9 * 3_600_000
const MIN = 60_000
// The API's bound on moving a start from when the session was recorded (docs/api.md).
const MAX_START_SHIFT = 7 * DAY

// Structural, not api.ts's types: the tests import this file under the Worker's types.
type FixSession = { session_id: number; rev: number; subject_id: number | null; recorded_at: number; started_at: number; ended_at: number | null }
type ChoiceSubject = { subject_id: number; parent_id: number | null; name: string; hidden: boolean }

// `subject` is a subject id, or 'none'. An empty `end` means still running.
export type FixForm = { subject: string; start: string; end: string }
export type FixErrors = { start: string | null; end: string | null }

export const toPicker = (at: number) => new Date(at + JST).toISOString().slice(0, 16)
export const fromPicker = (v: string): number | null => (v === '' ? null : Date.parse(`${v}:00Z`) - JST)

const at = (t: number) => `${monthDay(jstToday(t))} ${clock(t)}`

// The picker's value as a time, keeping the session's own seconds when it was not changed.
const read = (v: string, original: number | null) => (original !== null && v === toPicker(original) ? original : fromPicker(v))

export function fixErrors(s: Omit<FixSession, 'session_id' | 'rev' | 'subject_id'>, f: FixForm, now: number): FixErrors {
  const start = read(f.start, s.started_at)
  const end = read(f.end, s.ended_at)
  let startError: string | null = null
  if (start === null) startError = '開始を入れてください'
  else if (start > now) startError = '未来の時刻は入れられません'
  // Only the side that was crossed: the later limit is often still in the future.
  // Named as minutes the pickers can reach, since recorded_at may fall mid-minute.
  else if (start < s.recorded_at - MAX_START_SHIFT)
    startError = `開始は ${at(Math.ceil((s.recorded_at - MAX_START_SHIFT) / MIN) * MIN)} 以降にしてください`
  else if (start > s.recorded_at + MAX_START_SHIFT)
    startError = `開始は ${at(Math.floor((s.recorded_at + MAX_START_SHIFT) / MIN) * MIN)} までにしてください`
  let endError: string | null = null
  // An ended session cannot be reopened, so only the running one may leave its end empty.
  if (end === null) endError = s.ended_at === null ? null : '終わった記録の終了は空にできません'
  else if (end > now) endError = '未来の時刻は入れられません'
  else if (start !== null && end < start) endError = '終了が開始より前です'
  return { start: startError, end: endError }
}

// The adjust body with only what changed, or null when nothing did.
export function fixBody(s: FixSession, f: FixForm): Record<string, unknown> | null {
  const body: Record<string, unknown> = {}
  const subject = f.subject === 'none' ? null : Number(f.subject)
  if (subject !== s.subject_id) body.subject_id = subject
  const start = read(f.start, s.started_at)
  if (start !== s.started_at) body.started_at = start
  const end = read(f.end, s.ended_at)
  if (end !== s.ended_at) body.ended_at = end
  return Object.keys(body).length === 0 ? null : { base_rev: s.rev, ...body }
}

// Every subject, hidden ones too, since a record may already use one.
export function subjectChoices(subjects: ChoiceSubject[]): { value: string; label: string }[] {
  const label = (s: ChoiceSubject, prefix = '') => `${prefix}${s.name}${s.hidden ? '（隠しています）' : ''}`
  return [
    { value: 'none', label: '教科なし' },
    ...subjects
      .filter((p) => p.parent_id === null)
      .flatMap((p) => [
        { value: String(p.subject_id), label: label(p) },
        ...subjects.filter((c) => c.parent_id === p.subject_id).map((c) => ({ value: String(c.subject_id), label: label(c, `${p.name} › `) })),
      ]),
  ]
}
