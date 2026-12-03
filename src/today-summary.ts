import { focusThrough, type BestComparison } from './day-shape.ts'
import { t } from './locale.ts'
import { dayDeadline, floorMinute, focusOpensAt, MINUTE, recordsOn, timerDay, totals, type Plan } from './model.ts'
import { renderMinutes } from './timeline-duration.ts'
import { dayClock, minutesText } from './ui.ts'

export function renderTodaySummary(page: HTMLElement, state: Plan, day: string, best: BestComparison, now: number) {
  const panel = page.createEl('section', { cls: 'op-panel op-today-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
  const list = panel.createEl('dl', { cls: 'op-focus-summary' })
  const cell = (cls: string, label: string) => {
    const item = list.createDiv({ cls })
    const term = item.createEl('dt', { text: label })
    term.id = 'op-summary-' + crypto.randomUUID()
    return item.createEl('dd', { attr: { 'aria-labelledby': term.id } })
  }
  const recorded = totals(recordsOn(state, day))
  const timer = state.timer?.kind === 'focus' && timerDay(state, state.timer) === day ? state.timer : null
  const total = cell('op-total', t('Cumulative focus', '累计专注'))
  cell('op-pomodoros', t('Pomodoros', '番茄数')).setText(String(recorded.pomodoros))
  const goalHours = state.settings.goalHours
  const goal = goalHours * 60 * MINUTE
  const remaining = goal ? cell('op-remaining', t('To ' + goalHours + 'h goal', '距目标 ' + goalHours + ' 小时')) : null
  const pace = best ? cell('op-pace', t('Vs. best at this time', '比最佳同一时刻')) : null
  const bar = goal ? panel.createEl('progress', { cls: 'op-goal-progress', attr: {
    max: goal, 'aria-label': t('Daily focus goal progress', '每日专注目标进度'),
  } }) : null
  const opens = focusOpensAt(state, day)
  const cutoff = dayDeadline(state, day)
  let hoursStatus: HTMLElement | undefined
  if (opens !== null && cutoff !== null) {
    const range = dayClock(opens, day, state.settings) + '–' + dayClock(cutoff, day, state.settings)
    const hours = panel.createDiv({ cls: 'op-focus-hours', text: t('Focus hours ', '专注时段 ') + range + ' · ' })
    hoursStatus = hours.createSpan()
  }

  let lastMinute: number
  const update = (stamp: number) => {
    const minute = floorMinute(stamp)
    if (minute === lastMinute) return
    lastMinute = minute
    const focus = recorded.focus + (timer ? Math.max(0, stamp - timer.startedAt) : 0)
    const minutes = Math.floor(focus / MINUTE)
    renderMinutes(total, minutes)
    if (remaining && bar) {
      const left = goalHours * 60 - minutes
      if (left > 0) renderMinutes(remaining, left)
      else remaining.setText(t('Reached', '已达成'))
      bar.value = Math.min(focus, goal)
    }
    if (pace && best) {
      const diff = focus - focusThrough(best.spans, stamp - best.offset)
      const delta = Math.floor(Math.abs(diff) / MINUTE)
      renderMinutes(pace, delta, delta ? (diff > 0 ? '+' : '−') : '')
      pace.toggleClass('op-ahead', delta > 0 && diff > 0)
    }
    if (hoursStatus && cutoff !== null && opens !== null) {
      const left = minutesText(Math.max(0, cutoff - Math.max(opens, stamp)))
      const status = stamp >= cutoff ? t('Ended', '已截止') : t(left + ' left', '剩余 ' + left)
      hoursStatus.setText(status)
    }
  }
  update(now)
  return update
}
