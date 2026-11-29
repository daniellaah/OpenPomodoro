import { type App, FuzzySuggestModal } from 'obsidian'
import { t } from './locale.ts'

export class CategoryPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private paths: () => string[], private choose: (folder: string) => void, private dismissed: () => void = () => {}) {
    super(app)
    this.setPlaceholder(t('Choose a module folder', '选择模块目录'))
    this.emptyStateText = t('No matching folders.', '没有匹配的目录。')
  }

  getItems() { return this.paths() }

  getItemText(path: string) { return path === '/' ? t('Vault root (/)', '仓库根目录（/）') : path }
  renderSuggestion(match: { item: string }, el: HTMLElement) {
    const path = match.item
    const parts = path.split('/')
    el.createSpan({ text: path && path !== '/' ? parts.pop() : this.getItemText(path) })
    if (parts.length && parts.join('/')) el.createDiv({ cls: 'op-hint', text: parts.join('/') })
  }
  onChooseItem(path: string) { this.choose(path) }
  onClose() { super.onClose(); this.dismissed() }
}
