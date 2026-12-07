import { setIcon } from 'obsidian'
import type { WeekAverage } from './day-shape.ts'
import { t } from './locale.ts'
import {
  moduleStats, plannedTime, shiftDay, MINUTE,
  recordsOn, timerDay, totals, wallClock, type Plan, type Task, type Totals,
} from './model.ts'
import { renderMinutes } from './timeline-duration.ts'
import { tomatoRow } from './tomato-count.ts'
import { intervalText, minutesText } from './ui.ts'

function focusRing(panel: HTMLElement) {
  const ring = panel.createSvg('svg', { cls: 'op-goal-ring', attr: { 'aria-hidden': 'true' } })
  // Only the artwork scales with the ring. The label uses CSS pixels at both pane sizes.
  const dial = ring.createSvg('svg', { attr: { viewBox: '0 0 100 100' } })
  const circle = { cx: 50, cy: 50, r: 45 }
  dial.createSvg('circle', { attr: circle })
  const arc = dial.createSvg('circle', { cls: 'op-goal-arc', attr: { ...circle, pathLength: 100, transform: 'rotate(-90 50 50)' } })
  const label = ring.createSvg('text', { attr: { x: '50%', y: '50%', dy: '.35em', 'text-anchor': 'middle', lengthAdjust: 'spacingAndGlyphs' } })
  const digits = label.createSvg('tspan')
  label.createSvg('tspan', { cls: 'op-goal-percent-sign' }).textContent = '%'
  return (percent: number) => {
    arc.setAttr('stroke-dasharray', percent + ' 100')
    // Reserve 100% for a completed plan, even in the final partial minute.
    const display = String(percent === 100 ? 100 : Math.min(99, Math.round(percent)))
    digits.textContent = display
    // Fit the three-digit label inside the 64px opening without reducing its height.
    if (percent === 100) label.setAttr('textLength', '58')
    else label.removeAttribute('textLength')
    return display + '%'
  }
}

/** Shared headline, tomato count and budget bar for live and completed plan days. */
function focusHeadline(panel: HTMLElement, label: string, goal: number, pomodoros: number, live = false) {
  const updateRing = live && goal > 0 ? focusRing(panel) : null
  const content = updateRing ? panel.createDiv({ cls: 'op-goal-content' }) : panel
  const head = content.createDiv({ cls: 'op-summary-head' })
  const hero = head.createDiv({ cls: 'op-summary-hero op-total' })
  const heroLabel = hero.createDiv({ cls: 'op-summary-eyebrow', text: label })
  heroLabel.id = 'op-summary-' + crypto.randomUUID()
  const figure = hero.createDiv({ cls: 'op-summary-figure' })
  const total = figure.createSpan({ cls: 'op-summary-total', attr: { 'aria-labelledby': heroLabel.id } })
  if (goal) {
    const target = figure.createSpan({ cls: 'op-summary-goal', attr: { title: live ? t('Planned for today', '今日计划总时长') : t('Saved plan budget', '当天保存的计划时长') } })
    target.appendText('/ ')
    renderMinutes(target.createSpan(), Math.round(goal / MINUTE))
  }
  const remaining = updateRing ? figure.createSpan({ cls: 'op-plan-remaining-time' }) : undefined

  let track: HTMLElement | undefined, bar: HTMLElement | undefined, fill: HTMLElement | undefined
  if (goal) {
    track = content.createDiv({ cls: 'op-goal-track' })
    bar = track.createDiv({ cls: 'op-goal-progress', attr: {
      role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': Math.round(goal / MINUTE),
      'aria-label': live ? t('Progress through today’s plan', '今日计划进度') : t('Progress through the saved plan', '当日计划进度'),
    } })
    fill = bar.createDiv({ cls: 'op-goal-fill' })
  }
  const actualLine = updateRing ? content.createDiv({ cls: 'op-actual-focus' }) : undefined
  if (actualLine) actualLine.appendText(t('Actual focus ', '实际专注 '))
  const actualTotal = actualLine?.createSpan({ cls: 'op-actual-total' })
  if (pomodoros) tomatoRow(actualLine ?? figure, pomodoros).addClass('op-summary-tomatoes')

  function setProgress(focus: number) {
    if (!bar || !fill) return
    const percent = Math.min(focus / goal, 1) * 100
    fill.style.width = percent + '%'
    if (updateRing) bar.setAttr('aria-valuetext', updateRing(percent))
    bar.setAttr('aria-valuenow', Math.floor(Math.min(focus, goal) / MINUTE))
  }
  return { total, remaining, actualLine, actualTotal, setProgress }
}

