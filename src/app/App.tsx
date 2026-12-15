import { useEffect, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { api, type State } from './api.ts'
import { Phone } from './Phone.tsx'
import { Moss } from './screens/Moss.tsx'
import { SignIn, type SignInNotice } from './screens/SignIn.tsx'

type Boot = { kind: 'loading' } | { kind: 'signed-in'; state: State } | { kind: 'signed-out'; notice: SignInNotice }

// Why the last Google sign-in came back without signing in (ADR 4).
const signInNotice = (value: string | null): SignInNotice =>
  value === 'unregistered' || value === 'failed' ? value : null

async function boot(): Promise<Boot> {
  const url = new URL(location.href)
  const handoff = url.searchParams.get('handoff')
  const notice = signInNotice(url.searchParams.get('signin'))
  if (handoff !== null || url.searchParams.has('signin')) {
    url.searchParams.delete('handoff')
    url.searchParams.delete('signin')
    history.replaceState(null, '', url)
  }
  const state = await api<State>('/api/state')
  if (state.ok) return { kind: 'signed-in', state: state.body }
  if (handoff !== null) {
    // The server ignores the code when a valid cookie is present, so this never switches accounts.
    const spent = await api('/api/handoff', { code: handoff })
    // Signing in answers only read_only; the screen needs the full state.
    const signedIn = spent.ok ? await api<State>('/api/state') : null
    if (signedIn?.ok) return { kind: 'signed-in', state: signedIn.body }
    return { kind: 'signed-out', notice: 'invitation-spent' }
  }
  return { kind: 'signed-out', notice }
}

// Once per page load: boot() strips handoff from the URL and may spend it, so a second run
// (StrictMode runs effects twice in development) must reuse the first result.
let booting: Promise<Boot> | null = null

export default function App() {
  const [view, setView] = useState<Boot>({ kind: 'loading' })
  useEffect(() => {
    ;(booting ??= boot()).then(setView)
  }, [])

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <header className="flex items-baseline gap-2 py-3">
        <span className="text-lg font-medium">koke</span>
        {view.kind === 'signed-in' && view.state.read_only && <span className="text-sm text-muted-foreground">閲覧のみ</span>}
        {view.kind === 'signed-in' && <SignOut />}
      </header>
      {view.kind === 'signed-out' && (
        <SignIn
          notice={view.notice}
          onPaired={async () => {
            const state = await api<State>('/api/state')
            if (state.ok) setView({ kind: 'signed-in', state: state.body })
          }}
        />
      )}
      {view.kind === 'signed-in' && <Home state={view.state} />}
    </div>
  )
}

// L1: the learner signs this device out; the records stay.
function SignOut() {
  const [confirming, setConfirming] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <>
      <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" onClick={() => setConfirming(true)}>
        ログアウト
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>この端末からログアウトしますか？ 記録は消えません。</AlertDialogTitle>
            {failed && <p className="text-sm text-destructive">ログアウトできませんでした。通信できるところでもう一度。</p>}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>やめる</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                // The dialog stays open until the server has signed this device out.
                const signedOut = await api('/api/sign-out', {}).then(
                  (r) => r.ok || r.status === 401,
                  () => false,
                )
                if (!signedOut) return setFailed(true)
                // A fresh load drops everything the signed-in screens held.
                location.replace('/')
              }}
            >
              ログアウト
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

// A PC shows only the moss (L7).
function Home({ state }: { state: State }) {
  if (state.read_only) return <Moss readOnly />
  return <Phone initial={state} />
}
