import { CategoryPicker } from './module-picker.ts'
import { type App, Setting } from 'obsidian'
import { TaskPathPicker } from './task-path-picker.ts'
import { t } from './locale.ts'
import { NOTES_LIMIT, webAddress, recordContext, type Plan, type RecordInput, type RecordLink, type RecordKind, type RecordTask, type TimeRecord } from './model.ts'
import { CATEGORIES, RECORD_TYPES, UI_ICONS, recordIcons, typeName } from './catalog.ts'
import { displayCategory, drawIcon, textButton } from './ui.ts'

type Subject = Omit<RecordInput, 'start' | 'end'>

export function recordFields(app: App, parent: HTMLElement, state: Plan, initialKind: RecordKind, record?: TimeRecord) {
  let kind = initialKind
  const context = record?.kind === 'focus' ? recordContext(state, record) : { folder: null, note: null }
  let folder = context.folder
  const first = { title: record?.kind === 'focus' ? record.title : '', note: context.note, comment: record?.kind === 'focus' ? record.comment : undefined }
  let tasks: RecordTask[] = [first, ...(record?.additionalTasks ?? []).map(task => ({ ...task }))]
  const historicalTextTasks = new Set(tasks.filter(item => !item.note && item.title.trim()))
  const historicalPaths = new Set(tasks.map(task => task.note))
  let otherType = record?.kind === 'other' ? record.type : 'other'
  let selectedName = record?.kind === 'focus' ? record.activityName : undefined
  let focusType = record?.kind === 'focus' ? record.type : null
  let changedFocus = false
  const folderDrafts = new Map<string | null, { tasks: RecordTask[]; changedFocus: boolean }>()
  const label = (path: string) => path.split('/').at(-1)?.replace(/\.md$/i, '') || path
  const typeRow = new Setting(parent).setName(t('Type', '类型'))
  const header = typeRow.controlEl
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
      radio.onchange = () => { kind = key; refresh() }
      drawIcon(label.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } }), ...CATEGORIES[key].icons)
      label.createSpan({ text: CATEGORIES[key].name })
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
  const task = new Setting(parent).setName(t('Task', '任务'))
  task.settingEl.addClass('op-record-task-field')
  const chooseTask = t('Choose a subfolder or file', '选择子目录或文件')
  const announce = () => parent.dispatchEvent(new Event('change', { bubbles: true }))
  const moduleError = header.createDiv({ cls: 'op-field-message', attr: { role: 'alert' } })
  const pickFolder = textButton(activity, '', () => {
    new CategoryPicker(app, () => state.settings.moduleFolders.filter(path => app.vault.getFolderByPath(path)), path => {
      moduleError.empty()
      pickFolder.removeAttribute('aria-invalid')
      focusType = null
      selectedName = undefined
      if (folder !== path || (!changedFocus && record?.kind === 'focus' && record.type && record.type !== 'pomodoro')) {
        if (folder !== path) folderDrafts.set(folder, { tasks, changedFocus })
        const draft = folderDrafts.get(path)
        folder = path
        tasks = draft?.tasks ?? [{ title: '', note: null }]
        changedFocus = draft?.changedFocus ?? true
      }
      refresh(); announce()
    }).open()
  })
  const taskError = task.settingEl.createDiv({ cls: 'op-field-message', attr: { role: 'alert', id: crypto.randomUUID() } })
  task.controlEl.addClass('op-record-task-list')
  const pickPath = (item?: RecordTask) => {
    if (!folder) return
    const excluded = tasks.flatMap(task => task !== item && task.note ? [task.note] : [])
    new TaskPathPicker(app, folder, path => {
      const selected = { note: path, title: label(path) }
      if (item) {
        if (item.note !== path) {
          if (item === tasks[0]) changedFocus = true
          Object.assign(item, selected)
        }
      } else tasks.push(selected)
      refresh(); announce()
      focusTask(item ? tasks.indexOf(item) : tasks.length - 1)
    }, { excluded }).open()
  }
  const focusTask = (index: number, preventScroll = true) =>
    task.controlEl.querySelectorAll<HTMLElement>('.op-task-identity > :first-child')[index]?.focus({ preventScroll })
  const renderTasks = () => {
    task.controlEl.empty()
    taskError.empty()
    if (kind !== 'focus' || (!folder && record?.kind !== 'focus')) return
    tasks.forEach((item, index) => {
      const entry = task.controlEl.createDiv({ cls: 'op-task-entry' })
      const row = entry.createDiv({ cls: 'op-task-identity' })
      if (folder) {
        const name = item.note ? label(item.note) : item.title || chooseTask
        const button = textButton(row, name, () => pickPath(item))
        button.title = item.note || chooseTask
        button.setAttribute('aria-haspopup', 'dialog')
        button.setAttribute('aria-label', t('Task', '任务') + ' · ' + name)
        button.setAttribute('aria-describedby', taskError.id)
        drawIcon(button.createSpan({ cls: 'op-picker-chevron' }), UI_ICONS.expand)
      } else {
        row.createSpan({ text: item.title })
      }
      if (tasks.length > 1) {
        const remove = textButton(row, '', () => {
          tasks.splice(index, 1)
          if (index === 0) changedFocus = true
          renderTasks(); announce(); focusTask(Math.min(index, tasks.length - 1))
        }, 'clickable-icon')
        remove.setAttribute('aria-label', t('Remove task', '移除任务') + ' · ' + (item.title || index + 1))
        drawIcon(remove, UI_ICONS.close)
      }
      const comment = entry.createEl('input', { cls: 'op-task-comment-input', type: 'text',
        placeholder: t('Task note', '任务备注'), attr: { maxlength: NOTES_LIMIT } })
      comment.setAttribute('aria-label', t('Task note', '任务备注') + ' · ' + (item.title || index + 1))
      comment.value = item.comment ?? ''
      comment.oninput = () => { item.comment = comment.value }
    })
    if (folder && (tasks[0].note || tasks[0].title)) {
      textButton(task.controlEl, t('+ Add task', '＋ 添加任务'), () => pickPath(), 'op-add-linked-task')
    }
  }
  const notes = new Setting(parent).setName(t('Notes', '备注'))
  const memo = notes.controlEl.createEl('textarea', { cls: 'op-form-wide', attr: { rows: 2, placeholder: t('What did you do?', '这段时间做了什么？') } })
  memo.maxLength = NOTES_LIMIT
  memo.value = record && record.kind !== 'focus' ? record.title : ''

  const links = [...(record?.links ?? [])]
  const linked = new Setting(parent).setName(t('Linked items', '关联项目'))
  const chips = linked.controlEl.createDiv({ cls: 'op-record-links' })
  const linkValue = (link: RecordLink) => 'path' in link ? link.path : link.url
  const renderLinks = () => {
    chips.empty()
    chips.hidden = !links.length
    for (const link of links) {
      const chip = chips.createDiv({ cls: 'op-record-link-chip' })
      const value = linkValue(link)
      chip.createSpan({ text: 'path' in link ? label(link.path) : link.url, attr: { title: value } })
      const remove = textButton(chip, '', () => {
        links.splice(links.indexOf(link), 1)
        renderLinks(); announce(); addLink.focus({ preventScroll: true })
      }, 'clickable-icon')
      remove.setAttribute('aria-label', t('Remove link · ', '移除关联 · ') + value)
      drawIcon(remove, UI_ICONS.close)
    }
  }
  const add = (link: RecordLink) => {
    if (!links.some(item => linkValue(item) === linkValue(link))) links.push(link)
    renderLinks(); announce(); addLink.focus({ preventScroll: true })
  }
  const addLink = textButton(linked.controlEl, t('＋ Link an item or web address', '＋ 关联文件或网址'), () => {
    const picker = new TaskPathPicker(app, '/', path => add({ path }), {
      excluded: links.flatMap(item => 'path' in item ? [item.path] : []),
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
  renderLinks()

  function refresh() {
    moduleError.hidden = kind !== 'focus'
    notes.settingEl.hidden = kind === 'focus'
    activity.hidden = kind === 'break'
    task.settingEl.hidden = kind !== 'focus' || (!folder && record?.kind !== 'focus')
    types.hidden = kind !== 'other'
    pickFolder.hidden = kind !== 'focus'
    renderTasks()
    const legacyType = focusType && focusType !== 'pomodoro' ? typeName(focusType) : ''
    pickFolder.setText(selectedName || legacyType || (folder ? displayCategory({ folder }) : t('Choose module', '选择模块')))
    pickFolder.title = folder || selectedName || t('Choose a configured module', '选择已配置的模块')
    pickFolder.setAttribute('aria-label', t('Activity type', '活动类型') + ' · ' + pickFolder.textContent)
    pickFolder.setAttribute('aria-haspopup', 'dialog')
    drawIcon(pickFolder.createSpan({ cls: 'op-picker-chevron' }), UI_ICONS.expand)
    drawIcon(activityIcon, ...recordIcons({ kind, type: kind === 'other' ? otherType : null }))
    activityIcon.hidden = kind !== 'other'
  }
  refresh()
  return {
    value(): Subject | undefined {
      const comment = memo.value.trim()
      if (kind !== 'focus') return { kind, links, type: kind === 'break' ? null : otherType ?? (comment ? null : 'other'), title: comment, taskId: null }
      const activityName = selectedName
      if (!folder && record?.kind !== 'focus') {
        pickFolder.setAttribute('aria-invalid', 'true')
        pickFolder.focus()
        moduleError.setText(t('Choose a configured module. Add folders in Settings → OpenPomodoro.', '请选择模块。可在设置 → OpenPomodoro 添加模块目录。'))
        return
      }
      const legacy = record?.kind === 'focus' && !changedFocus
      for (const [index, item] of tasks.entries()) {
        if (index === 0 && legacy && !(record.activityName && !activityName && !item.title.trim() && !item.note)) continue
        if (folder && folder === context.folder && !item.note && historicalTextTasks.has(item)) continue
        if (folder && (!item.note || (!historicalPaths.has(item.note) && !app.vault.getAbstractFileByPath(item.note)))) {
          taskError.setText(item.note ? t('This item no longer exists. Choose another.', '所选项目已不存在，请重新选择。') : chooseTask)
          task.controlEl.querySelectorAll('.op-task-identity > button:first-child')[index]?.setAttribute('aria-invalid', 'true')
          focusTask(index, false)
          return
        }
      }
      return { kind, links, activityName, type: focusType, title: tasks[0].title.trim(), taskId: !activityName && !changedFocus ? record?.taskId ?? null : null,
        folder, note: tasks[0].note, additionalTasks: tasks.slice(1).filter(item => item.title.trim() || item.note)
          .map(item => ({ ...item, title: item.title.trim() })), comment: tasks[0].comment?.trim() ?? '' }
    },
  }
}
