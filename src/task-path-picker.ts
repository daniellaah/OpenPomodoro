import { type App, prepareFuzzySearch, SuggestModal, TFolder, type TAbstractFile, Vault } from 'obsidian'
import { UI_ICONS } from './catalog.ts'
import { t } from './locale.ts'
import { displayCategory, displayFileTitle, drawIcon, textButton } from './ui.ts'

function taskParentPath(root: string | null, path: string | null) {
  if (!root || !path || (root !== '/' && !path.startsWith(root + '/'))) return ''
  const relative = root === '/' ? path : path.slice(root.length + 1)
  return relative.split('/').slice(0, -1).join(' / ')
}

function displayName(file: TAbstractFile) {
  return file instanceof TFolder ? file.name : displayFileTitle(file.name.replace(/\.md$/i, ''))
}

type Options = {
  excluded?: string[]
  folderAction?: string
  initialQuery?: string
  actions?: (query: string) => { label: string; run: () => void }[]
}

export class TaskPathPicker extends SuggestModal<TAbstractFile> {
  private current: string
  private readonly excluded: Set<string>
  private readonly navigation: HTMLElement
  private readonly collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

  constructor(app: App, private root: string, private choose: (path: string) => void, private options: Options = {}) {
    super(app)
    this.current = root
    this.excluded = new Set(options.excluded)
    this.containerEl.addClass('op-path-picker')
    this.navigation = this.resultContainerEl.ownerDocument.createElement('div')
    this.navigation.className = 'op-path-nav'
    this.resultContainerEl.before(this.navigation)
    this.setPlaceholder(t('Search by name, problem number or path', '搜任务名、题号或路径'))
    this.emptyStateText = t('No matching folders or files.', '没有匹配的目录或文件。')
    this.inputEl.value = options.initialQuery ?? ''
    this.renderNavigation()
    const actions = options.actions
    if (actions) {
      const footer = this.navigation.ownerDocument.createElement('div')
      footer.className = 'op-path-actions'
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
  }

  onOpen() {
    super.onOpen()
    if (this.options.initialQuery) this.inputEl.select()
  }

  private navigate(path: string) {
    this.current = path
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
    crumb(this.root, this.root === '/' ? displayCategory({ folder: '/' }) : this.root)
    let path = this.root === '/' ? '' : this.root
    for (const part of this.current.slice(path.length).split('/').filter(Boolean)) {
      path = path ? path + '/' + part : part
      crumb(path, part)
    }
    if (this.current !== this.root && !this.excluded.has(this.current)) {
      textButton(this.navigation, this.options.folderAction ?? t('Use this folder as task', '选此目录为任务'), () => {
        this.close()
        this.choose(this.current)
      }, 'op-path-use')
    }
  }

  getSuggestions(query: string): TAbstractFile[] {
    const folder = this.current === '/' ? this.app.vault.getRoot() : this.app.vault.getFolderByPath(this.current)
    if (!folder) return []
    const compare = (a: TAbstractFile, b: TAbstractFile) =>
      Number(b instanceof TFolder) - Number(a instanceof TFolder) || this.collator.compare(a.path, b.path)
    // A selected folder stays browsable so its children can still be chosen independently.
    const available = (file: TAbstractFile) => file instanceof TFolder || !this.excluded.has(file.path)
    const needle = query.trim()
    if (!needle) return folder.children.filter(available).sort(compare)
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
    return hits.slice(0, 100).map(hit => hit.file)
  }

  renderSuggestion(file: TAbstractFile, el: HTMLElement) {
    el.dataset.path = file.path
    const directory = file instanceof TFolder
    el.addClass('op-path-result')
    drawIcon(el.createSpan({ attr: { 'aria-hidden': 'true' } }), directory ? UI_ICONS.folder : UI_ICONS.file)
    const text = el.createDiv()
    text.createDiv({ text: displayName(file) })
    const parent = taskParentPath(this.current, file.path)
    if (parent) text.createDiv({ cls: 'op-path-context', text: parent })
    if (directory) drawIcon(el.createSpan({ attr: { 'aria-hidden': 'true' } }), UI_ICONS.next)
  }

  selectSuggestion(file: TAbstractFile, event: MouseEvent | KeyboardEvent) {
    if (file instanceof TFolder) this.navigate(file.path)
    else super.selectSuggestion(file, event)
  }

  onChooseSuggestion(file: TAbstractFile) { this.choose(file.path) }
}
