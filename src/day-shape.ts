import { accountedSpans, activePlanDay, bestDay, dayDeadline, midnight, recordsOn, shiftDay, sleepOn, timerDay, type Plan, type TimeRecord } from './model.ts'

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

export function bestAlignment(state: Plan, day: string, best: string) {
  const wake = sleepOn(state, day)?.end
  const bestWake = sleepOn(state, best)?.end
  const available = wake !== undefined && bestWake !== undefined
  const aligned = available && state.settings.bestAlignment === 'wake'
  const offset = aligned ? wake - bestWake : midnight(day, state.settings) - midnight(best, state.settings)
  return { available, aligned, offset }
}

export function bestComparison(state: Plan, day: string) {
  const best = bestDay(state, day)
  if (!best) return null
  return { ...best, ...bestAlignment(state, day, best.day),
    spans: accountedSpans(recordsOn(state, best.day)).filter(record => record.kind === 'focus' && record.end > record.start) }
}

export type BestComparison = ReturnType<typeof bestComparison>

export function focusThrough(spans: TimeRecord[], stamp: number) {
  return spans.reduce((sum, span) => sum + Math.max(0, Math.min(stamp, span.end) - span.start), 0)
}
