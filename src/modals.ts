import { TaskPathPicker } from './task-path-picker.ts'
import type { NoteIndex } from './note-index.ts'
import { errorText, t } from './locale.ts'
import { type App, FuzzySuggestModal, Modal, Setting, SuggestModal } from 'obsidian'
import {
  MINUTE, NOTES_LIMIT, TITLE_LIMIT, localDateTime, recordDay, parseLocalDateTime, shiftDay, wallClock,
  type Plan, type RecordInput, type RecordKind, type Settings, type Task, type TimeRecord,
} from './model.ts'
import { recordFields } from './record-fields.ts'
import { displayCategory, inFlight, intervalText, textButton } from './ui.ts'

/** Keep the vault's native searchable list and keyboard controls beside the row that opened it. */
export function openPlanPicker(picker: Modal, anchor?: HTMLElement) {
  picker.containerEl.addClass('op-plan-picker')
  if (anchor?.isConnected && anchor.ownerDocument === picker.containerEl.ownerDocument) {
    const rect = anchor.getBoundingClientRect()
    const { innerHeight: height, innerWidth: width } = anchor.win
    const below = height - rect.bottom - 12
    if (rect.width > 0 && width >= 460 && Math.max(below, rect.top - 12) >= 180) {
      const style = picker.containerEl.style
      picker.containerEl.addClass('op-anchored')
      const left = anchor.classList.contains('op-add-category') ? rect.right - 340 : rect.left
      style.setProperty('--op-picker-left', Math.max(8, Math.min(left, width - 348)) + 'px')
      const openBelow = below >= 280 || below >= rect.top
      style.setProperty('--op-picker-space', (openBelow ? below : rect.top - 12) + 'px')
      if (openBelow) style.setProperty('--op-picker-top', rect.bottom + 5 + 'px')
      else style.setProperty('--op-picker-bottom', height - rect.top + 5 + 'px')
    }
  }
  picker.open()
}

export class CategoryPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private choose: (folder: string) => void, private dismissed: () => void, private excluded: (string | null)[] = []) {
    super(app)
    this.setPlaceholder(t('Choose a category · search vault folders', '选择大类 · 搜索仓库目录'))
  }

  getItems() {
    return this.app.vault.getAllFolders(true).map(folder => folder.path).filter(path => !this.excluded.includes(path)).sort((a, b) => a.localeCompare(b))
  }

  getItemText(path: string) { return path === '/' ? t('Vault root (/)', '仓库根目录（/）') : path }
  renderSuggestion(match: { item: string }, el: HTMLElement) {
    const path = match.item
    const parts = path.split('/')
    el.createSpan({ text: path && path !== '/' ? parts.pop() : this.getItemText(path) })
    if (parts.length && parts.join('/')) el.createDiv({ cls: 'op-hint', text: parts.join('/') })
  }
  onChooseItem(path: string) { this.choose(path) }
  onClose() { super.onClose(); this.dismissed() }
}

type DetailChoice = { label: string; title?: string; note?: string | null }

function detailActions(task: Task, title: string) {
  const options: DetailChoice[] = [{ label: title ? t('Use task “', '使用任务文字「') + title + t('”', '」') : task.title ? t('Clear task title', '清除任务标题') : t('Leave task empty', '暂不填写具体任务'), title }]
  if (task.note) options.push({ label: t('Unlink note · ', '取消关联笔记 · ') + task.note, note: null })
  return options
}

export function createDetailPicker(app: App, task: Task, notes: NoteIndex, choose: (detail: DetailChoice) => void, excluded: string[] = []) {
  if (!task.folder) return new DetailPicker(app, task, notes, choose)
  const picker = new TaskPathPicker(app, task.folder, note => choose({ label: note, note }), {
    excluded, initialQuery: task.title,
    actions: query => detailActions(task, query).map(detail => ({ label: detail.label, run: () => choose(detail) })),
  })
  picker.inputEl.maxLength = TITLE_LIMIT
  return picker
}

class DetailPicker extends SuggestModal<DetailChoice> {
  private readonly task: Task

  constructor(app: App, task: Task, private readonly notes: NoteIndex, private choose: (detail: DetailChoice) => void) {
    super(app)
    this.task = task
    this.setPlaceholder(t('Write a task or find a note · ', '输入具体任务，或选择笔记 · ') + displayCategory(task))
    this.inputEl.maxLength = TITLE_LIMIT
    this.inputEl.value = task.title
  }

  onOpen() {
    super.onOpen()
    this.inputEl.select()
  }

