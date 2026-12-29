/** Preview the drop within the handle's completion group. Only the drop writes the plan. */
export function bindRowSort(body: HTMLElement, scroll: HTMLElement, move: (source: string, target: string) => Promise<void>) {
  const win = body.ownerDocument.defaultView!
  let cancel: (() => void) | undefined
  let saving = false
  let suppressClick = false
  body.addEventListener('click', event => {
    if (suppressClick) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }, true)
  body.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || saving || cancel) return
    const target = event.target as Element
    const row = target.closest<HTMLElement>('[data-sort-id]')
    if (!row || row.parentElement !== body || !target.closest('.op-grip:not(:disabled)')) return
    const rows = Array.from(body.querySelectorAll<HTMLElement>(':scope > [data-sort-id]'))
      .filter(item => item.dataset.done === row.dataset.done)
    if (rows.length < 2) return
    const rects = rows.map(item => item.getBoundingClientRect())
    const from = rows.indexOf(row)
    const origin = rects[from]
    const startY = event.clientY
    const startScroll = scroll.scrollTop
    const pointer = event.pointerId
    let y = startY, to = from, dragging = false, frame = 0
    suppressClick = false
    const paint = () => {
      const offset = y - startY + scroll.scrollTop - startScroll
      const dy = Math.max(rects[0].top - origin.top, Math.min(rects.at(-1)!.bottom - origin.bottom, offset))
      // The leading edge crossing a neighbour's midpoint opens its slot. This
      // also works for the last row, where the dragged row cannot go any farther.
      to = from
      for (let i = from + 1; i < rows.length && origin.bottom + dy >= rects[i].top + rects[i].height / 2; i++) to = i
      for (let i = from - 1; i >= 0 && origin.top + dy <= rects[i].top + rects[i].height / 2; i--) to = i
      rows.forEach((item, i) => {
        const shift = i === from ? dy : i > from && i <= to ? -origin.height : i < from && i >= to ? origin.height : 0
        item.style.transform = 'translateY(' + shift + 'px)'
      })
    }
    const autoScroll = () => {
      frame = 0
      const rect = scroll.getBoundingClientRect()
      const edge = Math.min(36, rect.height / 4)
      const step = y < rect.top + edge ? -8 : y > rect.bottom - edge ? 8 : 0
      const before = scroll.scrollTop
      scroll.scrollTop += step
      paint()
      if (scroll.scrollTop !== before) frame = win.requestAnimationFrame(autoScroll)
    }
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return
      y = e.clientY
      if (!dragging) {
        if (Math.abs(y - startY) < 4) return
        dragging = true
        row.setPointerCapture(pointer)
        body.classList.add('op-sorting')
        row.classList.add('op-lifted')
      }
      e.preventDefault()
      paint()
      if (!frame) frame = win.requestAnimationFrame(autoScroll)
    }
    const reset = () => {
      body.classList.remove('op-sorting')
      row.classList.remove('op-lifted')
      for (const item of rows) item.style.removeProperty('transform')
    }
    const finish = (commit: boolean) => {
      win.removeEventListener('pointermove', onMove)
      win.removeEventListener('pointerup', up)
      win.removeEventListener('pointercancel', interrupted)
      win.removeEventListener('blur', abort)
      win.removeEventListener('keydown', key, true)
      row.removeEventListener('lostpointercapture', interrupted)
      win.cancelAnimationFrame(frame)
      if (row.hasPointerCapture(pointer)) row.releasePointerCapture(pointer)
      cancel = undefined
      suppressClick = dragging
      if (dragging) win.setTimeout(() => { suppressClick = false }, 0)
      if (commit && dragging && from !== to) {
        saving = true
        const slot = to < from ? rects[to].top - origin.top : rects[to].bottom - origin.bottom
        row.style.transform = 'translateY(' + slot + 'px)'
        void move(row.dataset.sortId!, rows[to].dataset.sortId!).finally(() => { saving = false; reset() })
      } else reset()
    }
    const abort = () => finish(false)
    const interrupted = (e: PointerEvent) => { if (e.pointerId === pointer) abort() }
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return
      if (dragging) { y = e.clientY; paint() }
      finish(true)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); abort() }
    }
    cancel = abort
    win.addEventListener('pointermove', onMove)
    win.addEventListener('pointerup', up)
    win.addEventListener('pointercancel', interrupted)
    win.addEventListener('keydown', key, true)
    win.addEventListener('blur', abort)
    row.addEventListener('lostpointercapture', interrupted)
  }
  return () => cancel?.()
}
