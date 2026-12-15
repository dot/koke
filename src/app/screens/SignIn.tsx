import { buttonVariants } from '@/components/ui/button'
import { standalone } from '../push.ts'
import { PairPc } from './Pairing.tsx'

export type SignInNotice = 'unregistered' | 'failed' | 'invitation-spent' | null

const NOTICES: Record<Exclude<SignInNotice, null>, string> = {
  unregistered: 'この Google アカウントは登録されていません。管理者に連絡してください。',
  failed: 'ログインできませんでした。もう一度試してください。',
  'invitation-spent': 'この招待リンクは使えません。Google でログインしてください。',
}

// An iPhone browser tab, not the home-screen app. iPadOS reports itself as a Mac, so an iPad counts as a PC.
const iPhoneTab = () => !standalone() && /iPhone/.test(navigator.userAgent)

function GoogleButton({ device }: { device: 'phone' | 'pc' }) {
  return (
    <a href={`/auth/google?device=${device}`} className={buttonVariants({ className: 'w-56' })}>
      Google でログイン
    </a>
  )
}

// Signed out (L1, L7; ADR 4). The full guide is L11.
export function SignIn({ notice, onPaired }: { notice: SignInNotice; onPaired: () => void }) {
  const message = notice && <p className="text-sm text-destructive">{NOTICES[notice]}</p>

  // Signing in here would leave a cookie the home-screen app may inherit as a view-only PC (ADR 4).
  if (iPhoneTab())
    return (
      <div className="flex flex-col gap-2 py-16 text-center">
        <h1 className="text-xl font-medium">ホーム画面に追加して使います</h1>
        <p className="text-sm text-muted-foreground">
          下の共有ボタンから「ホーム画面に追加」を選び、ホーム画面の koke を開いてログインしてください。
        </p>
        {message}
      </div>
    )

  if (standalone())
    return (
      <div className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-xl font-medium">koke にログイン</h1>
        {message}
        <GoogleButton device="phone" />
      </div>
    )

  return (
    <div className="flex flex-col items-center">
      <div className="flex flex-col items-center gap-4 pt-16 text-center">
        <h1 className="text-xl font-medium">koke にログイン</h1>
        {message}
        <GoogleButton device="pc" />
        <p className="text-xs text-muted-foreground">PC では見るだけで、記録はできません。</p>
      </div>
      <PairPc onPaired={onPaired} />
    </div>
  )
}
