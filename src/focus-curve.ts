import { dayClock, iconButton, intervalRange, minutesText } from './ui.ts'
import { t } from './locale.ts'
import { focusHourTicks, recordedTicks, type ChartRange } from './chart-range.ts'
import { focusThrough as at, type DayShape, type FocusAverages } from './day-shape.ts'
import { dayLocked } from './model.ts'
import { wakeLabels } from './wake-labels.ts'
import { drawAnnotations } from './curve-annotations.ts'
import { HOUR, MINUTE, floorMinute, wallClock, type Plan, type TimeRecord } from './model.ts'

type Interval = { start: number; end: number }
type FocusPreview = { category: string; render: (parent: HTMLElement) => void }
type LinkedRow = Interval & { row: HTMLElement; label: string; preview?: FocusPreview }

/** Cumulative focus over the day: this day as a filled line, the best seven days' average dashed, the goal dotted.
 *  An open interval ends at the live cursor. All positions use the selected planner day's bounds. */
export function renderFocusCurve(parent: HTMLElement, state: Plan, day: string, shape: DayShape, past: boolean, period: ChartRange | null,
  goal: number, averages: FocusAverages | null, initialStamp: number) {
  const { settings } = state
  const { focus } = shape
  const { begin } = period ?? shape
  let renderedAt = initialStamp
  let end = period?.end ?? shape.end
  const initialTime = shape.today ? initialStamp : null
  const comparison = averages?.best.total ? averages : null
  const total = at(focus, Infinity), bestTotal = comparison?.best.total ?? 0
  const bestLabel = t('Best 7 of 30 avg', '近 30 天最佳 7 日均值')
  const recentLabel = t('7-day average', '近 7 天均值')
  const compared = (diff: number) => {
    if (Math.abs(diff) < MINUTE) return t('Level with the best 7-day average', '与最佳 7 日均值持平')
    const amount = minutesText(Math.abs(diff))
    return diff > 0 ? t(amount + ' ahead of the best 7-day average', '领先最佳 7 日均值 ' + amount)
      : t(amount + ' behind the best 7-day average', '落后最佳 7 日均值 ' + amount)
  }
  let now = initialTime
  const frame = parent.createDiv({ cls: 'op-curve-frame' })
  const svg = frame.createSvg('svg', { cls: 'op-focus-curve', attr: {
    role: 'slider', tabindex: '0', preserveAspectRatio: 'none', 'aria-valuemin': 0,
  } })
  const left = past ? 44 : 36, top = 56, bottom = 230
  const plot = svg.createSvg('g', { attr: { 'aria-hidden': 'true' } })
  // The highlighted span is drawn over the plot (translucent), so the curve's fill cannot hide its lower part.
  const band = svg.createSvg('rect', { cls: 'op-curve-interval', attr: { y: top, height: bottom - top, visibility: 'hidden', 'aria-hidden': 'true' } })
  const guide = svg.createSvg('line', { cls: 'op-curve-guide', attr: { y1: top, y2: bottom, visibility: 'hidden', 'aria-hidden': 'true' } })
  const bestMarker = svg.createSvg('circle', { cls: 'op-curve-best-point', attr: { r: 5, visibility: 'hidden', 'aria-hidden': 'true' } })
  const marker = svg.createSvg('circle', { cls: 'op-curve-cursor', attr: { r: 4.5, visibility: 'hidden', 'aria-hidden': 'true' } })
  // A sibling group keeps each activity accessible outside the slider's presentational descendants.
  const strip = frame.createSvg('svg', { cls: 'op-activity-strip', attr: { role: 'group', preserveAspectRatio: 'none', 'aria-label': t('Activity timeline', '活动色带') } })
  const hatchId = 'op-gap-' + crypto.randomUUID()
  const hatch = strip.createSvg('defs').createSvg('pattern', { attr: { id: hatchId, width: 5, height: 5, patternUnits: 'userSpaceOnUse' } })
  hatch.createSvg('rect', { cls: 'op-gap-hatch-bg', attr: { width: 5, height: 5 } })
  hatch.createSvg('path', { cls: 'op-gap-hatch', attr: { d: 'M-1,1l2,-2 M0,5l5,-5 M4,6l2,-2' } })
  // Unrecorded time from the last row up to now: the same hatched block as a gap, not linked to any row.
  const tail = strip.createSvg('rect', { cls: 'op-strip-tail', attr: { height: 6, rx: 3, 'aria-hidden': 'true', visibility: 'hidden' } })
  tail.style.fill = 'url(#' + hatchId + ')'
  // Tab from the slider into the current note list before the activity strip.
  const tip = frame.createDiv({ cls: 'op-curve-tooltip', attr: { 'aria-hidden': 'true' } })
  frame.insertBefore(tip, strip)
  tip.hidden = true
  const header = tip.createDiv({ cls: 'op-tip-header' })
  const tipTime = header.createEl('strong', { cls: 'op-tip-time' })
  const kind = header.createSpan({ cls: 'op-tip-kind', text: t('Focus', '专注') })
  const category = header.createSpan({ cls: 'op-tip-category' })
  const pinned = () => pin.getAttribute('aria-pressed') === 'true'
  const pin = iconButton(header, 'pin', t('Pin details', '固定详情'), () => {
    pin.setAttribute('aria-pressed', String(!pinned()))
  }, 'op-tip-pin')
  pin.setAttribute('aria-pressed', 'false')
  const tipContext = tip.createDiv({ cls: 'op-tip-context' })
  const items = tip.createDiv({ cls: 'op-tip-items' })
  kind.hidden = category.hidden = pin.hidden = items.hidden = true
  const tipStats = tip.createDiv({ cls: 'op-tip-stats' })
  const metric = (name: string, cls: string) => {
    const row = tipStats.createDiv({ cls: 'op-tip-metric ' + cls })
    row.createSpan({ text: name })
    return { row, value: row.createEl('strong') }
  }
  const currentMetric = metric(initialTime === null ? t('Focus', '专注') : t('Today', '今天'), 'op-tip-focus')
  const bestMetric = metric(bestLabel, 'op-tip-best')
  const recentMetric = metric(recentLabel, 'op-tip-recent')
  bestMetric.row.hidden = recentMetric.row.hidden = !comparison
  const tipDelta = tipStats.createDiv({ cls: 'op-tip-delta' })
  const rowStatus = parent.createDiv({ cls: 'op-sr-only', attr: { role: 'status' } })
  svg.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Home End Enter')
  const hint = t('Use ← → to explore. Click or press Enter to locate a time span.', '用 ← → 浏览，点击或按 Enter 定位到对应时段。')
  svg.setAttribute('aria-description', hint)
  const ticks = focusHourTicks(Math.max(total, goal, bestTotal))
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
    tipContext.hidden = !!active?.preview || !label
    tip.style.setProperty('--op-cursor-x', px / width * 100 + '%')
    tip.toggleClass('op-tip-right', px < width / 2)
    tip.toggleClass('op-tip-narrow', !!active?.preview && width < 620)
    tip.hidden = false
  }
  const highlight = (link?: LinkedRow) => {
    if (active !== link) {
      active?.row.removeClass('op-record-preview')
      link?.row.addClass('op-record-preview')
      active = link
      pin.setAttribute('aria-pressed', 'false')
      const preview = link?.preview
      tip.toggleClass('op-tip-detailed', !!preview)
      tip.setAttribute('aria-hidden', String(!preview))
      kind.hidden = category.hidden = pin.hidden = items.hidden = !preview
      category.setText(preview?.category ?? '')
      items.empty()
      preview?.render(items)
      items.scrollTop = tip.scrollTop = 0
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
    tipDelta.hidden = !comparison || !elapsed
    if (comparison) {
      const previous = comparison.best.through(stamp)
      const recent = minutesText(comparison.recent.through(stamp))
      bestMarker.setAttribute('visibility', 'visible')
      bestMarker.setAttribute('cx', String(px))
      bestMarker.setAttribute('cy', String(y(previous)))
      bestMetric.value.setText(minutesText(previous))
      recentMetric.value.setText(recent)
      values.push(bestLabel + ' ' + minutesText(previous), recentLabel + ' ' + recent)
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
    guide.setAttribute('visibility', 'hidden')
    bestMarker.setAttribute('visibility', 'hidden')
    marker.setAttribute('visibility', 'hidden')
  }
  const showRow = (link: LinkedRow) => {
    hidePoint()
    highlight(link)
    const range = intervalRange(link.start, link.end, day, settings)
    tipStats.hidden = true
    const duration = ' · ' + minutesText(link.end - link.start)
    const detail = link.label + duration
    tip.removeClass('op-tip-below')
    showTip(link.preview ? range + duration : range, detail, x((link.start + link.end) / 2))
    const text = range + ' · ' + detail
    if (rowStatus.textContent !== text) rowStatus.setText(text)
  }
  const restoreFocus = (focused: Element | null) => {
    if (tip.contains(focused)) return
    if (focused === svg) { show(cursor); return }
    const link = segments.find(s => s.rect === focused)?.link ?? links.find(item => focused && item.row.contains(focused))
    if (link) { showRow(link); return }
    hidePoint()
    tip.hidden = true
    highlight()
    rowStatus.empty()
  }
  const locate = () => {
    if (!active) return
    const row = active.row
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  let pointerY = 0
  const pointAt = (event: MouseEvent) => {
    const rect = svg.getBoundingClientRect()
    if (!rect.width) return
    pointerY = event.clientY
    tip.toggleClass('op-tip-below', pointerY - rect.top < 125)
    const position = (event.clientX - rect.left) * width / rect.width
    cursor = Math.max(begin, floorMinute(begin + Math.min(1, Math.max(0, (position - left) / (width - 8 - left))) * (end - begin)))
    show(cursor)
  }
  // Give the pointer time to cross the space above a row or the activity strip.
  let crossing: number | undefined
  const cancelCrossing = () => {
    frame.win.clearTimeout(crossing)
    crossing = undefined
  }
  const crossToTip = (event: PointerEvent) => {
    cancelCrossing()
    pointerY = event.clientY
    crossing = frame.win.setTimeout(() => {
      crossing = undefined
      restoreFocus(frame.doc.activeElement)
    }, 350)
  }
  tip.addEventListener('pointerenter', cancelCrossing)
  // Keep the inspected minute still while crossing the gap to the popover.
  // Otherwise each pointermove shifts the target just out of reach.
  svg.addEventListener('pointermove', event => {
    if (pinned() || items.contains(frame.doc.activeElement)) return
    if (crossing !== undefined) {
      if (event.clientY <= pointerY) { crossToTip(event); return }
      cancelCrossing()
    }
    if (active?.preview && !tip.hidden) {
      const box = tip.getBoundingClientRect()
      // Measure progress from the selected point, not the last mouse event. A
      // diagonal path into a short card can include several horizontal steps.
      const { clientX, clientY } = event
      if (tip.hasClass('op-tip-narrow')) {
        if (tip.hasClass('op-tip-below') ? clientY > pointerY : clientY < pointerY) return
      } else {
        const gap = tip.hasClass('op-tip-right') ? box.left - clientX : clientX - box.right
        if (gap >= 0 && gap < 11) return
        if (clientX >= box.left && clientX <= box.right && clientY >= box.bottom && clientY < pointerY) return
      }
    }
    pointAt(event)
  })
  const leave = (event: PointerEvent) => {
    if (tip.contains(event.relatedTarget as Node | null)) return
    if (!pointVisible && active?.preview && event.currentTarget !== tip &&
        event.clientY <= (event.currentTarget as Element).getBoundingClientRect().top) {
      crossToTip(event)
      return
    }
    if (!pinned() && frame.doc.activeElement === pin && !pin.matches(':focus-visible')) pin.blur()
    restoreFocus(frame.doc.activeElement)
  }
  tip.addEventListener('pointerleave', leave)
  tip.addEventListener('focusout', event => {
    if (tip.contains(event.relatedTarget as Node | null)) return
    pin.setAttribute('aria-pressed', 'false')
    restoreFocus(event.relatedTarget as Element | null)
  })
  tip.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    svg.focus({ preventScroll: true })
    restoreFocus(null)
  })
  svg.addEventListener('click', event => { cancelCrossing(); pointAt(event); locate() })
  svg.addEventListener('pointerleave', leave)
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
    const right = width - 8

    const labels = wakeLabels(shape, day, settings, stamp, dayLocked(state, day, stamp))
    const summary = [
      labels.sleepText ? t('Sleep ', '睡眠 ') + labels.sleepText : '',
      labels.description,
      t('Cumulative focus', '累计专注') + ' ' + Math.floor(total / MINUTE) + t(' minutes', ' 分钟'),
      focus.length ? t('First start ', '首次开始 ') + wallClock(focus[0].start, settings)
        + t(' · Last finish ', ' · 最近完成 ') + wallClock(focus[focus.length - 1].end, settings) : '',
      goal ? t('Minutes to goal: ', '距目标还差（分钟）') + Math.max(0, goal / MINUTE - Math.floor(total / MINUTE)) : '',
      now !== null ? t('As of ', '截至 ') + wallClock(now, settings) : '',
    ].filter(Boolean).join(' · ')
    svg.setAttribute('viewBox', '0 -16 ' + width + ' 278')
    strip.setAttribute('viewBox', '0 0 ' + width + ' 6')
    svg.setAttribute('aria-label', summary)
    plot.replaceChildren()
    for (const shade of shape.shades) {
      if (shade.end <= begin || shade.start >= end) continue
      plot.createSvg('rect', { attr: { class: 'op-sleep-shade' + (shade.type === 'nap' ? ' op-nap-shade' : ''), x: x(shade.start), width: x(shade.end) - x(shade.start), y: top, height: bottom - top } })
    }
    for (const sum of ticks) {
      plot.createSvg('line', { cls: 'op-curve-grid', attr: { x1: left, x2: right, y1: y(sum), y2: y(sum) } })
      plot.createSvg('text', { attr: { x: left - 8, y: y(sum) + 4, 'text-anchor': 'end' } }).textContent = sum / HOUR + 'h'
    }
    const step = (width < 420 ? 6 : end - begin > 16 * HOUR || width < 680 ? 4 : 2) * HOUR
    const tickLabel = (stamp: number, anchor: string, label: string) => {
      const text = plot.createSvg('text', { attr: { x: x(stamp), y: 258, 'text-anchor': anchor } })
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
    // Keep the dashed references visible inside the filled area and where the curves coincide.
    if (goal) plot.createSvg('line', { cls: 'op-curve-goal', attr: { x1: left, x2: right, y1: y(goal), y2: y(goal) } })
    if (comparison) {
      const { best } = comparison
      const points = [begin, ...best.edges.filter(edge => edge > begin && edge < end), end].map(stamp => x(stamp) + ',' + y(best.through(stamp)))
      plot.createSvg('path', { cls: 'op-curve-best', attr: { d: 'M' + points.join(' L') } })
    }
    drawAnnotations(plot, shape, labels.gap, now, value => dayClock(value, day, settings), x, width, bottom, period, top)
    paintSpans()
    // Separate the labels when the goal and the best curve end at similar heights.
    const endpoints = []
    if (goal) endpoints.push({ y: y(goal), lines: [t('Goal ', '目标 ') + minutesText(goal)], cls: 'op-goal-label' })
    if (comparison) endpoints.push({ y: y(comparison.best.through(end)),
      lines: [bestLabel + ' ' + minutesText(bestTotal)], cls: 'op-best-label' })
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
    positionTail()
    if (pointVisible) show(cursor)
    else if (active) showRow(active)
  }
  type Segment = { link: LinkedRow; rect: SVGRectElement; running: boolean }
  const segments: Segment[] = []
  // Span arrows take the kind and activity of the strip segment covering most of their span (and so its colour).
  function paintSpans() {
    for (const group of Array.from(plot.querySelectorAll<SVGGElement>('.op-span-group'))) {
      const from = Number(group.dataset.start), to = Number(group.dataset.end)
      let pick: Segment | undefined, most = 0
      for (const segment of segments) {
        const overlap = Math.min(to, segment.link.end) - Math.max(from, segment.link.start)
        if (overlap > most) { most = overlap; pick = segment }
      }
      if (!pick || most < (to - from) / 2) continue
      if (pick.rect.dataset.kind) group.dataset.kind = pick.rect.dataset.kind
      if (pick.rect.dataset.activity) group.dataset.activity = pick.rect.dataset.activity
      else delete group.dataset.activity
    }
  }
  function positionTail() {
    const from = segments.reduce((latest, segment) => Math.max(latest, segment.link.end), begin)
    const to = now !== null && !shape.timer ? Math.min(now, end) : from
    const visible = segments.length > 0 && to - from >= MINUTE
    tail.setAttribute('visibility', visible ? 'visible' : 'hidden')
    if (!visible) return
    tail.setAttribute('x', String(x(from)))
    tail.setAttribute('width', String(x(to) - x(from)))
  }
  function positionSegment({ rect, link, running }: Segment) {
    if (running) link.end = Math.max(link.start, renderedAt)
    rect.setAttribute('x', String(x(link.start)))
    // A hairline gap between neighbouring segments, so the strip reads as separate blocks like the record rows.
    const span = Math.max(0, x(link.end) - x(link.start))
    rect.setAttribute('width', String(span > 3 ? span - 1.5 : span))
    rect.setAttribute('aria-label', intervalRange(link.start, link.end, day, settings) + ' · ' + link.label + ' · ' + minutesText(link.end - link.start))
  }
  function addSegment(link: LinkedRow, key: string, kind: string | undefined, activity?: string, running = false) {
    const rect = strip.createSvg('rect', { cls: 'op-activity-segment', attr: { height: 6, rx: 3, tabindex: 0, role: 'button' } })
    rect.dataset.opFocus = 'strip-' + key
    if (kind) rect.dataset.kind = kind
    else {
      rect.style.fill = 'url(#' + hatchId + ')'
      rect.addClass('op-gap-segment')
    }
    if (activity) rect.dataset.activity = activity
    const next = segments.findIndex(other => other.link.start > link.start)
    const segment = { link, rect, running }
    if (next >= 0) {
      strip.insertBefore(rect, segments[next].rect)
      segments.splice(next, 0, segment)
    } else segments.push(segment)
    positionSegment(segment)
    positionTail()
    paintSpans()
    const preview = () => { cancelCrossing(); showRow(link) }
    rect.addEventListener('focus', preview)
    rect.addEventListener('pointermove', () => { if (!pinned()) preview() })
    rect.addEventListener('blur', event => restoreFocus(event.relatedTarget as Element | null))
    rect.addEventListener('pointerleave', leave)
    const activate = () => { preview(); locate() }
    rect.addEventListener('click', activate)
    rect.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate() }
    })
  }
  function linkRow(interval: Interval & { id?: string }, row: HTMLElement, label: string, preview?: FocusPreview) {
    row.tabIndex = row.querySelector('button') ? -1 : 0
    if (interval.start >= end || interval.end <= begin) return
    const link = { start: interval.start, end: interval.end, row, label, preview }
    links.push(link)
    const key = interval.id === undefined ? 'gap-' + interval.start : 'record-' + interval.id
    addSegment(link, key, row.dataset.kind, row.dataset.activity)
    // Scrolling a focused row into view can move other rows underneath a stationary pointer.
    row.addEventListener('pointermove', () => {
      cancelCrossing()
      if (!pinned() && (pointVisible || active !== link)) showRow(link)
    })
    row.addEventListener('pointerleave', leave)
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
