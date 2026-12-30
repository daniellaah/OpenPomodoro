import type { App } from 'obsidian'
import { folderSearch } from './folder-search.ts'
import { t } from './locale.ts'
import { MINUTE, type Task } from './model.ts'
import { drawIcon, minutesText, textButton } from './ui.ts'

/** Both editors use the same allocation scale, labels and live totals. */
export function planAllocation(body: HTMLElement, rows: Task[], minutes: (row: Task) => number) {
  const summary = body.createDiv({ cls: 'op-default-summary' })
  const total = summary.createEl('strong', { attr: { 'aria-live': 'polite' } })
  summary.createSpan({ text: t('Total planned', '计划总时长') })
  summary.createSpan({ text: rows.length + t(rows.length === 1 ? ' module' : ' modules', ' 个模块') })
  const bar = summary.createDiv({ cls: 'op-default-bar', attr: { 'aria-hidden': 'true' } })
  const parts = rows.map(() => bar.createSpan())
  const dots = new Map<Task, HTMLElement>()
  const shares = new Map<Task, (value: number, sum: number, index: number) => void>()
  const update = () => {
    const sum = rows.reduce((value, row) => value + minutes(row), 0)
    total.setText(minutesText(sum * MINUTE))
    rows.forEach((row, i) => {
      const value = minutes(row)
      const segment = parts[i]
      segment.hidden = !value
      segment.setCssProps({ '--op-share': color(i), '--op-share-minutes': String(value) })
      dots.get(row)?.setCssProps({ '--op-share': color(i) })
      shares.get(row)?.(value, sum, i)
    })
  }
  const color = (index: number) => 'var(--op-share-' + (index % 6) + ')'
  const identify = (line: HTMLElement, row: Task) => {
    dots.set(row, line.createSpan({ cls: 'op-default-dot' }))
  }
  const showShare = (line: HTMLElement, row: Task, slider?: HTMLInputElement) => {
    const share = line.createSpan({ cls: 'op-default-share' })
    shares.set(row, (value, sum, i) => {
      share.setText((sum ? Math.round(value * 100 / sum) : 0) + '%')
      if (!slider) return
      line.setCssProps({ '--op-share': color(i) })
      // Keep the scale stable during a drag, even when reducing a long target.
      if (slider.doc.activeElement !== slider || value > Number(slider.max))
        slider.max = String(Math.max(360, Math.ceil(value / 60) * 60))
      slider.value = String(value)
      slider.disabled = value > 1440
      slider.setCssProps({ '--op-filled': 100 * slider.valueAsNumber / Number(slider.max) + '%' })
    })
  }
  const controls = (line: HTMLElement, row: Task, name: string, key: string) => {
    const slider = line.createEl('input', { cls: 'op-minute-slider', type: 'range',
      attr: { min: 0, step: 1, 'aria-label': t('Adjust minutes · ', '调整分钟 · ') + name } })
    slider.dataset.opFocus = key
    showShare(line, row, slider)
    return slider
  }
  return { summary, update, identify, showShare, controls }
}

export function moduleTools(app: App, body: HTMLElement, rows: Task[], query: string, onQuery: (value: string) => void,
  add: (path: string) => Promise<void>, custom: () => void) {
  const tools = body.createDiv({ cls: 'op-default-tools' })
  const { vault } = app
  const search = folderSearch(app.keymap, tools, () => {
    const used = new Set(rows.map(row => row.folder))
    return vault.getAllFolders(true).map(folder => folder.path).filter(path => !used.has(path))
  }, async path => {
    if (vault.getFolderByPath(path) && !rows.some(row => row.folder === path)) await add(path)
  }, path => path === '/' ? vault.getName() : path)
  drawIcon(search.parentElement!.createSpan({ cls: 'op-search-icon' }), 'search')
  search.value = query
  search.addEventListener('input', () => onQuery(search.value))
  textButton(tools, t('+ Custom module', '＋ 自定义模块'), custom, 'op-default-add')
  return search
}
