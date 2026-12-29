import { displayTooltip, setTooltip, type TooltipOptions } from 'obsidian'
import { iconButton } from './ui.ts'

const style: TooltipOptions = { placement: 'top', gap: 6, delay: 450, classes: ['op-plan-tip'] }

// Obsidian also displays aria-label on hover. Keep the subject available to
// assistive technology without repeating it in every action's tooltip.
export function planIcon(parent: HTMLElement, icon: string, action: string, click: (event: MouseEvent) => void,
  cls?: string, subject?: string) {
  const button = iconButton(parent, icon, action, click, cls, style)
  if (subject) button.setAttribute('aria-description', subject)
  return button
}

export function planTip(target: HTMLElement, text: string, subject?: string) {
  setTooltip(target, text, style)
  if (subject) target.setAttribute('aria-description', subject)
}

// A path preview keeps its last folder and filename. The full path stays
// available to assistive technology and in the reference editor.
export function pathTip(target: HTMLElement, path: string, prefix = '') {
  const parts = path.split('/')
  const file = parts.at(-1)!
  let short = path
  if (path.length > 56 && parts.length > 1) {
    const pair = parts.slice(-2).join('/')
    short = '…/' + (pair.length > 56 ? file : pair)
  }
  const tip = prefix + short
  planTip(target, tip, short === path ? undefined : path)
  target.addEventListener('focus', () => {
    if (target.matches(':focus-visible')) displayTooltip(target, tip, style)
  })
}

export function clippedTip(label: HTMLElement, focus?: HTMLElement) {
  const clipped = () => {
    const full = label.querySelector<HTMLElement>('.op-original-title')
    return label.scrollWidth > label.clientWidth || (full && !full.offsetWidth)
  }
  const options = { ...style, classes: ['op-plan-tip', 'op-full-title'] }
  // Decide at hover time so resizing a pane needs no per-row observers.
  label.addEventListener('pointerover', event => {
    const link = (event.target as Element).closest('button')
    if (link && link !== label && label.contains(link)) return
    if (clipped()) setTooltip(label, label.textContent ?? '', options)
    else label.removeAttribute('aria-label')
  })
  focus?.addEventListener('focus', () => {
    if (focus.matches(':focus-visible') && clipped()) displayTooltip(focus, label.textContent ?? '', options)
  })
}