  getSuggestions(query: string): DetailChoice[] {
    const title = query.trim()
    const options = detailActions(this.task, title)
    for (const path of this.notes.find(this.task.folder, title, this.limit - options.length)) {
      options.push({ label: path, note: path })
    }
    return options
  }

  renderSuggestion(option: DetailChoice, el: HTMLElement) { el.setText(option.label) }
  onChooseSuggestion(option: DetailChoice) { this.choose(option) }
}

function recordRange(start: number, end: number, settings: Settings) {
  return localDateTime(start, settings).replace('T', ' ') + ' – ' + localDateTime(end, settings).replace('T', ' ')
}

export function describeSettings(root: HTMLElement) {
  for (const row of Array.from(root.querySelectorAll<HTMLElement>('.setting-item'))) {
    const name = row.querySelector<HTMLElement>('.setting-item-name')
    const description = row.querySelector<HTMLElement>('.setting-item-description')
    if (!name) continue
    name.id ||= crypto.randomUUID()
    if (description) description.id ||= crypto.randomUUID()
    for (const input of Array.from(row.querySelectorAll<HTMLElement>('input, select, textarea, [role="switch"]'))) {
      if (!input.hasAttribute('aria-label')) input.setAttribute('aria-labelledby', name.id)
      if (description) input.setAttribute('aria-describedby', description.id)
    }
  }
}


/** Buttons at the foot of a modal: a destructive one on the far left, then Cancel and the main action. */
function footer(modal: Pick<Modal, 'contentEl' | 'close'>, main: string, save: () => Promise<void>, remove?: { label: string; run: () => Promise<void> }) {
  const error = modal.contentEl.createEl('p', { cls: 'op-form-error', attr: { role: 'alert' } })
  error.hidden = true
  const row = modal.contentEl.createDiv({ cls: 'modal-button-container' })
  const guard = (control: HTMLButtonElement, action: () => Promise<void>) => inFlight(control, async () => {
    error.hidden = true
    try {
      await action()
    } catch (failure) {
      error.setText(failure instanceof Error ? errorText(failure.message) : String(failure))
      error.hidden = false
    }
  })
  if (remove) {
    const control = row.createEl('button', { text: remove.label, cls: 'mod-warning op-form-remove', attr: { type: 'button' } })
    control.addEventListener('click', () => guard(control, remove.run))
  }
  row.createEl('button', { text: t('Cancel', '取消'), attr: { type: 'button' } }).addEventListener('click', () => modal.close())
  const submit = row.createEl('button', { text: main, cls: 'mod-cta', attr: { type: 'button' } })
  submit.addEventListener('click', () => guard(submit, save))
  // Enter in a field saves, as in a form.
  modal.contentEl.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || !(event.target instanceof HTMLInputElement) || event.target.type === 'radio') return
    event.preventDefault()
    guard(submit, save)
  })
}

export function askOffPlanFocus(app: App): Promise<{ activityName: string; title: string } | null> {
  return new Promise(resolve => {
    const modal = new Modal(app)
    let answer: { activityName: string; title: string } | null = null
    modal.setTitle(t('Off-plan focus', '计划外专注'))
    modal.contentEl.addClass('op-form')
    const field = (label: string, limit: number) => new Setting(modal.contentEl).setName(label).controlEl
      .createEl('input', { cls: 'op-form-wide', attr: { type: 'text', 'aria-label': label, maxlength: String(limit) } })
    const category = field(t('Focus category', '专注类别'), NOTES_LIMIT)
    const task = field(t('Task (optional)', '具体任务（选填）'), TITLE_LIMIT)
    footer(modal, t('Start', '开始'), async () => {
      if (!category.value.trim()) {
        category.focus()
        throw new Error(t('Enter a focus category.', '请填写专注类别。'))
      }
      answer = { activityName: category.value.trim(), title: task.value.trim() }
      modal.close()
    })
    modal.onClose = () => resolve(answer)
    modal.open()
    category.win.requestAnimationFrame(() => category.focus())
  })
}

/** Resolves true when the user confirms. */
export function confirm(app: App, options: { title: string; message: string; action: string; keep: string }): Promise<boolean> {
  return new Promise(resolve => {
    const modal = new Modal(app)
    let confirmed = false
    modal.setTitle(options.title)
    modal.contentEl.addClass('op-form')
    modal.contentEl.createEl('p', { text: options.message })
    const row = modal.contentEl.createDiv({ cls: 'modal-button-container' })
    const keep = row.createEl('button', { text: options.keep, attr: { type: 'button' } })
    keep.addEventListener('click', () => modal.close())
    row.createEl('button', { text: options.action, cls: 'mod-warning', attr: { type: 'button' } }).addEventListener('click', () => {
      confirmed = true
      modal.close()
    })
    modal.onClose = () => resolve(confirmed)
    modal.open()
    keep.focus()
  })
}

