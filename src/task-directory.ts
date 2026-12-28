import { templateEditor, type TemplateDraft } from './template-editor.ts'
import { formatTask, validFormat } from './task-template.ts'
import { reference } from './task-composer.ts'
import { Notice, TFile, TFolder, type TAbstractFile, type App, type Vault } from 'obsidian'
import { t } from './locale.ts'
import { pathsOf, type TaskLabel } from './task-content.ts'
import { drawIcon, iconButton, textButton } from './ui.ts'
import type { EntryTarget } from './task-entry.ts'

type Filter = 'all' | 'folders' | 'files'
export type DirectoryDraft = TemplateDraft & {
  roots: TFolder[]
  stack: TFolder[][]
  filter: Filter
  picks: Map<TAbstractFile, TFolder>
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const natural = (a: TAbstractFile, b: TAbstractFile) =>
  Number(b instanceof TFolder) - Number(a instanceof TFolder) || collator.compare(a.path, b.path)
const name = (file: TAbstractFile) => file instanceof TFile ? file.basename : file.name
export function contents(folders: TFolder[]) {
  const rows = folders.flatMap(folder => folder.children.filter(file =>
    file instanceof TFolder || (file instanceof TFile && file.extension.toLowerCase() === 'md')))
  return [...new Set(rows)].sort(natural)
}

/** Explicit sources take precedence. Attached notes supply their own containing directories as fallback. */
export function directoryContext(vault: Vault, fallback: string, parent?: TaskLabel) {
  const paths = parent ? pathsOf(parent) : []
  const linked = new Set<TFolder>()
  const nearby = new Set<TFolder>()
  const notes: TFile[] = []
  for (const path of paths) {
    const file = vault.getAbstractFileByPath(path)
    if (file instanceof TFolder) linked.add(file)
    if (file instanceof TFile) {
      notes.push(file)
      if (file.parent) nearby.add(file.parent)
    }
  }
  const local = fallback === '/' ? vault.getRoot() : vault.getFolderByPath(fallback)
  const roots = linked.size ? [...linked] : nearby.size ? [...nearby] : local ? [local] : []
  return { linked: [...linked], nearby: [...nearby], notes, roots }
}

export function folderBatch(panel: HTMLElement, app: App, target: EntryTarget, roots: TFolder[],
  draft: DirectoryDraft, redraw: () => void) {
  const { vault } = app
  const { stack, picks, filter } = draft
  const inScope = (file: TAbstractFile) => {
    for (let ancestor = file.parent; ancestor; ancestor = ancestor.parent) {
      if (roots.includes(ancestor)) return true
    }
    return false
  }
  if (stack.some(level => level.some(folder => !roots.includes(folder) &&
    (!inScope(folder) || vault.getFolderByPath(folder.path) !== folder)))) stack.length = 0
  const folders = stack.at(-1) ?? roots
  const render = () => {
    redraw()
    panel.closest('.op-child-add')?.querySelector<HTMLElement>('.op-composer')?.focus({ preventScroll: true })
  }
  const chooseFolder = (folder?: TFolder) => {
    stack.length = 0
    if (folder) stack.push([folder])
    render()
  }
  if (roots.length > 1) {
    const tabs = panel.createDiv({ cls: 'op-folder-sources' })
    const source = (label: string, folder?: TFolder) => {
      const button = textButton(tabs, label, () => chooseFolder(folder))
      button.setAttribute('aria-pressed', String(folder ? stack[0]?.[0] === folder : !stack.length))
      if (folder) button.title = folder.path
    }
    source(t('All sources', '全部来源'))
    for (const root of roots) source(roots.some(other => other !== root && other.name === root.name) ? root.path : root.name, root)
  }

  const head = panel.createDiv({ cls: 'op-entry-actions' })
  if (stack.length) iconButton(head, 'arrow-left', t('Back', '返回上一级'), () => { stack.pop(); render() }, 'op-folder-back')
  const path = folders.length === 1 ? folders[0].path : ''
  const location = head.createSpan({ cls: 'op-entry-location', text: path === '/' ? vault.getName() : path || t('All sources', '全部来源') })
  location.title = path
  const filters = head.createDiv({ cls: 'op-dir-filters' })
  const toggle = (key: Filter, title: string) => {
    const button = textButton(filters, title, () => { draft.filter = key; render() })
    button.setAttribute('aria-pressed', String(filter === key))
  }
  toggle('all', t('All', '全部'))
  toggle('folders', t('Folders', '仅目录'))
  toggle('files', t('Notes', '仅文件'))
  const choices = contents(folders).filter(file => filter === 'all' || (filter === 'folders') === (file instanceof TFolder))
  const enabled = choices.filter(file => !target.paths.has(file.path))
  const checks = new Map<TAbstractFile, HTMLInputElement>()
  const full = () => enabled.length > 0 && enabled.every(file => picks.has(file))
  const select = (file: TAbstractFile, value: boolean) => {
    if (value && file.parent) picks.set(file, file.parent)
    else picks.delete(file)
  }
  const all = textButton(head, '', () => {
    const value = !full()
    for (const file of enabled) select(file, value)
    sync()
  }, 'op-dir-all')
  const list = panel.createDiv({ cls: 'op-entry-choices' })
  if (!choices.length) list.createDiv({ cls: 'op-entry-empty', text: t('Nothing matches this filter.', '当前筛选下没有可添加的内容。') })
  for (const file of choices) {
    const folder = file instanceof TFolder
    const row = list.createDiv({ cls: 'op-directory-row' })
    const label = row.createEl('label', { attr: { title: file.path } })
    const box = label.createEl('input', { type: 'checkbox', attr: { 'data-path': file.path } })
    box.disabled = target.paths.has(file.path)
    checks.set(file, box)
    drawIcon(label.createSpan({ cls: 'op-dir-icon' }), folder ? 'folder' : 'file-text')
    const title = label.createSpan({ text: name(file) })
    if (folders.length > 1) title.createEl('small', { text: file.parent?.path })
    if (box.disabled) label.createEl('small', { text: t('Already added', '已添加') })
    box.onchange = () => { select(file, box.checked); sync() }
    if (folder) iconButton(row, 'chevron-right', t('Browse ', '浏览 ') + file.path, () => {
      stack.push([file])
      render()
    }, 'op-dir-open')
  }
  const chosen = () => [...picks.keys()].sort(natural)
  const template = templateEditor(panel, app, draft, chosen)
  const footer = panel.createDiv({ cls: 'op-entry-actions' })
  const more = textButton(footer, t('Browse folders…', '浏览目录…'), () => target.browse('folder'))
  more.dataset.opFocus = 'more-folder-' + target.id
  const clear = textButton(footer, t('Clear', '清空'), () => { picks.clear(); sync() }, 'op-dir-clear')
  const status = footer.createSpan({ cls: 'op-batch-status', attr: { role: 'status' } })
  const commit = textButton(footer, '', () => {
    const files = chosen()
    if (files.some(file => !inScope(file) || (file instanceof TFile && file.extension.toLowerCase() !== 'md')
      || vault.getAbstractFileByPath(file.path) !== file || file.parent !== picks.get(file) || target.paths.has(file.path))) {
      new Notice(t('Selection changed. Clear and select again.', '所选文件有变动，请清空后重新选择。'))
      return
    }
    const applied = template.active()
    if (applied && !validFormat(applied)) {
      new Notice(t('Correct the template before adding.', '请先修正任务格式。'))
      return
    }
    const items = files.map(file => ({ id: crypto.randomUUID(), ...(applied
      ? formatTask(reference(file), applied) : { path: file.path, title: name(file) }) }))
    void target.add(items).then(saved => { if (saved && applied) template.remember(applied) })
  }, 'mod-cta')
  const sync = () => {
    template.update()
    for (const [file, box] of checks) box.checked = picks.has(file)
    all.disabled = !enabled.length
    all.setText(full() ? t('Deselect all', '取消全选') : t('Select all', '全选'))
    clear.hidden = !picks.size
    commit.disabled = !picks.size
    const n = picks.size
    const what = target.parent ? t(n === 1 ? 'subtask' : 'subtasks', '个子任务') : t(n === 1 ? 'task' : 'tasks', '个任务')
    commit.setText(t('Add ' + n + ' ' + what, '添加 ' + n + ' ' + what))
    const destination = target.parent?.title || target.folder
    status.setText(n ? t(n + ' selected → ', '已选 ' + n + ' 项 → ') + destination : '')
    status.title = destination
    commit.title = [...picks.keys()].map(file => file.path).join('\n')
  }
  sync()
}
