import type { ChartRange } from './chart-range.ts'
import { t } from './locale.ts'
import type { DayShape, wakeGap } from './day-shape.ts'
import { intervalText } from './ui.ts'
import { MINUTE } from './model.ts'

export function drawAnnotations(plot: SVGGElement, shape: DayShape, gap: ReturnType<typeof wakeGap>,
  now: number | null, clock: (stamp: number) => string, x: (stamp: number) => number, width: number, bottom: number, period: ChartRange | null, top = 56) {
  const rows: { left: number; right: number }[][] = [[], []]
  // Place the most important labels first. Let close markers label opposite sides of their lines.
  function marker(stamp: number, name: string, kind: string) {
    if (period && (stamp < period.begin || stamp > period.end)) return
    const px = x(stamp)
    plot.createSvg('line', { attr: { class: 'op-time-mark op-mark-' + kind, x1: px, x2: px, y1: 18, y2: bottom } })
    const text = plot.createSvg('text', { cls: 'op-mark-label', attr: { y: 13 } })
    text.textContent = name + ' ' + clock(stamp)
    const length = text.getComputedTextLength()
    const min = 2, max = width - 2 - length
    if (max >= min) {
      for (const [index, occupied] of rows.entries()) {
        for (const start of [px - length / 2, px, px - length, px + 8, px - length - 8]) {
          const left = Math.max(min, Math.min(max, start)), right = left + length
          if (occupied.every(other => right + 4 <= other.left || left >= other.right + 4)) {
            text.setAttribute('x', String(left))
            text.setAttribute('y', String(-3 + index * 16))
            occupied.push({ left, right })
            return
          }
        }
      }
    }
    text.remove()
  }
  let previousDurationEnd = 0
  function arrow(start: number, end: number, kind: string) {
    const a = x(start), b = x(end)
    if (b <= a) return
    const head = Math.min(4, (b - a) / 3)
    // Span arrows sit halfway down the plot, inside the spans they measure, clear of the time labels at the top.
    const y = Math.round((top + bottom) / 2)
    let d = `M ${a} ${y} H ${b}`
    if (!period || start >= period.begin) d += ` M ${a + head} ${y - 3} l ${-head} 3 l ${head} 3`
    if (!period || end <= period.end) d += ` M ${b - head} ${y - 3} l ${head} 3 l ${-head} 3`
    // Arrow and label take the colour of the activity that fills the span, as its strip segment and record row do.
    const group = plot.createSvg('g', { cls: 'op-span-group' })
    group.dataset.start = String(start)
    group.dataset.end = String(end)
    if (kind === 'sleep') { group.dataset.kind = 'other'; group.dataset.activity = 'sleep' }
    group.createSvg('path', { attr: { class: 'op-span-arrow op-arrow-' + kind, d } })
    const midpoint = (start + end) / 2
    if (period && (midpoint < period.begin || midpoint > period.end)) return
    const labelX = period ? x(midpoint) : (a + b) / 2
    const text = group.createSvg('text', { cls: 'op-duration-label', attr: { x: labelX, y: y - 5, 'text-anchor': 'middle' } })
    text.textContent = intervalText(start, end)
    const half = text.getComputedTextLength() / 2
    const center = Math.max(half + 2, Math.min(width - half - 2, labelX))
    text.setAttribute('x', String(center))
    if (center - half < previousDurationEnd) text.setAttribute('y', String(y + 12))
    previousDurationEnd = center + half + 4
  }
  if (shape.sleep && gap.kind !== 'missing') {
    const combined = gap.kind === 'fixed' && gap.duration === 0
    marker(gap.wake, combined ? t('Wake / first focus', '起床 / 首个专注') : t('Wake', '起床'), 'wake')
    marker(shape.sleep.start, t('Asleep', '入睡'), 'sleep')
    arrow(shape.sleep.start, gap.wake, 'sleep')
    if (gap.kind === 'fixed' && !combined) marker(gap.end, t('First focus', '首个专注'), 'first')
    if (gap.kind === 'fixed' || gap.kind === 'ongoing') arrow(gap.wake, gap.end, 'focus')
  }
  if (now !== null && now > shape.begin && now < shape.end) marker(now, t('Now', '现在'), 'now')
}
