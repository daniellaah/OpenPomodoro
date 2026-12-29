import { pathTip, planTip } from './plan-tooltip.ts'
import { Notice, type App, type TAbstractFile } from 'obsidian'
import { t } from './locale.ts'
import { reference } from './task-composer.ts'
import { formatTask, recentFormats, validFormat, type Format } from './task-template.ts'

const key = 'open-pomodoro:task-formats'
export type TemplateDraft = { format?: Format; expanded?: boolean }

export function templateEditor(panel: HTMLElement, app: App, draft: TemplateDraft, files: () => TAbstractFile[]) {
  let stored: unknown
  try { stored = app.loadLocalStorage(key) } catch { /* Optional device history. */ }
  const empty = { before: '', after: '' }
  const formats = [empty, ...recentFormats(stored), { before: t('Study ', '完成 '), after: t(' and take notes', ' 学习和初步的笔记') },
    { before: t('Review ', '复习 '), after: '' }]
  const details = panel.createEl('details', { cls: 'op-format' })
  details.open = !!draft.expanded
  details.createEl('summary', { text: t('Customize task format', '自定义任务格式') })
  const controls = details.createDiv({ cls: 'op-format-controls' })
  const select = controls.createEl('select')
  planTip(select, t('Recent formats', '最近使用的格式'))
  const token = t('[Reference]', '[引用]')
  const display = ({ before, after }: Format) => before + token + after
  const format = draft.format ??= { ...empty }
  const unique = new Set<string>()
  for (const [i, option] of formats.entries()) {
    const text = display(option)
    if (!unique.has(text)) select.createEl('option', { value: String(i), text })
    unique.add(text)
  }
  select.createEl('option', { value: 'custom', text: t('Custom', '自定义'), attr: { disabled: 'true' } })
  const sentence = controls.createDiv({ cls: 'op-format-sentence' })
  const input = (label: string, side: string) => {
    const field = sentence.createEl('input', { type: 'text', placeholder: label, attr: { maxlength: 160, 'data-op-focus': 'format-' + side } })
    planTip(field, label)
    return field
  }
  const before = input(t('Before', '引用前的文字'), 'before')
  sentence.createSpan({ text: token })
  const after = input(t('After', '引用后的文字'), 'after')
  before.value = format.before
  after.value = format.after
  const preview = controls.createDiv({ cls: 'op-format-preview', attr: { 'aria-live': 'polite' } })
  const update = () => {
    draft.expanded = details.open
    const i = formats.findIndex(item => item.before === format.before && item.after === format.after)
    select.value = i < 0 ? 'custom' : String(i)
    preview.empty()
    if (!details.open) return
    preview.toggleClass('is-invalid', !validFormat(format))
    if (!validFormat(format)) {
      preview.setText(t('Use plain text around the reference. Remove any [[ or embedded objects.', '引用前后请使用纯文字，去掉 [[ 和嵌入对象。'))
      return
    }
    const selected = files()
    if (!selected.length) preview.setText(t('Select a note or folder to preview.', '选择文件或目录后可预览。'))
    for (const file of selected.slice(0, 3)) {
      const label = preview.createDiv()
      pathTip(label, file.path)
      label.setText(formatTask(reference(file), format).title)
    }
    if (selected.length > 3) preview.createDiv({ text: t('And ', '另有 ') + (selected.length - 3) + t(' more', ' 项') })
  }
  before.oninput = after.oninput = () => { format.before = before.value; format.after = after.value; update() }
  select.onchange = () => {
    const chosen = formats[Number(select.value)]
    if (!chosen) return
    before.value = format.before = chosen.before
    after.value = format.after = chosen.after
    update()
  }
  details.ontoggle = () => {
    if (!details.isConnected) return
    update()
    if (details.open) panel.scrollIntoView({ block: 'nearest' })
  }
  const active = () => details.open && (format.before + format.after).trim() ? { ...format } : undefined
  const remember = (applied: Format) => {
    try { app.saveLocalStorage(key, recentFormats(app.loadLocalStorage(key), applied)) }
    catch { new Notice(t('Tasks saved. Could not remember this format.', '任务已保存，未能记住此格式。')) }
  }
  return { update, active, remember }
}
