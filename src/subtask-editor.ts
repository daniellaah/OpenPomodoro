import { type App, Modal } from 'obsidian'
import { t } from './locale.ts'
import { TITLE_LIMIT } from './model.ts'
import { parseSubtasks, withSubtaskTitle, type Subtask } from './plan-list.ts'
import { textButton } from './ui.ts'

/** Submit the entire paste as one plan edit. Keep the draft open if the plan changed or the write failed. */
export function openSubtaskEditor(app: App, day: string, parent: string, save: (items: Subtask[]) => Promise<boolean>, item?: Subtask) {
  const modal = new Modal(app)
  const label = item ? t('Edit subtask', '编辑子任务') : t('Add subtasks', '添加子任务')
  modal.setTitle(label)
  const body = modal.contentEl
  body.addClass('op-subtask-editor')
  body.createDiv({ cls: 'op-subtask-parent', text: parent })
  if (!item) body.createDiv({ cls: 'setting-item-description', text: t(
    'One subtask per line. Paste a Markdown checklist to keep its check marks.',
    '每行一项。粘贴 Markdown 清单会保留勾选状态。') })
  const field = item ? body.createEl('input', { type: 'text', attr: { maxlength: TITLE_LIMIT } })
    : body.createEl('textarea', { attr: { rows: 6 }, placeholder: 'Lesson 01\nLesson 02\nLesson 03' })
  field.setAttribute('aria-label', label)
  field.value = item?.title ?? ''
  const error = body.createDiv({ cls: 'op-subtask-error', attr: { role: 'alert' } })
  const buttons = body.createDiv({ cls: 'modal-button-container' })
  const cancel = textButton(buttons, t('Cancel', '取消'), () => modal.close())
  const submit = async () => {
    if (apply.disabled) return
    const items = item ? [withSubtaskTitle(item, field.value.trim())] : parseSubtasks(field.value, day, Date.now())
    if (!items.length || !items[0].title || items.some(entry => entry.title.length > TITLE_LIMIT)) {
      error.setText(t(`Enter a title of 1–${TITLE_LIMIT} characters per line.`, `每行请输入 1 至 ${TITLE_LIMIT} 个字符。`))
      field.focus()
      return
    }
    apply.disabled = cancel.disabled = field.readOnly = true
    try {
      if (await save(items)) modal.close()
      else error.setText(t('Could not save. Copy your draft before reopening.', '保存失败，请先复制草稿再重新打开。'))
    } finally { apply.disabled = cancel.disabled = field.readOnly = false }
  }
  const apply = textButton(buttons, item ? t('Save', '保存') : t('Add', '添加'), () => void submit(), 'mod-cta')
  field.onkeydown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.isComposing && (item || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void submit()
    }
  }
  modal.open()
  field.focus()
  field.select()
  return modal
}
