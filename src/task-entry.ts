import { referenceOffset, referenceRank } from './note-index.ts'
import { inspectReference, type Inspection } from './reference-editor.ts'
import { contents, directoryContext, folderBatch, type DirectoryDraft } from './task-directory.ts'
import { composer, contentOf, type Composition } from './task-composer.ts'
import { labelOf, pathsOf } from './task-content.ts'
import { Notice, TFile, TFolder, type TAbstractFile } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { t } from './locale.ts'
import { TITLE_LIMIT } from './model.ts'
import { parseSubtasks, type PlanTask, type Subtask } from './plan-list.ts'
import { sameHistoryItem, searchHistory, type HistoryItem } from './task-history.ts'
import { headingOptions } from './task-headings.ts'
import { taskSuggestions } from './task-suggestions.ts'
import { dateLabel } from './task-history-picker.ts'
import { drawIcon, iconButton, textButton } from './ui.ts'

export type Source = 'history' | 'folder'
export type EntryDraft = Composition & {
  insertAfter?: string
  inspection?: Inspection
  baseline?: Composition
  restored?: boolean
  panel?: Source
  selected?: Set<HistoryItem>
  directory?: DirectoryDraft
  initialized?: boolean
  suggestionsClosed?: boolean
}

export type EntryTarget = {
  cancelEdit?: () => void
  pasteChecklist?: () => void
  day: string
  id: string
  parent?: PlanTask
  folder: string
  paths: Set<string>
  past: HistoryItem[]
  browse: (source: Source) => void
  add: (items: Subtask[], history?: HistoryItem[], entry?: 'close' | 'continue') => Promise<boolean>
}

type Option = { file: TAbstractFile; detail: string; heading?: string; title?: string } | { history: HistoryItem }

function showMatch(host: HTMLElement, text: string, needle: string, heading = false) {
  const at = !needle ? -1 : heading ? text.toLowerCase().indexOf(needle) : referenceOffset(text.toLowerCase(), needle)
  if (at < 0) { host.setText(text); return }
  host.appendText(text.slice(0, at))
  host.createEl('mark', { text: text.slice(at, at + needle.length) })
  host.appendText(text.slice(at + needle.length))
}