// Compare the two focus durations at whole-minute precision.
function renderPace(value: HTMLElement, diff: number) {
  const delta = Math.floor(Math.abs(diff) / MINUTE)
  const ahead = delta > 0 && diff > 0
  value.empty()
  value.toggleClass('op-ahead', ahead)
  value.toggleClass('op-behind', delta > 0 && diff < 0)
  value.toggleClass('op-even', !delta)
  if (!delta) { value.setText(t('Level', '持平')); return }
  const arrow = value.createSpan({ cls: 'op-pace-arrow', attr: { role: 'img', 'aria-label': ahead ? t('Ahead by', '超过') : t('Behind by', '落后') } })
  setIcon(arrow, ahead ? 'arrow-up' : 'arrow-down')
  renderMinutes(value.createSpan(), delta)
}

/** Listen in the planner's current window, including when its leaf moves to a popout. */
export function registerAverageTooltipDismissal(root: HTMLElement) {
  function bind(doc: Document) {
    const listeners = new AbortController()
    const options = { signal: listeners.signal }
    doc.addEventListener('keydown', event => {
      if (event.key === 'Escape') root.querySelector('.op-average-marker:is(:hover, :focus-within, .op-tip-pinned)')?.addClass('op-tip-dismissed')
    }, options)
    doc.addEventListener('pointerdown', event => {
      const pinned = root.querySelector('.op-average-marker.op-tip-pinned')
      if (pinned && !event.composedPath().includes(pinned)) {
        pinned.removeClass('op-tip-pinned')
        pinned.addClass('op-tip-dismissed')
      }
    }, options)
    return listeners
  }
  let listeners = bind(root.ownerDocument)
  const unwatch = root.onWindowMigrated(win => {
    listeners.abort()
    listeners = bind(win.document)
  })
  return () => { unwatch(); listeners.abort() }
}

/** The weekly comparison uses actual focus, including overtime and unplanned work. */
function focusAverageMarker(actualLine: HTMLElement) {
  const group = actualLine.createSpan({ cls: 'op-average-marker' })
  const marker = group.createEl('button', { cls: 'op-goal-average', attr: { type: 'button', 'data-op-focus': 'average-marker' } })
  marker.setAttr('aria-label', t('7-day average at this time', '近 7 天同刻均值'))
  setIcon(marker, 'chart-no-axes-column')
  const tip = group.createSpan({ cls: 'op-average-tip', attr: { role: 'tooltip', id: 'op-average-' + crypto.randomUUID() } })
  marker.setAttr('aria-describedby', tip.id)
  const average = tip.createEl('strong')
  const comparison = tip.createSpan()

  // Pointer hover and keyboard focus reveal the same tooltip. A tap can toggle it.
  group.addEventListener('pointerenter', () => group.removeClass('op-tip-dismissed'))
  marker.addEventListener('focus', () => group.removeClass('op-tip-dismissed'))
  marker.addEventListener('click', event => {
    if (event.pointerType === 'mouse') return
    const open = !group.hasClass('op-tip-pinned') || group.hasClass('op-tip-dismissed')
    group.toggleClass('op-tip-pinned', open)
    group.toggleClass('op-tip-dismissed', !open)
  })
  marker.addEventListener('blur', () => group.removeClass('op-tip-pinned'))
  return (weekNow: number, focus: number, clock: string) => {
    average.setText(t('7-day average', '近 7 天同刻均值') + ' · ' + minutesText(weekNow))
    const diff = focus - weekNow
    const amount = minutesText(Math.abs(diff))
    const pace = Math.abs(diff) < MINUTE ? t('level', '今天持平')
      : diff > 0 ? t(amount + ' ahead', '今天多 ' + amount)
        : t(amount + ' behind', '今天少 ' + amount)
    comparison.setText(t('By ' + clock + ' · ' + pace, '截至 ' + clock + '，' + pace))
  }
}

