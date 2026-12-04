import { type App, Setting } from 'obsidian'
import { isGapLabel } from './activity-types.ts'
import { TaskPathPicker } from './task-path-picker.ts'
import { t } from './locale.ts'
import { NOTES_LIMIT, webAddress, specificTask, dailyPlan, planModuleForFocus, recordDay, recordLinkedItems, recordLinkValue, type Plan, type RecordInput, type RecordLink, type RecordKind, type RecordTask, type Task, type TimeRecord } from './model.ts'
import { CATEGORIES, RECORD_TYPES, UI_ICONS, recordIcons, typeName } from './catalog.ts'
import { displayCategory, planTaskLabel, drawIcon, textButton } from './ui.ts'
import type { PlanTask, TaskAssignment } from './plan-list.ts'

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
    task: { id: task.id, title: task.title },
    name: task.path && duplicateTitles.has(task.title) ? task.title + ' · ' + task.path : task.title,
    status: task.done ? t(' (done)', '（已完成）') : '',
  }))
  const present = new Set(tasks.map(task => task.id))
  for (const task of selected.values()) {
    if (!present.has(task.id)) choices.push({ task, name: task.title, status: t(' (removed)', '（已移除）') })
  }
  const duplicateNames = repeatedLabels(choices.map(choice => choice.name))
  choices.forEach(({ task, name, status }, i) => {
    const label = name + (duplicateNames.has(name) ? ' · #' + (i + 1) : '') + status
    const row = parent.createEl('label')
    const input = row.createEl('input', { type: 'checkbox', value: task.id, attr: { 'aria-label': label } })
    input.checked = selected.has(task.id)
    row.createSpan({ text: label })
    input.onchange = () => {
      if (input.checked) selected.set(task.id, task)
      else selected.delete(task.id)
    }
  })
}

