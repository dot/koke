import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { api, type ListedSession } from '../api.ts'
import { formatDay, formatMinutes, jstToday, monthDay } from '../moss.ts'
import { PAGE_DAYS, groupByDay, pageRange, subjectLabel, timeRange } from '../records.ts'

// pages[0] is the newest PAGE_DAYS days; `today` fixes the pages' boundaries.
type Loaded = { today: number; now: number; pages: ListedSession[][] }

function readPage(today: number, page: number): Promise<ListedSession[] | null> {
  const { from, to } = pageRange(today, page)
  return api<{ sessions: ListedSession[] }>(`/api/sessions?from=${from}&to=${to}`).then(
    (r) => (r.ok ? r.body.sessions : null),
    () => null,
  )
}

// L8: what was recorded, newest day first. Read-only until "記録を直す" (#7) lands.
// `version` changes whenever the running session does (start, stop, switch), so the list re-reads.
export function Records({ version }: { version: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [failed, setFailed] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  // Bumped on each return to the page, so a running session's minutes and today's sessions catch up.
  const [visits, setVisits] = useState(0)

  useEffect(() => {
    const onVisibility = () => document.visibilityState === 'visible' && setVisits((n) => n + 1)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  // Only the newest page is re-read: older pages change only through fixes made on this screen.
  // A new JST day moves every page's boundaries, so the older pages are dropped then.
  useEffect(() => {
    let current = true
    const now = Date.now()
    const today = jstToday(now)
    void readPage(today, 0).then((sessions) => {
      if (!current) return
      setFailed(sessions === null)
      if (sessions === null) return
      setLoaded((prev) => ({ today, now, pages: [sessions, ...(prev?.today === today ? prev.pages.slice(1) : [])] }))
    })
    return () => {
      current = false
    }
  }, [visits, version])

  // Reads only the next page, so looking further back costs one page per tap.
  const showMore = async (base: Loaded) => {
    setLoadingMore(true)
    const page = base.pages.length
    const sessions = await readPage(base.today, page)
    setLoadingMore(false)
    setFailed(sessions === null)
    if (sessions === null) return
    setLoaded((prev) =>
      prev?.today === base.today && prev.pages.length === page ? { ...prev, pages: [...prev.pages, sessions] } : prev,
    )
  }

  const days = loaded ? groupByDay(loaded.pages.flat(), loaded.now) : []
  const oldest = loaded ? loaded.today - loaded.pages.length * PAGE_DAYS + 1 : null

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
          <Button variant="outline" disabled={loadingMore} onClick={() => void showMore(loaded)}>
            もっと前を見る
          </Button>
        </div>
      )}
    </div>
  )
}