export function finishShortFocus(app: App, elapsed: string): Promise<'keep' | 'discard' | null> {
  return new Promise(resolve => {
    const modal = new Modal(app)
    let answer: 'keep' | 'discard' | null = null
    modal.setTitle(t('End this focus?', '结束这次专注？'))
    modal.contentEl.createEl('p', { text: t('Time worked: ', '本次已用 ') + elapsed + t('. A focus under 15 minutes counts toward time only.', '。不足 15 分钟的专注可保留用时，番茄数为零。') })
    const actions = modal.contentEl.createDiv({ cls: 'modal-button-container' })
    const keepGoing = textButton(actions, t('Keep focusing', '继续专注'), () => modal.close())
    textButton(actions, t('Discard session', '放弃本次'), () => { answer = 'discard'; modal.close() }, 'mod-warning')
    textButton(actions, t('Keep time & rest', '保留用时并休息'), () => { answer = 'keep'; modal.close() }, 'mod-cta')
    modal.onClose = () => resolve(answer)
    modal.open()
    keepGoing.focus()
  })
}

type TimeField = 'length' | 'start' | 'end'

/** The overnight interval belongs to the morning shown in the timeline. */
export function addSleep(app: App, day: string, settings: Settings, save: (start: number, end: number) => Promise<void>) {
  const modal = new Modal(app)
  modal.setTitle(t('Sleep', '睡眠'))
  modal.contentEl.addClass('op-form')
  const times = modal.contentEl.createDiv({ cls: 'op-sleep-times' })
  times.createEl('label', { text: t('Fell asleep', '入睡'), attr: { for: 'op-sleep-start' } })
  const date = times.createEl('input', { type: 'date', attr: { 'aria-label': t('Bedtime date', '入睡日期'), max: day } })
  date.value = shiftDay(day, -1)
  const start = times.createEl('input', { type: 'time', attr: { id: 'op-sleep-start', 'aria-label': t('Bedtime', '入睡时间') } })
  times.createEl('label', { text: t('Woke up', '醒来'), attr: { for: 'op-sleep-end' } })
  const wakeDate = times.createEl('input', { type: 'date', attr: { 'aria-label': t('Wake date', '起床日期'), readonly: '', tabindex: '-1' } })
  wakeDate.value = day
  const end = times.createEl('input', { type: 'time', attr: { id: 'op-sleep-end', 'aria-label': t('Wake time', '起床时间') } })
  footer(modal, t('Save sleep', '保存睡眠'), async () => {
    for (const field of [date, start, end]) {
      field.required = true
      if (!field.reportValidity()) { field.focus(); return }
    }
    const now = Date.now()
    await save(parseLocalDateTime(date.value + 'T' + start.value, settings, now),
      parseLocalDateTime(day + 'T' + end.value, settings, now))
    modal.close()
  })
  modal.open()
  start.focus()
}

