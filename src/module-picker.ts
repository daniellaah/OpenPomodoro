import { type App, FuzzySuggestModal, type FuzzyMatch, TFolder } from 'obsidian'
import { UI_ICONS } from './catalog.ts'
import { t } from './locale.ts'
import { TITLE_LIMIT } from './model.ts'
import { allowPickerControls, displayCategory, drawIcon, iconButton, inFlight, renderFolderTrail, textButton } from './ui.ts'

type ModuleChoice = { folder: string | null; name?: string }
export type PlannedFolder = 'visible' | { restore: () => void }
const group = ({ name, folder }: ModuleChoice) => name ? 'history' : folder === null ? 'other' : 'folder'

export class CategoryPicker extends FuzzySuggestModal<ModuleChoice> {
  private readonly releaseControls = allowPickerControls(this, 'button, .op-module-budget input')
  private current = '/'
  private readonly navigation: HTMLElement
  private readonly collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

  constructor(app: App, private planned: ReadonlyMap<string, PlannedFolder>, private history: string[], private minutes: number,
    private choose: (folder: string | null, title: string, minutes: number) => void,
    private removeHistory: (name: string) => Promise<boolean>, private dismissed: () => void) {
    super(app)
    // Every direct child must be reachable, even when the level exceeds the host's default limit.
    this.limit = Infinity
    this.setPlaceholder(t('Add a planned module', '添加计划模块'))
    this.navigation = this.modalEl.createDiv({ cls: 'op-path-nav' })
    this.resultContainerEl.before(this.navigation)
    this.renderNavigation()
  }

  private renderNavigation() {
    this.navigation.empty()
    const trail = renderFolderTrail(this.app, this.navigation, '/', this.current, path => this.navigate(path))
    const planned = this.planned.get(this.current)
    const label = planned === 'visible' ? t('Already in plan', '已在计划中')
      : planned ? t('Restore to today’s plan', '恢复到今日计划') : t('Use this folder as module', '以当前目录为模块')
    textButton(this.navigation, label, () => {
      if (!planned) return this.onChooseItem({ folder: this.current })
      if (planned === 'visible') return
      this.close()
      planned.restore()
    }, 'op-path-use').disabled = planned === 'visible'
    trail.scrollLeft = trail.scrollWidth
  }

  private navigate(path: string) {
    this.current = path
    this.renderNavigation()
    this.inputEl.value = ''
    this.inputEl.dispatchEvent(new Event('input', { bubbles: true }))
    this.inputEl.focus()
    this.resultContainerEl.scrollTop = 0
  }

  getItems(): ModuleChoice[] {
    const parent = this.app.vault.getFolderByPath(this.current)
    const folders = (parent?.children ?? []).filter(file => file instanceof TFolder)
      .sort((a, b) => this.collator.compare(a.name, b.name))
      .map(file => ({ folder: file.path }))
    if (this.current !== '/') return folders
    const history = this.history.map(name => ({ folder: null, name }))
    // Show folders first when browsing, but keep history ahead of same-name search matches.
    return this.inputEl.value ? [...history, ...folders, { folder: null }] : [...folders, ...history, { folder: null }]
  }
  getSuggestions(query: string) {
    this.emptyStateText = query ? t('No matching modules.', '没有匹配的模块。') : t('No subfolders.', '没有子目录。')
    // Keep the best fuzzy match first and preserve the ranking within each group.
    const groups = new Map<string, FuzzyMatch<ModuleChoice>[]>()
    for (const match of super.getSuggestions(query)) {
      const key = group(match.item)
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(match)
    }
    return [...groups.values()].flat()
  }
  getItemText({ folder, name }: ModuleChoice) {
    return name ?? displayCategory(this.app, { folder })
  }
  renderSuggestion(match: FuzzyMatch<ModuleChoice>, el: HTMLElement) {
    const { name, folder } = match.item
    el.title = name ?? folder ?? t('Other', '其他')
    el.addClass('op-module-' + group(match.item))
    if (folder) {
      el.addClass('op-path-result')
      drawIcon(el.createSpan({ attr: { 'aria-hidden': 'true' } }), UI_ICONS.folder)
      el.createSpan({ text: displayCategory(this.app, match.item) })
      drawIcon(el.createSpan({ attr: { 'aria-hidden': 'true' } }), UI_ICONS.next)
      return
    }
    if (!name) return el.setText(displayCategory(this.app, match.item))
    const caption = el.createSpan({ text: name })
    caption.createSpan({ cls: 'op-module-history-label', text: t('History', '历史') })
    const remove = iconButton(el, 'x', t('Remove from history · ', '从历史中移除 · ') + name, event => {
      event.stopPropagation()
      inFlight(remove, async () => {
        if (!await this.removeHistory(name)) return
        this.history = this.history.filter(item => item !== name)
        if (!this.modalEl.isConnected) return
        this.inputEl.dispatchEvent(new Event('input', { bubbles: true }))
        if (!this.modalEl.hasClass('op-module-chosen')) this.inputEl.focus()
      })
    }, 'op-module-history-remove')
  }

  // Keep the chooser open while the user sets the selected module's budget.
  selectSuggestion({ item }: FuzzyMatch<ModuleChoice>, event: MouseEvent | KeyboardEvent) {
    // Clicking the budget heading can return Enter to the hidden suggestion list.
    const form = this.modalEl.querySelector<HTMLFormElement>('.op-module-budget')
    if (form) {
      if (event.type === 'keydown') form.requestSubmit()
      return
    }
    if (item.folder) this.navigate(item.folder)
    else this.onChooseItem(item)
  }
  onChooseItem({ folder, name: previousName }: ModuleChoice) {
    const form = this.modalEl.createEl('form', { cls: 'op-module-budget' })
    this.modalEl.addClass('op-module-chosen')
    form.createEl('strong', { text: previousName ?? displayCategory(this.app, { folder }) })
    const name = folder === null && !previousName ? form.createEl('label', { text: t('Other module name', '其他模块名称') })
      .createEl('input', { type: 'text', attr: { required: '', maxlength: TITLE_LIMIT, 'aria-label': t('Other module name', '其他模块名称') } }) : undefined
    const label = t('Budget (m)', '预算（m）')
    const budget = form.createEl('label', { text: label }).createEl('input', {
      type: 'number', attr: { min: 0, max: 1440, step: 1, required: '', 'aria-label': label },
    })
    budget.value = String(this.minutes)
    const buttons = form.createDiv({ cls: 'modal-button-container' })
    textButton(buttons, t('Back', '返回'), () => {
      this.modalEl.removeClass('op-module-chosen')
      form.remove()
      this.inputEl.focus()
    })
    buttons.createEl('button', { cls: 'mod-cta', text: t('Add module', '添加模块'), attr: { type: 'submit' } })
    form.onsubmit = e => {
      e.preventDefault()
      const title = name?.value.trim() ?? previousName ?? ''
      if (name && !title) { name.focus(); return }
      this.close()
      this.choose(folder, title, budget.valueAsNumber)
    }
    const first = name ?? budget
    first.focus()
    if (!name) budget.select()
  }
  onClose() {
    this.releaseControls()
    super.onClose()
    this.dismissed()
  }
}
