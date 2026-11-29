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
    el.setText(path.split('/').at(-1) || this.getItemText(path))
  }
  onChooseItem(path: string) { this.choose(path) }
  onClose() { super.onClose(); this.dismissed() }
}
