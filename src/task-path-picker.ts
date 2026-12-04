import { type App, prepareFuzzySearch, Scope, SuggestModal, TFolder, type TAbstractFile, Vault } from 'obsidian'
import { UI_ICONS } from './catalog.ts'
import { RECENT_DAYS } from './recent-links.ts'
import { t } from './locale.ts'
import { displayCategory, displayFileTitle, drawIcon, iconButton, textButton } from './ui.ts'

function taskParentPath(root: string | null, path: string | null) {
  if (!root || !path || (root !== '/' && !path.startsWith(root + '/'))) return ''
  const relative = root === '/' ? path : path.slice(root.length + 1)
  return relative.split('/').slice(0, -1).join(' / ')
}

function displayName(file: TAbstractFile) {
  return file instanceof TFolder ? file.name : displayFileTitle(file.name.replace(/\.md$/i, ''))
}

export type RecentEntry = { path: string; detail?: string }

type Options = {
  excluded?: string[]
  plannedTasks?: () => readonly { path: string | null }[] | undefined
  batch?: { module: string; submit: (paths: string[]) => void }
  folderAction?: string
  actions?: (query: string) => { label: string; run: () => void }[]
  /** Listed above the folder's contents while the query is empty, in the root and in the folder it opened in. */
  recent?: { today: RecentEntry[]; earlier: RecentEntry[] }
  /** A folder under the root to open in. A missing one falls back to the root. */
  start?: string
  /** Each folder the user moves to. */
  onNavigate?: (path: string) => void
}

type Group = 'today' | 'earlier' | 'browse'
type Entry = { file: TAbstractFile; group?: Group; first?: boolean; detail?: string }

const GROUP_NAMES: Record<Group, () => string> = {
  today: () => t('Today', '今天'),
  earlier: () => t('Last ' + RECENT_DAYS + ' days', '最近 ' + RECENT_DAYS + ' 天'),
  browse: () => t('All', '全部'),
}

const SEARCH_LIMIT = 100
let pickers = 0

export class TaskPathPicker extends SuggestModal<Entry> {
  private current: string
  private readonly opened: string
  private readonly excluded: Set<string>
  private readonly navigation: HTMLElement
  private readonly limitNotice: HTMLElement
  private readonly collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  private readonly selected = new Set<TAbstractFile>()
  private plannedRows?: readonly { path: string | null }[]
  private readonly plannedFiles = new Set<TAbstractFile>()
  private refreshBatch?: () => void
  private controlScope?: Scope
  private readonly groupId = 'op-path-group-' + ++pickers

  constructor(app: App, private root: string, private choose: (path: string) => void, private options: Options = {}) {
    super(app)
    const start = options.start
    const inside = start && (root === '/' ? start !== '/' : start.startsWith(root + '/'))
    this.current = this.opened = inside && app.vault.getFolderByPath(start) ? start : root
    this.excluded = new Set(options.excluded)
    this.containerEl.addClass('op-path-picker')
    this.navigation = this.modalEl.createDiv({ cls: 'op-path-nav' })
    this.limitNotice = this.modalEl.createDiv({ cls: 'op-path-limit', attr: { role: 'status' } })
    this.resultContainerEl.before(this.navigation, this.limitNotice)
    this.setPlaceholder(t('Search by name, problem number or path', '搜任务名、题号或路径'))
    this.emptyStateText = t('No matching folders or files.', '没有匹配的目录或文件。')
    this.reconcileSelection()
    this.renderNavigation()
    const actions = options.actions
    if (actions) {
      const footer = this.modalEl.createDiv({ cls: 'op-path-actions' })
      this.resultContainerEl.after(footer)
      const update = () => {
        footer.empty()
        for (const action of actions(this.inputEl.value.trim())) {
          textButton(footer, action.label, () => { this.close(); action.run() })
        }
      }
      this.inputEl.addEventListener('input', update)
      update()
    }
    if (options.batch) this.prepareBatch(options.batch)
  }

