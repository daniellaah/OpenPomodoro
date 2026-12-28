import { Notice, type TAbstractFile, type TFile } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { t } from './locale.ts'
import { TITLE_LIMIT } from './model.ts'
import { parseSubtasks, withSubtaskTitle, type PlanTask, type Subtask } from './plan-list.ts'
import { sameHistoryItem, searchHistory, type HistoryItem } from './task-history.ts'
import { dateLabel } from './task-history-picker.ts'
import { drawIcon, iconButton, textButton } from './ui.ts'

export type Source = 'history' | 'folder'
export type EntryDraft = {
  text: string
  link?: TFile
  panel?: Source
  selected?: Set<HistoryItem | TFile>
}

export type EntryTarget = {
  day: string
  id: string
  parent?: PlanTask
  folder: string
  paths: Set<string>
  past: HistoryItem[]
  browse: (source: Source) => void
  add: (items: Subtask[], history?: HistoryItem[], typed?: boolean) => Promise<boolean>
}

type Option = { file: TFile; detail: string } | { history: HistoryItem }

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const natural = (a: TFile, b: TFile) => collator.compare(a.path, b.path)
const asEntry = (file: TFile): Subtask => ({ id: crypto.randomUUID(), path: file.path, title: file.basename })

/** Both checklist levels use the same draft, file identity checks, and keyboard behavior. */
export function renderEntry(plugin: OpenPomodoro, line: HTMLElement, draft: EntryDraft, target: EntryTarget) {
  const { app } = plugin
  const { vault, metadataCache, workspace } = app
  const { day, parent, paths, folder, past, id } = target
  const local = folder === '/' ? vault.getRoot() : vault.getFolderByPath(folder)
  const live = (file: TAbstractFile) => vault.getAbstractFileByPath(file.path) === file
  const folderFiles = () => (local?.children ?? []).flatMap(child => {
    const file = vault.getFileByPath(child.path)
    return file?.extension.toLowerCase() === 'md' ? [file] : []
  }).sort(natural)
  const field = line.createDiv({ cls: 'op-plan-task-entry' })
  const label = parent ? t('Subtask name', '子任务名称') : t('Task name', '任务名称')
  const placeholder = label + t(' or [[ to link', '，或输入 [[ 链接笔记')
  const input = parent ? field.createEl('textarea', { attr: { rows: 1 } }) : field.createEl('input', { type: 'text' })
  input.placeholder = placeholder
  input.setAttrs({ 'aria-label': label, 'aria-keyshortcuts': 'Enter Escape ArrowUp ArrowDown' })
  input.dataset.opFocus = 'task-name-' + id
  input.value = draft.text
  input.setSelectionRange(draft.text.length, draft.text.length)
  const save = textButton(field, t('Add', '添加'), () => void submit(), 'mod-cta')
  drawIcon(save.createSpan({ attr: { 'aria-hidden': 'true' } }), 'corner-down-left')
  const sources = new Map<Source, HTMLButtonElement>()
  const source = (kind: Source, title: string, icon: string) => {
    const button = textButton(line, '', () => {
      draft.panel = draft.panel === kind ? undefined : kind
      draft.selected = undefined
      refresh()
    }, 'op-task-browse')
    sources.set(kind, button)
    button.dataset.opFocus = (kind === 'folder' ? 'browse-' : 'history-') + id
    button.setAttribute('aria-label', title)
    button.title = title
    drawIcon(button.createSpan({ attr: { 'aria-hidden': 'true' } }), icon)
    button.createSpan({ text: title })
    return button
  }
  if (past.length) source('history', t('From history', '从历史选'), 'history')
  source('folder', t('From folder', '从目录选'), 'folder-open').disabled = !local

  const link = line.createDiv({ cls: 'op-entry-link' })
  const menuId = 'op-suggest-' + crypto.randomUUID()
  const menu = line.createDiv({ cls: 'op-recent-tasks', attr: { id: menuId, role: 'listbox', 'aria-label': t('Suggestions', '候选项') } })
  const panel = line.createDiv({ cls: 'op-entry-panel' })
  input.setAttrs({ role: 'combobox', 'aria-controls': menuId, 'aria-autocomplete': 'list' })
  let active = -1
  let options: Option[] = []
  let start = -1
  let end = -1
  const stale = () => new Notice(t('This note changed or is already listed. Choose again.', '笔记已变更或已添加，请重新选择。'))
  const close = () => {
    menu.hidden = true
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
    active = -1
  }
  const highlight = (index: number) => {
    active = index
    Array.from(menu.children).forEach((el, i) => el.setAttribute('aria-selected', String(i === active)))
    input.setAttribute('aria-activedescendant', menuId + '-' + active)
    menu.children[active]?.scrollIntoView({ block: 'nearest' })
  }
  const choose = (item: Option) => {
    if ('history' in item) { void target.add([], [item.history], true); return }
    const file = item.file
    if (!live(file) || paths.has(file.path)) { stale(); refresh(); return }
    const replacement = start < 0 ? file.basename : draft.text.slice(0, start) + file.basename + draft.text.slice(end)
    draft.text = input.value = replacement
    draft.link = file
    input.focus()
    refresh()
  }
  const suggest = (query: string, linking: boolean) => {
    const seen = new Set(paths)
    const result: Option[] = []
    const limit = linking ? 8 : 4
    const needle = query.trim().toLowerCase()
    const offer = (path: string, detail: string) => {
      if (result.length >= limit || seen.has(path) || !path.toLowerCase().includes(needle)) return
      const file = vault.getFileByPath(path)
      if (!file || file.extension.toLowerCase() !== 'md') return
      seen.add(path)
      result.push({ file, detail })
    }
    if (!linking) for (const history of searchHistory(past, query)) {
      if (history.status) continue
      result.push({ history })
      if (history.task.path) seen.add(history.task.path)
      if (result.length === limit) return result
    }
    const reference = parent?.path ?? (folder === '/' ? 'README.md' : folder + '/README.md')
    for (const path of Object.keys(metadataCache.resolvedLinks[reference] ?? {})) {
      offer(path, t('Linked', '正文引用'))
      if (result.length === limit) return result
    }
    for (const path of workspace.getLastOpenFiles()) {
      if (folder === '/' || path.startsWith(folder + '/')) offer(path, t('Recent', '最近打开'))
    }
    if (linking) {
      for (const scope of new Set([folder, '/'])) {
        if (result.length === limit) break
        for (const path of plugin.notes.find(scope, needle, limit + seen.size)) offer(path, scope === '/' ? t('Vault', '全库') : t('Folder', '所在目录'))
      }
    }
    return result
  }

  function batch(kind: Source) {
    const history = kind === 'history'
    const choices: (HistoryItem | TFile)[] = history ? past : folderFiles()
    const disabled = (item: HistoryItem | TFile) => 'task' in item ? !!item.status : paths.has(item.path)
    const enabled = choices.filter(item => !disabled(item))
    // Across view redraws keep the original vault object, not a replacement at its path.
    const prior = draft.selected
    const priorHistory = new Map<string, HistoryItem>()
    for (const item of prior ?? []) if ('task' in item) priorHistory.set(item.key, item)
    const selected = draft.selected = new Set(enabled.filter(item => {
      if (!('task' in item)) return prior?.has(item)
      const old = priorHistory.get(item.key)
      return old && sameHistoryItem(item, old)
    }))
    const head = panel.createDiv({ cls: 'op-entry-actions' })
    head.createSpan({ text: history ? t('History', '历史记录') : folder === '/' ? vault.getName() : folder, cls: 'op-entry-location' })
    const checks = new Map<HistoryItem | TFile, HTMLInputElement>()
    const all = textButton(head, '', () => {
      if (selected.size === enabled.length) selected.clear()
      else for (const item of enabled) selected.add(item)
      for (const [item, box] of checks) box.checked = selected.has(item)
      sync()
    })
    const list = panel.createDiv({ cls: 'op-entry-choices' })
    if (!choices.length) list.createDiv({ cls: 'op-entry-empty', text: t('No notes here. Browse subfolders below.', '当前目录没有笔记，可浏览下级目录。') })
    for (const item of choices) {
      const row = list.createEl('label')
      const check = row.createEl('input', { type: 'checkbox' })
      check.disabled = disabled(item)
      check.checked = selected.has(item)
      checks.set(item, check)
      const name = row.createSpan({ text: 'task' in item ? item.task.title : item.basename })
      if ('task' in item && item.task.path) name.createEl('small', { text: item.task.path })
      if ('task' in item && item.status === 'missing') row.createEl('small', { text: t('Unavailable', '失效') })
      else if (check.disabled) row.createEl('small', { text: t('Already added', '已添加') })
      else if ('task' in item) row.createEl('small', { text: dateLabel(item.day, day) })
      check.onchange = () => { if (check.checked) selected.add(item); else selected.delete(item); sync() }
    }
    const footer = panel.createDiv({ cls: 'op-entry-actions' })
    const more = textButton(footer, history ? t('Search history…', '搜索历史…') : t('Browse folders…', '浏览目录…'), () => target.browse(kind))
    more.dataset.opFocus = 'more-' + kind + '-' + id
    const commit = textButton(footer, '', () => {
      const chosen = enabled.filter(item => selected.has(item))
      if (history) void target.add([], chosen.filter(item => 'task' in item))
      else {
        const files = chosen.filter((item): item is TFile => !('task' in item))
        if (files.some(file => !live(file) || file.parent !== local)) { stale(); return }
        void target.add(files.map(asEntry))
      }
    }, 'mod-cta')
    const sync = () => {
      all.disabled = !enabled.length
      all.setText(selected.size && selected.size === enabled.length ? t('Deselect all', '取消全选') : t('Select all', '全选'))
      commit.disabled = !selected.size
      commit.setText(t('Add', '添加') + ' (' + selected.size + ')')
    }
    sync()
  }

  function refresh() {
    close()
    panel.empty(); link.empty(); menu.empty()
    save.disabled = !draft.text.trim()
    for (const [key, button] of sources) button.setAttribute('aria-pressed', String(key === draft.panel))
    if (draft.link) {
      drawIcon(link.createSpan(), 'link-2')
      link.createSpan({ text: draft.link.path })
      iconButton(link, 'x', t('Unlink note', '解除关联'), () => { draft.link = undefined; input.focus(); refresh() })
    }
    if (draft.panel) { batch(draft.panel); return }
    const caret = input.selectionStart ?? input.value.length
    const prefix = input.value.slice(0, caret)
    start = prefix.lastIndexOf('[[')
    if (start <= prefix.lastIndexOf(']]') || prefix.slice(start).includes('\n')) start = -1
    end = input.value.startsWith(']]', caret) ? caret + 2 : caret
    if (start < 0 && draft.link) return
    options = suggest(start < 0 ? input.value : prefix.slice(start + 2), start >= 0)
    if (!options.length && start < 0) return
    menu.hidden = false
    input.setAttribute('aria-expanded', 'true')
    if (!options.length) menu.createDiv({ cls: 'op-entry-empty', text: t('No matching unplanned notes', '没有匹配的未添加笔记') })
    options.forEach((item, index) => {
      const row = menu.createDiv({ attr: { role: 'option', id: menuId + '-' + index, 'aria-selected': 'false' } })
      const history = 'history' in item
      drawIcon(row.createSpan({ attr: { 'aria-hidden': 'true' } }), history ? 'history' : 'file-text')
      const name = row.createSpan({ cls: 'op-history-task-title', text: history ? item.history.task.title : item.file.basename })
      const path = history ? item.history.task.path : item.file.path
      if (path) name.createEl('small', { text: path })
      row.createEl('small', { text: history ? dateLabel(item.history.day, day) : item.detail })
      row.onmousedown = event => event.preventDefault()
      row.onclick = () => choose(item)
    })
    if (start >= 0 && options.length) highlight(0)
  }

  async function submit() {
    if (start >= 0 && !menu.hidden && active >= 0) { choose(options[active]); return }
    if (!draft.text.trim()) return
    if (draft.link && (!live(draft.link) || paths.has(draft.link.path))) { stale(); return }
    const entries: Subtask[] = parent && !draft.link ? parseSubtasks(draft.text, day, Date.now())
      : [{ id: crypto.randomUUID(), title: draft.text.trim(), ...(draft.link && { path: draft.link.path }) }]
    if (entries.some(item => item.title.includes('[[') || item.title.includes('\n'))) {
      new Notice(t('Choose a note from the suggestions for one task at a time.', '请从候选列表中为单个任务选择笔记。'))
      return
    }
    if (!entries.length || entries.some(item => item.title.length > TITLE_LIMIT && item.title !== draft.link?.basename)) {
      new Notice(t(`Enter 1–${TITLE_LIMIT} characters per title.`, `每项请输入 1 至 ${TITLE_LIMIT} 个字符。`))
      return
    }
    await target.add(parent && draft.link ? [withSubtaskTitle(entries[0], entries[0].title)] : entries, undefined, true)
  }

  input.oninput = () => {
    draft.text = input.value
    draft.panel = undefined
    draft.selected = undefined
    if (!draft.text) draft.link = undefined
    refresh()
  }
  line.onkeydown = event => {
    if (event.isComposing || event.defaultPrevented) return
    if (event.key === 'Escape' && (draft.panel || !menu.hidden)) {
      event.preventDefault()
      if (draft.panel) { draft.panel = undefined; draft.selected = undefined; refresh(); input.focus() }
      close()
    } else if (event.target === input) {
      if (!menu.hidden && options.length && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault()
        const delta = event.key === 'ArrowUp' ? -1 : 1
        highlight(active < 0 ? delta > 0 ? 0 : options.length - 1 : (active + delta + options.length) % options.length)
      } else if (event.key === 'Enter' && !(parent && event.shiftKey)) {
        event.preventDefault()
        if (!menu.hidden && active >= 0) choose(options[active])
        else void submit()
      }
    }
  }
  refresh()
}
