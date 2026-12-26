import { type App, Setting } from 'obsidian'
import { TaskPathPicker } from './task-path-picker.ts'
import { t } from './locale.ts'
import { NOTES_LIMIT, webAddress, dailyPlan, gapLabelDefaults, planModuleForFocus, recordDay, recordLinkValue, type Plan, type RecordInput, type RecordLink, type RecordKind, type Task, type TimeRecord } from './model.ts'
import { CATEGORIES, UI_ICONS, recordIcons, typeName } from './catalog.ts'
import { displayCategory, planTaskLabel, drawIcon, textButton } from './ui.ts'
import { bindSessionTask, taskForPath, taskSnapshot, type PlanTask, type TaskAssignment } from './plan-list.ts'

type Subject = Omit<RecordInput, 'start' | 'end'>

export type OpenModuleMenu = (anchor: HTMLElement, day: string, selected: string | null | undefined, choose: (task: Task) => void) => void

function repeatedLabels(labels: string[]) {
  const seen = new Set<string>(), repeated = new Set<string>()
  for (const label of labels) {
    if (seen.has(label)) repeated.add(label)
    seen.add(label)
  }
  return repeated
}

/** The checkboxes only edit record attribution. Completion belongs to the plan. */
export function renderRecordTasks(parent: HTMLElement, tasks: PlanTask[], selected: Map<string, TaskAssignment>) {
  parent.empty()
  const duplicateTitles = repeatedLabels(tasks.map(task => task.title))
  const choices = tasks.map(task => ({
    task: selected.get(task.id) ?? taskSnapshot(task),
    name: task.path && duplicateTitles.has(task.title) ? task.title + ' · ' + task.path : task.title,
    status: task.done ? t(' (done)', '（已完成）') : '',
  }))
  const present = new Set(tasks.map(task => task.id))
  for (const task of selected.values()) {
    if (!present.has(task.id)) choices.push({ task, name: task.title, status: task.standalone ? '' : t(' (removed)', '（已移除）') })
  }
  const duplicateNames = repeatedLabels(choices.map(choice => choice.name))
  choices.forEach(({ task, name, status }, i) => {
    const label = name + (duplicateNames.has(name) ? ' · #' + (i + 1) : '') + status
    const row = parent.createEl('label')
    const input = row.createEl('input', { type: 'checkbox', value: task.id, attr: { 'aria-label': label } })
    input.checked = selected.has(task.id)
    row.createSpan({ text: label })
    input.onchange = () => {
      if (input.checked) bindSessionTask(selected, task)
      else selected.delete(task.id)
    }
  })
}

