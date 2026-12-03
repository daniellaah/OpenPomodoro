import { UI_ICONS } from './catalog.ts'
import { dayText, longDay, t } from './locale.ts'
import { recordsOn, shiftDay, totals, type DailyRecord, type Plan } from './model.ts'
import { iconButton, intervalText, textButton } from './ui.ts'

export function renderHistoryWeek(page: HTMLElement, state: Plan, selected: string, end: string, today: string,
  selectedRecords: DailyRecord[], show: (day: string, end: string) => void) {
  const title = t('Seven-day focus', '七日专注回顾')
  const section = page.createEl('section', { cls: 'op-panel op-history-week', attr: { 'aria-label': title } })
  const header = section.createDiv({ cls: 'op-week-header' })
  header.createEl('h2', { text: title })
  const days = Array.from({ length: 7 }, (_, index) => shiftDay(end, index - 6))
  const offset = days.indexOf(selected) - 6
  const latest = shiftDay(today, -1)
  const previous = shiftDay(end, -7)
  const next = shiftDay(end, 7)
  const nextEnd = next > latest ? latest : next
  iconButton(header, UI_ICONS.previous, t('Previous seven days', '前七天'),
    () => show(shiftDay(previous, offset), previous)).dataset.opFocus = 'week-back'
  const forward = iconButton(header, UI_ICONS.next, t('Next seven days', '后七天'), () => {
    const day = shiftDay(nextEnd, offset)
    const hadFocus = forward === forward.ownerDocument.activeElement
    const root = page.parentElement
    show(day, nextEnd)
    if (hadFocus && nextEnd === latest) root?.querySelector<HTMLElement>('[aria-current="date"]')?.focus()
  })
  forward.dataset.opFocus = 'week-forward'
  forward.disabled = end === latest

  const grid = section.createDiv({ cls: 'op-week-days' })
  for (const day of days) {
    const records = day === selected ? selectedRecords : recordsOn(state, day)
    const focus = totals(records).focus
    const value = focus > 0 ? intervalText(0, focus)
      : records.length ? t('0m focus · Has activity', '0 分钟专注，有活动') : t('No records', '无记录')
    const button = textButton(grid, '', () => show(day, end))
    button.dataset.opFocus = 'week-' + day
    button.setAttribute('aria-label', dayText(day, longDay) + t(', ', '，') + value)
    if (day === selected) button.setAttribute('aria-current', 'date')
    button.createSpan({ text: dayText(day) })
    button.createSpan({ text: value, cls: 'op-week-value' })
  }
}
