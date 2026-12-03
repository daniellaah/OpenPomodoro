import { type App, FuzzySuggestModal, type FuzzyMatch } from 'obsidian'
import { t } from './locale.ts'
import { TITLE_LIMIT } from './model.ts'
import { displayCategory, textButton } from './ui.ts'

type ModuleChoice = { folder: string | null }

export class CategoryPicker extends FuzzySuggestModal<ModuleChoice> {
  constructor(app: App, private paths: () => string[], private minutes: number,
    private choose: (folder: string | null, title: string, minutes: number) => void, private dismissed: () => void) {
    super(app)
    this.setPlaceholder(t('Add a planned module', '添加计划模块'))
    this.emptyStateText = t('No matching folders.', '没有匹配的目录。')
  }

  getItems(): ModuleChoice[] { return [...this.paths().map(folder => ({ folder })), { folder: null }] }
  getItemText({ folder: path }: ModuleChoice) { return path === null ? t('Other', '其他') : path === '/' ? t('Vault root (/)', '仓库根目录（/）') : path }
  renderSuggestion(match: FuzzyMatch<ModuleChoice>, el: HTMLElement) {
    el.setText(displayCategory(match.item))
    el.title = match.item.folder ?? t('Other', '其他')
  }

  // Keep the chooser open while the user sets the selected module's budget.
  selectSuggestion(match: FuzzyMatch<ModuleChoice>, event: MouseEvent | KeyboardEvent) {
    const form = this.modalEl.querySelector<HTMLFormElement>('.op-module-budget')
    if (!form) this.onChooseItem(match.item)
    else if (event.type === 'keydown') {
      const active = form.ownerDocument.activeElement
      if (active?.tagName === 'BUTTON') (active as HTMLButtonElement).click()
      else form.requestSubmit()
    }
  }
  onChooseItem({ folder }: ModuleChoice) {
    const form = this.modalEl.createEl('form', { cls: 'op-module-budget' })
    this.modalEl.addClass('op-module-chosen')
    form.createEl('strong', { text: displayCategory({ folder }) })
    const name = folder === null ? form.createEl('label', { text: t('Other module name', '其他模块名称') })
      .createEl('input', { type: 'text', attr: { required: '', maxlength: TITLE_LIMIT, 'aria-label': t('Other module name', '其他模块名称') } }) : undefined
    const label = t('Budget (minutes)', '预算（分钟）')
    const budget = form.createEl('label', { text: label }).createEl('input', {
      type: 'number', attr: { min: 1, max: 1440, step: 1, required: '', 'aria-label': label },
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
      const title = name?.value.trim() ?? ''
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