  private prepareBatch(batch: NonNullable<Options['batch']>) {
    this.containerEl.addClass('op-batch-picker')
    // SuggestModal consumes Enter at the window before a focused button or summary receives it.
    const controls = this.controlScope = new Scope(this.scope)
    controls.register([], 'Enter', () => true)
    this.modalEl.addEventListener('focusin', event => {
      if ((event.target as HTMLElement).matches('button, summary')) this.app.keymap.pushScope(controls)
    })
    this.modalEl.addEventListener('focusout', () => this.app.keymap.popScope(controls))
    const footer = this.modalEl.createDiv({ cls: 'op-batch-footer' })
    const details = footer.createEl('details')
    const summary = details.createEl('summary')
    const list = details.createEl('ul')
    const submit = () => {
      this.reconcileSelection()
      if (!this.selected.size) { this.updatePlan(); return }
      this.close()
      batch.submit([...this.selected].map(file => file.path))
    }
    const commit = textButton(footer, '', submit, 'op-batch-submit mod-cta')
    commit.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter')
    this.scope.register(['Mod'], 'Enter', () => { submit(); return false })
    this.refreshBatch = () => {
      const count = this.selected.size
      summary.setText(t(`${count} selected`, `已选 ${count} 项`))
      commit.setText(t(`Add to ${batch.module} (${count})`, `加入 ${batch.module} (${count})`))
      commit.disabled = !count
      const actions = this.modalEl.querySelector<HTMLElement>('.op-path-actions')
      if (actions) actions.hidden = count > 0
      list.empty()
      for (const file of this.selected) {
        const path = file.path
        const item = list.createEl('li')
        item.createSpan({ text: this.root === '/' ? path : path.slice(this.root.length + 1) })
        iconButton(item, 'x', t('Remove · ', '移除 · ') + path, () => {
          this.toggleFile(file)
          summary.focus()
        })
      }
    }
    this.reconcileSelection()
    this.refreshBatch()
  }

  private reconcileSelection() {
    const rows = this.options.plannedTasks?.()
    if (rows !== this.plannedRows) {
      this.plannedRows = rows
      this.plannedFiles.clear()
      for (const row of rows ?? []) {
        const file = row.path && this.app.vault.getAbstractFileByPath(row.path)
        if (file) this.plannedFiles.add(file)
      }
    }
    for (const file of this.selected) {
      if (this.alreadyPlanned(file) || !this.canSelect(file)) this.selected.delete(file)
    }
  }

  private alreadyPlanned(file: TAbstractFile) {
    return (file instanceof TFolder ? !!this.options.batch : file.path.toLowerCase().endsWith('.md'))
      && (this.plannedFiles.has(file) || !!this.plannedRows?.some(row => row.path === file.path))
  }

  private canSelect(file: TAbstractFile) {
    return (!this.options.batch || file instanceof TFolder || file.path.toLowerCase().endsWith('.md'))
      && (this.root === '/' || file.path.startsWith(this.root + '/'))
      && this.app.vault.getAbstractFileByPath(file.path) === file
  }

  updatePlan() {
    this.reconcileSelection()
    this.refreshBatch?.()
    this.renderNavigation()
    this.inputEl.dispatchEvent(new Event('input', { bubbles: true }))
  }

  private toggleFile(file: TAbstractFile) {
    this.reconcileSelection()
    if (this.alreadyPlanned(file) || !this.canSelect(file)) { this.updatePlan(); return }
    const path = file.path
    if (!this.selected.delete(file)) this.selected.add(file)
    const result = this.resultContainerEl.querySelector<HTMLElement>('[data-path="' + CSS.escape(path) + '"]')
    if (result) this.paintCheck(result, file)
    this.refreshBatch?.()
    if (path === this.current) this.renderNavigation()
  }

