import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ja } from 'date-fns/locale/ja'
import { ChevronLeft, ChevronRight, Monitor } from 'lucide-react'
import { CalendarHeatmap, CalendarHeatmapBlock, CalendarHeatmapBody } from '@/components/heatmap/calendar-heatmap'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { SHADE_STEPS } from '../../shared/moss.ts'
import { api, type SubjectSetting, type Summary } from '../api.ts'
import {
  DAY,
  WINDOW_DAYS,
  dayKey,
  dayOf,
  filterChoices,
  firstOfMonth,
  formatDay,
  formatMinutes,
  jstToday,
  monthCells,
  monthDay,
  mondayOf,
  shadeLevel,
  weekdayIndex,
  weekdayName,
} from '../moss.ts'
import { ShowPairingCode } from './Pairing.tsx'

type Period = 'week' | 'month' | 'year'
type Days = Map<string, number>

const WEEKDAYS = ['月', '火', '水', '木', '金', '土', '日']
// The week's bars never scale below this, so a light week does not look full.
const WEEK_SCALE_FLOOR = 180

function fill(minutes: number): string {
  const level = shadeLevel(minutes)
  if (level === 0) return 'var(--color-secondary)'
  return `color-mix(in oklch, var(--color-chart-1) ${[0, 30, 55, 78, 100][level]}%, transparent)`
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!ref.current) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

