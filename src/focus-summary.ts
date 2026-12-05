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

  let bar: HTMLElement | undefined, fill: HTMLElement | undefined, averageMarker: HTMLElement | undefined
  if (goal) {
    bar = panel.createDiv({ cls: 'op-goal-progress', attr: {
      role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': Math.round(goal / MINUTE),
      'aria-label': live ? t('Progress through today’s plan', '今日计划进度') : t('Progress through the saved plan', '当日计划进度'),
    } })
    if (live) averageMarker = bar.createEl('img', { cls: 'op-goal-average', attr: { src: tomatoArtwork, alt: '' } })
    fill = bar.createDiv({ cls: 'op-goal-fill' })
  }
  function setProgress(focus: number) {
    if (!bar || !fill) return
    fill.style.width = Math.min(focus / goal, 1) * 100 + '%'
    bar.setAttr('aria-valuenow', Math.floor(Math.min(focus, goal) / MINUTE))
  }
  return { total, averageMarker, setProgress }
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

/**
 * Today's headline: focus so far against the day's planned total and one tomato per Pomodoro, with the past week's
 * average at this moment drawn on the same bar and given as a difference beside it.
 */
export function renderTodaySummary(page: HTMLElement, state: Plan, day: string, planned: number, now: number) {
  const panel = page.createEl('section', { cls: 'op-panel op-today-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
  const records = recordsOn(state, day)
  const recorded = totals(records)
  const timer = state.timer?.kind === 'focus' && timerDay(state, state.timer) === day ? state.timer : null
  const goal = planned
  const week = weekAverage(state, day)

  const { total, averageMarker, setProgress } = focusHeadline(panel, t('Focus today', '今日专注'), goal, recorded.pomodoros, true)
  // One line under the bar: what is left of the plan on the left, the 7-day comparison on the right, in one type.
  const detail = panel.createDiv({ cls: 'op-summary-detail op-summary-meta' })
  const remaining = goal ? detail.createDiv({ cls: 'op-remaining' }) : null
  const weekCell = detail.createDiv({ cls: 'op-pace op-pace-week' })
  const weekTotal = week.total
  weekCell.setAttr('title', t('Past 7 days: ' + minutesText(weekTotal) + ' a day on average, compared at the same moment',
    '近 7 天日均 ' + minutesText(weekTotal) + '，按同一时刻对比'))
  // The full label, and a short one for narrow panes, where the line under the bar must stay on one line.
  const weekLabel = weekCell.createSpan({ cls: 'op-pace-label' })
  weekCell.createSpan({ cls: 'op-pace-short', text: t('7-day', '近 7 天'), attr: { 'aria-hidden': 'true' } })
  const vsWeek = weekCell.createEl('strong')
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
    const weekNow = week.through(stamp)
    const clock = wallClock(stamp, state.settings)
    weekLabel.setText(t(`Vs. average focus by ${clock} over the past 7 days`, `相对于过去 7 天截至 ${clock} 的平均专注时长`))
    setProgress(focus)
    if (averageMarker) {
      averageMarker.style.left = Math.min(weekNow / goal, 1) * 100 + '%'
      averageMarker.hidden = weekNow <= 0
      averageMarker.title = t(`Past 7 days by ${clock}, on average`, `近 7 天截至 ${clock} 的平均专注时长`) + ' · ' + minutesText(weekNow)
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
    renderPace(vsWeek, focus - weekNow)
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
