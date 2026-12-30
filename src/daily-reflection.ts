import { Component, MarkdownRenderer } from 'obsidian'
import { t } from './locale.ts'
import type OpenPomodoro from './main.ts'
import { drawIcon, iconButton, runUiAction, textButton } from './ui.ts'

export const reflectionPrompt = () => t('How far am I from my current goal?', '离当前目标还差多远？')

export class DailyReflection extends Component {
  private readonly panel: HTMLElement
  private readonly input: HTMLTextAreaElement
  private readonly status: HTMLElement
  private readonly edit: HTMLButtonElement
  private readonly toggle: HTMLButtonElement
  private readonly cancel: HTMLButtonElement
  private readonly save: HTMLButtonElement
  private readonly preview: HTMLElement
  private readonly warning: HTMLElement
  private renderer?: Component
  private rendered?: string
  private editing = false
  private previewing = false
  private hadDraft = false

  constructor(private readonly plugin: OpenPomodoro, readonly day: string, page: HTMLElement) {
    super()
    const title = t('Daily reflection', '每日复盘')
    const panel = this.panel = page.createEl('section', { cls: 'op-panel op-reflection', attr: { 'aria-label': title } })
    const head = panel.createDiv({ cls: 'op-reflection-head' })
    head.createEl('h2', { text: title })
    this.status = head.createSpan({ cls: 'op-reflection-status', attr: { role: 'status' } })
    const actions = head.createDiv({ cls: 'op-reflection-actions' })
    const drafts = plugin.reflections
    drafts.restore(day)
    this.edit = textButton(actions, '', () => {
      this.editing = true
      this.previewing = false
      this.refresh()
      this.input.focus({ preventScroll: true })
    }, 'op-reflection-edit')
    drawIcon(this.edit.createSpan({ cls: 'op-button-icon' }), 'pencil')
    this.edit.appendText(t('Edit', '编辑'))
    this.toggle = iconButton(actions, 'eye', t('Preview', '预览'), () => {
      this.previewing = !this.previewing
      this.refresh()
      if (!this.previewing) this.input.focus({ preventScroll: true })
    }, 'op-reflection-toggle')
    this.cancel = textButton(actions, t('Cancel', '取消'), () => {
      this.editing = false
      drafts.cancel(day)
      this.edit.focus({ preventScroll: true })
    }, 'op-reflection-cancel')
    this.save = textButton(actions, t('Save', '保存'), () => runUiAction(async () => {
      // Save can also accept the prefilled text without any keystrokes.
      if (!drafts.get(day)) drafts.edit(day, this.input.value)
      await drafts.save(day)
      if (!this.editing && this.panel.isConnected && this.panel.doc.activeElement === this.panel.doc.body)
        this.edit.focus({ preventScroll: true })
    }), 'op-reflection-save mod-cta')
    this.warning = panel.createDiv({ cls: 'op-reflection-warning', attr: { role: 'alert' } })
    this.input = panel.createEl('textarea', { attr: { 'aria-label': title, rows: 3,
      placeholder: t('Write a reflection… Markdown supported.', '写下这一天的想法，支持 Markdown…') } })
    this.preview = panel.createDiv({ cls: 'op-reflection-preview markdown-rendered' })
    this.input.oninput = () => {
      if (this.editing && !this.previewing) drafts.edit(day, this.input.value)
    }
  }

  onload() {
    if (CSS.supports('field-sizing: content')) return
    const observer = new ResizeObserver(() => this.resize())
    observer.observe(this.panel)
    this.register(() => observer.disconnect())
  }

  private resize() {
    if (this.input.hidden || CSS.supports('field-sizing: content')) return
    this.input.setCssProps({ '--op-reflection-height': '0px' })
    this.input.setCssProps({ '--op-reflection-height': this.input.scrollHeight + 'px' })
  }

  attach(page: HTMLElement) {
    if (this.panel.parentElement !== page) page.append(this.panel)
    this.refresh()
  }

  private renderMarkdown(text: string) {
    if (this.rendered === text) return
    this.rendered = text
    if (this.renderer) this.removeChild(this.renderer)
    this.renderer = undefined
    this.preview.empty()
    if (!text.trim()) {
      this.preview.createSpan({ cls: 'op-hint', text: t('No reflection yet.', '还没有复盘。') })
      return
    }
    const renderer = this.renderer = this.addChild(new Component())
    const content = this.preview.createDiv()
    runUiAction(() => MarkdownRenderer.render(this.plugin.app, text, content, '', renderer))
  }

  refresh() {
    const state = this.plugin.store?.state
    if (!state) return
    const draft = this.plugin.reflections.get(this.day)
    const saved = state.reflections?.[this.day]
    // Saving or cancelling ends this date's shared draft in all editing panes.
    if (this.hadDraft && !draft) this.editing = false
    this.hadDraft = !!draft
    const busy = !!draft?.saving
    this.edit.hidden = this.editing
    this.cancel.hidden = this.save.hidden = this.toggle.hidden = !this.editing
    this.edit.disabled = this.cancel.disabled = this.save.disabled = this.toggle.disabled = busy
    this.toggle.setAttribute('aria-pressed', String(this.previewing))
    this.input.hidden = !this.editing || this.previewing
    this.input.disabled = !this.editing || busy
    this.preview.hidden = !this.input.hidden
    if (this.editing) {
      const text = draft?.text ?? saved ?? state.settings.reflectionPrompt ?? reflectionPrompt()
      if (this.input.value !== text) this.input.value = text
      this.resize()
    }
    if (!this.preview.hidden) this.renderMarkdown(this.editing ? this.input.value : saved ?? '')

    this.status.empty()
    this.warning.empty()
    if (busy) this.status.setText(t('Saving…', '保存中…'))
    else if (!this.editing && draft) this.status.setText(t('Unsaved draft', '有未保存的草稿'))
    if (!this.editing || !draft || busy) return
    if (saved !== draft.expected && saved !== draft.text) {
      this.save.disabled = true
      this.warning.createSpan({ text: t('This reflection changed elsewhere. Your draft is still here.',
        '复盘已在别处更改。当前显示的是你的草稿。') })
      textButton(this.warning, t('Copy draft & reload', '复制草稿并重新加载'), () =>
        runUiAction(() => this.plugin.reflections.copyAndReload(this.day)))
    } else if (draft.failed) {
      this.warning.createSpan({ text: t('Could not save. Select Save to retry.', '保存失败，请再次点击「保存」。') })
    }
    if (draft.backupFailed) this.warning.createSpan({ text: t('Copy your draft before closing.', '设备无法暂存草稿，请在关闭前复制。') })
  }
}
