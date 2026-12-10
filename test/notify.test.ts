import { describe, expect, it } from 'vitest'
import { notifiedOutcome, notifiedFromUrl, pushKey } from '../src/app/notify.ts'

describe('opened from the notification (L6)', () => {
  const running = (session_id: number) => ({ session_id })

  it('continues the session the notification asked about while it is still running', () => {
    expect(notifiedOutcome(running(7), 7)).toBe('continued')
  })

  it('reports the session as ended once nothing is running', () => {
    expect(notifiedOutcome(null, 7)).toBe('ended')
  })

  it('leaves another running session alone when an old notification is tapped', () => {
    expect(notifiedOutcome(running(8), 7)).toBe('stale')
  })

  it('reads the session from the URL the notification opened, and only a session id', () => {
    expect(notifiedFromUrl('https://koke.test/?notified=7')).toBe(7)
    expect(notifiedFromUrl('https://koke.test/')).toBeNull()
    expect(notifiedFromUrl('https://koke.test/?notified=x')).toBeNull()
    expect(notifiedFromUrl('https://koke.test/?notified=0')).toBeNull()
  })
})

describe('push key', () => {
  it('turns the base64url key from /api/state into the bytes subscribe takes', () => {
    const bytes = Uint8Array.from({ length: 65 }, (_, i) => (i * 37) & 0xff)
    const b64url = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect(pushKey(b64url)).toEqual(bytes)
  })
})