  private paintCheck(row: HTMLElement, file: TAbstractFile) {
    const check = row.querySelector<HTMLElement>('.op-path-check')
    if (!check) return
    const already = this.alreadyPlanned(file)
    const checked = already || this.selected.has(file)
    check.setAttribute('aria-checked', String(checked))
    check.setAttribute('aria-disabled', String(already))
    drawIcon(check, checked ? 'square-check' : 'square', 'check-square')
  }

  private navigate(path: string) {
    this.current = path
    this.options.onNavigate?.(path)
    this.renderNavigation()
    this.inputEl.value = ''
    this.inputEl.dispatchEvent(new Event('input', { bubbles: true }))
    this.inputEl.focus()
    this.resultContainerEl.scrollTop = 0
  }

  private renderNavigation() {
    this.navigation.empty()
    const trail = this.navigation.createDiv({ cls: 'op-path-trail', attr: { role: 'navigation', 'aria-label': t('Folder path', '目录路径') } })
    const crumb = (path: string, name: string) => {
      if (trail.childElementCount) drawIcon(trail.createSpan({ attr: { 'aria-hidden': 'true' } }), UI_ICONS.next)
      const el = path === this.current ? trail.createSpan({ text: name, attr: { 'aria-current': 'location' } })
        : textButton(trail, name, () => this.navigate(path))
      el.title = path
    }
    crumb(this.root, displayCategory({ folder: this.root }))
    let path = this.root === '/' ? '' : this.root
    for (const part of this.current.slice(path.length).split('/').filter(Boolean)) {
      path = path ? path + '/' + part : part
      crumb(path, part)
    }
    if (this.current === this.root || this.excluded.has(this.current)) return
    const label = this.options.folderAction ?? t('Use this folder as task', '选此目录为任务')
    if (this.options.batch) {
      const folder = this.app.vault.getFolderByPath(this.current)
      if (!folder) return
      const planned = this.alreadyPlanned(folder)
      const selected = this.selected.has(folder)
      const button = textButton(this.navigation, planned ? t('Already in plan', '已在计划中')
        : selected ? t('Deselect this folder', '取消选择此目录') : label, () => {
        this.toggleFile(folder)
        this.navigation.querySelector<HTMLButtonElement>('.op-path-use')?.focus()
      }, 'op-path-use')
      button.disabled = planned
      button.setAttribute('aria-pressed', String(selected || planned))
    } else {
      textButton(this.navigation, label, () => {
        this.close()
        this.choose(this.current)
      }, 'op-path-use')
    }
  }

  private recentEntries(): Entry[] {
    const recent = this.options.recent
    if (!recent || (this.current !== this.root && this.current !== this.opened)) return []
    const seen = new Set<string>()
    const entries: Entry[] = []
    for (const group of ['today', 'earlier'] as const) {
      let first = true
      for (const { path, detail } of recent[group]) {
        const file = this.app.vault.getAbstractFileByPath(path)
        if (!file || seen.has(path) || this.excluded.has(path)) continue
        seen.add(path)
        entries.push({ file, group, first, detail })
        first = false
      }
    }
    return entries
  }

