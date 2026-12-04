import { accountedSpans, activePlanDay, dayDeadline, floorMinute, HOUR, midnight, MINUTE, resolveWallMinute, recordsOn, shiftDay, sleepOn, timerDay, wallStamp, type Plan, type TimeRecord } from './model.ts'

export function dayShape(state: Plan, day: string, now: number, records = recordsOn(state, day)) {
  const sleep = sleepOn(state, day)
  const today = day === activePlanDay(state, now)
  const timer = state.timer && timerDay(state, state.timer) === day ? state.timer : null
  const focus = accountedSpans(records).filter(r => r.kind === 'focus' && r.end > r.start)
  const first = Math.min(focus[0]?.start ?? Infinity, timer?.kind === 'focus' ? timer.startedAt : Infinity)
  // A persisted plan day can contain records before local midnight after a time zone change.
  const firstBoundary = Math.min(sleep?.start ?? midnight(day, state.settings), timer?.startedAt ?? Infinity)
  const begin = records.reduce((start, r) => Math.min(start, r.start), firstBoundary)
  const next = shiftDay(day, 1)
  const end = records.reduce((last, r) => Math.max(last, r.end), Math.max(midnight(next, state.settings), dayDeadline(state, day) ?? 0))
  const shades: TimeRecord[] = records.filter(r => (r.kind === 'other' && r.type === 'nap') || r.id === sleep?.id)
  const tonight = !today && sleepOn(state, next)
  if (tonight && tonight.start >= begin && tonight.start < end) shades.push(tonight)
  return { today, sleep, first: Number.isFinite(first) ? first : null, begin, end, shades, focus, timer }
}

export type DayShape = ReturnType<typeof dayShape>

export function wakeGap({ sleep, first, today }: DayShape, now: number) {
  if (!sleep) return { kind: 'missing' } as const
  const wake = sleep.end
  if (first !== null) {
    if (first < wake) return { kind: 'before', wake, first } as const
    return { kind: 'fixed', wake, end: first, duration: first - wake } as const
  }
  if (today && now >= wake) return { kind: 'ongoing', wake, end: now, duration: now - wake } as const
  return { kind: 'none', wake } as const
}

export function focusThrough(spans: TimeRecord[], stamp: number) {
  return spans.reduce((sum, span) => sum + Math.max(0, Math.min(stamp, span.end) - span.start), 0)
}

type ComparisonSpan = { start: number; end: number; duration: number }

/** Align elapsed focus to the planner's local clock. A repeated target minute uses its first
 * occurrence. Focus from missing target minutes becomes due at the first instant after the gap. */
function alignFocus(start: number, end: number, dateShift: number, zone: string, spans: ComparisonSpan[]) {
  function alignMinute(time: number) {
    const wall = wallStamp(time, zone) + dateShift
    const stamp = resolveWallMinute(wall, zone)
    return { stamp, missing: wallStamp(stamp, zone) !== wall }
  }

  function project(from: number, to: number) {
    const first = floorMinute(from), last = floorMinute(to - 1)
    const a = alignMinute(first), b = first === last ? a : alignMinute(last)
    const duration = to - from
    if (a.missing && b.missing && a.stamp === b.stamp) {
      spans.push({ start: a.stamp, end: a.stamp, duration })
    } else if (!a.missing && !b.missing && a.stamp - first === b.stamp - last) {
      const offset = a.stamp - first
      spans.push({ start: from + offset, end: to + offset, duration })
    } else {
      const middle = floorMinute((first + last) / 2) + MINUTE
      project(from, middle)
      project(middle, to)
    }
  }

  // Limit the interval probed for clock changes, including for multi-day records.
  for (let from = start; from < end; from += 12 * HOUR) project(from, Math.min(end, from + 12 * HOUR))
}

export function weekAverage(state: Plan, day: string, days = 7) {
  const spans: ComparisonSpan[] = []
  for (let i = 1; i <= days; i++) {
    const other = shiftDay(day, -i)
    const dateShift = Date.parse(day) - Date.parse(other)
    for (const record of accountedSpans(recordsOn(state, other))) {
      if (record.kind === 'focus') alignFocus(record.start, record.end, dateShift, state.settings.timeZone, spans)
    }
  }
  const through = (stamp: number) => spans.reduce((sum, span) => {
    if (stamp >= span.end) return sum + span.duration
    return sum + Math.max(0, stamp - span.start)
  }, 0) / days
  // Include both sides of a skipped hour's jump when drawing the cumulative line.
  const edges = [...new Set(spans.flatMap(s => s.start === s.end ? [s.start - 1, s.end] : [s.start, s.end]))]
    .sort((a, b) => a - b)
  return { through, edges, total: through(Infinity) }
}

export type WeekAverage = ReturnType<typeof weekAverage>
