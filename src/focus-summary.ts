import { setIcon } from 'obsidian'
import { weekAverage } from './day-shape.ts'
import { t } from './locale.ts'
import {
  dayDeadline, floorMinute, shiftDay, focusOpensAt, focusWindowLeft, MINUTE,
  recordsOn, timerDay, totals, wallClock, type Plan, type Totals,
} from './model.ts'
import { renderMinutes } from './timeline-duration.ts'
import tomatoArtwork from './tomato.svg'
import { tomatoRow } from './tomato-count.ts'
import { intervalText, minutesText } from './ui.ts'

/** Shared headline, tomato count and budget bar for live and completed plan days. */
function focusHeadline(panel: HTMLElement, label: string, goal: number, pomodoros: number, live = false) {
  const head = panel.createDiv({ cls: 'op-summary-head' })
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
  if (pomodoros) tomatoRow(figure, pomodoros).addClass('op-summary-tomatoes')

  let track: HTMLElement | undefined, bar: HTMLElement | undefined, fill: HTMLElement | undefined
  if (goal) {
    track = panel.createDiv({ cls: 'op-goal-track' })
    bar = track.createDiv({ cls: 'op-goal-progress', attr: {
      role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': Math.round(goal / MINUTE),
      'aria-label': live ? t('Progress through today’s plan', '今日计划进度') : t('Progress through the saved plan', '当日计划进度'),
    } })
    fill = bar.createDiv({ cls: 'op-goal-fill' })
  }
  function setProgress(focus: number) {
    if (!bar || !fill) return
    fill.style.width = Math.min(focus / goal, 1) * 100 + '%'
    bar.setAttr('aria-valuenow', Math.floor(Math.min(focus, goal) / MINUTE))
  }
  return { total, track, setProgress }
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

/** An icon-only reference on the plan track. Its tooltip shares the track's positioning context. */
function focusAverageMarker(track: HTMLElement, goal: number) {
  const group = track.createSpan({ cls: 'op-average-marker' })
  const marker = group.createEl('button', { cls: 'op-goal-average', attr: { type: 'button', 'data-op-focus': 'average-marker' } })
  marker.createEl('img', { attr: { src: tomatoArtwork, alt: t('7-day average at this time', '近 7 天同刻均值') } })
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
    group.style.setProperty('--op-average-position', Math.min(weekNow / goal, 1) * 100 + '%')
    average.setText(t('7-day average', '近 7 天同刻均值') + ' · ' + minutesText(weekNow))
    const diff = focus - weekNow
    const amount = minutesText(Math.abs(diff))
    const pace = Math.abs(diff) < MINUTE ? t('level', '今天持平')
      : diff > 0 ? t(amount + ' ahead', '今天多 ' + amount)
        : t(amount + ' behind', '今天少 ' + amount)
    comparison.setText(t('By ' + clock + ' · ' + pace, '截至 ' + clock + '，' + pace))
  }
}

/** Today's headline shows the remaining plan budget and offers the same-time comparison on hover. */
export function renderTodaySummary(page: HTMLElement, state: Plan, day: string, planned: number, now: number) {
  const panel = page.createEl('section', { cls: 'op-panel op-today-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
  const records = recordsOn(state, day)
  const recorded = totals(records)
  const timer = state.timer?.kind === 'focus' && timerDay(state, state.timer) === day ? state.timer : null
  const goal = planned
  const week = weekAverage(state, day)

  const { total, track, setProgress } = focusHeadline(panel, t('Focus today', '今日专注'), goal, recorded.pomodoros, true)
  const updateMarker = track && week.total > 0 ? focusAverageMarker(track, goal) : undefined
  const detail = panel.createDiv({ cls: 'op-summary-detail op-summary-meta' })
  const remaining = goal ? detail.createDiv({ cls: 'op-remaining' }) : null
  const opens = focusOpensAt(state, day)
  const cutoff = dayDeadline(state, day)

  let lastMinute: number
  const update = (stamp: number) => {
    const minute = floorMinute(stamp)
    if (minute === lastMinute) return
    lastMinute = minute
    const focus = recorded.focus + (timer ? Math.max(0, stamp - timer.startedAt) : 0)
    const minutes = Math.floor(focus / MINUTE)
    renderMinutes(total, minutes)
    setProgress(focus)
    updateMarker?.(week.through(stamp), focus, wallClock(stamp, state.settings))
    if (remaining) {
      const goalLeft = goal - minutes * MINUTE
      const left = focusWindowLeft(opens, cutoff, stamp)
      remaining.empty()
      remaining.removeClass('op-warning', 'op-done')
      if (goalLeft <= 0) {
        remaining.addClass('op-done')
        remaining.setText(t('Plan complete', '今日计划已完成'))
      } else {
        remaining.appendText(t('', '还差 '))
        remaining.createEl('strong', { text: minutesText(goalLeft) })
        remaining.appendText(t(' to go', ''))
        if (opens !== null && cutoff !== null && (left === null || left < goalLeft)) {
          // The plan no longer fits in today's focus hours: a dot, with the reason on hover.
          const why = t('Out of reach within today’s focus hours', '今日时段内无法完成')
          remaining.createSpan({ cls: 'op-remaining-dot', attr: { role: 'img', title: why, 'aria-label': why } })
        }
      }
    }
  }
  update(now)
  return update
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
