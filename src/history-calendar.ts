import { type App, Modal } from 'obsidian'
import { UI_ICONS } from './catalog.ts'
import { dayText, locale, longDay, t } from './locale.ts'
import { MINUTE, recordDay, recordsOn, shiftDay, totals, type Plan } from './model.ts'
import { iconButton, textButton } from './ui.ts'

const monthName = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
const arrowDays = new Map([['ArrowLeft', -1], ['ArrowRight', 1], ['ArrowUp', -7], ['ArrowDown', 7]])

export function openHistoryCalendar(app: App, state: Plan, selected: string, today: string, close: (chosen?: string) => void) {
  const modal = new Modal(app)
  modal.setTitle(t('Choose a day', '选择日期'))
  modal.modalEl.addClass('op-calendar')
  const nav = modal.contentEl.createDiv({ cls: 'op-calendar-nav' })
  iconButton(nav, UI_ICONS.previous, t('Previous month', '上个月'), () => moveMonth(-1))
  const heading = nav.createEl('strong', { attr: { 'aria-live': 'polite' } })
  const next = iconButton(nav, UI_ICONS.next, t('Next month', '下个月'), () => moveMonth(1))
  const grid = modal.contentEl.createDiv({ attr: { role: 'grid' } })
  const headers = grid.createDiv({ cls: 'op-calendar-week', attr: { role: 'row' } })
  const sunday = shiftDay(selected, -new Date(selected + 'T00:00:00Z').getUTCDay())
  for (let i = 0; i < 7; i++) {
    headers.createSpan({ text: dayText(shiftDay(sunday, i), weekday), attr: { role: 'columnheader' } })
  }
  const weeks = grid.createDiv({ attr: { role: 'rowgroup' } })
  const legend = modal.contentEl.createDiv({ cls: 'op-calendar-legend' })
  legend.createSpan({ cls: 'op-calendar-recorded', text: t('Has records', '有记录') })
  legend.createSpan({ cls: 'op-calendar-today', text: t('Today', '今天') })
  legend.createSpan({ cls: 'op-calendar-selected', text: t('Selected', '已选') })

  // Only project days with candidate records. History resolves short timers and overlapping intervals.
  const owners = new Set(state.records.map(record => recordDay(state, record)))
  let cursor = selected
  let chosen: string | undefined
  const firstOfMonth = (day: string) => day.slice(0, 7) + '-01'

  function moveMonth(offset: number) {
    const first = firstOfMonth(cursor)
    const target = firstOfMonth(shiftDay(first, offset < 0 ? -1 : 31))
    const last = shiftDay(firstOfMonth(shiftDay(target, 31)), -1)
    const day = Math.min(Number(cursor.slice(-2)), Number(last.slice(-2)))
    const candidate = shiftDay(target, day - 1)
    move(candidate > today ? today : candidate)
  }

  function move(day: string) {
    if (day > today) return
    const monthChanged = firstOfMonth(day) !== firstOfMonth(cursor)
    grid.querySelector<HTMLElement>('[tabindex="0"]')?.setAttribute('tabindex', '-1')
    cursor = day
    if (monthChanged) renderMonth()
    const cell = grid.querySelector<HTMLButtonElement>(`[data-day="${cursor}"]`)
    if (cell) { cell.tabIndex = 0; cell.focus() }
  }

  function renderMonth() {
    const first = firstOfMonth(cursor)
    const month = first.slice(0, 7)
    const title = dayText(first, monthName)
    heading.setText(title)
    grid.setAttribute('aria-label', title)
    next.disabled = month >= today.slice(0, 7)
    weeks.empty()
    let week = weeks.createDiv({ cls: 'op-calendar-week', attr: { role: 'row' } })
    const offset = new Date(first + 'T00:00:00Z').getUTCDay()
    for (let i = 0; i < offset; i++) week.createSpan({ attr: { role: 'gridcell' } })
    for (let day = first; day.startsWith(month); day = shiftDay(day, 1)) {
      if (week.childElementCount === 7) week = weeks.createDiv({ cls: 'op-calendar-week', attr: { role: 'row' } })
      const records = owners.has(day) ? recordsOn(state, day) : []
      const minutes = Math.floor(totals(records).focus / MINUTE)
      const status = records.length ? t('Has records', '有记录') : t('No records', '无记录')
      const label = dayText(day, longDay) + t(', ', '，') + status
        + t(`, ${minutes} focus ${minutes === 1 ? 'minute' : 'minutes'}`, `，专注 ${minutes} 分钟`)
      const cell = textButton(week, String(Number(day.slice(-2))), () => { chosen = day; modal.close() })
      cell.dataset.day = day
      cell.setAttribute('role', 'gridcell')
      cell.setAttribute('aria-selected', String(day === selected))
      cell.setAttribute('aria-label', label)
      cell.title = label
      cell.tabIndex = day === cursor ? 0 : -1
      cell.disabled = day > today
      if (day === selected) cell.addClass('op-calendar-selected')
      if (day === today) { cell.setAttribute('aria-current', 'date'); cell.addClass('op-calendar-today') }
      if (records.length) cell.addClass('op-calendar-recorded')
    }
  }
  grid.addEventListener('keydown', event => {
    const step = arrowDays.get(event.key)
    const day = (event.target as HTMLElement).dataset.day
    if (step === undefined || !day) return
    event.preventDefault()
    event.stopPropagation()
    move(shiftDay(day, step))
  })
  renderMonth()
  modal.onClose = () => close(chosen)
  modal.open()
  grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
}
