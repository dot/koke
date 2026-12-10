import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, CalendarDays, ListOrdered, Sprout } from 'lucide-react'
import { cn } from '@/lib/utils'
import { nextQuestion, stopAtAbsence, stopOnHead, type AwayQuestion } from './absence.ts'
import { api, type Session, type State } from './api.ts'
import { notifiedFromUrl, notifiedOutcome } from './notify.ts'
import { listenForTaps, pushSupported, registerWorker, standalone, syncSubscription } from './push.ts'
import { Moss } from './screens/Moss.tsx'
import { Records } from './screens/Records.tsx'
import { Study } from './screens/Study.tsx'
import { Subjects } from './screens/Subjects.tsx'
import { write } from './write.ts'

type Tab = 'study' | 'moss' | 'log' | 'subjects'

const TABS: { id: Tab; label: string; icon: typeof BookOpen }[] = [
  { id: 'study', label: '勉強', icon: BookOpen },
  { id: 'moss', label: '苔', icon: Sprout },
  { id: 'log', label: '記録', icon: CalendarDays },
  { id: 'subjects', label: '教科', icon: ListOrdered },
]

// Device-local notes for L5. The server's away_at is the record; these only cover a lost beacon
// and remember which away_at has already been judged.
const HIDDEN_AT = 'koke.hiddenAt'
const HANDLED_AWAY_AT = 'koke.handledAwayAt'

function load(key: string): number | null {
  try {
    const v = localStorage.getItem(key)
    return v === null ? null : Number(v)
  } catch {
    return null
  }
}
function save(key: string, value: number | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, String(value))
  } catch {
    // Private mode or storage cleared: L5 falls back to the server's away_at alone.
  }
}

type Write = { applied: boolean; session: Session }

// The session a tap on the notification opened koke for, read once per page load: StrictMode runs
// effects twice in development, and the URL is cleaned on the first read.
let launchedFor: number | null | undefined
function takeLaunchNotified(): number | null {
  if (launchedFor === undefined) {
    launchedFor = notifiedFromUrl(location.href)
    if (launchedFor !== null) {
      const url = new URL(location.href)
      url.searchParams.delete('notified')
      history.replaceState(null, '', url)
    }
  }
  const id = launchedFor
  launchedFor = null
  return id
}

// The card on the start screen shows only while the learner has not decided (L6).
const askablePermission = () => (standalone() && pushSupported() ? Notification.permission : 'denied')