export function recordFields(app: App, parent: HTMLElement, initialKind: RecordKind, record: TimeRecord | undefined,
  openModuleMenu: OpenModuleMenu, planDay: () => string, currentState: () => Plan, isGap: boolean) {
  let kind = initialKind
  const previous = record?.kind === 'focus' ? record : undefined
  let selectionDay = planDay()
  const recordedDayChoice = previous && {
    id: previous.taskId, folder: previous.folder ?? null, note: null as string | null,
    label: previous.folder ? displayCategory(app, { folder: previous.folder }) : previous.activityName || previous.title || displayCategory(app, { folder: null }),
  }
  const moduleChoice = (row: Task) => ({ id: row.id, folder: row.folder, label: planTaskLabel(app, row), note: row.note })
  let selected = recordedDayChoice
  let assignments = new Map(previous?.tasks?.map(task => [task.id, task]))
  let recordedAssignments = new Map(assignments)
  let sessionComment = previous?.comment
  let links = [...(record?.links ?? [])]
  function selectTask(day: string, choice: typeof recordedDayChoice) {
    if (selected && selected === recordedDayChoice) recordedAssignments = new Map(assignments)
    selectionDay = day
    selected = choice
    assignments = new Map(choice && choice === recordedDayChoice ? recordedAssignments : [])
    if (choice?.note) {
      const task = taskForPath(choice.note, moduleChildren(), assignments.values())
      assignments.set(task.id, task)
    }
  }
  let otherType = record?.kind === 'other' && !record.additionalTypes ? record.type : 'other'
  const activities = record?.kind === 'other' && record.type && record.additionalTypes
    ? [record.type, ...record.additionalTypes] : []
  const label = (path: string) => path.split('/').at(-1)?.replace(/\.md$/i, '') || path
  const typeRow = new Setting(parent).setName(t('Type', '类型'))
  const header = typeRow.controlEl
  function revealGrowth(previousHeight: number, field: HTMLElement) {
    if (parent.offsetHeight <= previousHeight) return
    const form = parent.closest<HTMLElement>('.op-record-form')
    const pane = form?.closest<HTMLElement>('.op-view')
    if (!form || !pane) return
    const target = form.scrollHeight + 24 <= pane.clientHeight ? form : field
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  if (record && record.planned !== null) {
    const fixed = header.createSpan({ cls: 'op-fixed-kind' })
    drawIcon(fixed.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } }), ...CATEGORIES[kind].icons)
    fixed.createSpan({ text: CATEGORIES[kind].name })
  } else {
    const choices = header.createDiv({ cls: 'op-record-kinds', attr: { role: 'radiogroup', 'aria-label': t('Time category', '时间类别') } })
    const group = crypto.randomUUID()
    for (const key of Object.keys(CATEGORIES) as RecordKind[]) {
      const label = choices.createEl('label')
      const radio = label.createEl('input', { type: 'radio', attr: { name: group, value: key } })
      radio.checked = key === kind
      radio.onchange = () => {
        const height = parent.offsetHeight
        kind = key
        refresh()
        const field = kind === 'focus' ? task : notes
        revealGrowth(height, field.settingEl.hidden ? typeRow.settingEl : field.settingEl)
      }
      const caption = label.createSpan({ cls: 'op-kind-label' })
      drawIcon(caption.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } }), ...CATEGORIES[key].icons)
      caption.createSpan({ text: CATEGORIES[key].name })
    }
  }
  const activity = header.createDiv({ cls: 'op-activity-picker' })
  const activityIcon = activity.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } })
  const types = activity.createEl('select')
  types.setAttribute('aria-label', t('Activity type', '活动类型'))
  let labels = gapLabelDefaults(currentState().settings)
  function renderTypes() {
    types.empty()
    const choices = new Set(labels)
    if (!isGap) choices.add('sleep')
    if (otherType) choices.add(otherType)
    choices.add('other')
    for (const id of choices) types.createEl('option', { value: id, text: typeName(id) })
    types.value = otherType ?? 'other'
  }
  renderTypes()
  types.onchange = () => { otherType = types.value; refresh() }
  const taskChoice = new Setting(parent).setName(t('Tasks', '任务'))
  const childSelect = taskChoice.controlEl.createDiv({ cls: 'op-record-plan-choice', attr: { role: 'group', 'aria-label': t('Tasks', '任务') } })
  const moduleChildren = () => {
    const rows = dailyPlan(currentState(), selectionDay)
    const row = previous && selected === recordedDayChoice ? planModuleForFocus(rows, previous) : rows.find(row => row.id === selected?.id)
    return row?.children ?? []
  }
  const task = new Setting(parent).setName(t('Session note', '本轮备注'))
  task.settingEl.addClass('op-record-task-field')
  const announce = () => parent.dispatchEvent(new Event('change', { bubbles: true }))
  const multiple = activities.length ? header.createDiv({ cls: 'op-record-activities' }) : undefined
  function renderActivities() {
    if (!multiple) return
    multiple.empty()
    multiple.hidden = kind !== 'other' || !activities.length
    if (multiple.hidden) return
    for (const [index, id] of activities.entries()) {
      const chip = multiple.createSpan({ cls: 'op-record-link-chip' })
      chip.createSpan({ text: typeName(id) })
      const remove = textButton(chip, '', () => {
        activities.splice(index, 1)
        if (!activities.length) otherType = types.value = 'other'
        refresh()
        announce()
        const next = multiple.querySelectorAll('button')[index] ?? multiple.querySelector('select') ?? types
        next.focus()
      }, 'clickable-icon')
      remove.setAttribute('aria-label', t('Remove ', '移除') + typeName(id))
      drawIcon(remove, UI_ICONS.close)
    }
    const add = multiple.createEl('select', { attr: { 'aria-label': t('Add activity', '添加活动') } })
    add.createEl('option', { value: '', text: t('Add activity', '添加活动') })
    for (const id of labels) {
      if (!activities.includes(id)) add.createEl('option', { value: id, text: typeName(id) })
    }
    add.disabled = add.options.length < 2
    add.onchange = () => {
      if (!add.value) return
      activities.push(add.value)
      refresh()
      announce()
      multiple.querySelector('select')?.focus()
    }
  }
  const moduleError = header.createDiv({ cls: 'op-field-message', attr: { role: 'alert', id: crypto.randomUUID() } })
  const pickFolder = textButton(activity, '', () => {
    openModuleMenu(pickFolder, planDay(), selected?.id, planned => {
      const current = dailyPlan(currentState(), planDay()).find(row => row.id === planned.id)
      if (!current) return
      const height = parent.offsetHeight
      if (selected?.id !== current.id || selectionDay !== planDay()) selectTask(planDay(), moduleChoice(current))
      refresh(); announce()
      revealGrowth(height, task.settingEl)
    })
  })
  pickFolder.setAttribute('aria-describedby', moduleError.id)
  task.controlEl.addClass('op-record-task-list')
  const renderTasks = () => {
    task.controlEl.empty()
    if (kind !== 'focus' || !selected) return
    const comment = task.controlEl.createEl('input', { cls: 'op-task-comment-input', type: 'text',
      value: sessionComment ?? '', attr: { maxlength: NOTES_LIMIT, 'aria-label': t('Session note', '本轮备注') } })
    comment.oninput = () => { sessionComment = comment.value }
    if (!assignments.size) return
    const entries = [...assignments.values()].map(item => ({ item, file: item.path && app.vault.getFileByPath(item.path) }))
    const onlyFiles = entries.every(entry => entry.file)
    task.controlEl.createDiv({ cls: 'op-line-label', text: onlyFiles ? t('File notes', '文件备注') : t('Task notes', '任务备注') })
    for (const { item, file } of entries) {
      const label = task.controlEl.createEl('label', { cls: 'op-task-entry' })
      if (file) label.addClass('op-file-entry')
      label.createSpan({ text: item.title })
      const input = label.createEl('input', { cls: 'op-assignment-comment', type: 'text', value: item.comment ?? '',
        attr: { maxlength: NOTES_LIMIT, 'aria-label': t('Task note', '任务备注') + ' · ' + item.title } })
      input.oninput = () => assignments.set(item.id, { ...item, comment: input.value })
    }
  }
  const notes = new Setting(parent).setClass('op-record-notes').setName(t('Notes', '备注'))
  const memo = notes.controlEl.createEl('textarea', { cls: 'op-form-wide', attr: { rows: 2, placeholder: t('What did you do?', '这段时间做了什么？') } })
  memo.maxLength = NOTES_LIMIT
  memo.value = record && record.kind !== 'focus' ? record.title : ''

  const linked = new Setting(parent).setName(t('Linked items', '关联项目'))
  // Linked files sit right under the type and module they belong to, above the notes.
  taskChoice.settingEl.after(linked.settingEl)
  const chips = linked.controlEl.createDiv({ cls: 'op-record-links' })
  function linkedItems() {
    const items = new Map(links.map(link => [recordLinkValue(link), link]))
    if (kind === 'focus') {
      for (const task of assignments.values()) if (task.path) items.set(task.path, { path: task.path })
    }
    return items
  }
  function removeItem(value: string) {
    if (kind === 'focus') for (const [id, task] of assignments) if (task.path === value) assignments.delete(id)
    links = links.filter(link => recordLinkValue(link) !== value)
    refresh()
    announce()
    addLink.focus({ preventScroll: true })
  }
  const renderLinks = () => {
    chips.empty()
    for (const [value, link] of linkedItems()) {
      const chip = chips.createDiv({ cls: 'op-record-link-chip' })
      chip.createSpan({ text: 'path' in link ? label(link.path) : link.url, attr: { title: value } })
      const remove = textButton(chip, '', () => removeItem(value), 'clickable-icon')
      remove.setAttribute('aria-label', t('Remove ', '移除') + value)
      drawIcon(remove, UI_ICONS.close)
    }
    chips.hidden = !chips.childElementCount
  }
  const add = (link: RecordLink) => {
    const height = parent.offsetHeight
    if (!linkedItems().has(recordLinkValue(link))) {
      links.push(link)
    }
    renderLinks(); announce(); addLink.focus({ preventScroll: true })
    revealGrowth(height, linked.settingEl)
  }
  function bindFile(path: string) {
    const height = parent.offsetHeight
    const task = taskForPath(path, moduleChildren(), assignments.values())
    bindSessionTask(assignments, task)
    links = links.filter(link => !('path' in link) || link.path !== path)
    refresh()
    announce()
    addLink.focus({ preventScroll: true })
    revealGrowth(height, linked.settingEl)
  }
  const addLink = textButton(linked.controlEl, '', () => {
    if (kind === 'focus' && selected?.folder) {
      // A focus record in a module with a folder links only to items inside that folder: files or subfolders, several allowed.
      new TaskPathPicker(app, selected.folder, bindFile, { excluded: [...assignments.values()].flatMap(task => task.path ? [task.path] : []) }).open()
      return
    }
    const picker = new TaskPathPicker(app, '/', path => {
      if (kind === 'focus' && selected) bindFile(path)
      else add({ path })
    }, {
      excluded: [...linkedItems().keys()],
      folderAction: t('Link this folder', '关联此目录'),
      actions: query => {
        const url = webAddress(query)
        return url ? [{ label: t('Link this address', '关联此网址'), run: () => add({ url: url.href }) }] : []
      },
    })
    picker.setPlaceholder(t('Find a vault item or paste a web address', '搜索库内文件或粘贴网址'))
    picker.scope.register([], 'Enter', event => {
      const url = webAddress(picker.inputEl.value.trim())
      if (!url || event.isComposing) return
      picker.close(); add({ url: url.href })
      return false
    })
    picker.open()
  }, 'op-add-record-link')

  childSelect.addEventListener('change', () => { renderLinks(); renderTasks() })

  function refresh() {
    const candidates = moduleChildren().filter(task => !task.done || assignments.has(task.id))
    taskChoice.settingEl.hidden = kind !== 'focus' || !(candidates.length || assignments.size)
    renderRecordTasks(childSelect, candidates, assignments)
    moduleError.empty()
    pickFolder.removeAttribute('aria-invalid')
    moduleError.hidden = kind !== 'focus'
    notes.settingEl.hidden = kind === 'focus'
    activity.dataset.kind = kind
    activity.hidden = kind === 'break' || (kind === 'other' && activities.length > 0)
    renderActivities()
    task.settingEl.hidden = kind !== 'focus' || !selected
    types.hidden = kind !== 'other'
    pickFolder.hidden = kind !== 'focus'
    renderTasks()
    renderLinks()
    const inFolder = kind === 'focus' && !!selected?.folder
    linked.setName(inFolder ? t('Task files', '任务文件') : t('Linked items', '关联项目'))
    addLink.setText(inFolder ? t('＋ Add task file', '＋ 添加任务文件') : t('＋ Link an item or web address', '＋ 关联文件或网址'))
    addLink.setAttribute('aria-haspopup', 'dialog')
    const selectedLabel = selected?.label ?? ''
    pickFolder.setText(selectedLabel || t('Choose planned task', '选择计划任务'))
    pickFolder.title = selectedLabel
    pickFolder.setAttribute('aria-label', t('Activity type', '活动类型') + ' · ' + pickFolder.textContent)
    pickFolder.setAttribute('aria-haspopup', 'menu')
    drawIcon(pickFolder.createSpan({ cls: 'op-picker-chevron' }), UI_ICONS.expand)
    drawIcon(activityIcon, ...recordIcons({ kind, type: kind === 'other' ? otherType : null }))
    activityIcon.hidden = kind !== 'other'
  }
  refresh()
  return {
    refreshLabels() {
      const next = gapLabelDefaults(currentState().settings)
      if (labels.length === next.length && labels.every((id, i) => id === next[i])) return
      labels = next
      renderTypes()
      renderActivities()
    },
    /** Everything the form would save, read without validating, so a caller can tell whether anything changed. */
    snapshot() {
      return JSON.stringify([kind, links, activities, otherType, memo.value, selected?.id, sessionComment, [...assignments.values()]])
    },
    dateChanged() {
      const day = planDay()
      if (selectionDay === day) return
      const planned = dailyPlan(currentState(), day).find(row => row.id === selected?.id)
      const restore = previous && day === recordDay(currentState(), previous)
        && (planned ? planned.id === previous.taskId : !selected || selected.id === previous.taskId)
      selectTask(day, restore ? recordedDayChoice : planned && moduleChoice(planned))
      refresh()
    },
    value(): Subject | undefined {
      const comment = memo.value.trim()
      if (kind !== 'focus') {
        const type = activities[0] ?? otherType ?? (comment ? null : 'other')
        return { kind, links, type: kind === 'break' ? null : type, title: comment, taskId: null,
          ...(kind === 'other' && activities.length > 1 ? { additionalTypes: activities.slice(1) } : {}) }
      }
      const taskId = selected?.id
      const keepOriginal = previous && previous.taskId === taskId && recordDay(currentState(), previous) === planDay()
      if (!keepOriginal && !dailyPlan(currentState(), planDay()).some(row => row.id === taskId)) {
        pickFolder.setAttribute('aria-invalid', 'true')
        pickFolder.focus()
        moduleError.setText(t('Choose a task from the plan for this date.', '请选择当天计划中的任务。'))
        return
      }
      return { kind, links, type: keepOriginal ? previous.type : null, title: selected?.label ?? '', taskId: taskId ?? null,
        tasks: [...assignments.values()], comment: sessionComment }
    },
  }
}
