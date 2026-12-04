import { setIcon } from 'obsidian'
import { dayComparison, focusThrough, type DayComparison } from './day-shape.ts'
import { t } from './locale.ts'
import {
  dayDeadline, floorMinute, focusOpensAt, focusWindowLeft, MINUTE,
  recordsOn, shiftDay, timerDay, totals, type Plan,
} from './model.ts'
import { renderMinutes } from './timeline-duration.ts'
import { tomatoRow } from './tomato-count.ts'
import { minutesText } from './ui.ts'

const WEEK = 7

/**
 * Today's headline: focus so far against the day's planned total and one tomato per Pomodoro, with the past week's
 * average at this moment drawn on the same bar and given as a difference beside it.
 */
export function renderTodaySummary(page: HTMLElement, state: Plan, day: string, planned: number, now: number) {
  const panel = page.createEl('section', { cls: 'op-panel op-today-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
  const head = panel.createDiv({ cls: 'op-summary-head' })
  const records = recordsOn(state, day)
  const recorded = totals(records)
  const timer = state.timer?.kind === 'focus' && timerDay(state, state.timer) === day ? state.timer : null
  const goal = planned
  const week = Array.from({ length: WEEK }, (_, i) => dayComparison(state, day, shiftDay(day, -1 - i)))
  const through = (other: DayComparison, stamp: number) => focusThrough(other.spans, stamp - other.offset)
  const whole = (other: DayComparison) => other.spans.reduce((sum, span) => sum + span.end - span.start, 0)

  const hero = head.createDiv({ cls: 'op-summary-hero op-total' })
  const heroLabel = hero.createDiv({ cls: 'op-summary-eyebrow', text: t('Focus today', '今日专注') })
  heroLabel.id = 'op-summary-' + crypto.randomUUID()
  const figure = hero.createDiv({ cls: 'op-summary-figure' })
  const total = figure.createSpan({ cls: 'op-summary-total', attr: { 'aria-labelledby': heroLabel.id } })
  if (goal) {
    const target = figure.createSpan({ cls: 'op-summary-goal', attr: { title: t('Planned for today', '今日计划总时长') } })
    target.appendText('/ ')
    renderMinutes(target.createSpan(), Math.round(goal / MINUTE))
  }
  // One tomato per Pomodoro finished today, straight after the totals.
  if (recorded.pomodoros) tomatoRow(figure, recorded.pomodoros).addClass('op-summary-tomatoes')

  let bar: HTMLElement | undefined, fill: HTMLElement | undefined, ghost: HTMLElement | undefined
  if (goal) {
    bar = panel.createDiv({ cls: 'op-goal-progress', attr: {
      role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': Math.round(goal / MINUTE),
      'aria-label': t('Progress through today’s plan', '今日计划进度'),
    } })
    ghost = bar.createDiv({ cls: 'op-goal-best', attr: { title: t('7-day average at this moment', '近 7 天此刻平均进度') } })
    fill = bar.createDiv({ cls: 'op-goal-fill' })
  }
  // One line under the bar: what is left of the plan on the left, the 7-day comparison on the right, in one type.
  const detail = panel.createDiv({ cls: 'op-summary-detail op-summary-meta' })
  const remaining = goal ? detail.createDiv({ cls: 'op-remaining' }) : null
  const weekCell = detail.createDiv({ cls: 'op-pace op-pace-week' })
  const weekTotal = week.reduce((sum, other) => sum + whole(other), 0) / WEEK
  weekCell.setAttr('title', t('Past 7 days: ' + minutesText(weekTotal) + ' a day on average, compared at the same moment',
    '近 7 天日均 ' + minutesText(weekTotal) + '，按同一时刻对比'))
  // The full label, and a short one for narrow panes, where the line under the bar must stay on one line.
  weekCell.createSpan({ cls: 'op-pace-label', text: t('Vs. 7-day average', '比近 7 天均值') })
  weekCell.createSpan({ cls: 'op-pace-short', text: t('7-day', '近 7 天'), attr: { 'aria-hidden': 'true' } })
  const vsWeek = weekCell.createEl('strong')
  const opens = focusOpensAt(state, day)
  const cutoff = dayDeadline(state, day)

  // An arrow instead of a sign: up when ahead of the week at this moment, down when behind, "level" in between.
  const pace = (value: HTMLElement, diff: number) => {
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

  let lastMinute: number
  const update = (stamp: number) => {
    const minute = floorMinute(stamp)
    if (minute === lastMinute) return
    lastMinute = minute
    const focus = recorded.focus + (timer ? Math.max(0, stamp - timer.startedAt) : 0)
    const minutes = Math.floor(focus / MINUTE)
    renderMinutes(total, minutes)
    const weekNow = week.reduce((sum, other) => sum + through(other, stamp), 0) / WEEK
    if (goal && bar && fill && ghost) {
      const ratio = Math.min(focus / goal, 1)
      fill.style.width = ratio * 100 + '%'
      // A tick at the 7-day average for this moment, hidden while that average is still zero.
      ghost.style.left = Math.min(weekNow / goal, 1) * 100 + '%'
      ghost.hidden = weekNow <= 0
      bar.setAttr('aria-valuenow', Math.min(minutes, Math.round(goal / MINUTE)))
      bar.toggleClass('op-reached', ratio >= 1)
    }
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
    pace(vsWeek, focus - weekNow)
  }
  update(now)
  return update
}
