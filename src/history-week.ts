import { UI_ICONS } from './catalog.ts'
import { dayText, locale, longDay, t } from './locale.ts'
import { MINUTE, recordsOn, shiftDay, totals, type DailyRecord, type Plan } from './model.ts'
import { compactMinutes } from './timeline-duration.ts'
import { iconButton, intervalText, textButton } from './ui.ts'

const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
const monthDay = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric', timeZone: 'UTC' })

export function renderHistoryWeek(page: HTMLElement, state: Plan, selected: string, end: string, today: string,
  selectedRecords: DailyRecord[], show: (day: string, end: string) => void) {
  const title = t('Seven-day focus', '七日专注回顾')
  const section = page.createEl('section', { cls: 'op-panel op-history-week', attr: { 'aria-label': title } })
  const header = section.createDiv({ cls: 'op-week-header' })
  const days = Array.from({ length: 7 }, (_, index) => shiftDay(end, index - 6))
  const reports = days.map(day => {
    const records = day === selected ? selectedRecords : recordsOn(state, day)
    return { day, focus: totals(records).focus, recorded: records.length > 0 }
  })
  const offset = days.indexOf(selected) - 6
  const latest = shiftDay(today, -1)
  const previous = shiftDay(end, -7)
  const next = shiftDay(end, 7)
  const nextEnd = next > latest ? latest : next
  const weekTotal = reports.reduce((sum, report) => sum + report.focus, 0)
  const count = reports.filter(report => report.recorded).length
  const recordedDays = t(`${count} recorded ${count === 1 ? 'day' : 'days'}`, `${count} 天有记录`)
  const caption = header.createDiv({ cls: 'op-week-total', attr: { title: recordedDays } })
  caption.createEl('strong', { text: intervalText(0, weekTotal) })
  caption.createSpan({ text: t('Total focus', '累计专注') })
  caption.createSpan({ cls: 'op-sr-only', text: ' · ' + recordedDays })
  header.createSpan({ cls: 'op-week-range', text: dayText(days[0], monthDay) + ' – ' + dayText(end, monthDay) })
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

  const peak = Math.max(...reports.map(report => report.focus))
  const grid = section.createDiv({ cls: 'op-week-days' })
  for (const { day, focus, recorded } of reports) {
    const value = focus > 0 ? intervalText(0, focus)
      : recorded ? t('0m focus · Has activity', '专注 0m，有活动') : t('No records', '无记录')
    const label = dayText(day, longDay) + t(', ', '，') + value
    const button = textButton(grid, '', () => show(day, end))
    button.dataset.opFocus = 'week-' + day
    button.setAttribute('aria-label', label)
    button.title = label
    if (day === selected) button.setAttribute('aria-current', 'date')
    let minutes = compactMinutes(Math.floor(focus / MINUTE))
    if (!recorded) minutes = '—'
    else if (focus > 0 && focus < MINUTE) minutes = '<1m'
    button.createSpan({ text: minutes, cls: 'op-week-value' })
    const track = button.createSpan({ cls: 'op-week-track', attr: { 'aria-hidden': 'true' } })
    if (focus) track.createSpan().style.height = focus / peak * 100 + '%'
    button.createSpan({ text: dayText(day, weekday), cls: 'op-week-weekday' })
    button.createSpan({ text: dayText(day, monthDay), cls: 'op-week-date' })
  }
}