export function Phone({ initial }: { initial: State }) {
  const [state, setState] = useState(initial)
  const [tab, setTab] = useState<Tab>('study')
  const [question, setQuestion] = useState<AwayQuestion | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [permission, setPermission] = useState(askablePermission)
  // The session a notification tap is answering: its return does not ask the absence question.
  const notified = useRef<number | null>(null)
  // Set by the card's tap, so a failed subscription is reported only right after the learner asked.
  const enabling = useRef(false)
  // Whether this page load has stored the subscription; a failed attempt is retried on return.
  const synced = useRef(false)
  // The visibility handler reads the latest session without re-subscribing on every change.
  const running = useRef(state.running)
  useEffect(() => {
    running.current = state.running
  }, [state.running])

  const refresh = useCallback(async (): Promise<State | null> => {
    const r = await api<State>('/api/state').catch(() => null)
    if (r === null) return null
    // Signed out (revoked): start over from the sign-in check.
    if (!r.ok) {
      location.reload()
      return null
    }
    setState(r.body)
    return r.body
  }, [])

  const flash = useCallback((text: string) => {
    setNotice(text)
    setTimeout(() => setNotice((shown) => (shown === text ? null : shown)), 4000)
  }, [])
  const showOffline = useCallback(() => flash('つながらないので記録できませんでした'), [flash])

  const send = useCallback(
    async (path: string, body: Record<string, unknown>): Promise<Write | null> => {
      const r = await write<Write>(path, body)
      if (!r.ok && 'offline' in r) {
        showOffline()
        return null
      }
      // Whatever the answer (applied, stale, conflict), show what the server now holds.
      await refresh()
      return r.ok ? r.body : null
    },
    [refresh, showOffline],
  )

  // Keeps the server's copy of this phone's subscription, which it drops when the push service does.
  const sync = useCallback(
    (publicKey: string) => {
      if (synced.current || !pushSupported() || Notification.permission !== 'granted') return
      void syncSubscription(publicKey)
        .catch(() => false)
        .then((ok) => {
          synced.current = ok
          if (!ok && enabling.current) flash('通知をオンにできませんでした')
          enabling.current = false
        })
    },
    [flash],
  )

  // L5: on every return to the foreground, read the state and ask about a long absence.
  const onReturn = useCallback(async () => {
    let current = await refresh()
    if (!current) return
    sync(current.push_public_key)
    const hiddenAt = load(HIDDEN_AT)
    save(HIDDEN_AT, null)
    const s = current.running
    // The beacon did not arrive: record the absence now, before judging it.
    if (s && hiddenAt !== null && hiddenAt >= s.started_at && (s.away_at === null || s.away_at < hiddenAt)) {
      const r = await write<Write>(`/api/sessions/${s.session_id}/away`, { base_rev: s.rev, away_at: hiddenAt })
      if (r.ok) current = (await refresh()) ?? current
    }
    const handled = load(HANDLED_AWAY_AT)
    if (current.running?.away_at != null) save(HANDLED_AWAY_AT, current.running.away_at)
    const { running: r, away_threshold_minutes: threshold } = current
    // Tapping "still studying?" already answered for this return.
    if (r !== null && r.session_id === notified.current) return
    setQuestion((open) => nextQuestion(open, r, handled, Date.now(), threshold))
  }, [refresh, sync])

  // L6: koke was opened from "still studying?". The service worker has sent the extend; it is sent
  // again here in case that did not arrive, and once more if a write in between (an away on return)
  // made it miss. The banner follows what the server holds afterwards.
  const onNotified = useCallback(
    async (sessionId: number) => {
      const current = await refresh()
      if (!current) return
      const outcome = notifiedOutcome(current.running, sessionId)
      if (outcome === 'stale') return
      setTab('study')
      if (outcome === 'ended') return flash('通知の時刻で記録を終えています')
      notified.current = sessionId
      setQuestion(null)
      let s: Session | null = current.running
      if (s?.away_at != null) save(HANDLED_AWAY_AT, s.away_at)
      for (let attempt = 0; attempt < 2 && s !== null && s.ended_at === null && s.prompted_at !== null; attempt++) {
        const w = await send(`/api/sessions/${sessionId}/extend`, {})
        s = w ? w.session : null
      }
      const after = await refresh()
      if (!after) return
      flash(notifiedOutcome(after.running, sessionId) === 'continued' ? '通知から開いたので、そのまま続けています' : '通知の時刻で記録を終えています')
    },
    [refresh, send, flash],
  )

  useEffect(() => {
    registerWorker()
    const launched = takeLaunchNotified()
    if (launched !== null) void onNotified(launched)
    return listenForTaps((id) => void onNotified(id))
  }, [onNotified])

  useEffect(() => {
    if (permission === 'granted') sync(state.push_public_key)
  }, [permission, state.push_public_key, sync])

  const endAtAbsence = (q: AwayQuestion) =>
    stopAtAbsence(q, state.running, (baseRev) => send(`/api/sessions/${q.sessionId}/stop`, { base_rev: baseRev, ended_at: q.awayAt }))

  useEffect(() => {
    void onReturn()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') return void onReturn()
      notified.current = null
      // Going away never ends a session (L5): it only records the moment. The moment is kept even
      // before a start has come back, so a lock right after 始める is still noticed on return.
      const now = Date.now()
      save(HIDDEN_AT, now)
      const s = running.current
      if (!s) return
      navigator.sendBeacon(
        `/api/sessions/${s.session_id}/away`,
        new Blob([JSON.stringify({ base_rev: s.rev, away_at: now })], { type: 'text/plain' }),
      )
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [onReturn])

  const s = state.running
  return (
    <>
      <main className="flex-1">
        {notice && <p className="rounded-lg bg-muted px-3 py-2 text-center text-sm">{notice}</p>}
        {tab === 'study' && (
          <Study
            state={state}
            onStart={(subjectId) => send('/api/sessions', subjectId === null ? {} : { subject_id: subjectId })}
            onStop={() => s && stopOnHead(s.session_id, s, (baseRev) => send(`/api/sessions/${s.session_id}/stop`, { base_rev: baseRev }))}
            onSwitch={(id) => s && send(`/api/sessions/${s.session_id}/switch`, { base_rev: s.rev, subject_id: id })}
            onPickSubject={(id) => s && send(`/api/sessions/${s.session_id}/subject`, { base_rev: s.rev, subject_id: id })}
            awayMinutes={question?.minutes ?? null}
            askNotifications={permission === 'default'}
            onEnableNotifications={async () => {
              // Only from this tap: iOS asks once, and a refusal cannot be asked again from the page.
              enabling.current = true
              setPermission(await Notification.requestPermission())
            }}
            onAwayAnswer={(studying) => {
              setQuestion(null)
              if (!studying && question) void endAtAbsence(question)
            }}
          />
        )}
        {tab === 'moss' && <Moss readOnly={false} />}
        {tab === 'subjects' && <Subjects onChanged={() => void refresh()} onOffline={showOffline} />}
        {tab === 'log' && (
          <Records version={`${s?.session_id}:${s?.rev}`} onChanged={() => void refresh()} onOffline={showOffline} />
        )}
      </main>
      <nav className="sticky bottom-0 -mx-4 grid grid-cols-4 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={cn('flex flex-col items-center gap-0.5 py-2 text-xs', tab === id ? 'text-primary' : 'text-muted-foreground')}
          >
            <Icon className="size-5" />
            {label}
          </button>
        ))}
      </nav>
    </>
  )
}
