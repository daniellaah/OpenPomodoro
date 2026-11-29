import { dayClock, minutesText } from './ui.ts'
import { t } from './locale.ts'
import { MINUTE, accountedSpans, midnight, shiftDay, floorMinute, recordsOn, wallClock, type Plan, type TimeRecord } from './model.ts'

const HOUR = 60 * MINUTE
const hours = (time: number) => Math.round(time / HOUR * 10) / 10 + 'h'

type Interval = { start: number; end: number }
type LinkedRow = Interval & { row: HTMLElement | null; label: string; recordId?: string }

/** Cumulative focus over the day: this day as a filled line, the best earlier day dashed, the goal dotted.
 *  An open interval ends at the live cursor. All positions use the selected planner day's bounds. */
export function renderFocusCurve(parent: HTMLElement, state: Plan, day: string, records: TimeRecord[], goal: number, best: string | null, initialTime: number | null, revealRow: (start: number, recordId?: string) => HTMLElement | null) {
  const { settings } = state
  const origin = midnight(day, settings)
  const begin = records.reduce((first, r) => Math.min(first, r.start), origin)
  const end = records.reduce((last, r) => Math.max(last, r.end), Math.max(midnight(shiftDay(day, 1), settings), state.stops[day] ?? 0))
  const focusOnly = (items: TimeRecord[]) => accountedSpans(items).filter(record => record.kind === 'focus' && record.end > record.start)
  const focus = focusOnly(records)
  const bestStart = best ? midnight(best, settings) : origin
  const earlier = best ? focusOnly(recordsOn(state, best)) : []
  const at = (items: TimeRecord[], stamp: number) => items.reduce((sum, span) => sum + Math.max(0, Math.min(stamp, span.end) - span.start), 0)
  const total = at(focus, end), bestTotal = at(earlier, Infinity)
  const compared = (diff: number) => {
    return Math.abs(diff) < MINUTE ? t('Level with best', '与历史最佳持平') : minutesText(Math.abs(diff)) + (diff > 0 ? t(' ahead of best', ' 领先历史最佳') : t(' behind best', ' 落后历史最佳'))
  }
  let now = initialTime
  const pace = now !== null && best ? parent.createDiv({ cls: 'op-pace' }) : undefined
  const frame = parent.createDiv({ cls: 'op-curve-frame' })
  const svg = frame.createSvg('svg', { cls: 'op-focus-curve', attr: {
    role: 'slider', tabindex: '0', preserveAspectRatio: 'none', 'aria-valuemin': 0, 'aria-valuemax': (end - begin) / MINUTE,
  } })
  const left = 36, top = 23, bottom = 150
  const band = svg.createSvg('rect', { cls: 'op-curve-interval', attr: { y: top, height: bottom - top, visibility: 'hidden', 'aria-hidden': 'true' } })
  const plot = svg.createSvg('g', { attr: { 'aria-hidden': 'true' } })
  const guide = svg.createSvg('line', { cls: 'op-curve-guide', attr: { y1: top, y2: bottom, visibility: 'hidden', 'aria-hidden': 'true' } })
  const bestMarker = svg.createSvg('circle', { cls: 'op-curve-best-point', attr: { r: 5, visibility: 'hidden', 'aria-hidden': 'true' } })
  const marker = svg.createSvg('circle', { cls: 'op-curve-cursor', attr: { r: 4.5, visibility: 'hidden', 'aria-hidden': 'true' } })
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
  const ceiling = Math.max(HOUR, Math.ceil(Math.max(total, goal, bestTotal) / HOUR) * HOUR)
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
      active?.row?.removeClass('op-record-preview')
      link?.row?.addClass('op-record-preview')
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
      const previous = at(earlier, bestStart + stamp - origin)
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
    const range = dayClock(link.start, day, settings) + '–' + dayClock(link.end, day, settings)
    tipStats.hidden = true
    showTip(range, link.label, x((link.start + link.end) / 2))
    const text = range + ' · ' + link.label
    if (rowStatus.textContent !== text) rowStatus.setText(text)
  }
  const restoreFocus = (focused: Element | null) => {
    if (focused === svg) { show(cursor); return }
    const link = links.find(item => focused && item.row?.contains(focused))
    if (link) { showRow(link); return }
    hidePoint()
    highlight()
    rowStatus.empty()
  }
  const locate = () => {
    if (!active) return
    const row = active.row && !active.row.hidden ? active.row : revealRow(active.start, active.recordId)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const pointAt = (event: MouseEvent) => {
    const rect = svg.getBoundingClientRect()
    if (!rect.width) return
    const position = (event.clientX - rect.left) * width / rect.width
    cursor = floorMinute(begin + Math.min(1, Math.max(0, (position - left) / (width - 8 - left))) * (end - begin))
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
  const refresh = (time: number | null) => {
    const nextWidth = Math.max(240, parent.clientWidth)
    if (nextWidth === width && floorMinute(time ?? 0) === floorMinute(now ?? 0)) return
    if (!pointVisible) {
      cursor = Math.min(time ?? end, end)
      svg.setAttribute('aria-valuenow', String(Math.floor((cursor - begin) / MINUTE)))
      svg.setAttribute('aria-valuetext', wallClock(cursor, settings))
    }
    width = nextWidth
    now = time
    if (pace && now !== null) {
      const stamp = Math.min(now, end)
      pace.setText(compared(at(focus, stamp) - at(earlier, bestStart + stamp - origin)))
    }
    const right = width - 8

    const summary = [
      t('Cumulative focus', '累计专注') + ' ' + Math.floor(total / MINUTE) + t(' minutes', ' 分钟'),
      focus.length ? t('First start ', '首次开始 ') + wallClock(focus[0].start, settings)
        + t(' · Last finish ', ' · 最近完成 ') + wallClock(focus[focus.length - 1].end, settings) : '',
      goal ? t('Minutes to goal: ', '距目标还差（分钟）') + Math.ceil(Math.max(0, goal - total) / MINUTE) : '',
      now !== null ? t('As of ', '截至 ') + wallClock(now, settings) : '',
    ].filter(Boolean).join(' · ')
    svg.setAttribute('viewBox', '0 0 ' + width + ' 174')
    svg.setAttribute('aria-label', summary)
    plot.replaceChildren()
    for (const sum of [0, ceiling / 3, ceiling * 2 / 3, ceiling]) {
      plot.createSvg('line', { cls: 'op-curve-grid', attr: { x1: left, x2: right, y1: y(sum), y2: y(sum) } })
      plot.createSvg('text', { attr: { x: left - 8, y: y(sum) + 4, 'text-anchor': 'end' } }).textContent = hours(sum)
    }
    const step = (width < 420 ? 6 : end - begin > 16 * HOUR || width < 680 ? 4 : 2) * HOUR
    for (let tick = begin; tick < end; tick += step) {
      if (tick !== begin && (right - x(tick) < 96 || x(tick) - left < 42)) continue
      plot.createSvg('text', { attr: { x: x(tick), y: 170, 'text-anchor': tick === begin ? 'start' : 'middle' } })
        .textContent = wallClock(tick, settings)
    }
    plot.createSvg('text', { attr: { x: right, y: 170, 'text-anchor': 'end' } }).textContent = dayClock(end, day, settings)
    if (goal) plot.createSvg('line', { cls: 'op-curve-goal', attr: { x1: left, x2: right, y1: y(goal), y2: y(goal) } })

    const path = (spans: TimeRecord[], offset: number) => {
      let sum = 0
      const points: string[] = []
      for (const span of spans) {
        points.push(x(span.start + offset) + ',' + y(sum))
        sum += span.end - span.start
        points.push(x(span.end + offset) + ',' + y(sum))
      }
      return points
    }
    if (best && earlier.length) {
      // The earlier day is laid over this one by time of day.
      const points = path(earlier, origin - bestStart)
      plot.createSvg('path', { cls: 'op-curve-best', attr: { d: 'M' + points.join(' L') + ' L' + right + ',' + y(bestTotal) } })
    }
    if (focus.length) {
      const points = path(focus, 0)
      const last = Math.max(focus[focus.length - 1].end, now ?? 0)
      const line = 'M' + points.join(' L') + (now !== null ? ' L' + x(last) + ',' + y(total) : '')
      plot.createSvg('path', { cls: 'op-curve-fill', attr: { d: line + ' L' + x(last) + ',' + bottom + ' L' + x(focus[0].start) + ',' + bottom + ' Z' } })
      plot.createSvg('path', { cls: 'op-curve-line', attr: { d: line } })
      plot.createSvg('circle', { attr: { cx: x(last), cy: y(total), r: 4 } })
    }
    if (!focus.length && now !== null) {
      plot.createSvg('line', { cls: 'op-curve-line', attr: { x1: left, x2: x(now), y1: bottom, y2: bottom } })
      plot.createSvg('circle', { attr: { cx: x(now), cy: bottom, r: 4 } })
    }
    if (now !== null && now > begin && now < end) {
      const anchor = x(now) < left + 44 ? 'start' : x(now) > right - 44 ? 'end' : 'middle'
      plot.createSvg('text', { attr: { x: x(now), y: 13, 'text-anchor': anchor } }).textContent = t('Now ', '现在 ') + wallClock(now, settings)
      plot.createSvg('line', { cls: 'op-curve-now', attr: { x1: x(now), x2: x(now), y1: top, y2: bottom } })
    }
    if (pointVisible) show(cursor)
    else if (active) showRow(active)
  }
  function linkRow(interval: Interval, row: HTMLElement | null, label: string, recordId?: string) {
    if (interval.start >= end || interval.end <= begin) return
    const link = { start: interval.start, end: interval.end, row, label, recordId }
    links.push(link)
    if (!row) return
    row.tabIndex = row.querySelector('button') ? -1 : 0
    // Scrolling a focused row into view can move other rows underneath a stationary pointer.
    row.addEventListener('pointermove', () => { if (pointVisible || active !== link) showRow(link) })
    row.addEventListener('pointerleave', () => restoreFocus(svg.ownerDocument.activeElement))
    row.addEventListener('focusin', () => showRow(link))
    row.addEventListener('focusout', event => {
      if (!row.contains(event.relatedTarget as Node | null)) restoreFocus(event.relatedTarget as Element | null)
    })
  }
  refresh(initialTime)
  return { refresh, linkRow }
}
