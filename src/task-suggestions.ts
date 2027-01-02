import { t } from './locale.ts'

/** Keep the list inside the editor for focus and dismissal, but paint it above every scroll container. */
export function taskSuggestions(line: HTMLElement, field: HTMLElement, id: string, close: () => void) {
  const popup = line.createDiv({ cls: 'op-suggestion-popup', attr: { popover: 'manual' } })
  const menu = popup.createDiv({ cls: 'op-recent-tasks', attr: { id, role: 'listbox', 'aria-label': t('Suggestions', '候选项') } })
  const hints = popup.createDiv({ cls: 'op-suggestion-keys', attr: { 'aria-hidden': 'true' } })
  function hint(key: string, label: string) {
    const group = hints.createSpan()
    group.createEl('kbd', { text: key })
    return group.createSpan({ text: label })
  }
  hint('↑ ↓', t('Navigate', '选择'))
  const enter = hint('↵', '')
  const headings = hint('#', t('Headings', '标题')).parentElement!
  hint('Esc', t('Close', '关闭'))
  popup.onmousedown = event => event.preventDefault()

  const { win, doc } = line
  const view = line.closest('.op-view')
  const position = () => {
    const { innerHeight, innerWidth } = win
    const edge = 10, gap = 4
    const anchors = [field, ...Array.from(line.querySelectorAll<HTMLElement>('.op-task-browse:not([hidden])'))]
    const boxes = anchors.map(el => el.getBoundingClientRect())
    const left = Math.max(edge, Math.min(...boxes.map(r => r.left)))
    const right = Math.min(innerWidth - edge, Math.max(...boxes.map(r => r.right)))
    const top = boxes[0].top - gap
    const bottom = Math.max(...boxes.map(r => r.bottom)) + gap
    // Keep the draggable window chrome clear, even when the planner sits in a lower split.
    const chrome = doc.querySelector('.workspace-split.mod-root .workspace-tab-header-container')?.getBoundingClientRect().bottom ?? 0
    const above = top - Math.max(0, chrome) - edge, below = innerHeight - bottom - edge
    const needed = menu.scrollHeight + hints.offsetHeight + 2
    const up = below < needed && above > below
    popup.toggleClass('is-above', up)
    popup.setCssProps({
      '--op-left': left + 'px', '--op-width': Math.max(0, right - left) + 'px',
      '--op-top': up ? 'auto' : bottom + 'px',
      '--op-bottom': up ? innerHeight - top + 'px' : 'auto',
      '--op-available': Math.max(0, up ? above : below) + 'px',
    })
  }

  let paneWidth = view?.clientWidth
  const resize = new ResizeObserver(() => {
    // Narrow panes move the timer above the plan. Keep the active editor on screen
    // through that reflow without pulling it back when the user scrolls away.
    if (paneWidth !== view?.clientWidth) {
      paneWidth = view?.clientWidth
      if (field.contains(doc.activeElement)) line.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    }
    position()
    menu.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  })
  const visibility = new IntersectionObserver(entries => {
    if (!entries.at(-1)?.isIntersecting) close()
  })
  const scroll = (event: Event) => { if (event.target !== menu) position() }
  function hide() {
    menu.hidden = true
    if (popup.matches(':popover-open')) popup.hidePopover()
    visibility.disconnect()
    resize.disconnect()
    win.removeEventListener('resize', position)
    doc.removeEventListener('scroll', scroll, true)
  }
  function show(linking: boolean, empty: boolean, canLinkHeading: boolean) {
    headings.hidden = !canLinkHeading
    menu.hidden = false
    hints.hidden = empty
    enter.textContent = linking ? t('Insert', '插入') : t('Add', '添加')
    popup.showPopover()
    menu.scrollTop = 0
    position()
    resize.observe(menu)
    resize.observe(line)
    if (view) resize.observe(view)
    visibility.observe(field)
    win.addEventListener('resize', position)
    doc.addEventListener('scroll', scroll, true)
  }
  return { menu, show, hide }
}
