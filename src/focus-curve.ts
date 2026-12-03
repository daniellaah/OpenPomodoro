import { dayClock, intervalRange, minutesText } from './ui.ts'
import { renderMinutes, compactMinutes } from './timeline-duration.ts'
import { t } from './locale.ts'
import { historyTicks, recordedTicks, type ChartRange } from './chart-range.ts'
import type { DayShape } from './day-shape.ts'
import { dayLocked } from './model.ts'
import { durationText, wakeLabels } from './wake-labels.ts'
import { drawAnnotations } from './curve-annotations.ts'
import { MINUTE, accountedSpans, floorMinute, recordsOn, wallClock, type Plan, type TimeRecord } from './model.ts'

const HOUR = 60 * MINUTE
const hours = (time: number) => Math.round(time / HOUR * 10) / 10 + 'h'

type Interval = { start: number; end: number }
type LinkedRow = Interval & { row: HTMLElement; label: string }

/** Cumulative focus over the day: this day as a filled line, the best earlier day dashed, the goal dotted.
 *  An open interval ends at the live cursor. All positions use the selected planner day's bounds. */
export function renderFocusCurve(parent: HTMLElement, state: Plan, day: string, shape: DayShape, past: boolean, period: ChartRange | null,
  goal: number, best: string | null, bestOffset: number, initialStamp: number, setWakeLabel: (value: string) => void, pace?: HTMLElement) {
  const { settings } = state
  const { focus } = shape
  const { begin } = period ?? shape
  let renderedAt = initialStamp
  let end = period?.end ?? shape.end
  const initialTime = shape.today ? initialStamp : null
  const earlier = best ? accountedSpans(recordsOn(state, best)).filter(r => r.kind === 'focus' && r.end > r.start) : []
  const at = (items: TimeRecord[], stamp: number) => items.reduce((sum, span) => sum + Math.max(0, Math.min(stamp, span.end) - span.start), 0)
  const total = at(focus, Infinity), bestTotal = at(earlier, Infinity)
  const compared = (diff: number) => {
    return Math.abs(diff) < MINUTE ? t('Level with best', '与历史最佳持平') : minutesText(Math.abs(diff)) + (diff > 0 ? t(' ahead of best', ' 领先历史最佳') : t(' behind best', ' 落后历史最佳'))
  }
  let now = initialTime
  const frame = parent.createDiv({ cls: 'op-curve-frame' })
  const svg = frame.createSvg('svg', { cls: 'op-focus-curve', attr: {
    role: 'slider', tabindex: '0', preserveAspectRatio: 'none', 'aria-valuemin': 0,
  } })
  const left = past ? 44 : 36, top = 56, bottom = 170
  const band = svg.createSvg('rect', { cls: 'op-curve-interval', attr: { y: top, height: bottom - top, visibility: 'hidden', 'aria-hidden': 'true' } })
  const plot = svg.createSvg('g', { attr: { 'aria-hidden': 'true' } })
  const guide = svg.createSvg('line', { cls: 'op-curve-guide', attr: { y1: top, y2: bottom, visibility: 'hidden', 'aria-hidden': 'true' } })
  const bestMarker = svg.createSvg('circle', { cls: 'op-curve-best-point', attr: { r: 5, visibility: 'hidden', 'aria-hidden': 'true' } })
  const marker = svg.createSvg('circle', { cls: 'op-curve-cursor', attr: { r: 4.5, visibility: 'hidden', 'aria-hidden': 'true' } })
  // A sibling group keeps each activity accessible outside the slider's presentational descendants.
  const strip = frame.createSvg('svg', { cls: 'op-activity-strip', attr: { role: 'group', preserveAspectRatio: 'none', 'aria-label': t('Activity timeline', '活动色带') } })
  const hatchId = 'op-gap-' + crypto.randomUUID()
  const hatch = strip.createSvg('defs').createSvg('pattern', { attr: { id: hatchId, width: 5, height: 5, patternUnits: 'userSpaceOnUse' } })
  hatch.createSvg('path', { cls: 'op-gap-hatch', attr: { d: 'M-1,1l2,-2 M0,5l5,-5 M4,6l2,-2' } })
  const tip = frame.createDiv({ cls: 'op-curve-tooltip', attr: { 'aria-hidden': 'true' } })
  tip.hidden = true
  const tipTime = tip.createEl('strong', { cls: 'op-tip-time' })
  const tipContext = tip.createDiv({ cls: 'op-tip-context' })
  const tipStats = tip.createDiv()
  const metric = (name: string, cls: string) => {
    const row = tipStats.createDiv({ cls: 'op-tip-metric ' + cls })
    row.createSpan({ text: name })
    return { row, value: row.createEl('strong') }
  }
  const currentMetric = metric(initialTime === null ? t('Focus', '专注') : t('Today', '今天'), 'op-tip-focus')
  const bestMetric = metric(t('Personal best', '历史最佳'), 'op-tip-best')
  bestMetric.row.hidden = !best
  const tipDelta = tipStats.createDiv({ cls: 'op-tip-delta' })
  const rowStatus = parent.createDiv({ cls: 'op-sr-only', attr: { role: 'status' } })
  svg.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Home End Enter')
  const hint = t('Use ← → to explore. Click or press Enter to locate a time span.', '用 ← → 浏览，点击或按 Enter 定位到对应时段。')
  svg.setAttribute('aria-description', hint)
  const legacyCeiling = Math.max(HOUR, Math.ceil(Math.max(total, goal, bestTotal) / HOUR) * HOUR)
  const ticks = past ? historyTicks(Math.max(total, goal)) : [0, legacyCeiling / 3, legacyCeiling * 2 / 3, legacyCeiling]
  const ceiling = ticks[ticks.length - 1]
  let width = 0
  const x = (stamp: number) => left + (width - 8 - left) * Math.min(1, Math.max(0, (stamp - begin) / (end - begin)))
  const y = (sum: number) => bottom - (bottom - top) * Math.min(1, sum / ceiling)
  const links: LinkedRow[] = []
  let active: LinkedRow | undefined
  let pointVisible = false
  const showTip = (time: string, label: string, px: number) => {
    tipTime.setText(time)
    tipContext.setText(label)
    tipContext.hidden = !label
    tip.style.setProperty('--op-cursor-x', px / width * 100 + '%')
    tip.toggleClass('op-tip-right', px < width / 2)
    tip.hidden = false
  }
  const highlight = (link?: LinkedRow) => {
    if (active !== link) {
      active?.row.removeClass('op-record-preview')
      link?.row.addClass('op-record-preview')
      active = link
    }
    band.setAttribute('visibility', link ? 'visible' : 'hidden')
    if (link) {
      band.setAttribute('x', String(x(link.start)))
      band.setAttribute('width', String(Math.max(1, x(link.end) - x(link.start))))
    }
  }
  const show = (stamp: number) => {
    pointVisible = true
    const timeLabel = dayClock(stamp, day, settings)
    const values = [timeLabel]
    const elapsed = now === null || stamp <= now
    const match = elapsed && stamp < end ? links.find(link => stamp >= link.start && stamp < link.end) : undefined
    highlight(match)
    const label = match?.label ?? (!elapsed && stamp < end ? t('Upcoming', '尚未开始') : '')
    if (label) values.push(label)
    svg.classList.toggle('op-curve-locatable', !!match)
    const px = x(stamp)
    const current = at(focus, stamp)
    guide.setAttribute('visibility', 'visible')
    guide.setAttribute('x1', String(px))
    guide.setAttribute('x2', String(px))
    marker.setAttribute('visibility', elapsed ? 'visible' : 'hidden')
    marker.setAttribute('cx', String(px))
    marker.setAttribute('cy', String(y(current)))
    tipStats.hidden = false
    showTip(timeLabel, label, px)
    if (rowStatus.textContent) rowStatus.empty()
    currentMetric.value.setText(elapsed ? minutesText(current) : '—')
    if (elapsed) values.push(t('Cumulative focus ', '累计专注 ') + minutesText(current))
    tipDelta.hidden = !best || !elapsed
    if (best) {
      const previous = at(earlier, stamp - bestOffset)
      bestMarker.setAttribute('visibility', 'visible')
      bestMarker.setAttribute('cx', String(px))
      bestMarker.setAttribute('cy', String(y(previous)))
      bestMetric.value.setText(minutesText(previous))
      values.push(t('Personal best ', '历史最佳 ') + minutesText(previous))
      if (elapsed) {
        const delta = compared(current - previous)
        tipDelta.setText(delta)
        values.push(delta)
      }
    }
    const text = values.join(' · ')
    svg.setAttribute('aria-valuenow', String(Math.floor((stamp - begin) / MINUTE)))
    svg.setAttribute('aria-valuetext', text)
  }
  let cursor = Math.min(now ?? end, end)
  const hidePoint = () => {
    pointVisible = false
    svg.removeClass('op-curve-locatable')
    tip.hidden = true
    guide.setAttribute('visibility', 'hidden')
    bestMarker.setAttribute('visibility', 'hidden')
    marker.setAttribute('visibility', 'hidden')
  }
  const showRow = (link: LinkedRow) => {
    hidePoint()
    highlight(link)
    const range = intervalRange(link.start, link.end, day, settings)
    tipStats.hidden = true
    const detail = link.label + ' · ' + durationText(link.end - link.start)
    showTip(range, detail, x((link.start + link.end) / 2))
    const text = range + ' · ' + detail
    if (rowStatus.textContent !== text) rowStatus.setText(text)
  }
  const restoreFocus = (focused: Element | null) => {
    if (focused === svg) { show(cursor); return }
    const link = segments.find(s => s.rect === focused)?.link ?? links.find(item => focused && item.row.contains(focused))
    if (link) { showRow(link); return }
    hidePoint()
    highlight()
    rowStatus.empty()
  }
  const locate = () => {
    if (!active) return
    const row = active.row
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const pointAt = (event: MouseEvent) => {
    const rect = svg.getBoundingClientRect()
    if (!rect.width) return
    const position = (event.clientX - rect.left) * width / rect.width
    cursor = Math.max(begin, floorMinute(begin + Math.min(1, Math.max(0, (position - left) / (width - 8 - left))) * (end - begin)))
    show(cursor)
  }
  svg.addEventListener('pointermove', pointAt)
  svg.addEventListener('click', event => { pointAt(event); locate() })
  svg.addEventListener('pointerleave', () => restoreFocus(svg.ownerDocument.activeElement))
  svg.addEventListener('focus', () => show(cursor))
  svg.addEventListener('blur', event => restoreFocus(event.relatedTarget as Element | null))
  svg.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); restoreFocus(null); return }
    if (event.key === 'Enter') { event.preventDefault(); show(cursor); locate(); return }
    switch (event.key) {
      case 'Home': cursor = begin; break
      case 'End': cursor = end; break
      case 'ArrowLeft': case 'ArrowDown': cursor = Math.max(begin, cursor - 5 * MINUTE); break
      case 'ArrowRight': case 'ArrowUp': cursor = Math.min(end, cursor + 5 * MINUTE); break
      default: return
    }
    event.preventDefault()
    show(cursor)
  })

  // Keep the focusable SVG and its inspection cursor alive when the plot changes.
  const refresh = (stamp: number) => {
    const time = shape.today ? stamp : null
    const nextWidth = Math.max(1, svg.getBoundingClientRect().width)
    const live = shape.today || shape.timer !== null
    if (nextWidth === width && (!live || floorMinute(stamp) === floorMinute(renderedAt))) return
    renderedAt = stamp
    if (!period && shape.timer) end = Math.max(shape.end, stamp)
    svg.setAttribute('aria-valuemax', String((end - begin) / MINUTE))
    if (!pointVisible) {
      cursor = Math.min(time ?? end, end)
      svg.setAttribute('aria-valuenow', String(Math.floor((cursor - begin) / MINUTE)))
      svg.setAttribute('aria-valuetext', wallClock(cursor, settings))
    }
    width = nextWidth
    now = time
    if (pace && now !== null) {
      const stamp = Math.min(now, end)
      const diff = at(focus, stamp) - at(earlier, stamp - bestOffset)
      const minutes = Math.floor(Math.abs(diff) / MINUTE)
      renderMinutes(pace, minutes, minutes ? (diff > 0 ? '+' : '−') : '')
      pace.toggleClass('op-ahead', minutes > 0 && diff > 0)
    }
    const right = width - 8

    const labels = wakeLabels(shape, day, settings, stamp, dayLocked(state, day, stamp))
    setWakeLabel(labels.detailValue)
    const summary = [
      labels.sleepText ? t('Sleep ', '睡眠 ') + labels.sleepText : '',
      labels.description,
      t('Cumulative focus', '累计专注') + ' ' + Math.floor(total / MINUTE) + t(' minutes', ' 分钟'),
      focus.length ? t('First start ', '首次开始 ') + wallClock(focus[0].start, settings)
        + t(' · Last finish ', ' · 最近完成 ') + wallClock(focus[focus.length - 1].end, settings) : '',
      goal ? t('Minutes to goal: ', '距目标还差（分钟）') + Math.max(0, goal / MINUTE - Math.floor(total / MINUTE)) : '',
      now !== null ? t('As of ', '截至 ') + wallClock(now, settings) : '',
    ].filter(Boolean).join(' · ')
    svg.setAttribute('viewBox', '0 -16 ' + width + ' 218')
    strip.setAttribute('viewBox', '0 0 ' + width + ' 8')
    svg.setAttribute('aria-label', summary)
    plot.replaceChildren()
    for (const shade of shape.shades) {
      if (shade.end <= begin || shade.start >= end) continue
      plot.createSvg('rect', { attr: { class: 'op-sleep-shade' + (shade.type === 'nap' ? ' op-nap-shade' : ''), x: x(shade.start), width: x(shade.end) - x(shade.start), y: top, height: bottom - top } })
    }
    for (const sum of ticks) {
      plot.createSvg('line', { cls: 'op-curve-grid', attr: { x1: left, x2: right, y1: y(sum), y2: y(sum) } })
      plot.createSvg('text', { attr: { x: left - 8, y: y(sum) + 4, 'text-anchor': 'end' } }).textContent = past && ceiling <= 2 * HOUR ? sum / MINUTE + 'm' : hours(sum)
    }
    const step = (width < 420 ? 6 : end - begin > 16 * HOUR || width < 680 ? 4 : 2) * HOUR
    const tickLabel = (stamp: number, anchor: string, label: string) => {
      const text = plot.createSvg('text', { attr: { x: x(stamp), y: 198, 'text-anchor': anchor } })
      text.textContent = label
      return text
    }
    const finalTick = tickLabel(end, 'end', dayClock(end, day, settings))
    const limit = finalTick.getBBox().x - 4
    let previousRight = left - 4
    const addTick = (tick: number) => {
      const label = period && tick === begin ? dayClock(tick, day, settings) : wallClock(tick, settings)
      const text = tickLabel(tick, tick === begin ? 'start' : 'middle', label)
      const box = text.getBBox()
      if (box.x < previousRight + 4 || box.x + box.width > limit) text.remove()
      else previousRight = box.x + box.width
    }
    addTick(begin)
    if (period) {
      for (const tick of recordedTicks(period, settings)) addTick(tick)
    } else {
      for (let tick = begin + step; tick < end; tick += step) addTick(tick)
    }
    if (goal) plot.createSvg('line', { cls: 'op-curve-goal', attr: { x1: left, x2: right, y1: y(goal), y2: y(goal) } })

    const path = (spans: TimeRecord[], offset: number) => {
      let sum = 0
      const points: string[] = []
      for (const span of spans) {
        const from = span.start + offset, to = span.end + offset
        const visibleStart = Math.max(begin, from), visibleEnd = Math.min(end, to)
        if (visibleStart < visibleEnd) {
          points.push(x(visibleStart) + ',' + y(sum + visibleStart - from))
          points.push(x(visibleEnd) + ',' + y(sum + visibleEnd - from))
        }
        sum += to - from
      }
      return points
    }
    if (best && earlier.length) {
      const points = path(earlier, bestOffset)
      points.unshift(left + ',' + y(at(earlier, begin - bestOffset)))
      points.push(right + ',' + y(at(earlier, end - bestOffset)))
      plot.createSvg('path', { cls: 'op-curve-best', attr: { d: 'M' + points.join(' L') } })
    }
    if (focus.length) {
      const points = path(focus, 0)
      const last = Math.max(focus[focus.length - 1].end, now ?? 0)
      if (!points.length) points.push(left + ',' + y(at(focus, begin)))
      const line = 'M' + points.join(' L') + (now !== null ? ' L' + x(last) + ',' + y(total) : '')
      plot.createSvg('path', { cls: 'op-curve-fill', attr: { d: line + ' L' + x(last) + ',' + bottom + ' L' + x(focus[0].start) + ',' + bottom + ' Z' } })
      plot.createSvg('path', { cls: 'op-curve-line', attr: { d: line } })
      plot.createSvg('circle', { attr: { cx: x(last), cy: y(total), r: 4 } })
    }
    if (!focus.length && now !== null) {
      plot.createSvg('line', { cls: 'op-curve-line', attr: { x1: left, x2: x(now), y1: bottom, y2: bottom } })
      plot.createSvg('circle', { attr: { cx: x(now), cy: bottom, r: 4 } })
    }
    drawAnnotations(plot, shape, labels.gap, now, value => dayClock(value, day, settings), x, width, bottom, period)
    // Label the endpoints inside the plot. Keep a separate row for the date and
    // move the blocks apart when the goal and the best curve end at similar heights.
    const endpoints = []
    if (goal) endpoints.push({ y: y(goal), lines: [t('Goal ', '目标 ') + compactMinutes(goal / MINUTE)], cls: 'op-goal-label' })
    if (best) endpoints.push({ y: y(at(earlier, end - bestOffset)),
      lines: [t('Best ', '最佳 ') + compactMinutes(Math.floor(bestTotal / MINUTE)), best.slice(5).replace('-', '/')], cls: 'op-best-label' })
    let firstBaseline = top + 11
    let spaceNeeded = endpoints.reduce((sum, label) => sum + label.lines.length * 14 + 3, 0)
    for (const label of endpoints.sort((a, b) => a.y - b.y)) {
      const base = Math.max(firstBaseline, Math.min(bottom + 14 - spaceNeeded, label.y - 4))
      const text = plot.createSvg('text', { attr: { class: 'op-end-label ' + label.cls, x: right, y: base, 'text-anchor': 'end' } })
      label.lines.forEach((line, i) => { text.createSvg('tspan', { attr: { x: right, dy: i ? 14 : 0 } }).textContent = line })
      firstBaseline = base + label.lines.length * 14 + 3
      spaceNeeded -= label.lines.length * 14 + 3
    }
    for (const segment of segments) positionSegment(segment)
    if (pointVisible) show(cursor)
    else if (active) showRow(active)
  }
  type Segment = { link: LinkedRow; rect: SVGRectElement; running: boolean }
  const segments: Segment[] = []
  function positionSegment({ rect, link, running }: Segment) {
    if (running) link.end = Math.max(link.start, renderedAt)
    rect.setAttribute('x', String(x(link.start)))
    rect.setAttribute('width', String(Math.max(0, x(link.end) - x(link.start))))
    rect.setAttribute('aria-label', intervalRange(link.start, link.end, day, settings) + ' · ' + link.label + ' · ' + durationText(link.end - link.start))
  }
  function addSegment(link: LinkedRow, key: string, kind: string | undefined, activity?: string, running = false) {
    const rect = strip.createSvg('rect', { cls: 'op-activity-segment', attr: { height: 8, tabindex: 0, role: 'button' } })
    rect.dataset.opFocus = 'strip-' + key
    if (kind) rect.dataset.kind = kind
    else rect.style.fill = 'url(#' + hatchId + ')'
    if (activity) rect.dataset.activity = activity
    const next = segments.findIndex(other => other.link.start > link.start)
    const segment = { link, rect, running }
    if (next >= 0) {
      strip.insertBefore(rect, segments[next].rect)
      segments.splice(next, 0, segment)
    } else segments.push(segment)
    positionSegment(segment)
    const preview = () => showRow(link)
    rect.addEventListener('focus', preview)
    rect.addEventListener('pointermove', preview)
    rect.addEventListener('blur', event => restoreFocus(event.relatedTarget as Element | null))
    rect.addEventListener('pointerleave', () => restoreFocus(svg.ownerDocument.activeElement))
    const activate = () => { preview(); locate() }
    rect.addEventListener('click', activate)
    rect.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate() }
    })
  }
  function linkRow(interval: Interval & { id?: string }, row: HTMLElement, label: string) {
    if (interval.start >= end || interval.end <= begin) return
    const link = { start: interval.start, end: interval.end, row, label }
    links.push(link)
    const key = interval.id === undefined ? 'gap-' + interval.start : 'record-' + interval.id
    addSegment(link, key, row.dataset.kind, row.dataset.activity)
    row.tabIndex = row.querySelector('button') ? -1 : 0
    // Scrolling a focused row into view can move other rows underneath a stationary pointer.
    row.addEventListener('pointermove', () => { if (pointVisible || active !== link) showRow(link) })
    row.addEventListener('pointerleave', () => restoreFocus(svg.ownerDocument.activeElement))
    row.addEventListener('focusin', () => showRow(link))
    row.addEventListener('focusout', event => {
      if (!row.contains(event.relatedTarget as Node | null)) restoreFocus(event.relatedTarget as Element | null)
    })
  }
  function linkTimer(row: HTMLElement, label: string) {
    const timer = shape.timer
    if (timer && (!period || (timer.startedAt < end && renderedAt > begin))) addSegment({ row, start: timer.startedAt, end: renderedAt, label }, 'timer-' + timer.id, timer.kind, undefined, true)
  }
  refresh(initialStamp)
  return { refresh, linkRow, linkTimer }
}