/** Both checklist levels use the same draft, file identity checks, and keyboard behavior. */
export function renderEntry(plugin: OpenPomodoro, line: HTMLElement, draft: EntryDraft, target: EntryTarget) {
  const { app } = plugin
  const { vault, metadataCache, workspace } = app
  const { day, parent, paths, folder, past, id } = target
  const { roots, notes, linked, nearby } = directoryContext(vault, folder, parent)
  const live = (file: TAbstractFile) => vault.getAbstractFileByPath(file.path) === file
  if (!draft.initialized) {
    draft.initialized = true
    if (!target.cancelEdit && linked.length && !draft.text) draft.panel = 'folder'
  }
  const field = line.createDiv({ cls: 'op-plan-task-entry' })
  const label = parent ? t('Subtask name', '子任务名称') : t('Task name', '任务名称')
  const editor = composer(field, draft, !!parent && !target.cancelEdit, () => {
    draft.panel = undefined
    draft.selected = undefined
    draft.directory = undefined
    draft.inspection = undefined
    refresh()
  }, index => {
    draft.inspection = { index, alias: draft.atoms?.[index].ref.alias ?? '', search: '' }
    refresh()
    panel.querySelector<HTMLInputElement>('.op-ref-path.is-missing ~ input, .op-ref-path:not(.is-missing) + label input')?.focus()
  })
  const { input } = editor
  input.setAttrs({ 'aria-label': label, 'data-placeholder': label + t(' or [[ to link', '，输入 [[ 引用文件或目录'),
    'aria-keyshortcuts': 'Enter Escape ArrowUp ArrowDown' })
  input.dataset.opFocus = 'task-name-' + id
  const insert = iconButton(field, 'link-2', t('Insert reference', '插入引用'), editor.insert, 'op-insert-ref')
  insert.onmousedown = event => event.preventDefault()
  if (target.cancelEdit) textButton(field, t('Cancel', '取消'), target.cancelEdit, 'op-entry-cancel')
  if (parent && target.pasteChecklist) {
    iconButton(field, 'clipboard-list', t('Paste checklist · ', '粘贴清单 · ') + parent.title, target.pasteChecklist, 'op-paste-checklist')
      .dataset.opFocus = 'paste-checklist-' + parent.id
  }
  const save = textButton(field, target.cancelEdit ? t('Apply', '确认') : t('Add', '添加'), () => void submit('close'), 'mod-cta')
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
  if (!target.cancelEdit) {
    if (past.length) source('history', t('From history', '从历史选'), 'history')
    source('folder', t('From folder', '从目录选'), 'folder-open').disabled = !roots.length
  }
  const menuId = 'op-suggest-' + crypto.randomUUID()
  const { menu, show, hide } = taskSuggestions(line, field, menuId, close)
  const panel = line.createDiv({ cls: 'op-entry-panel' })
  input.setAttrs({ role: 'combobox', 'aria-controls': menuId, 'aria-autocomplete': 'list' })
  let active = -1
  let options: Option[] = []
  let alias = ''
  let start = -1
  let end = -1
  const stale = () => new Notice(t('This note changed or is already listed. Choose again.', '笔记已变更或已添加，请重新选择。'))
  function close() {
    hide()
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
    if ('history' in item) { void target.add([], [item.history], 'continue'); return }
    const file = item.file
    if (!live(file)) { stale(); refresh(); return }
    if (alias.length > TITLE_LIMIT) {
      new Notice(t('Shorten the display name to 160 characters.', '请将显示名称缩短至 160 个字符以内。'))
      return
    }
    editor.link(start < 0 ? 0 : start, start < 0 ? draft.text.length : end, file, alias, item.heading)
  }
  const suggest = (query: string, linking: boolean) => {
    const seen = new Set(linking ? [] : paths)
    // Preserve source priority within a match tier. Only the best tier can end the search early.
    const matches: Option[][] = [[], [], []]
    const [best] = matches
    const limit = linking ? 8 : 10
    const needle = query.trim().toLowerCase()
    const offer = (path: string, detail: string) => {
      if (seen.has(path)) return
      const search = path.toLowerCase()
      if (!linking && !search.includes(needle)) return
      const group = linking ? matches[referenceRank(search, needle)] : best
      if (!group || group.length >= limit) return
      const file = vault.getAbstractFileByPath(path)
      if (!file || (!(file instanceof TFolder) && !search.endsWith('.md'))) return
      seen.add(path)
      group.push({ file, detail })
    }
    // Prefer the folders in the sentence, then the notes it cites and their siblings.
    if (linking || needle) {
      for (const file of contents(linked)) {
        offer(file.path, t('Parent folder', '父任务目录'))
        if (best.length === limit) return best
      }
    }
    const sources = notes.length ? notes.map(file => file.path) : [folder === '/' ? 'README.md' : folder + '/README.md']
    for (const source of sources) {
      for (const path of Object.keys(metadataCache.resolvedLinks[source] ?? {})) {
        offer(path, t('Linked', '正文引用'))
        if (best.length === limit) return best
      }
    }
    if (linking || needle) {
      for (const file of contents(nearby)) {
        offer(file.path, t('Nearby', '同目录'))
        if (best.length === limit) return best
      }
    }
    for (const history of linking ? past : searchHistory(past, query)) {
      if (history.status && !(linking && history.status === 'planned')) continue
      if (linking) {
        for (const path of pathsOf(history.task)) offer(path, t('History', '历史'))
      } else {
        const task = history.task
        if (task.path && seen.has(task.path) && !task.customTitle && !task.subtasks && (!task.content || task.content.length === 1)) continue
        best.push({ history })
        for (const path of pathsOf(history.task)) seen.add(path)
      }
      if (best.length === limit) return best
    }
    for (const path of workspace.getLastOpenFiles()) {
      if (linking || folder === '/' || path.startsWith(folder + '/')) offer(path, t('Recent', '最近打开'))
    }
    if (linking) {
      for (const scope of new Set([...roots.map(root => root.path), folder, '/'])) {
        if (best.length === limit) break
        for (const path of plugin.notes.find(scope, needle, limit)) offer(path, scope === '/' ? t('Vault', '全库') : t('Folder', '所在目录'))
      }
    }
    return matches.flat().slice(0, limit)
  }

  function headings(query: string, hash: number) {
    const name = query.slice(0, hash).trim()
    if (!name) {
      const files = query.startsWith('##') || !notes.length ? vault.getMarkdownFiles() : notes
      return headingOptions(metadataCache, files, query.replace(/^##?/, ''))
    }
    const explicit = /\.md$/i.test(name) ? vault.getFileByPath(name) : null
    const files = explicit ? [explicit] : suggest(name, true).flatMap(item =>
      'file' in item && item.file instanceof TFile ? [item.file] : [])
    return headingOptions(metadataCache, files.slice(0, 1), query.slice(hash + 1))
  }

  function historyBatch() {
    const enabled = past.filter(item => !item.status)
    const prior = new Map([...(draft.selected ?? [])].map(item => [item.key, item]))
    const selected = draft.selected = new Set(enabled.filter(item => {
      const old = prior.get(item.key)
      return old && sameHistoryItem(item, old)
    }))
    const head = panel.createDiv({ cls: 'op-entry-actions' })
    head.createSpan({ text: t('History', '历史记录'), cls: 'op-entry-location' })
    const checks = new Map<HistoryItem, HTMLInputElement>()
    const all = textButton(head, '', () => {
      if (selected.size === enabled.length) selected.clear()
      else for (const item of enabled) selected.add(item)
      for (const [item, box] of checks) box.checked = selected.has(item)
      sync()
    })
    const list = panel.createDiv({ cls: 'op-entry-choices' })
    for (const item of past) {
      const row = list.createEl('label')
      const check = row.createEl('input', { type: 'checkbox' })
      check.disabled = !!item.status
      check.checked = selected.has(item)
      checks.set(item, check)
      const name = row.createSpan({ text: item.task.title })
      const paths = pathsOf(item.task)
      if (paths.length) name.createEl('small', { text: paths.join(' · ') })
      if (item.status === 'missing') row.createEl('small', { text: t('Unavailable', '失效') })
      else if (check.disabled) row.createEl('small', { text: t('Already added', '已添加') })
      else row.createEl('small', { text: dateLabel(item.day, day) })
      check.onchange = () => { if (check.checked) selected.add(item); else selected.delete(item); sync() }
    }
    const footer = panel.createDiv({ cls: 'op-entry-actions' })
    const more = textButton(footer, t('Search history…', '搜索历史…'), () => target.browse('history'))
    more.dataset.opFocus = 'more-history-' + id
    const commit = textButton(footer, '', () => void target.add([], enabled.filter(item => selected.has(item))), 'mod-cta')
    const sync = () => {
      all.disabled = !enabled.length
      all.setText(selected.size && selected.size === enabled.length ? t('Deselect all', '取消全选') : t('Select all', '全选'))
      commit.disabled = !selected.size
      commit.setText(t('Add', '添加') + ' (' + selected.size + ')')
    }
    sync()
  }

  function refresh(keepClosed = false) {
    draft.suggestionsClosed = keepClosed
    close()
    panel.empty(); menu.empty()
    save.disabled = !draft.text.trim() || !!draft.inspection
    insert.disabled = !!draft.inspection
    for (const button of sources.values()) button.hidden = !!draft.inspection
    const inspection = draft.inspection
    const atom = inspection && draft.atoms?.[inspection.index]
    if (inspection && atom) {
      inspectReference(panel, plugin, atom, inspection, next => editor.update(inspection.index, next), closeInspection)
      return
    }
    for (const [key, button] of sources) button.setAttribute('aria-pressed', String(key === draft.panel))
    if (draft.panel === 'history') { historyBatch(); return }
    if (draft.panel === 'folder') {
      const prior = draft.directory?.roots
      if (prior && (prior.length !== roots.length || roots.some(root => !prior.includes(root)))) draft.directory = undefined
      const directory = draft.directory ??= { roots, stack: [], filter: 'all', picks: new Map() }
      folderBatch(panel, app, target, roots, directory, refresh)
      return
    }
    if (keepClosed) return
    const caret = editor.caret()
    const beforeCaret = draft.text.slice(0, caret)
    const prefix = beforeCaret.endsWith(']]') ? beforeCaret.slice(0, -2) : beforeCaret
    start = prefix.lastIndexOf('[[')
    if (start <= prefix.lastIndexOf(']]') || /[\n\uFFFC]/.test(prefix.slice(start))) start = -1
    end = draft.text.startsWith(']]', caret) ? caret + 2 : caret
    if (start < 0 && (target.cancelEdit || draft.atoms?.length)) return
    const [query, ...custom] = prefix.slice(start + 2).split('|')
    alias = start < 0 ? '' : custom.join('|').trim()
    const hash = start < 0 ? -1 : query.indexOf('#')
    options = hash < 0 ? suggest(start < 0 ? draft.text : query, start >= 0) : headings(query, hash)
    if (!options.length && start < 0) return
    input.setAttribute('aria-expanded', 'true')
    if (!options.length) menu.createDiv({ cls: 'op-entry-empty', text: hash < 0
      ? t('No matching files or folders', '没有匹配的文件或目录') : t('No matching headings', '没有匹配的标题') })
    const needle = start >= 0 ? query.slice(hash + 1).replace(/^#/, '').trim().toLowerCase() : ''
    options.forEach((item, index) => {
      const row = menu.createDiv({ attr: { role: 'option', id: menuId + '-' + index, 'aria-selected': 'false' } })
      const history = 'history' in item
      drawIcon(row.createSpan({ attr: { 'aria-hidden': 'true' } }), history ? 'history' : item.heading ? 'heading' : item.file instanceof TFolder ? 'folder' : 'file-text')
      const name = row.createSpan({ cls: 'op-history-task-title' })
      const title = history ? item.history.task.title : item.title ?? item.file.name.replace(/\.md$/i, '')
      const path = history ? item.history.task.path : item.file.path
      showMatch(name, title, needle, hash >= 0)
      if (path) {
        const location = history && path.endsWith('/' + title) ? path.slice(0, -title.length - 1).replaceAll('/', ' / ') : path
        const detail = name.createEl('small')
        showMatch(detail.createEl('bdi'), location, title.toLowerCase().includes(needle) ? '' : needle)
      }
      row.createEl('small', { text: history ? dateLabel(item.history.day, day) : item.detail })
      row.onclick = () => choose(item)
    })
    show(start >= 0, !options.length, start >= 0 && hash < 0 && options.some(item => 'file' in item && item.file instanceof TFile))
    if (start >= 0 && options.length) highlight(0)
  }

  function closeInspection() {
    draft.inspection = undefined
    input.focus()
    refresh()
  }

  async function submit(entry: 'close' | 'continue') {
    if (draft.inspection) return
    if (start >= 0 && !menu.hidden && active >= 0) { choose(options[active]); return }
    if (!draft.text.trim()) return
    if (draft.atoms?.some(atom => atom.file && !live(atom.file))) { stale(); return }
    const parts = contentOf(draft)
    if (parts.some(part => part.type === 'text' && (part.text.includes('[[') || (draft.atoms?.length && part.text.includes('\n'))))) {
      new Notice(t('Choose a match for each reference and save one linked task at a time.', '请补全引用，一次保存一个带引用的任务。'))
      return
    }
    const entries: Subtask[] = parent && !target.cancelEdit && !draft.atoms?.length ? parseSubtasks(draft.text, day, Date.now())
      : [{ id: crypto.randomUUID(), ...labelOf(parts) }]
    if (!entries.length || entries.some(item => !item.title || (!item.content && item.title.length > TITLE_LIMIT))) {
      new Notice(t(`Enter 1–${TITLE_LIMIT} characters per title.`, `每项请输入 1 至 ${TITLE_LIMIT} 个字符。`))
      return
    }
    await target.add(entries, undefined, entry)
  }

  input.onclick = () => { if (!draft.panel) refresh() }
  input.onkeyup = event => { if (['ArrowLeft', 'ArrowRight', 'End', 'Home'].includes(event.key)) refresh() }
  line.onkeydown = event => {
    if (event.isComposing || event.defaultPrevented) return
    if (event.key === 'Escape' && draft.inspection) {
      event.preventDefault()
      closeInspection()
    } else if (event.key === 'Escape' && (draft.panel || !menu.hidden)) {
      event.preventDefault()
      if (draft.panel) { draft.panel = undefined; draft.selected = undefined; draft.directory = undefined; refresh(); input.focus() }
      close()
      draft.suggestionsClosed = true
    } else if (event.target === input) {
      const selected = options[active]
      // Keep the exact note when the user moves past a same-named result before typing #.
      if (event.key === '#' && start >= 0 && !menu.hidden && active > 0 && 'file' in selected
        && selected.file instanceof TFile && !selected.heading && !draft.text.slice(start, end).includes('|')) {
        event.preventDefault()
        editor.replace(start + 2, editor.caret(), selected.file.path + '#')
        return
      }
      const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown'
      const reopening = arrow && draft.suggestionsClosed
      if (reopening) refresh()
      if (!menu.hidden && options.length && arrow) {
        event.preventDefault()
        const delta = event.key === 'ArrowUp' ? -1 : 1
        highlight(reopening || active < 0 ? delta > 0 ? 0 : options.length - 1 : (active + delta + options.length) % options.length)
      } else if (event.key === 'Enter' && !(parent && !target.cancelEdit && event.shiftKey)) {
        event.preventDefault()
        if (!menu.hidden && active >= 0) choose(options[active])
        else void submit('continue')
      }
    }
  }
  refresh(draft.suggestionsClosed)
  return close
}
