import { Component, MarkdownRenderer } from 'obsidian'
import { t } from './locale.ts'
import type OpenPomodoro from './main.ts'
import { drawIcon, runUiAction, textButton } from './ui.ts'

export const reflectionPrompt = () => t('How far am I from my current goal?', '离当前目标还差多远？')

export class DailyReflection extends Component {
  private readonly panel: HTMLElement
  private readonly input: HTMLTextAreaElement
  private readonly status: HTMLElement
  private readonly toggle: HTMLButtonElement
  private readonly preview: HTMLElement
  private readonly warning: HTMLElement
  private renderer?: Component
  private composing = false

  constructor(private readonly plugin: OpenPomodoro, readonly day: string, page: HTMLElement) {
    super()
    const title = t('Daily reflection', '每日复盘')
    const panel = this.panel = page.createEl('section', { cls: 'op-panel op-reflection', attr: { 'aria-label': title } })
    const head = panel.createDiv({ cls: 'op-reflection-head' })
    head.createEl('h2', { text: title })
    head.createSpan({ cls: 'op-reflection-date', text: day })
    this.status = head.createSpan({ cls: 'op-reflection-status', attr: { role: 'status' } })
    this.toggle = textButton(head, '', () => {
      this.showPreview(this.preview.hidden)
      if (this.preview.hidden) this.input.focus({ preventScroll: true })
    }, 'op-reflection-toggle')
    this.warning = panel.createDiv({ cls: 'op-reflection-warning', attr: { role: 'alert' } })
    this.input = panel.createEl('textarea', { attr: { 'aria-label': title + ' · ' + day, rows: 3,
      placeholder: t('Write a reflection… Markdown supported.', '写下这一天的想法，支持 Markdown…') } })
    this.preview = panel.createDiv({ cls: 'op-reflection-preview markdown-rendered' })
    this.showPreview(false)
    const drafts = plugin.reflections
    drafts.restore(day)
    this.input.oninput = () => drafts.edit(day, this.input.value, this.composing)
    this.input.addEventListener('compositionstart', () => { this.composing = true })
    this.input.addEventListener('compositionend', () => {
      this.composing = false
      if (drafts.get(day)?.composing) drafts.edit(day, this.input.value, false)
    })
    this.input.onblur = () => {
      if (!this.warning.hasChildNodes()) void drafts.flush(day)
    }
  }

  async leave() {
    const drafts = this.plugin.reflections
    // Removing a focused editor can prevent the final compositionend event.
    if (this.composing && drafts.get(this.day)?.composing) drafts.edit(this.day, this.input.value, false)
    await drafts.flush(this.day)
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

  private showPreview(show: boolean) {
    if (this.renderer) this.removeChild(this.renderer)
    this.renderer = undefined
    this.preview.empty()
    this.input.hidden = show
    this.preview.hidden = !show
    this.toggle.empty()
    drawIcon(this.toggle.createSpan(), show ? 'pencil' : 'eye')
    this.toggle.appendText(show ? t('Edit', '编辑') : t('Preview', '预览'))
    if (!show) return this.resize()
    const renderer = this.renderer = this.addChild(new Component())
    const content = this.preview.createDiv()
    runUiAction(() => MarkdownRenderer.render(this.plugin.app, this.input.value, content, '', renderer))
  }

  refresh() {
    const state = this.plugin.store?.state
    if (!state) return
    const draft = this.plugin.reflections.get(this.day)
    const saved = state.reflections?.[this.day]
    const text = draft?.text ?? saved ?? state.settings.reflectionPrompt ?? reflectionPrompt()
    if (this.input.value !== text) {
      this.input.value = text
      if (!this.preview.hidden) this.showPreview(!!text)
    }
    this.resize()
    this.toggle.disabled = !this.input.value
    this.status.empty()
    this.warning.empty()
    if (draft?.failed) {
      this.status.setText(t('Unsaved', '未保存'))
      if (saved !== draft.expected && saved !== draft.text) {
        this.warning.createSpan({ text: t('This reflection changed elsewhere. Your draft is still here.',
          '复盘已在别处更改。当前显示的是你的草稿。') })
        textButton(this.warning, t('Copy draft & reload', '复制草稿并重新加载'), () =>
          runUiAction(() => this.plugin.reflections.copyAndReload(this.day)))
      } else {
        this.warning.createSpan({ text: t('Could not save this reflection.', '复盘保存失败。') })
        textButton(this.warning, t('Retry', '重试'), () => { void this.plugin.reflections.flush(this.day, true) })
      }
      if (draft.backupFailed) this.warning.createSpan({ text: t('Copy your draft before closing.', '设备无法暂存草稿，请在关闭前复制。') })
    } else if (draft) this.status.setText(t('Saving…', '保存中…'))
    else if (saved === undefined) this.status.setText(t('Autosaves on edit', '编辑后自动保存'))
    else {
      drawIcon(this.status.createSpan(), 'check')
      this.status.appendText(t('Saved', '已保存'))
    }
  }
}
