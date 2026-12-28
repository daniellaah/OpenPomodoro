import { errorText, t } from './locale.ts'
import { type App, Modal, Setting, setTooltip } from 'obsidian'
import {
  MINUTE, NOTES_LIMIT, focusRecordDay, isTimelineRecord, localDateTime, recordDay, parseLocalDateTime, shiftDay, wallClock,
  type Plan, type RecordInput, type RecordKind, type Settings, type TimeRecord,
} from './model.ts'
import { recordFields, type OpenModuleMenu } from './record-fields.ts'
import { renderSessionPicker, SessionTaskDraft } from './session-task-picker.ts'
import { assignmentKey, sameAssignment, planAssignments, type PlanTask, type TaskAssignment } from './plan-list.ts'
import { CATEGORIES, UI_ICONS } from './catalog.ts'
import { drawIcon, inFlight, intervalText, textButton } from './ui.ts'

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

function recordRange(start: number, end: number, settings: Settings) {
  return localDateTime(start, settings).replace('T', ' ') + ' – ' + localDateTime(end, settings).replace('T', ' ')
}

export function describeSettings(root: HTMLElement) {
  for (const row of Array.from(root.querySelectorAll<HTMLElement>('.setting-item'))) {
    describeSettingRow(row)
  }
}

export function describeSettingRow(row: HTMLElement) {
  const name = row.querySelector<HTMLElement>('.setting-item-name')
  const description = row.querySelector<HTMLElement>('.setting-item-description')
  if (!name) return
  name.id ||= crypto.randomUUID()
  if (description) description.id ||= crypto.randomUUID()
  for (const input of Array.from(row.querySelectorAll<HTMLElement>('input, select, textarea, [role="switch"]'))) {
    if (!input.hasAttribute('aria-label')) input.setAttribute('aria-labelledby', name.id)
    if (description) input.setAttribute('aria-describedby', description.id)
  }
}


/** Buttons at the foot of a modal: a destructive one on the far left, then Cancel and the main action. */
function footer(modal: Pick<Modal, 'contentEl' | 'close'>, main: string, save: () => Promise<void>, remove?: { label: string; run: () => Promise<void> },
  secondary?: { label: string; run: () => Promise<void> }) {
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
  const cancel = row.createEl('button', { text: secondary?.label ?? t('Cancel', '取消'), attr: { type: 'button' } })
  cancel.addEventListener('click', () => secondary ? guard(cancel, secondary.run) : modal.close())
  const submit = row.createEl('button', { text: main, cls: 'mod-cta', attr: { type: 'button' } })
  submit.addEventListener('click', () => guard(submit, save))
  // Enter in a field saves, as in a form.
  modal.contentEl.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || !(event.target instanceof HTMLInputElement) || ['radio', 'checkbox'].includes(event.target.type)) return
    event.preventDefault()
    guard(submit, save)
  })
}

export function promptFocusTasks(app: App, candidates: PlanTask[], assigned: TaskAssignment[], save: (items: TaskAssignment[]) => Promise<void>) {
  return promptTasks(app, candidates, assigned, save)
}

type SaveRound = (tasks: TaskAssignment[], comment: string | undefined, complete: TaskAssignment[]) => Promise<void>

export function promptRecordTasks(app: App, candidates: PlanTask[], record: TimeRecord, worked: Set<string>, save: SaveRound) {
  const assigned = record.tasks ?? []
  if (!candidates.length && !assigned.length) return
  return promptTasks(app, candidates, assigned, save, record, worked)
}

