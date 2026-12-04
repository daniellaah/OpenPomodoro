import { focusThrough, type BestComparison } from './day-shape.ts'
import { t } from './locale.ts'
import {
  dayDeadline, floorMinute, focusOpensAt, focusWindowLeft, MINUTE, moduleStats, plannedTime, planProgress,
  recordsOn, timerDay, totals, type Plan, type Task,
} from './model.ts'
import { renderMinutes } from './timeline-duration.ts'
import { dayClock, minutesText } from './ui.ts'

export function renderTodaySummary(page: HTMLElement, state: Plan, day: string, modules: Task[], best: BestComparison, now: number) {
  const panel = page.createEl('section', { cls: 'op-panel op-today-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
  const list = panel.createEl('dl', { cls: 'op-focus-summary' })
  const cell = (cls: string, label: string) => {
    const item = list.createDiv({ cls })
    const term = item.createEl('dt', { text: label })
    term.id = 'op-summary-' + crypto.randomUUID()
    return item.createEl('dd', { attr: { 'aria-labelledby': term.id } })
  }
  const records = recordsOn(state, day)
  const recorded = totals(records)
  const timer = state.timer?.kind === 'focus' && timerDay(state, state.timer) === day ? state.timer : null
  const total = cell('op-total', t('Cumulative focus', '累计专注'))
  cell('op-pomodoros', t('Pomodoros', '番茄数')).setText(String(recorded.pomodoros))
  const goalHours = state.settings.goalHours
  const goal = goalHours * 60 * MINUTE
  const remaining = goal ? cell('op-remaining', t('To ' + goalHours + 'h goal', '距目标 ' + goalHours + ' 小时')) : null
  const pace = best ? cell('op-pace', t('Vs. best at this time', '比最佳同一时刻')) : null
  const stats = moduleStats(records)
  const { target } = planProgress(modules, stats)
  const remainingPlan = plannedTime(modules, stats, timer)
  renderMinutes(cell('op-plan-budget', t('Planned', '计划总时长')), target / MINUTE)
  const workLeft = cell('op-plan-remaining', t('Plan remaining', '待投入'))
  const bar = goal ? panel.createEl('progress', { cls: 'op-goal-progress', attr: {
    max: goal, 'aria-label': t('Daily focus goal progress', '每日专注目标进度'),
  } }) : null
  const opens = focusOpensAt(state, day)
  const cutoff = dayDeadline(state, day)
  let hoursStatus: HTMLElement | undefined
  let warning: HTMLElement | undefined
  if (opens !== null && cutoff !== null) {
    const range = dayClock(opens, day, state.settings) + '–' + dayClock(cutoff, day, state.settings)
    const detail = panel.createDiv({ cls: 'op-summary-detail' })
    const hours = detail.createDiv({ cls: 'op-focus-hours', text: t('Focus hours ', '专注时段 ') + range + ' · ' })
    hoursStatus = hours.createSpan()
    warning = detail.createSpan({ cls: 'op-plan-warning' })
  }

  let lastMinute: number
  let lastPlanMinutes: number
  const update = (stamp: number) => {
    const planMinutes = Math.ceil(remainingPlan(stamp) / MINUTE)
    if (planMinutes !== lastPlanMinutes) {
      renderMinutes(workLeft, planMinutes)
      lastPlanMinutes = planMinutes
    }
    if (hoursStatus && warning) {
      const left = focusWindowLeft(opens, cutoff, stamp)
      const status = left === null ? t('Ended', '已截止') : t(minutesText(left) + ' left', '剩余 ' + minutesText(left))
      if (hoursStatus.textContent !== status) hoursStatus.setText(status)
      const over = left === null ? 0 : planMinutes * MINUTE - left
      const label = over > 0 ? t('Over by ', '超出可用时间 ') + minutesText(over) : ''
      if (warning.textContent !== label) warning.setText(label)
    }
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
  }
  update(now)
  return update
}
