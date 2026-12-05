import { type App, FuzzySuggestModal } from 'obsidian'
import { isGapLabel, MAX_GAP_LABELS } from './activity-types.ts'
import { RECORD_TYPES, typeName } from './catalog.ts'
import { t } from './locale.ts'
import type OpenPomodoro from './main.ts'
import { gapLabelDefaults, type Settings } from './model.ts'
import { row, type SettingRow } from './settings-row.ts'

class GapLabelPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private selected: string[], private choose: (id: string) => void) {
    super(app)
    this.setPlaceholder(t('Search labels', '搜索标签'))
  }

  getItems() { return RECORD_TYPES.map(type => type.id).filter(id => isGapLabel(id) && !this.selected.includes(id)) }
  getItemText(id: string) { return typeName(id) }
  onChooseItem(id: string) { this.choose(id) }
}

export class GapLabelSettings {
  private writes = Promise.resolve()
  private indexedLabels: string[] = []

  constructor(private readonly plugin: OpenPomodoro) {}

  rowsChanged(settings?: Settings) {
    const labels = settings ? gapLabelDefaults(settings) : []
    return labels.length !== this.indexedLabels.length || labels.some((id, i) => id !== this.indexedLabels[i])
  }

  // Apply each edit to the last saved order, including clicks made during a write.
  private editGapLabels(edit: (labels: string[]) => string[]) {
    this.writes = this.writes.then(async () => {
      const current = gapLabelDefaults(this.plugin.store!.state.settings)
      const next = edit(current)
      if (next !== current) await this.plugin.act({ type: 'settings', value: { gapLabelDefaults: next } })
    })
  }

  rows(settings?: Settings): SettingRow[] {
    const labels = settings ? gapLabelDefaults(settings) : []
    this.indexedLabels = labels
    if (!settings) return []

    const move = (id: string, step: number) => this.editGapLabels(current => {
      const from = current.indexOf(id)
      const to = from + step
      if (from < 0 || to < 0 || to >= current.length) return current
      const next = [...current]
      next.splice(from, 1)
      next.splice(to, 0, id)
      return next
    })
    return [
      row(t('Default gap labels', '默认空档标签'), undefined, setting => {
        setting.setHeading().addButton(button => button.setButtonText(t('Add label', '添加标签'))
          .setDisabled(labels.length >= MAX_GAP_LABELS).onClick(() => {
            new GapLabelPicker(this.plugin.app, labels, id => this.editGapLabels(current =>
              current.length >= MAX_GAP_LABELS || current.includes(id) ? current : [...current, id])).open()
          }))
      }),
      ...labels.map((id, i) => row((i + 1) + ' · ' + typeName(id), undefined, setting => {
        const name = ' · ' + typeName(id)
        setting.addExtraButton(button => button.setIcon('arrow-up').setTooltip(t('Move up', '上移') + name)
          .setDisabled(i === 0).onClick(() => move(id, -1)))
        setting.addExtraButton(button => button.setIcon('arrow-down').setTooltip(t('Move down', '下移') + name)
          .setDisabled(i === labels.length - 1).onClick(() => move(id, 1)))
        setting.addExtraButton(button => button.setIcon('x').setTooltip(t('Remove', '移除') + name)
          .onClick(() => this.editGapLabels(current => current.filter(label => label !== id))))
      })),
    ]
  }
}
