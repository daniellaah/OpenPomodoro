import { type App, FuzzySuggestModal } from 'obsidian'
import { t } from './locale.ts'
import { displayCategory } from './ui.ts'

export class CategoryPicker extends FuzzySuggestModal<{ folder: string | null }> {
  constructor(app: App, private paths: () => string[], private choose: (folder: string | null) => void, private dismissed: () => void = () => {}) {
    super(app)
    this.setPlaceholder(t('Add a planned module', '添加计划模块'))
    this.emptyStateText = t('No matching folders.', '没有匹配的目录。')
  }

  getItems(): { folder: string | null }[] { return [...this.paths().map(folder => ({ folder })), { folder: null }] }

  getItemText({ folder: path }: { folder: string | null }) { return path === null ? t('Other', '其他') : path === '/' ? t('Vault root (/)', '仓库根目录（/）') : path }
  renderSuggestion(match: { item: { folder: string | null } }, el: HTMLElement) {
    const path = match.item.folder
    el.setText(displayCategory({ folder: path }))
    el.title = path ?? t('Other', '其他')
  }
  onChooseItem(item: { folder: string | null }) { this.choose(item.folder) }
  onClose() { super.onClose(); this.dismissed() }
}
