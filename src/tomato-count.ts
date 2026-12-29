import { planTip } from './plan-tooltip.ts'
import { t } from './locale.ts'
import tomatoArtwork from './tomato.svg'

/** The timer's tomato followed by "× n": the Pomodoros finished, as the planner has always shown them. */
export function tomatoCount(parent: HTMLElement, count: number, cls = '') {
  const amount = parent.createSpan({ cls: 'op-tomato-count' + (cls ? ' ' + cls : '') })
  planTip(amount, count + t(count === 1 ? ' Pomodoro' : ' Pomodoros', ' 个番茄'))
  amount.toggleClass('op-tomato-none', !count)
  amount.createEl('img', { cls: 'op-tomato', attr: { src: tomatoArtwork, alt: '', 'aria-hidden': 'true' } })
  amount.createSpan({ cls: 'op-tomato-times', text: '× ' + count, attr: { 'aria-hidden': 'true' } })
  return amount
}

/** One tomato per finished Pomodoro, laid out from the left; a faded one stands in for none. */
export function tomatoRow(parent: HTMLElement, count: number) {
  const row = parent.createSpan({ cls: 'op-tomato-row', attr: {
    role: 'img', 'aria-label': count + t(count === 1 ? ' Pomodoro' : ' Pomodoros', ' 个番茄'), title: count + t(count === 1 ? ' Pomodoro' : ' Pomodoros', ' 个番茄'),
  } })
  row.toggleClass('op-tomato-none', !count)
  for (let i = 0; i < Math.max(count, 1); i++) row.createEl('img', { cls: 'op-tomato', attr: { src: tomatoArtwork, alt: '' } })
  return row
}