function promptTasks(app: App, candidates: PlanTask[], assigned: TaskAssignment[], save: SaveRound, record?: TimeRecord, worked?: Set<string>) {
  const modal = new Modal(app)
  modal.setTitle(record ? t('Which tasks did you work on this round?', '这一轮做了哪些任务？') : t('Focus tasks', '本轮任务'))
  const root = modal.contentEl
  root.addClass('op-round-tasks')
  const draft = new SessionTaskDraft(assigned, candidates)
  const toolbar = root.createDiv({ cls: 'op-round-toolbar' })
  const hint = t('Search tasks, aliases or paths', '搜索任务、别名或路径')
  const search = toolbar.createEl('input', { type: 'search', placeholder: hint, attr: { 'aria-label': hint } })
  const count = toolbar.createSpan({ attr: { role: 'status' } })
  const recovery = root.createDiv({ cls: 'op-round-recovery' })
  const choices = root.createDiv({ cls: 'op-record-plan-choice' })
  const notes = record && root.createEl('label', { cls: 'op-round-note', text: t('Session note', '本轮备注') })
  const note = notes?.createEl('input', { type: 'text', value: record?.comment ?? '',
    placeholder: t('Optional', '选填'), attr: { maxlength: NOTES_LIMIT, 'aria-label': t('Session note', '本轮备注') } })
  const update = () => {
    const n = draft.selected.size
    count.setText(t(n + ' linked', '已关联 ' + n + ' 项'))
    const submit = root.querySelector<HTMLButtonElement>('.modal-button-container .mod-cta')!
    if (record) {
      submit.hidden = !n && !assigned.length && !note?.value.trim()
      submit.setText(n ? t('Save ' + n + (n === 1 ? ' link' : ' links'), '保存 ' + n + ' 项关联') : t('Save module only', '保存为仅模块记录'))
      const secondary = root.querySelector<HTMLButtonElement>('.modal-button-container button')!
      secondary.setText(submit.hidden ? t('Record module only', '仅记录模块') : t('Keep original record', '保留原记录'))
    }
  }
  const render = () => {
    renderSessionPicker(choices, draft, candidates, { app, changed: render, search: search.value, worked, settlement: !!record })
    update()
  }
  if (note) note.oninput = update
  search.oninput = () => { render(); choices.scrollTop = 0 }
  search.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Enter' || event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      choices.querySelector<HTMLElement>('.op-task-action')?.focus()
    }
  }
  const refresh = (tasks: PlanTask[]) => {
    if (tasks.length === candidates.length && tasks.every((task, i) => task === candidates[i])) return
    candidates = tasks
    const live = new Map(planAssignments(tasks).map(item => [assignmentKey(item), item]))
    const original = new Set(assigned.map(assignmentKey))
    const eligible = new Set<string>()
    for (const task of tasks) {
      if (!task.done && !task.subtasks) eligible.add(assignmentKey(task))
      for (const item of task.subtasks ?? []) if (!item.completed) eligible.add(assignmentKey({ ...item, parent: task }))
    }
    for (const map of [draft.selected, draft.removed]) {
      for (const [key, item] of map) {
        const current = live.get(key)
        if (original.has(key) || current && sameAssignment(current, item)) continue
        map.delete(key)
        if (map !== draft.selected || !item.comment && !current) continue
        const alert = recovery.createDiv({ attr: { role: 'alert' } })
        alert.createSpan({ text: t('Task changed. Review before saving', '任务已变更，请核对后保存') + ' · ' + item.title })
        if (item.comment) alert.createEl('textarea', { attr: {
          readonly: '', 'aria-label': t('Copy unsaved note', '复制未保存的备注'),
        } }).value = item.comment
        textButton(alert, t('Dismiss', '知道了'), () => { alert.remove(); search.focus() })
      }
    }
    for (const [key, item] of draft.complete) {
      const current = live.get(key)
      if (!current || !eligible.has(key) || !sameAssignment(current, item)) draft.complete.delete(key)
    }
    const focused = choices.doc.activeElement?.closest<HTMLElement>('[data-assignment]')?.dataset.assignment
    render()
    if (focused) choices.querySelector<HTMLElement>('[data-assignment="' + CSS.escape(focused) + '"] .op-task-action')?.focus()
  }
  footer(modal, t('Apply', '应用'), async () => {
    if (recovery.childElementCount) {
      recovery.querySelector<HTMLElement>('textarea, button')?.focus()
      return
    }
    await save([...draft.selected.values()], note?.value || undefined,
      [...draft.complete].filter(([key]) => draft.selected.has(key)).map(([, item]) => item))
    modal.close()
  }, undefined, record ? { label: '', run: async () => modal.close() } : undefined)
  render()
  modal.open()
  return { modal, refresh }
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
  currentState: () => Plan
  currentGap: () => { start: number; end: number } | undefined
  openModuleMenu: OpenModuleMenu
  openNote: (path: string, event: MouseEvent) => void
  save: (input: RecordInput) => Promise<void>; remove?: () => Promise<void>; close: () => void
}) {
  const { state, record, draft, isGap } = options
  const settings: Settings = state.settings
  const header = contentEl.createDiv({ cls: 'op-record-form-header' })
  header.createEl('h3', { text: record ? t('Edit record', '编辑记录') : t('Add record', '补录记录') })
  contentEl.addClass('op-form', 'op-record-form')
  const initial = record ?? draft
  let start = initial.start, end = initial.end
  const tooShort = () => !record && !isGap && end >= start && end - start < MINUTE
  const shortMessage = t('A new record needs at least 1m of free time. Adjust the times or choose another gap.',
    '补录至少需要 1m 空闲时间。请调整起止时间，或选择其他空档。')
  const times: Record<TimeField, string> = {
    length: intervalText(start, end, true), start: localDateTime(start, settings), end: localDateTime(end, settings),
  }
  let edited: TimeField = 'end'
  const fields = {} as Record<TimeField, HTMLInputElement>
  const resolveTimes = () => {
    // Restore exact gap boundaries when the user re-enters their displayed minute.
    const parse = (field: 'start' | 'end', previous: number) => parseLocalDateTime(times[field], settings,
      isGap && times[field] === localDateTime(draft[field], settings) ? draft[field] : previous)
    start = parse('start', start)
    if (edited === 'length') {
      const minutes = Number(times.length)
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error('Enter a length of 1 to 1,440 minutes.')
      end = start + minutes * MINUTE
    } else {
      end = parse('end', end)
    }
    if (tooShort()) throw new Error(shortMessage)
    if (end <= start) throw new Error('The end time must be after the start time.')
  }
  const validateGap = () => {
    if (!isGap) return
    const gap = options.currentGap()
    if (!gap) throw new Error(t('This gap has changed. Select it again on the timeline.', '空档已变更，请在时间线上重新选择。'))
    if (end > gap.end) {
      const current = options.currentState()
      const clock = (at: number) => wallClock(at, settings) + ':' + String(new Date(at).getUTCSeconds()).padStart(2, '0')
      const next = current.records.find(row => row.start === gap.end && isTimelineRecord(row))
      if (next) {
        const range = clock(next.start) + '–' + clock(next.end)
        const kind = CATEGORIES[next.kind].name
        throw new Error(t('This entry would overlap the next record', '补录会与下一条记录重叠') + ' · ' + kind + ' ' + range)
      }
      if (current.timer?.startedAt === gap.end) {
        const kind = CATEGORIES[current.timer.kind].name
        throw new Error(t('The gap ends when the running timer starts: ', '空档截止于当前计时的开始时间：') + clock(gap.end) + ' (' + kind + ')')
      }
    }
    if (start < gap.start || end > gap.end) throw new Error(t('Keep the entry within the selected gap', '请将起止时间设在所选空档内') + ' (' + wallClock(gap.start, settings) + '–' + wallClock(gap.end, settings) + ')')
  }
  const feedback = {} as Record<TimeField, HTMLElement>
  const showError = (field: TimeField, message: string) => {
    const input = fields[field]
    feedback[field].setText(errorText(message))
    input.setAttribute('aria-invalid', String(!!message))
  }
  const ranges = new Map<string, { start: number; end: number }>()
  const rememberRange = () => ranges.set(focusRecordDay(options.currentState(), start, record), { start, end })
  rememberRange()
  const setTime = (field: TimeField, value: string) => {
    times[field] = value
    edited = field
    for (const name of ['length', 'start', 'end'] as const) showError(name, '')
    try {
      resolveTimes()
    } catch (error) {
      if (field !== 'length') fields.length.value = times.length = ''
      showError(field, error instanceof Error ? error.message : String(error))
      return
    }
    if (field === 'length') {
      fields.end.value = times.end = localDateTime(end, settings)
    } else {
      fields.length.value = times.length = intervalText(start, end, true)
    }
    try {
      validateGap()
      subject.dateChanged()
      rememberRange()
    } catch (error) {
      showError(field, error instanceof Error ? error.message : String(error))
    }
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
  time.controlEl.createSpan({ text: 'm', cls: 'op-form-unit' })
  for (const field of ['start', 'end'] as const) {
    const label = field === 'start' ? t('Start time', '开始时间') : t('End time', '结束时间')
    const withNow = field === 'end' && !isGap
    const group = withNow ? timeGrid.createDiv({ cls: 'op-record-end' }) : timeGrid
    if (field === 'end') group.createSpan({ cls: 'op-time-arrow', text: '→', attr: { 'aria-hidden': 'true' } })
    const setting = new Setting(group).setName(label).addText(text => {
      fields[field] = text.inputEl
      text.inputEl.type = 'datetime-local'
      text.inputEl.title = t('Time zone · ', '时区 · ') + (settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone)
      text.inputEl.setAttribute('aria-label', label)
      text.setValue(times[field]).onChange(value => setTime(field, value))
    })
    if (withNow) {
      timeGrid.addClass('op-times-with-now')
      setting.controlEl.addClass('op-end-with-now')
      const now = textButton(setting.controlEl, 'NOW', () => {
        end = Date.now()
        fields.end.value = localDateTime(end, settings)
        setTime('end', fields.end.value)
      })
      now.title = t('Set end time to now', '将结束时间设为现在')
      now.setAttribute('aria-label', now.title)
    }
  }
  for (const key of ['start', 'end', 'length'] as const) {
    const container = fields[key].closest('.setting-item')!
    feedback[key] = container.createDiv({ cls: 'op-field-message', attr: { role: 'alert', id: crypto.randomUUID() } })
  }
  const subjectParent = contentEl.createDiv({ cls: 'op-record-details' })
  const subject = recordFields(app, subjectParent, record?.kind ?? options.draft.kind, record, options.openModuleMenu,
    () => focusRecordDay(options.currentState(), start, record), options.currentState, isGap, options.openNote)

  describeSettings(contentEl)
  for (const key of ['length', 'start', 'end'] as const) {
    const input = fields[key]
    input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), feedback[key].id].filter(Boolean).join(' '))
  }
  if (tooShort()) showError('end', shortMessage)
  const opened = JSON.stringify([fields.start.value, fields.end.value, fields.length.value]) + subject.snapshot()
  const dirty = () => JSON.stringify([fields.start.value, fields.end.value, fields.length.value]) + subject.snapshot() !== opened
  const saveRecord = async () => {
    try {
      resolveTimes()
      validateGap()
      subject.dateChanged()
      rememberRange()
    } catch (error) {
      showError(edited, error instanceof Error ? error.message : String(error))
      fields[edited].focus()
      return
    }
    const value = subject.value()
    if (!value) return
    try {
      await options.save({ ...value, start, end })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/overlap|future|end time|24 hours|at least one minute/i.test(message)) throw error
      showError(edited, message)
      fields[edited].focus()
      return
    }
    return true
  }
  footer({ contentEl, close: options.close }, t('Save', '保存'), async () => {
    if (subject.draftReview().pending.length ? await leave(true) : await saveRecord()) options.close()
  }, options.remove && { label: t('Delete', '删除'), run: async () => {
    if (!record || !await confirm(app, {
      title: t('Delete this entire record?', '删除整条记录？'),
      message: recordRange(record.start, record.end, settings) + ' · ' + t('Plan day ', '所属计划日 ') + recordDay(options.state, record),
      action: t('Delete record', '删除记录'), keep: t('Keep record', '保留记录'),
    })) return
    await options.remove?.()
    options.close()
  } })
  // Delete sits apart from Save and Cancel: an outlined trash square beside the form title.
  const remove = contentEl.querySelector<HTMLButtonElement>('.op-form-remove')
  if (remove) {
    header.appendChild(remove)
    remove.empty()
    remove.addClass('clickable-icon')
    drawIcon(remove, UI_ICONS.remove)
    remove.setAttribute('aria-label', t('Delete record', '删除记录'))
    setTooltip(remove, t('Delete record', '删除记录'))
  }
  const leave = async (direct = false) => {
    const { active, pending } = subject.draftReview()
    let restore: typeof pending[number] | undefined
    const answer = await new Promise<'stay' | 'discard' | 'save'>(resolve => {
      const modal = new Modal(app)
      modal.setTitle(t('Save changes to this record?', '保存这条记录的修改？'))
      modal.contentEl.addClass('op-leave-record')
      modal.contentEl.createEl('p', { text: recordRange(initial.start, initial.end, settings) })
      modal.contentEl.createEl('strong', { text: active })
      if (pending.length) {
        modal.contentEl.createEl('p', { text: t(
          'Saving keeps only the current selection. The following drafts and their task notes will be discarded.',
          '保存只保留当前选择，以下草稿中的任务关联和备注将被放弃。') })
        for (const item of pending) textButton(modal.contentEl, t('Return to ', '返回 ') + item.name, () => {
          restore = item
          modal.close()
        }, 'op-return-draft')
      }
      const row = modal.contentEl.createDiv({ cls: 'modal-button-container' })
      let choice: 'stay' | 'discard' | 'save' = 'stay'
      const stay = textButton(row, t('Keep editing', '继续编辑'), () => modal.close(), 'op-keep-editing')
      if (!direct) textButton(row, pending.length ? t('Discard all', '放弃全部修改') : t('Discard', '放弃修改'), () => { choice = 'discard'; modal.close() }, 'mod-warning')
      textButton(row, pending.length ? t('Save current and discard others', '保存当前并放弃其他草稿') : t('Save', '保存'), () => { choice = 'save'; modal.close() }, 'mod-cta')
      modal.onClose = () => resolve(choice)
      modal.open()
      stay.focus()
    })
    if (!contentEl.isConnected || contentEl.inert) return false
    if (restore) {
      const saved = ranges.get(restore.day)
      if (saved && restore.day !== focusRecordDay(options.currentState(), start, record)) {
        start = saved.start
        end = saved.end
        edited = 'end'
        fields.start.value = times.start = localDateTime(start, settings)
        fields.end.value = times.end = localDateTime(end, settings)
        fields.length.value = times.length = intervalText(start, end, true)
        for (const field of ['start', 'end', 'length'] as const) showError(field, '')
      }
      restore.restore()
      return false
    }
    if (answer === 'stay') return false
    if (answer === 'discard') return true
    try {
      return !!await saveRecord()
    } catch (error) {
      const feedback = contentEl.querySelector<HTMLElement>('.op-form-error')!
      feedback.setText(error instanceof Error ? errorText(error.message) : String(error))
      feedback.hidden = false
      feedback.scrollIntoView({ block: 'nearest' })
      return false
    }
  }
  return { first: fields.length, dirty, leave, refreshLabels: subject.refreshLabels }
}
