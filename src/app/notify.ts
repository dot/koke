// L6 on the phone: what a tap on "still studying?" leads to. Pure, so the Worker-typed tests can
// import it; the browser side (permission, subscription) is in push.ts.

// The service worker opens koke with ?notified=<session_id> when no window is open.
export function notifiedFromUrl(href: string): number | null {
  const v = new URL(href).searchParams.get('notified')
  return v !== null && /^[1-9]\d*$/.test(v) ? Number(v) : null
}

// Read after the tap: the session asked about is either still running (the tap extends it) or
// was ended at the notification time because the answer came too late.
export function notifiedOutcome(running: { session_id: number } | null, sessionId: number): 'continued' | 'ended' {
  return running?.session_id === sessionId ? 'continued' : 'ended'
}

// push_public_key (base64url) as the applicationServerKey bytes.
export function pushKey(b64url: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64url.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}
