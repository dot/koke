import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { api, type ListedSession } from '../api.ts'
import { formatDay, formatMinutes, jstToday, monthDay } from '../moss.ts'
import { PAGE_DAYS, groupByDay, pageRange, subjectLabel, timeRange } from '../records.ts'

type Loaded = { pages: number; today: number; now: number; sessions: ListedSession[] }

// L8: what was recorded, newest day first. Read-only until "記録を直す" (#7) lands.
export function Records() {
  const [pages, setPages] = useState(1)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [failed, setFailed] = useState(false)
  // Bumped on each return to the page, so a running session's minutes and today's sessions catch up.
  const [visits, setVisits] = useState(0)

  useEffect(() => {
    const onVisibility = () => document.visibilityState === 'visible' && setVisits((n) => n + 1)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  useEffect(() => {
    let current = true
    const now = Date.now()
    const today = jstToday(now)
    const reads = Array.from({ length: pages }, (_, i) => {
      const { from, to } = pageRange(today, i)
      return api<{ sessions: ListedSession[] }>(`/api/sessions?from=${from}&to=${to}`)
    })
    Promise.all(reads).then(
      (rs) => {
        if (!current) return
        const ok = rs.every((r) => r.ok)
        if (ok) setLoaded({ pages, today, now, sessions: rs.flatMap((r) => (r.ok ? r.body.sessions : [])) })
        setFailed(!ok)
      },
      () => current && setFailed(true),
    )
    return () => {
      current = false
    }
  }, [pages, visits])

  const days = loaded ? groupByDay(loaded.sessions, loaded.now) : []
  const oldest = loaded ? loaded.today - loaded.pages * PAGE_DAYS + 1 : null

  return (
    <div className="flex flex-col gap-4 py-4">
      {failed && <p className="rounded-lg bg-muted px-3 py-2 text-center text-sm">つながらないので記録を読めませんでした</p>}

      {loaded && days.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">{monthDay(oldest!)} からの記録はまだありません</p>
      )}

      {days.map(({ day, minutes, rows }) => (
        <section key={day} className="flex flex-col">
          <h2 className="flex items-baseline justify-between border-b pb-1 text-sm font-medium">
            <span>{formatDay(day)}</span>
            <span className="tabular-nums">計 {formatMinutes(minutes)}</span>
          </h2>
          <ul className="flex flex-col">
            {rows.map(({ session, minutes: m }) => (
              <li key={session.session_id} className="flex items-center justify-between gap-3 py-2">
                <div className="flex min-w-0 flex-col">
                  <span className={cn('truncate', session.subject_path === null && 'text-muted-foreground')}>
                    {subjectLabel(session.subject_path)}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">{timeRange(session)}</span>
                </div>
                <span className="shrink-0 text-sm tabular-nums">{formatMinutes(m)}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {loaded && (
        <div className="flex flex-col items-center gap-1">
          {days.length > 0 && <span className="text-xs text-muted-foreground">{monthDay(oldest!)} から</span>}
          <Button variant="outline" disabled={loaded.pages < pages} onClick={() => setPages((n) => n + 1)}>
            もっと前を見る
          </Button>
        </div>
      )}
    </div>
  )
}
