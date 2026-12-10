import { useEffect, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogFooter,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api, type ListedSession, type Session, type SubjectSetting } from '../api.ts'
import { fixBody, fixErrors, subjectChoices, toPicker, type FixForm } from '../fix.ts'
import { write } from '../write.ts'

type Props = {
  session: ListedSession | null
  onClose: () => void
  // Called once the server has answered, whatever it answered, with every start the session may now
  // be listed under: before, as sent, and as the server holds it.
  onDone: (sessionId: number, starts: number[]) => void
  onOffline: () => void
}

// L8: "記録を直す", opened from a row of the 記録 list.
export function FixRecord({ session, onClose, onDone, onOffline }: Props) {
  const [subjects, setSubjects] = useState<SubjectSetting[]>([])

  useEffect(() => {
    if (session === null) return
    void api<SubjectSetting[]>('/api/subjects').then((r) => r.ok && setSubjects(r.body), () => {})
  }, [session])

  return (
    <Drawer open={session !== null} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>記録を直す</DrawerTitle>
        </DrawerHeader>
        {session && (
          <Fields key={`${session.session_id}:${session.rev}`} session={session} subjects={subjects} onDone={onDone} onOffline={onOffline} />
        )}
      </DrawerContent>
    </Drawer>
  )
}

function Fields(props: { session: ListedSession; subjects: SubjectSetting[]; onDone: Props['onDone']; onOffline: () => void }) {
  const { session: s } = props
  const [form, setForm] = useState<FixForm>(() => ({
    subject: s.subject_id === null ? 'none' : String(s.subject_id),
    start: toPicker(s.started_at),
    end: s.ended_at === null ? '' : toPicker(s.ended_at),
  }))
  // Taken on each edit, so "in the future" is judged against the time the learner typed it.
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const choices = subjectChoices(props.subjects)
  const errors = fixErrors(s, form, now)
  const body = fixBody(s, form)

  const edit = (patch: Partial<FixForm>) => {
    setForm((f) => ({ ...f, ...patch }))
    setNow(Date.now())
  }

  const send = async (b: Record<string, unknown>) => {
    setBusy(true)
    const r = await write<{ applied: boolean; session: Session }>(`/api/sessions/${s.session_id}/adjust`, b)
    setBusy(false)
    if (!r.ok && 'offline' in r) return props.onOffline()
    // Applied, stale or refused alike: the list re-reads and shows what the server now holds. A stale
    // answer's head may have been moved by another write, so its start counts too.
    const starts = [s.started_at, b.started_at, r.ok ? r.body.session.started_at : undefined]
    props.onDone(s.session_id, starts.filter((t): t is number => typeof t === 'number'))
  }

  return (
    <div className="flex flex-col gap-6 px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (body && !errors.start && !errors.end) void send(body)
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          教科
          <Select items={choices} value={form.subject} onValueChange={(v) => v && edit({ subject: v })}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {choices.map((c) => (
                <SelectItem key={c.value} value={c.value}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          開始
          <Input
            type="datetime-local"
            value={form.start}
            max={toPicker(now)}
            aria-invalid={errors.start !== null}
            onChange={(e) => edit({ start: e.target.value })}
          />
          {errors.start && <span className="px-1 text-xs text-destructive">{errors.start}</span>}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          終了
          <Input
            type="datetime-local"
            value={form.end}
            min={form.start}
            max={toPicker(now)}
            aria-invalid={errors.end !== null}
            onChange={(e) => edit({ end: e.target.value })}
          />
          {errors.end && <span className="px-1 text-xs text-destructive">{errors.end}</span>}
        </label>
        <Button type="submit" size="lg" disabled={busy || body === null || errors.start !== null || errors.end !== null}>
          保存する
        </Button>
      </form>
      <Button variant="ghost" className="text-destructive" disabled={busy} onClick={() => setConfirming(true)}>
        この記録を消す
      </Button>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>この記録を消しますか？ 苔からもなくなります。</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>やめる</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirming(false)
                void send({ base_rev: s.rev, deleted: true })
              }}
            >
              消す
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
