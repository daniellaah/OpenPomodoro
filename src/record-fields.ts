import { type App, Modal, Setting } from 'obsidian'
import { TaskPathPicker } from './task-path-picker.ts'
import { t } from './locale.ts'
import { NOTES_LIMIT, webAddress, dailyPlan, gapLabelDefaults, planModuleForFocus, recordDay, recordLinkValue, type Plan, type RecordInput, type RecordLink, type RecordKind, type Task, type TimeRecord } from './model.ts'
import { CATEGORIES, UI_ICONS, recordIcons, typeName } from './catalog.ts'
import { displayCategory, planTaskLabel, drawIcon, textButton } from './ui.ts'
import { assignmentKey, assignmentsForPath, sessionFile, taskForPath, type TaskAssignment } from './plan-list.ts'
import { SessionTaskDraft, renderSessionPicker } from './session-task-picker.ts'

type Subject = Omit<RecordInput, 'start' | 'end'>

export type OpenModuleMenu = (anchor: HTMLElement, day: string, selected: string | null | undefined, choose: (task: Task) => void) => void

export function recordFields(app: App, parent: HTMLElement, initialKind: RecordKind, record: TimeRecord | undefined,
  openModuleMenu: OpenModuleMenu, planDay: () => string, currentState: () => Plan, isGap: boolean,
  openNote: (path: string, event: MouseEvent) => void) {
  let kind = initialKind
  const previous = record?.kind === 'focus' ? record : undefined
  let selectionDay = planDay()
  const recordedDayChoice = previous && {
    id: previous.taskId, folder: previous.folder ?? null, note: null as string | null,
    label: previous.folder ? displayCategory(app, { folder: previous.folder }) : previous.activityName || previous.title || displayCategory(app, { folder: null }),
  }
  const moduleChoice = (row: Task) => ({ id: row.id, folder: row.folder, label: planTaskLabel(app, row), note: row.note })
  let selected = recordedDayChoice
  const original = new SessionTaskDraft(previous?.tasks, previous && selectedModule()?.children)
  const scope = () => JSON.stringify([selectionDay, selected?.id])
  const snapshot = (item: SessionTaskDraft) => JSON.stringify([[...item.selected.values()], [...item.addToPlan]])
  const entry = (draft: SessionTaskDraft) => ({ draft, initial: snapshot(draft), day: selectionDay, choice: selected })
  const drafts = new Map([[scope(), entry(original)]])
  let draft = original
  let sessionComment = previous?.comment
  let links = [...(record?.links ?? [])]
  function selectTask(day: string, choice: typeof recordedDayChoice) {
    selectionDay = day
    selected = choice
    const cached = drafts.get(scope())
    if (cached) {
      draft = cached.draft
      return
    }
    draft = new SessionTaskDraft()
    if (choice?.note) {
      const task = taskForPath(choice.note, selectedModule()?.children ?? [], draft.selected.values())
      draft.link(task)
    }
    drafts.set(scope(), entry(draft))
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
        const field = kind === 'focus' ? sessionNote : notes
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
  const taskChoice = new Setting(parent).setClass('op-record-task-field')
  const warning = taskChoice.controlEl.createDiv({ cls: 'op-module-change', attr: { role: 'status' } })
  const childSelect = taskChoice.controlEl.createDiv({ cls: 'op-record-plan-choice', attr: { role: 'group', 'aria-label': t('Session tasks', '本轮任务') } })
  function selectedModule() {
    const rows = dailyPlan(currentState(), selectionDay)
    return previous && selected === recordedDayChoice ? planModuleForFocus(rows, previous) : rows.find(row => row.id === selected?.id)
  }
  const sessionNote = new Setting(parent).setName(t('Session note', '本轮备注'))
  const comment = sessionNote.controlEl.createEl('input', { cls: 'op-task-comment-input op-form-wide', type: 'text',
    value: sessionComment ?? '', attr: { maxlength: NOTES_LIMIT, 'aria-label': t('Session note', '本轮备注') } })
  comment.oninput = () => { sessionComment = comment.value }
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
      revealGrowth(height, sessionNote.settingEl)
    })
  })
  pickFolder.setAttribute('aria-describedby', moduleError.id)
  let renderedModule: Task | undefined
  function renderTasks() {
    taskChoice.settingEl.hidden = kind !== 'focus' || !selected
    if (taskChoice.settingEl.hidden) return
    warning.hidden = draft === original || !previous?.tasks?.length
    warning.setText(warning.hidden ? '' : t(
      'Saving will replace the original task links and their notes. Return to the original date and module to restore them.',
      '保存将替换原有任务关联和任务备注。切回原日期和模块即可恢复草稿。'))
    if (!warning.hidden && previous && selectionDay === recordDay(currentState(), previous)
      && !dailyPlan(currentState(), selectionDay).some(row => row.id === previous.taskId)) {
      textButton(warning, t('Restore original module', '恢复原模块'), () => {
        selectTask(selectionDay, recordedDayChoice)
        refresh()
        announce()
        pickFolder.focus()
      })
    }
    const module = selectedModule()
    renderedModule = module
    const count = draft.selected.size
    taskChoice.setName(t('Session tasks', '本轮任务') + (count ? ' · ' + count : ''))
    renderSessionPicker(childSelect, draft, module?.children ?? [], {
      app, editor: { openNote, planDay: module && selectionDay },
      changed: () => { renderTasks(); renderLinks(); announce() },
    })
  }
  const addFile = textButton(taskChoice.controlEl, '', () => {
    const root = selected?.folder ?? '/'
    new TaskPathPicker(app, root, path => {
      const children = selectedModule()?.children ?? []
      const matches = assignmentsForPath(path, children)
      const active = draft
      const link = (task: TaskAssignment) => {
        if (active !== draft || !parent.isConnected) return
        const height = parent.offsetHeight
        if (!draft.selected.has(assignmentKey(task))) draft.link(task)
        renderTasks(); renderLinks(); announce()
        addFile.focus({ preventScroll: true })
        revealGrowth(height, taskChoice.settingEl)
      }
      if (!matches.length || matches.length === 1 && matches[0].path === path) {
        link(taskForPath(path, children, draft.selected.values(), [...draft.removed.values()]))
        return
      }
      const modal = new Modal(app)
      modal.setTitle(t('How should this item be linked?', '如何关联此项目？'))
      const list = modal.contentEl
      list.addClass('op-path-choices')
      list.createEl('small', { text: path })
      const option = (text: string, detail: string, run: () => void) => {
        const button = textButton(list, text, () => { modal.close(); run() })
        button.createEl('small', { text: detail })
        return button
      }
      const counts = new Map<string, number>()
      for (const item of matches) {
        const label = [selected?.label, item.parent?.title, item.title].filter(Boolean).join(' › ')
        const occurrence = (counts.get(label) ?? 0) + 1
        counts.set(label, occurrence)
        const linked = draft.selected.has(assignmentKey(item))
        option(linked ? t('Already linked', '已关联') : t('Link planned task', '关联已有任务'),
          label + (occurrence > 1 ? ' · #' + occurrence : ''), () => link(item)).disabled = linked
      }
      option(t('Session only', '仅本轮关联'), label(path), () =>
        link(sessionFile(path, children, [...draft.selected.values()], [...draft.removed.values()])))
      option(t('Add as reference', '作为参考资料'), t('No task linked', '不关联任务'), () => add({ path }))
        .disabled = links.some(item => recordLinkValue(item) === path)
      modal.open()
    }, { excluded: taskPaths() }).open()
  }, 'op-add-task-file')
  addFile.setAttribute('aria-haspopup', 'dialog')
  const notes = new Setting(parent).setClass('op-record-notes').setName(t('Notes', '备注'))
  const memo = notes.controlEl.createEl('textarea', { cls: 'op-form-wide', attr: { rows: 2, placeholder: t('What did you do?', '这段时间做了什么？') } })
  memo.maxLength = NOTES_LIMIT
  memo.value = record && record.kind !== 'focus' ? record.title : ''

  const linked = new Setting(parent).setName(t('Linked items', '关联项目'))
  linked.setClass('op-record-references')
  const chips = linked.controlEl.createDiv({ cls: 'op-record-links' })
  function taskPaths() {
    return kind === 'focus' ? [...draft.selected.values()].flatMap(task => task.path ? [task.path] : []) : []
  }
  function removeItem(value: string) {
    links = links.filter(link => recordLinkValue(link) !== value)
    refresh()
    announce()
    addLink.focus({ preventScroll: true })
  }
  const renderLinks = () => {
    chips.empty()
    const paths = new Set(taskPaths())
    for (const link of links) {
      const value = recordLinkValue(link)
      if (paths.has(value)) continue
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
    if (!links.some(item => recordLinkValue(item) === recordLinkValue(link))) {
      links.push(link)
    }
    renderLinks(); announce(); addLink.focus({ preventScroll: true })
    revealGrowth(height, linked.settingEl)
  }
  const addLink = textButton(linked.controlEl, '', () => {
    const picker = new TaskPathPicker(app, '/', path => add({ path }), {
      excluded: [...links.map(recordLinkValue), ...taskPaths()],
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
    moduleError.empty()
    pickFolder.removeAttribute('aria-invalid')
    moduleError.hidden = kind !== 'focus'
    notes.settingEl.hidden = kind === 'focus'
    activity.dataset.kind = kind
    activity.hidden = kind === 'break' || (kind === 'other' && activities.length > 0)
    renderActivities()
    sessionNote.settingEl.hidden = kind !== 'focus' || !selected
    types.hidden = kind !== 'other'
    pickFolder.hidden = kind !== 'focus'
    renderTasks()
    renderLinks()
    addFile.setText(selected?.folder ? t('＋ From folder', '＋ 从文件夹添加') : t('＋ From vault', '＋ 从库中添加'))
    linked.setName(kind === 'focus' ? t('References', '参考资料') : t('Linked items', '关联项目'))
    addLink.setText(t('＋ Link an item or web address', '＋ 关联文件或网址'))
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
      if (kind === 'focus' && selected && renderedModule !== selectedModule()) renderTasks()
      const next = gapLabelDefaults(currentState().settings)
      if (labels.length === next.length && labels.every((id, i) => id === next[i])) return
      labels = next
      renderTypes()
      renderActivities()
    },
    draftReview() {
      const active = kind === 'focus' ? selectionDay + ' · ' + (selected?.label || t('No module', '未选模块')) : CATEGORIES[kind].name
      const pending = [...drafts.values()].filter(item => (item.draft !== draft || kind !== 'focus')
        && snapshot(item.draft) !== item.initial).map(({ day, choice }) => ({
        day, name: day + ' · ' + (choice?.label || t('No module', '未选模块')),
        restore() {
          kind = 'focus'
          const radio = header.querySelector<HTMLInputElement>('input[value="focus"]')
          if (radio) radio.checked = true
          selectTask(day, choice)
          refresh()
          announce()
          pickFolder.focus()
        },
      }))
      return { active, pending }
    },
    // Keep the editor open if another module still has unsaved work.
    snapshot() {
      const pending = [...drafts.values()].some(entry => entry.draft !== draft && snapshot(entry.draft) !== entry.initial)
      return JSON.stringify([kind, links, activities, otherType, memo.value, selected?.id, sessionComment, snapshot(draft), pending])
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
        tasks: [...draft.selected.values()], comment: sessionComment, addToPlan: [...draft.addToPlan].map(key => draft.selected.get(key)!.id) }
    },
  }
}
