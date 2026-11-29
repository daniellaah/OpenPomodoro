import { type App, FuzzySuggestModal, Setting } from 'obsidian'
import { t } from './locale.ts'
import { NOTES_LIMIT, recordContext, type Plan, type RecordInput, type RecordKind, type TimeRecord } from './model.ts'
import { CATEGORIES, RECORD_TYPES, UI_ICONS, recordIcons, typeName } from './catalog.ts'
import { displayCategory, drawIcon, textButton } from './ui.ts'

/** Search the vault only when the picker opens. A selected path also remains readable offline. */
class RecordPathPicker extends FuzzySuggestModal<string> {
  private readonly paths: string[]
  constructor(app: App, folder: string | null, private choose: (path: string | null) => void) {
    super(app)
    const entries = folder === null ? app.vault.getAllFolders(true) : app.vault.getAllLoadedFiles()
      .filter(file => file.path !== folder && (folder === '/' || file.path.startsWith(folder + '/')))
    this.paths = ['', ...entries.map(file => file.path).sort((a, b) => a.localeCompare(b))]
    this.setPlaceholder(folder === null ? t('Search vault folders', '搜索仓库目录') : t('Search subfolders and files', '搜索子目录和文件'))
  }
  getItems() { return this.paths }
  getItemText(path: string) { return path === '/' ? displayCategory({ folder: '/' }) : path || CATEGORIES.other.name }
  onChooseItem(path: string) { this.choose(path || null) }
}

type Subject = Omit<RecordInput, 'start' | 'end'>

export function recordFields(app: App, parent: HTMLElement, state: Plan, initialKind: RecordKind, record?: TimeRecord) {
  let kind = initialKind
  const context = record?.kind === 'focus' ? recordContext(state, record) : { folder: null, note: null }
  let { folder, note } = context
  let taskTitle = record?.kind === 'focus' ? record.title : ''
  let otherType = record?.kind === 'other' ? record.type : 'other'
  let changedFocus = false
  const label = (path: string) => path.split('/').at(-1)?.replace(/\.md$/i, '') || path
  const category = new Setting(parent).setName(t('Time category', '时间类别'))
  const categoryIcon = category.controlEl.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } })
  if (record && record.planned !== null) category.controlEl.createSpan({ text: CATEGORIES[kind].name })
  else category.addDropdown(select => {
    for (const [key, entry] of Object.entries(CATEGORIES)) select.addOption(key, entry.name)
    select.setValue(kind).onChange(value => { kind = value as RecordKind; refresh() })
  })
  const activity = new Setting(parent).setName(t('Activity type', '活动类型'))
  const activityIcon = activity.controlEl.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } })
  const types = activity.controlEl.createEl('select')
  for (const entry of RECORD_TYPES) if (entry.offered !== false || entry.id === otherType) types.createEl('option', { value: entry.id, text: entry.name })
  if (otherType && !Array.from(types.options).some(option => option.value === otherType)) types.createEl('option', { value: otherType, text: typeName(otherType) })
  types.value = otherType ?? 'other'
  types.onchange = () => { otherType = types.value; refresh() }
  const task = new Setting(parent).setName(t('Task', '任务'))
  const announce = () => parent.dispatchEvent(new Event('change', { bubbles: true }))
  const pickFolder = textButton(activity.controlEl, '', () => {
    new RecordPathPicker(app, null, path => {
      if (folder !== path || (!changedFocus && record?.type)) {
        folder = path; note = null; taskTitle = ''; title.value = ''; changedFocus = true
      }
      refresh(); announce()
    }).open()
  })
  const pickTask = textButton(task.controlEl, '', () => {
    if (!folder) return
    new RecordPathPicker(app, folder, path => {
      if (note !== path) { note = path; taskTitle = path ? label(path) : ''; title.value = taskTitle }
      changedFocus = true
      refresh(); announce()
      if (!path) title.focus()
    }).open()
  })
  const title = task.controlEl.createEl('input', { type: 'text', placeholder: t('Enter a task', '输入任务名称'), attr: { 'aria-label': t('Task name', '任务名称') } })
  title.maxLength = NOTES_LIMIT
  title.value = taskTitle
  title.oninput = () => { taskTitle = title.value; note = null; changedFocus = true; title.setCustomValidity('') }
  const notes = new Setting(parent).setName(t('Notes', '备注'))
  const memo = notes.controlEl.createEl('input', { cls: 'op-form-wide', type: 'text', placeholder: t('Optional', '选填') })
  memo.maxLength = NOTES_LIMIT
  memo.value = record?.kind === 'focus' ? record.comment ?? '' : record?.title ?? ''

  function refresh() {
    drawIcon(categoryIcon, ...CATEGORIES[kind].icons)
    activity.settingEl.hidden = kind === 'break'
    task.settingEl.hidden = kind !== 'focus'
    types.hidden = kind !== 'other'
    pickFolder.hidden = kind !== 'focus'
    pickTask.hidden = kind !== 'focus' || !folder
    title.hidden = kind !== 'focus' || !!note && !!folder
    const legacyType = !changedFocus && record?.kind === 'focus' && record.type && record.type !== 'pomodoro' ? typeName(record.type) : ''
    pickFolder.setText(legacyType || displayCategory({ folder }))
    pickFolder.title = folder || t('Choose a vault folder or Other', '选择仓库目录或其他')
    pickTask.setText(note ? label(note) : CATEGORIES.other.name)
    pickTask.title = note || t('Choose a subfolder, file or Other', '选择子目录、文件或其他')
    for (const [button, field] of [[pickFolder, t('Activity type', '活动类型')], [pickTask, t('Task', '任务')]] as const) {
      button.setAttribute('aria-label', field + ' · ' + button.textContent)
      button.setAttribute('aria-haspopup', 'dialog')
      drawIcon(button.createSpan({ cls: 'op-picker-chevron', attr: { 'aria-hidden': 'true' } }), UI_ICONS.expand)
    }
    drawIcon(activityIcon, ...recordIcons({ kind, type: kind === 'other' ? otherType : null }))
    activityIcon.hidden = kind !== 'other'
    title.setCustomValidity('')
  }
  refresh()
  return {
    focus: () => (kind === 'other' ? types : category.controlEl.querySelector('select'))?.focus({ preventScroll: true }),
    value(): Subject | undefined {
      const comment = memo.value.trim()
      if (kind !== 'focus') return { kind, type: kind === 'break' ? null : otherType ?? (comment ? null : 'other'), title: comment, taskId: null }
      const legacy = record?.kind === 'focus' && !changedFocus
      if (!taskTitle.trim() && !note && !legacy) {
        title.setCustomValidity(t('Enter a task name.', '请填写任务名称。')); title.reportValidity(); title.focus()
        return
      }
      return { kind, type: legacy ? record.type : null, title: taskTitle.trim(), taskId: !changedFocus ? record?.taskId ?? null : null,
        folder, note, comment }
    },
  }
}