  getSuggestions(query: string): Entry[] {
    const folder = this.current === '/' ? this.app.vault.getRoot() : this.app.vault.getFolderByPath(this.current)
    const needle = query.trim()
    if (!folder || !needle) this.limitNotice.empty()
    if (!folder) return []
    const compare = (a: TAbstractFile, b: TAbstractFile) =>
      Number(b instanceof TFolder) - Number(a instanceof TFolder) || this.collator.compare(a.path, b.path)
    // A selected folder stays browsable so its children can still be chosen independently.
    const available = (file: TAbstractFile) => file instanceof TFolder || (!this.excluded.has(file.path)
      && (!this.options.batch || file.path.toLowerCase().endsWith('.md')))
    if (!needle) {
      const recent = this.recentEntries()
      const children = folder.children.filter(available).sort(compare)
      if (!recent.length) return children.map(file => ({ file }))
      return [...recent, ...children.map((file, i) => ({ file, group: 'browse' as const, first: i === 0 }))]
    }
    const fuzzy = prepareFuzzySearch(needle)
    const number = /^\d+$/.test(needle) ? Number(needle) : null
    const hits: { file: TAbstractFile; score: number }[] = []
    Vault.recurseChildren(folder, file => {
      if (file === folder || !available(file)) return
      const title = displayName(file)
      const exactNumber = number !== null && title.startsWith(number + ' · ')
      const name = fuzzy(title)
      const match = name ?? fuzzy(file.path)
      if (exactNumber) hits.push({ file, score: Infinity })
      else if (match) hits.push({ file, score: (name ? 100 : 0) + match.score })
    })
    hits.sort((a, b) => b.score - a.score || compare(a.file, b.file))
    this.limitNotice.setText(hits.length > SEARCH_LIMIT
      ? t(`Showing the first ${SEARCH_LIMIT} matches. Narrow your search to see more.`, `仅显示前 ${SEARCH_LIMIT} 个匹配项。请缩小搜索范围以查看其他结果。`)
      : '')
    return hits.slice(0, SEARCH_LIMIT).map(hit => ({ file: hit.file }))
  }

  renderSuggestion({ file, group, first, detail }: Entry, el: HTMLElement) {
    el.dataset.path = file.path
    // A recent task is chosen as it is, even a linked folder, so it shows no way into it.
    const directory = file instanceof TFolder && (!group || group === 'browse')
    el.addClass('op-path-result')
    if (group) {
      const id = this.groupId + '-' + group
      el.dataset.group = group
      el.setAttribute('aria-describedby', id)
      // A heading is not a row, so arrows and clicks skip it. The chooser appends each row before drawing it today;
      // should a row be drawn first, the heading follows once the list is filled.
      const place = () => {
        const list = el.parentElement
        if (!list || el.previousElementSibling?.id === id) return
        el.before(list.createDiv({ cls: 'op-path-group', text: GROUP_NAMES[group](), attr: { id, role: 'heading', 'aria-level': '2' } }))
      }
      if (first) {
        if (el.parentElement) place()
        else queueMicrotask(place)
      }
    }
    if (this.options.batch && !directory) {
      el.createSpan({ cls: 'op-path-check', attr: { role: 'checkbox', 'aria-label': displayName(file) } })
      this.paintCheck(el, file)
    } else drawIcon(el.createSpan({ attr: { 'aria-hidden': 'true' } }), file instanceof TFolder ? UI_ICONS.folder : UI_ICONS.file)
    const text = el.createDiv()
    text.createDiv({ text: displayName(file) })
    const parent = this.options.plannedTasks && !directory && this.root !== file.parent?.path
      ? (this.root === '/' ? file.path : file.path.slice(this.root.length + 1))
      : taskParentPath(group && group !== 'browse' ? this.root : this.current, file.path)
    const already = this.alreadyPlanned(file)
    const context = [parent, detail, already ? t('Already in plan', '已在计划中') : ''].filter(Boolean).join(' · ')
    if (context) text.createDiv({ cls: 'op-path-context', text: context })
    if (directory) drawIcon(el.createSpan({ attr: { 'aria-hidden': 'true' } }), UI_ICONS.next)
  }

  selectSuggestion(entry: Entry, event: MouseEvent | KeyboardEvent) {
    if (entry.file instanceof TFolder && (!entry.group || entry.group === 'browse')) this.navigate(entry.file.path)
    else if (this.options.plannedTasks && (this.alreadyPlanned(entry.file) || !this.canSelect(entry.file))) this.updatePlan()
    else if (this.options.batch) this.toggleFile(entry.file)
    else super.selectSuggestion(entry, event)
  }

  onChooseSuggestion({ file }: Entry) { this.choose(file.path) }

  onClose() {
    if (this.controlScope) this.app.keymap.popScope(this.controlScope)
    super.onClose()
  }
}