export function recordFields(app: App, parent: HTMLElement, initialKind: RecordKind, record: TimeRecord | undefined,
  openModuleMenu: OpenModuleMenu, planDay: () => string, currentState: () => Plan) {
  let kind = initialKind
  const previous = record?.kind === 'focus' ? record : undefined
  let selectionDay = planDay()
  const recordedDayChoice = previous && {
    id: previous.taskId, folder: previous.folder ?? null, note: previous.note ?? null, title: previous.title,
    label: previous.folder ? displayCategory({ folder: previous.folder }) : previous.activityName ||
      (previous.type && previous.type !== 'pomodoro' ? typeName(previous.type) : displayCategory({ folder: null })),
  }
  const moduleChoice = (row: Task) => ({
    id: row.id, folder: row.folder, label: planTaskLabel(row), note: row.note,
    title: specificTask(previous && row.folder ? { title: '', note: row.note } : row),
  })
  let selected = recordedDayChoice
  let assignments = new Map(previous?.planTasks?.map(task => [task.id, task]))
  const primary: RecordTask = { title: previous?.title ?? '', note: previous?.note ?? null, comment: previous?.comment }
  const additionalTasks = (previous?.additionalTasks ?? []).map(item => ({ ...item }))
  let links = [...(record?.links ?? [])]
  // A date or module change must not automatically bind a path the user removed or linked separately.
  const excludedDefaults = new Set<string>()
  function selectTask(day: string, choice: typeof recordedDayChoice) {
    if (selected && selected === recordedDayChoice) {
      selected.note = primary.note
      selected.title = primary.title
    }
    const note = choice?.note
    const omitFile = previous && note && (excludedDefaults.has(note) ||
      (choice !== recordedDayChoice && note !== primary.note && linkedItems().has(note)))
    selectionDay = day
    assignments = new Map(choice && choice === recordedDayChoice ? previous?.planTasks?.map(task => [task.id, task]) : [])
    // Task files belong to a module's folder: switching module drops those outside the new one (and the old one's).
    const before = selected?.folder ?? null, after = choice?.folder ?? null
    if (before !== after) {
      const inside = (path: string, folder: string | null) => folder !== null && (path === folder || path.startsWith(folder.replace(/\/$/, '') + '/'))
      const keep = (path: string) => after !== null ? inside(path, after) : !inside(path, before)
      // Web addresses belong to no folder, so they stay with the record.
      links = links.filter(link => 'path' in link ? keep(link.path) : true)
      for (const task of additionalTasks) if (task.note && !keep(task.note)) task.note = null
    }
    selected = choice
    primary.title = omitFile ? '' : choice?.title ?? ''
    primary.note = omitFile ? null : note ?? null
    if (!previous) primary.comment = undefined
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
  for (const entry of RECORD_TYPES) if (entry.offered !== false || entry.id === otherType) types.createEl('option', { value: entry.id, text: entry.name })
  if (otherType && !Array.from(types.options).some(option => option.value === otherType)) types.createEl('option', { value: otherType, text: typeName(otherType) })
  types.value = otherType ?? 'other'
  types.onchange = () => { otherType = types.value; refresh() }
  const taskChoice = new Setting(parent).setName(t('Plan tasks', '计划任务'))
  const childSelect = taskChoice.controlEl.createDiv({ cls: 'op-record-plan-choice', attr: { role: 'group', 'aria-label': t('Plan tasks', '计划任务') } })
  const children = () => {
    const rows = dailyPlan(currentState(), selectionDay)
    const row = previous && selected === recordedDayChoice ? planModuleForFocus(rows, previous) : rows.find(row => row.id === selected?.id)
    return row?.children?.filter(task => !task.done || assignments.has(task.id)) ?? []
  }
  const task = new Setting(parent).setName(t('Task', '任务'))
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
    for (const entry of RECORD_TYPES) {
      if (isGapLabel(entry.id) && !activities.includes(entry.id)) add.createEl('option', { value: entry.id, text: entry.name })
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
  // The first task file of a focus record becomes its task; any further ones are extra links.
  const setFile = (path: string) => {
    excludedDefaults.delete(path)
    primary.note = path
    primary.title = label(path)
    refresh()
    announce()
    addLink.focus({ preventScroll: true })
  }
  task.controlEl.addClass('op-record-task-list')
  const renderTasks = () => {
    task.controlEl.empty()
    if (kind !== 'focus' || !selected) return
    for (const item of [primary, ...additionalTasks]) {
      const entry = task.controlEl.createDiv({ cls: 'op-task-entry' })
      if (additionalTasks.length) entry.createSpan({ text: item.title || (item.note && label(item.note)) || selected.label })
      const comment = entry.createEl('input', { cls: 'op-task-comment-input', type: 'text',
        placeholder: t('Task note', '任务备注'), attr: { maxlength: NOTES_LIMIT, 'aria-label': t('Task note', '任务备注') + ' · ' + (item.title || selected.label) } })
      comment.value = item.comment ?? ''
      comment.oninput = () => { item.comment = comment.value }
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
    return previous && kind === 'focus'
      ? recordLinkedItems({ note: selected && primary.note, additionalTasks, links })
      : recordLinkedItems({ links })
  }
  function removeItem(value: string) {
    excludedDefaults.add(value)
    if (previous && kind === 'focus') {
      if (selected && primary.note === value) {
        primary.note = null
        primary.title = ''
      }
      for (const task of additionalTasks) if (task.note === value) task.note = null
    }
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
      if ('path' in link) excludedDefaults.add(link.path)
    }
    renderLinks(); announce(); addLink.focus({ preventScroll: true })
    revealGrowth(height, linked.settingEl)
  }
  const addLink = textButton(linked.controlEl, '', () => {
    if (kind === 'focus' && selected?.folder) {
      // A focus record in a module with a folder links only to items inside that folder: files or subfolders, several allowed.
      const height = parent.offsetHeight
      new TaskPathPicker(app, selected.folder, path => {
        if (previous && !primary.note) setFile(path)
        else add({ path })
        revealGrowth(height, linked.settingEl)
      }, { excluded: [...linkedItems().keys()] }).open()
      return
    }
    const picker = new TaskPathPicker(app, '/', path => add({ path }), {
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

  function refresh() {
    const candidates = children()
    taskChoice.settingEl.hidden = kind !== 'focus' || !(candidates.length || assignments.size)
    renderRecordTasks(childSelect, candidates, assignments)
    moduleError.empty()
    pickFolder.removeAttribute('aria-invalid')
    moduleError.hidden = kind !== 'focus'
    task.setName(additionalTasks.length ? t('Tasks', '任务') : t('Task note', '任务备注'))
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
    const selectedLabel = previous && selected && !selected.folder
      ? [...new Set([selected.label, primary.title].filter(Boolean))].join(' · ') : selected?.label ?? ''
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
    /** Everything the form would save, read without validating, so a caller can tell whether anything changed. */
    snapshot() {
      return JSON.stringify([kind, links, activities, otherType, memo.value, selected?.id, primary.note, primary.title,
        primary.comment, [...assignments.entries()], additionalTasks])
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
      const taskFile = previous && selected && (selected !== recordedDayChoice || primary.note !== (previous.note ?? null)) ? primary.note : undefined
      return { kind, links, type: keepOriginal ? previous.type : null, title: primary.title, taskId: taskId ?? null,
        planTasks: [...assignments.values()], taskFile, additionalTasks, comment: primary.comment }
    },
  }
}
