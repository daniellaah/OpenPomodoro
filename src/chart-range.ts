import { MINUTE, floorMinute, wallClock, type Settings, type TimeRecord } from './model.ts'

export type ChartRange = { begin: number; end: number }

export function recordedPeriod(full: ChartRange, records: TimeRecord[]): ChartRange | null {
  if (full.end - full.begin <= 60 * MINUTE) return null
  let first = Infinity, last = -Infinity
  for (const record of records) {
    // Sleep counts too, so the night before the first record is shown whole.
    if (record.end <= record.start) continue
    first = Math.min(first, record.start)
    last = Math.max(last, record.end)
  }
  if (!Number.isFinite(first)) return null
  const start = Math.max(full.begin, first - 15 * MINUTE)
  const end = Math.min(full.end, last + 15 * MINUTE)
  const extra = 60 * MINUTE - (end - start)
  if (extra <= 0) return { begin: start, end }
  const begin = Math.max(full.begin, Math.min(start - extra / 2, full.end - 60 * MINUTE))
  return { begin, end: begin + 60 * MINUTE }
}

/** Choose 2–4 equal intervals that cover all focus and the saved goal. */
export function historyTicks(maximum: number) {
  const minutes = Math.ceil(maximum / MINUTE)
  const step = minutes > 120 ? Math.ceil(minutes / 240) * 60
    : [5, 10, 15, 20, 30].find(value => 4 * value >= minutes)!
  const count = Math.max(2, Math.ceil(minutes / step))
  return Array.from({ length: count + 1 }, (_, i) => i * step * MINUTE)
}

/** Find local clock boundaries, including across offset changes in the planner's zone. */
export function* recordedTicks({ begin, end }: ChartRange, settings: Settings) {
  const step = end - begin < 180 * MINUTE ? 30 : 60
  for (let tick = floorMinute(begin); tick < end;) {
    const minute = Number(wallClock(tick, settings).slice(3))
    if (tick > begin && minute % step === 0) yield tick
    tick += (step - minute % step) * MINUTE
  }
}
