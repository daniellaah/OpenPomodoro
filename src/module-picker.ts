import { type App, FuzzySuggestModal, type FuzzyMatch } from 'obsidian'
import { t } from './locale.ts'
import { TITLE_LIMIT } from './model.ts'
import { displayCategory, iconButton, inFlight, textButton } from './ui.ts'

type ModuleChoice = { folder: string | null; name?: string }
const group = ({ name, folder }: ModuleChoice) => name ? 'history' : folder === null ? 'other' : 'folder'

export class CategoryPicker extends FuzzySuggestModal<ModuleChoice> {
  constructor(app: App, private paths: () => string[], private history: string[], private minutes: number,
    private choose: (folder: string | null, title: string, minutes: number) => void,
    private removeHistory: (name: string) => Promise<boolean>, private dismissed: () => void) {
    super(app)
    this.setPlaceholder(t('Add a planned module', '添加计划模块'))
    this.emptyStateText = t('No matching modules.', '没有匹配的模块。')
  }

  getItems(): ModuleChoice[] {
    const history = this.history.map(name => ({ folder: null, name }))
    // Reserve room for folders and Other before applying the host's result limit.
    return [...history.slice(0, 3), ...this.paths().map(folder => ({ folder })), { folder: null }, ...history.slice(3)]
  }
  getSuggestions(query: string) {
    // Keep the best fuzzy match first and preserve the ranking within each group.
    const groups = new Map<string, FuzzyMatch<ModuleChoice>[]>()
    for (const match of super.getSuggestions(query).slice(0, this.limit)) {
      const key = group(match.item)
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(match)
    }
    return [...groups.values()].flat()
  }
  getItemText({ folder, name }: ModuleChoice) {
    if (folder === null) return name ?? t('Other', '其他')
    return folder === '/' ? t('Vault root (/)', '仓库根目录（/）') : folder
  }
  renderSuggestion(match: FuzzyMatch<ModuleChoice>, el: HTMLElement) {
    const { name, folder } = match.item
    el.title = name ?? folder ?? t('Other', '其他')
    el.addClass('op-module-' + group(match.item))
    if (!name) return el.setText(displayCategory(match.item))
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
  selectSuggestion(match: FuzzyMatch<ModuleChoice>, event: MouseEvent | KeyboardEvent) {
    // Obsidian routes Enter here even when a button inside the picker has focus.
    const button = this.modalEl.querySelector<HTMLButtonElement>('button:focus')
    const form = this.modalEl.querySelector<HTMLFormElement>('.op-module-budget')
    if (event.type === 'keydown' && button) button.click()
    else if (!form) this.onChooseItem(match.item)
    else if (event.type === 'keydown') form.requestSubmit()
  }
  onChooseItem({ folder, name: previousName }: ModuleChoice) {
    const form = this.modalEl.createEl('form', { cls: 'op-module-budget' })
    this.modalEl.addClass('op-module-chosen')
    form.createEl('strong', { text: previousName ?? displayCategory({ folder }) })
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
  onClose() { super.onClose(); this.dismissed() }
}
