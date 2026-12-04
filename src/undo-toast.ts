import { Platform } from 'obsidian'
import { t } from './locale.ts'
import { MOTION_EASING, MOTION_MS, motionAllowed } from './motion.ts'
import { drawIcon, iconButton } from './ui.ts'

/** How long the prompt stays up while nothing is hovering or focusing it. */
export const UNDO_TOAST_MS = 6000

/**
 * A short prompt at the bottom centre of the planner pane, above its scrolling content, offering to undo the latest
 * removal. A newer prompt replaces it. The countdown pauses while the pointer or keyboard focus is on it.
 */
export class UndoToast {
  private element?: HTMLElement
  private timer = 0
  private left = 0
  private started = 0
  private bar?: Animation
  private action?: () => void
  private expired?: () => void

  constructor(private host: HTMLElement) {}

  get shown() { return !!this.element }

  show(name: string, detail: string, undo: () => void, expired: () => void) {
    // A newer removal replaces the prompt in place, without the old one fading under it.
    this.hide(false)
    this.action = undo
    this.expired = expired
    const toast = this.host.createDiv({ cls: 'op-undo-toast', attr: { role: 'status', 'aria-live': 'polite' } })
    this.element = toast
    const text = toast.createSpan({ cls: 'op-undo-toast-text' })
    text.appendText(t('Removed ', '已移除 '))
    text.createEl('b', { text: detail })
    const button = toast.createEl('button', { cls: 'op-undo-toast-undo', attr: {
      type: 'button', 'aria-label': t('Undo removal · ', '撤销移除 · ') + name, 'aria-keyshortcuts': Platform.isMacOS ? 'Meta+Z' : 'Control+Z',
    } })
    drawIcon(button.createSpan({ cls: 'op-button-icon' }), 'undo-2', 'undo')
    button.createSpan({ text: t('Undo', '撤销') })
    button.createEl('kbd', { text: Platform.isMacOS ? '⌘Z' : 'Ctrl+Z', attr: { 'aria-hidden': 'true' } })
    button.dataset.opFocus = 'removal-undo'
    button.onclick = () => this.undo()
    toast.createSpan({ cls: 'op-undo-toast-sep', attr: { 'aria-hidden': 'true' } })
    iconButton(toast, 'x', t('Dismiss', '关闭'), () => this.expire(), 'op-undo-toast-close')
    const bar = toast.createSpan({ cls: 'op-undo-toast-time', attr: { 'aria-hidden': 'true' } })
    const motion = motionAllowed(this.host)
    if (motion) {
      toast.animate([{ opacity: 0, transform: 'translate(-50%, 12px)' }, { opacity: 1, transform: 'translate(-50%, 0)' }],
        { duration: MOTION_MS, easing: MOTION_EASING })
      this.bar = bar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: UNDO_TOAST_MS, fill: 'forwards' })
    }
    this.left = UNDO_TOAST_MS
    const pause = () => {
      if (!this.timer) return
      this.host.win.clearTimeout(this.timer)
      this.timer = 0
      this.left -= performance.now() - this.started
      this.bar?.pause()
    }
    const resume = () => {
      if (this.timer || this.element !== toast || toast.matches(':hover') || toast.contains(toast.doc.activeElement)) return
      this.run()
    }
    toast.addEventListener('pointerenter', pause)
    toast.addEventListener('pointerleave', resume)
    toast.addEventListener('focusin', pause)
    toast.addEventListener('focusout', event => { if (!toast.contains(event.relatedTarget as Node | null)) resume() })
    this.run()
  }

  /** Runs the undo the prompt offers, if one is showing. */
  undo() {
    const action = this.action
    if (!action) return false
    this.hide()
    action()
    return true
  }

  /** Takes the prompt down without undoing; the removal stays. */
  hide(fade = true) {
    this.host.win.clearTimeout(this.timer)
    this.timer = 0
    this.action = undefined
    this.expired = undefined
    this.bar = undefined
    const toast = this.element
    this.element = undefined
    if (!toast) return
    if (!fade || !motionAllowed(this.host)) { toast.remove(); return }
    toast.inert = true
    void toast.animate([{ opacity: 1 }, { opacity: 0, transform: 'translate(-50%, 8px)' }], { duration: 160, easing: MOTION_EASING })
      .finished.catch(() => undefined).then(() => toast.remove())
  }

  private run() {
    this.started = performance.now()
    this.bar?.play()
    this.timer = this.host.win.setTimeout(() => this.expire(), this.left)
  }

  private expire() {
    const expired = this.expired
    this.hide()
    expired?.()
  }
}
