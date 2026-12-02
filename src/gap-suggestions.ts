import { isGapLabel, MAX_GAP_LABELS } from './activity-types.ts'
import { MAX_RECORD_MS, MINUTE, gapLabelDefaults, recordDay, shiftDay, wallStamp, type Plan } from './model.ts'

type Range = { start: number; end: number }
const DAY = 1440 * MINUTE

// Project an interval onto a repeating 24-hour clock. Split at an offset change so
// the missing or repeated hour of a DST transition gets its actual wall-clock times.
function clockRanges({ start, end }: Range, zone: string, margin = 0): Range[] {
  const offsetAt = (time: number) => wallStamp(time, zone) - Math.floor(time / MINUTE) * MINUTE
  const range = (from: number, to: number, offset: number) => {
    const clock = ((from + offset - margin) % DAY + DAY) % DAY
    return { start: clock, end: clock + to - from + 2 * margin }
  }
  const first = offsetAt(start)
  const last = offsetAt(end - 1)
  if (first === last) return [range(start, end, first)]
  let low = start, high = end - 1
  while (high - low > 1) {
    const mid = low + Math.floor((high - low) / 2)
    if (offsetAt(mid) === first) low = mid
    else high = mid
  }
  return [range(start, high, first), range(high, end, last)]
}

function overlaps(a: Range, b: Range) {
  return [-DAY, 0, DAY].some(shift => a.start < b.end + shift && a.end > b.start + shift)
}

/** Read the history once per timeline, then rank that history for each gap. */
export function gapSuggestions(state: Plan, day: string) {
  const earliest = shiftDay(day, -14)
  const zone = state.settings.timeZone
  const history = state.records.flatMap(record => {
    if (record.kind !== 'other' || record.end <= record.start) return []
    const owner = recordDay(state, record)
    if (owner < earliest || owner > day) return []
    const types = [record.type, ...(record.additionalTypes ?? [])].filter(isGapLabel)
    if (!types.length) return []
    const ranges = clockRanges(record, zone)
    return types.map(type => ({ type, day: owner, start: record.start, ranges }))
  })
  return (gap: Range) => {
    if (gap.end - gap.start > MAX_RECORD_MS) return []
    const window = clockRanges(gap, zone, 60 * MINUTE)
    const scores = new Map<string, { same: boolean; days: Set<string>; recent: number }>()
    for (const entry of history) {
      const same = entry.ranges.some(range => window.some(part => overlaps(range, part)))
      let score = scores.get(entry.type)
      // Once a type qualifies for the same-time tier, count only its uses in that tier.
      if (!score || (same && !score.same)) {
        score = { same, days: new Set(), recent: entry.start }
        scores.set(entry.type, score)
      }
      if (score.same === same) {
        score.days.add(entry.day)
        score.recent = Math.max(score.recent, entry.start)
      }
    }
    const ranked = [...scores].sort(([a, x], [b, y]) => Number(y.same) - Number(x.same)
      || y.days.size - x.days.size || y.recent - x.recent || a.localeCompare(b))
    return [...new Set([...ranked.map(([type]) => type), ...gapLabelDefaults(state.settings)])].slice(0, MAX_GAP_LABELS)
  }
}