function timeLeftText(left: number) {
  if (!left) return t('Time target met', '时长已达标')
  const minutes = Math.ceil(left / MINUTE)
  const hours = Math.floor(minutes / 60), rest = minutes % 60
  const duration = [hours && hours + ' 小时', rest && rest + ' 分钟'].filter(Boolean).join(' ')
  return t(minutesText(minutes * MINUTE) + ' left', '还差 ' + duration)
}

/** Today's headline compares live focus with the plan and the same-time weekly average. */
export function renderTodaySummary(page: HTMLElement, state: Plan, day: string, rows: Task[], goal: number, week: WeekAverage) {
  const panel = page.createEl('section', { cls: 'op-panel op-today-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
  const records = recordsOn(state, day)
  const recorded = totals(records)
  const timer = state.timer?.kind === 'focus' && timerDay(state, state.timer) === day ? state.timer : null
  const remainingAt = plannedTime(rows, moduleStats(records), timer)
  const label = goal ? t('Today’s plan progress', '今日计划进度') : t('Focus today', '今日专注')
  const { total, remaining, actualLine, actualTotal, setProgress } = focusHeadline(panel, label, goal, recorded.pomodoros, true)
  const updateMarker = actualLine && week.total > 0 ? focusAverageMarker(actualLine) : undefined

  return (stamp: number) => {
    const focus = recorded.focus + (timer ? Math.max(0, stamp - timer.startedAt) : 0)
    renderMinutes(actualTotal ?? total, Math.floor(focus / MINUTE))
    if (remaining) {
      const left = remainingAt(stamp)
      const credited = goal - left
      remaining.setText(timeLeftText(left))
      renderMinutes(total, Math.floor(credited / MINUTE))
      setProgress(credited)
    }
    updateMarker?.(week.through(stamp), focus, wallClock(stamp, state.settings))
  }
}

/** A historical budget belongs to the stored day. Its comparison uses two completed days. */
export function renderHistoryHeadline(summary: HTMLElement, state: Plan, day: string, sum: Totals, budget: number) {
  const headline = focusHeadline(summary, budget ? t('Focus / plan', '专注 / 计划') : t('Focus', '专注'), budget, sum.pomodoros)
  if (sum.focus > 0 && sum.focus < MINUTE) headline.total.setText(intervalText(0, sum.focus))
  else renderMinutes(headline.total, Math.floor(sum.focus / MINUTE))
  headline.setProgress(sum.focus)
  const detail = summary.createDiv({ cls: 'op-summary-detail op-summary-meta' })
  if (budget) {
    const diff = budget - sum.focus
    detail.createSpan({ cls: 'op-remaining', text: diff > 0
      ? t('Below plan by ', '距计划 ') + intervalText(0, diff)
      : diff < 0 ? t('Over plan by ', '超出计划 ') + intervalText(0, -diff) : t('Plan met', '已达计划') })
  }
  const previous = recordsOn(state, shiftDay(day, -1))
  if (previous.length) {
    const pace = detail.createDiv({ cls: 'op-pace-week' })
    pace.createSpan({ text: t('Vs. previous day', '较前一天') })
    renderPace(pace.createEl('strong'), sum.focus - totals(previous).focus)
  }
}