/** One form for every record: when and how long, what kind of time, what was done, words about it. */
export function renderRecordForm(app: App, contentEl: HTMLElement, options: {
  state: Plan; record?: TimeRecord; draft: { start: number; end: number; kind: RecordKind }
  isGap: boolean
  save: (input: RecordInput) => Promise<void>; remove?: () => Promise<void>; close: () => void
}) {
  const { state, record, draft, isGap } = options
  const settings: Settings = state.settings
  const header = contentEl.createDiv({ cls: 'op-record-form-header' })
  header.createEl('h3', { text: record ? t('Edit record', '编辑记录') : isGap ? t('Custom entry', '自定义补录') : t('Add record', '补录记录') })
  contentEl.addClass('op-form', 'op-record-form')
  const initial = record ?? draft
  let start = initial.start, end = initial.end
  const times: Record<TimeField, string> = {
    length: intervalText(start, end, true), start: localDateTime(start, settings), end: localDateTime(end, settings),
  }
  // Keep the last two edited fields and derive the third using elapsed minutes.
  const hasRange = !!record || isGap
  let held: TimeField[] = hasRange ? ['end', 'start'] : ['start', 'length']
  const fields = {} as Record<TimeField, HTMLInputElement>
  const resolveTimes = () => {
    if (held.includes('start')) start = parseLocalDateTime(times.start, settings, start)
    if (held.includes('end')) end = parseLocalDateTime(times.end, settings, end)
    if (held.includes('length')) {
      const minutes = Number(times.length)
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error('Enter a length of 1 to 1,440 minutes.')
      if (held.includes('start')) end = start + minutes * MINUTE
      else start = end - minutes * MINUTE
    }
    if (end <= start) throw new Error('The end time must be after the start time.')
    if (isGap && (start < draft.start || end > draft.end)) throw new Error(t('Keep the entry within the selected gap', '请将起止时间设在所选空档内') + ' (' + wallClock(draft.start, settings) + '–' + wallClock(draft.end, settings) + ')')
  }
  const feedback = {} as Record<TimeField, HTMLElement>
  const showError = (field: TimeField, message: string) => {
    const input = fields[field]
    feedback[field].setText(errorText(message))
    input.setAttribute('aria-invalid', String(!!message))
  }
  const setTime = (field: TimeField, value: string) => {
    times[field] = value
    held = [...held.filter(name => name !== field), field].slice(-2)
    const free = (['length', 'start', 'end'] as const).find(name => !held.includes(name)) as TimeField
    for (const name of ['length', 'start', 'end'] as const) showError(name, '')
    try {
      resolveTimes()
      times[free] = free === 'length' ? intervalText(start, end, true) : localDateTime(free === 'start' ? start : end, settings)
    } catch (error) {
      showError(field, error instanceof Error ? error.message : String(error))
      return
    }
    fields[free].value = times[free]
  }

  const timeRow = contentEl.createDiv({ cls: 'op-form-line' })
  timeRow.createSpan({ cls: 'op-line-label', text: t('Time', '时间') })
  const timeGrid = timeRow.createDiv({ cls: 'op-record-times' })
  const time = new Setting(timeGrid).setName(t('Duration', '时长')).setClass('op-form-time')
  time.addText(text => {
    fields.length = text.inputEl
    text.inputEl.inputMode = 'numeric'
    text.inputEl.setAttribute('aria-label', t('Minutes', '分钟'))
    text.setValue(times.length).onChange(value => setTime('length', value))
  })
  time.controlEl.createSpan({ text: t('min', '分钟'), cls: 'op-form-unit' })
  for (const field of ['start', 'end'] as const) {
    const label = field === 'start' ? t('Start time', '开始时间') : t('End time', '结束时间')
    if (field === 'end') timeGrid.createSpan({ cls: 'op-time-arrow', text: '→', attr: { 'aria-hidden': 'true' } })
    new Setting(timeGrid).setName(label).addText(text => {
      fields[field] = text.inputEl
      text.inputEl.type = 'datetime-local'
      text.inputEl.title = t('Time zone · ', '时区 · ') + (settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone)
      text.inputEl.setAttribute('aria-label', label)
      text.setValue(times[field]).onChange(value => setTime(field, value))
    })
  }
  for (const key of ['start', 'end', 'length'] as const) {
    const container = fields[key].closest('.setting-item')!
    feedback[key] = container.createDiv({ cls: 'op-field-message', attr: { role: 'alert', id: crypto.randomUUID() } })
  }
  const subjectParent = contentEl.createDiv({ cls: 'op-record-details' })
  const subject = recordFields(app, subjectParent, state, record?.kind ?? options.draft.kind, record)

  describeSettings(contentEl)
  for (const key of ['length', 'start', 'end'] as const) {
    const input = fields[key]
    input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), feedback[key].id].filter(Boolean).join(' '))
  }
  footer({ contentEl, close: options.close }, t('Save', '保存'), async () => {
    try {
      resolveTimes()
    } catch (error) {
      const field = held[held.length - 1]
      showError(field, error instanceof Error ? error.message : String(error))
      fields[field].focus()
      return
    }
    const value = subject.value()
    if (!value) return
    try {
      await options.save({ ...value, start, end })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/overlap|future|end time|24 hours/i.test(message)) throw error
      const field = held.includes('end') ? 'end' : held[held.length - 1]
      showError(field, message)
      fields[field].focus()
      return
    }
    options.close()
  }, options.remove && { label: t('Delete', '删除'), run: async () => {
    if (!record || !await confirm(app, {
      title: t('Delete this entire record?', '删除整条记录？'),
      message: recordRange(record.start, record.end, settings) + ' · ' + t('Plan day ', '所属计划日 ') + recordDay(options.state, record),
      action: t('Delete record', '删除记录'), keep: t('Keep record', '保留记录'),
    })) return
    await options.remove?.()
    options.close()
  } })
  return fields.length
}