// L7: the moss, on the iPhone's 苔 tab and as the whole page on a PC.
export function Moss({ readOnly }: { readOnly: boolean }) {
  const [subjects, setSubjects] = useState<SubjectSetting[]>([])
  const [filter, setFilter] = useState('all')
  // Kept with the filter it was read for, so a switch never shows one subject's minutes under another's name.
  const [summary, setSummary] = useState<{ filter: string; body: Summary } | null>(null)
  const [failed, setFailed] = useState(false)
  // Until the first summary arrives; then the server's today, so the calendar matches the totals.
  const [deviceToday] = useState(() => jstToday(Date.now()))
  // Bumped on each return to the page: a running session keeps adding minutes (L7). No polling,
  // since every read costs the summary's rows against D1's daily free reads.
  const [visits, setVisits] = useState(0)
  const [period, setPeriod] = useState<Period>('month')
  // First day of the shown month, or Monday of the shown week; null follows today.
  const [anchor, setAnchor] = useState<number | null>(null)
  const [pairing, setPairing] = useState(false)

  useEffect(() => {
    void api<SubjectSetting[]>('/api/subjects').then((r) => r.ok && setSubjects(r.body), () => {})
  }, [])

  useEffect(() => {
    const onVisibility = () => document.visibilityState === 'visible' && setVisits((n) => n + 1)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  useEffect(() => {
    let current = true
    api<Summary>(`/api/summary?subject=${filter}`).then(
      (r) => {
        if (!current) return
        if (r.ok) setSummary({ filter, body: r.body })
        setFailed(!r.ok)
      },
      () => current && setFailed(true),
    )
    return () => {
      current = false
    }
  }, [filter, visits])

  const shownSummary = summary?.filter === filter ? summary.body : null
  const today = shownSummary ? dayOf(shownSummary.today) : deviceToday
  const from = today - WINDOW_DAYS + 1
  const days: Days = new Map(shownSummary?.days.map((d) => [d.date, d.minutes]))
  const shown = anchor ?? (period === 'week' ? mondayOf(today) : firstOfMonth(today))
  const choices = filterChoices(subjects)

  return (
    <div className="flex flex-col gap-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <Select items={choices} value={filter} onValueChange={(v) => setFilter(v ?? 'all')}>
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          {/* Long parent names must not hide which child is which: widen to the screen, then wrap. */}
          <SelectContent className="w-max max-w-[calc(100vw-2rem)] min-w-(--anchor-width)">
            {choices.map((c) => (
              <SelectItem key={c.value} value={c.value} className="*:whitespace-normal">
                <ChoiceLabel label={c.label} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!readOnly && (
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setPairing(true)}>
            <Monitor /> PC で見る
          </Button>
        )}
      </div>

      <ToggleGroup
        variant="outline"
        className="w-full"
        value={[period]}
        onValueChange={(v) => {
          if (!v[0]) return
          setPeriod(v[0] as Period)
          setAnchor(null)
        }}
      >
        <ToggleGroupItem value="week" className="flex-1">
          週
        </ToggleGroupItem>
        <ToggleGroupItem value="month" className="flex-1">
          月
        </ToggleGroupItem>
        <ToggleGroupItem value="year" className="flex-1">
          年
        </ToggleGroupItem>
      </ToggleGroup>

      {failed && <p className="rounded-lg bg-muted px-3 py-2 text-center text-sm">つながらないので苔を読めませんでした</p>}

      {period === 'year' ? (
        <Year
          days={days}
          from={from}
          today={today}
          onPickMonth={(day) => {
            setPeriod('month')
            setAnchor(firstOfMonth(day))
          }}
        />
      ) : period === 'month' ? (
        <Month key={shown} days={days} first={shown} from={from} today={today} onMove={setAnchor} />
      ) : (
        <Week days={days} monday={shown} from={from} today={today} onMove={setAnchor} />
      )}

      <div className="flex justify-end">
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          少
          {[0, ...SHADE_STEPS].map((m) => (
            <span key={m} className="inline-block size-2.5 rounded-[2px]" style={{ background: fill(m) }} />
          ))}
          多
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <Stat label="今週" value={shownSummary ? formatMinutes(shownSummary.week_minutes) : '–'} />
        <Stat label="今月" value={shownSummary ? formatMinutes(shownSummary.month_minutes) : '–'} />
        <Stat label="連続" value={shownSummary ? `${shownSummary.streak_days}日` : '–'} />
      </div>

      {!readOnly && <ShowPairingCode open={pairing} onOpenChange={setPairing} />}
    </div>
  )
}

// A wrapped label breaks inside the parent's name, never inside the child's.
function ChoiceLabel({ label }: { label: string }) {
  const [parent, child] = label.split(' › ')
  if (child === undefined) return label
  return (
    <span>
      {parent} › <span className="whitespace-nowrap">{child}</span>
    </span>
  )
}

function Nav(props: { label: string; canPrev: boolean; canNext: boolean; onPrev: () => void; onNext: () => void }) {
  return (
    <div className="flex items-center justify-between">
      <Button variant="ghost" size="icon" aria-label="前へ" disabled={!props.canPrev} onClick={props.onPrev}>
        <ChevronLeft />
      </Button>
      <span className="font-medium">{props.label}</span>
      <Button variant="ghost" size="icon" aria-label="次へ" disabled={!props.canNext} onClick={props.onNext}>
        <ChevronRight />
      </Button>
    </div>
  )
}

// An overview only: its cells are too small to aim at, so a tap opens that month instead.
function Year(props: { days: Days; from: number; today: number; onPickMonth: (day: number) => void }) {
  const [ref, width] = useWidth()
  const { days, from, today } = props
  // The heatmap only fills days between the first and last entries, so pin both ends of the window.
  const data = [
    { date: dayKey(from), value: days.get(dayKey(from)) ?? 0 },
    ...[...days].filter(([date]) => date > dayKey(from) && date < dayKey(today)).map(([date, value]) => ({ date, value })),
    { date: dayKey(today), value: days.get(dayKey(today)) ?? 0 },
  ]
  const margin = 1.5
  // 371 days starting mid-week span 54 Monday-to-Sunday columns.
  const columns = Math.ceil((weekdayIndex(from) + WINDOW_DAYS) / 7)
  const block = Math.max(2, (width - 8 + margin) / columns - margin)

  return (
    <div className="flex flex-col gap-2">
      <div ref={ref} className="-mx-1">
        {width > 0 && (
          <CalendarHeatmap
            data={data}
            weekStart={1}
            locale={ja}
            blockSize={block}
            blockMargin={margin}
            blockRadius={1}
            fontSize={10}
            className="p-0"
          >
            <CalendarHeatmapBody hideYearLabels hideWeekdayLabels className="py-1">
              {({ activity, dayIndex, weekIndex }) => (
                <CalendarHeatmapBlock
                  activity={activity}
                  dayIndex={dayIndex}
                  weekIndex={weekIndex}
                  style={{ fill: fill(activity.value) }}
                  onCellClick={(a) => props.onPickMonth(dayOf(a.date))}
                />
              )}
            </CalendarHeatmapBody>
          </CalendarHeatmap>
        )}
      </div>
      <p className="text-sm text-muted-foreground">タップするとその月を開きます</p>
    </div>
  )
}

// A calendar whose days are big enough to tap.
function Month(props: { days: Days; first: number; from: number; today: number; onMove: (first: number) => void }) {
  const { days, first, from, today } = props
  const [selected, setSelected] = useState<number | null>(null)
  const cells = monthCells(first)
  const inWindow = (day: number) => day >= from && day <= today
  const total = cells.reduce<number>((n, day) => n + (day !== null && inWindow(day) ? (days.get(dayKey(day)) ?? 0) : 0), 0)
  const minutes = selected === null ? 0 : (days.get(dayKey(selected)) ?? 0)
  const label = new Date(first * DAY)

  return (
    <div className="flex flex-col gap-2">
      <Nav
        label={`${label.getUTCFullYear()}年${label.getUTCMonth() + 1}月`}
        canPrev={first > from}
        canNext={firstOfMonth(first, 1) <= today}
        onPrev={() => props.onMove(firstOfMonth(first, -1))}
        onNext={() => props.onMove(firstOfMonth(first, 1))}
      />
      <div className="grid grid-cols-7 gap-1 text-center">
        {WEEKDAYS.map((w) => (
          <span key={w} className="text-xs text-muted-foreground">
            {w}
          </span>
        ))}
        {cells.map((day, i) => {
          if (day === null) return <span key={`x${i}`} />
          const outside = !inWindow(day)
          const v = days.get(dayKey(day)) ?? 0
          return (
            <button
              key={day}
              type="button"
              disabled={outside}
              onClick={() => setSelected(day)}
              className={cn(
                'aspect-square rounded-md text-xs tabular-nums',
                shadeLevel(v) >= 3 ? 'text-primary-foreground' : 'text-muted-foreground',
                outside && 'opacity-30',
                day === selected && 'ring-2 ring-foreground',
              )}
              style={{ background: outside ? undefined : fill(v) }}
            >
              {new Date(day * DAY).getUTCDate()}
            </button>
          )
        })}
      </div>
      <div className="flex min-h-6 justify-between text-sm">
        <span className="text-muted-foreground">
          {selected !== null ? (
            <>
              {formatDay(selected)}{' '}
              <span className="text-foreground">{shadeLevel(minutes) ? formatMinutes(minutes) : '勉強なし'}</span>
            </>
          ) : (
            '日をタップすると時間が出ます'
          )}
        </span>
        <span className="text-muted-foreground">
          {first < from && `${monthDay(from)} から `}計 <span className="text-foreground">{formatMinutes(total)}</span>
        </span>
      </div>
    </div>
  )
}

// Seven days are too few for a heatmap to say much, so they are bars with minutes.
function Week(props: { days: Days; monday: number; from: number; today: number; onMove: (monday: number) => void }) {
  const { days, monday, from, today } = props
  const list = Array.from({ length: 7 }, (_, i) => monday + i).map((day) => ({
    day,
    v: day >= from && day <= today ? (days.get(dayKey(day)) ?? 0) : 0,
  }))
  const scale = Math.max(WEEK_SCALE_FLOOR, ...list.map((x) => x.v))
  const total = list.reduce((n, x) => n + x.v, 0)
  const sunday = monday + 6

  return (
    <div className="flex flex-col gap-2">
      <Nav
        label={`${monthDay(monday)} – ${monthDay(sunday)}`}
        canPrev={monday > from}
        canNext={sunday < today}
        onPrev={() => props.onMove(monday - 7)}
        onNext={() => props.onMove(monday + 7)}
      />
      <div className="flex flex-col gap-1.5">
        {list.map(({ day, v }) => (
          <div key={day} className={cn('flex items-center gap-2 text-sm', (day > today || day < from) && 'opacity-30')}>
            <span className="w-16 shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
              {monthDay(day)} {weekdayName(day)}
            </span>
            <div className="h-6 flex-1 overflow-hidden rounded-md bg-secondary">
              <div className="h-full rounded-md" style={{ width: `${(v / scale) * 100}%`, background: fill(v) }} />
            </div>
            <span className="w-20 shrink-0 text-right tabular-nums">{v ? formatMinutes(v) : ''}</span>
          </div>
        ))}
      </div>
      <div className="flex justify-end text-sm text-muted-foreground">
        {monday < from && `${monthDay(from)} から `}計 <span className="ml-1 text-foreground">{formatMinutes(total)}</span>
      </div>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl bg-secondary/60 px-3 py-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-base font-medium whitespace-nowrap tabular-nums">{value}</span>
    </div>
  )
}
