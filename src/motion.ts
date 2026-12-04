/**
 * One motion for every part of the view that opens and closes: record details, the record form, a gap's labels,
 * a plan module's tasks and the Later panel. Same duration and easing both ways; an interrupted motion turns back
 * from wherever it is. Chevrons turn over the same time (see `.op-disclosure-chevron` in styles.css).
 */
export const MOTION_MS = 220
export const MOTION_EASING = 'cubic-bezier(0.2, 0, 0, 1)'

const running = new WeakMap<Element, Animation>()

export function motionAllowed(element: HTMLElement) {
  return !element.doc.body.classList.contains('mod-reduce-motion') && !element.win.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function reveal(target: HTMLElement) {
  if (!target.isConnected || target.inert || !target.getClientRects().length) return
  const pane = target.closest<HTMLElement>('.op-view')
  const tall = pane && target.offsetHeight + 24 > pane.clientHeight
  target.scrollIntoView({ block: tall ? 'start' : 'nearest', inline: 'nearest' })
}

/**
 * Unfold `element` from `from` pixels (0: nothing, margins and padding included) to its full height, keeping
 * `show` in view as it grows. An element that is still folding continues from its current height.
 */
export function openMotion(element: HTMLElement, from = 0, show: HTMLElement = element) {
  const previous = running.get(element)
  const start = previous ? element.getBoundingClientRect().height : from
  previous?.cancel()
  running.delete(element)
  const full = element.getBoundingClientRect().height
  if (full <= start || !motionAllowed(element)) { reveal(show); return }
  const style = element.win.getComputedStyle(element)
  const folded: Keyframe = { height: start + 'px', opacity: full ? Math.min(1, start / full) : 0, overflow: 'clip' }
  if (!start) Object.assign(folded, { paddingBlock: '0px', borderBlockWidth: '0px', marginBlock: '0px' })
  const animation = element.animate([folded, {
    height: full + 'px', opacity: 1, overflow: 'clip',
    paddingBlock: style.paddingBlock, borderBlockWidth: style.borderBlockWidth, marginBlock: style.marginBlock,
  }], { duration: MOTION_MS, easing: MOTION_EASING })
  running.set(element, animation)
  const observer = new ResizeObserver(() => reveal(show))
  observer.observe(element)
  const end = () => { observer.disconnect(); if (running.get(element) === animation) running.delete(element) }
  void animation.finished.then(() => { end(); reveal(show) }, end)
  return animation
}

/**
 * Fold `element` up to `to` pixels, then run `done` (which normally removes or hides it). The rows above stay put,
 * even at the end of the page, and the content below moves up. Without motion `done` runs at once.
 * The returned promise is false when the fold was turned back before it finished.
 */
export function closeMotion(element: HTMLElement, done: () => void, to = 0): Promise<boolean> {
  const previous = running.get(element)
  if (!element.isConnected || !motionAllowed(element)) {
    previous?.cancel()
    running.delete(element)
    done()
    return Promise.resolve(true)
  }
  const style = element.win.getComputedStyle(element)
  const from: Keyframe = {
    height: element.getBoundingClientRect().height + 'px', opacity: style.opacity, overflow: 'clip',
    paddingBlock: style.paddingBlock, borderBlockWidth: style.borderBlockWidth, marginBlock: style.marginBlock,
  }
  previous?.cancel()
  const folded: Keyframe = { height: to + 'px', opacity: 0, overflow: 'clip' }
  if (!to) Object.assign(folded, { paddingBlock: '0px', borderBlockWidth: '0px', marginBlock: '0px' })
  // Near the end of the page the pane would scroll up as the element shrinks, dragging the rows above down with it.
  const hold = holdScrollEnd(element.parentElement ?? element)
  const animation = element.animate([from, folded], { duration: MOTION_MS, easing: MOTION_EASING, fill: 'forwards' })
  running.set(element, animation)
  hold?.follow(animation)
  return animation.finished.then(() => {
    if (running.get(element) === animation) running.delete(element)
    hold?.settle()
    done()
    animation.cancel()
    return true
  }, () => {
    hold?.settle()
    return false
  })
}

export function isClosing(element: Element | null | undefined) {
  const animation = element && running.get(element)
  return !!animation && (animation.effect?.getTiming().fill === 'forwards')
}

/** A floating panel (Later) fades and drops in by the same motion, and leaves the way it came. */
export function popMotion(element: HTMLElement, open: boolean, done?: () => void) {
  const previous = running.get(element)
  previous?.cancel()
  running.delete(element)
  if (!motionAllowed(element) || !element.isConnected) { done?.(); return }
  const hidden: Keyframe = { opacity: 0, transform: 'translateY(-6px)' }
  const shown: Keyframe = { opacity: 1, transform: 'none' }
  const animation = element.animate(open ? [hidden, shown] : [shown, hidden],
    { duration: MOTION_MS, easing: MOTION_EASING, fill: open ? 'none' : 'forwards' })
  running.set(element, animation)
  void animation.finished.then(() => {
    if (running.get(element) === animation) running.delete(element)
    done?.()
    if (!open) animation.cancel()
  }, () => undefined)
}

/** Turn a chevron that a redraw just drew in its new position from its old one, in step with the content. */
export function turnChevron(button: HTMLElement | null | undefined, open: boolean) {
  const icon = button?.querySelector('svg')
  if (!button || !icon || !motionAllowed(button)) return
  const shut = { transform: 'rotate(0deg)' }, turned = { transform: 'rotate(90deg)' }
  icon.animate(open ? [shut, turned] : [turned, shut], { duration: MOTION_MS, easing: MOTION_EASING })
}

/**
 * Keep the scroll position while something above the end of the pane shrinks. The spacer grows by what `element`
 * loses, and later only shrinks by what has scrolled into view, so the page never jumps back.
 */
export function holdScrollEnd(element: HTMLElement) {
  const pane = element.closest<HTMLElement>('.op-view')
  if (!pane) return
  let spacer = pane.querySelector<HTMLElement>(':scope > .op-scroll-hold')
  if (!spacer) {
    spacer = pane.createDiv({ cls: 'op-scroll-hold', attr: { 'aria-hidden': 'true' } })
    const hold = spacer
    const trim = () => {
      const visible = pane.getBoundingClientRect().bottom - hold.getBoundingClientRect().top
      const height = Math.min(hold.offsetHeight, Math.max(0, visible))
      hold.style.height = height + 'px'
      if (height <= 0) {
        pane.removeEventListener('scroll', trim)
        hold.remove()
      }
    }
    pane.addEventListener('scroll', trim, { passive: true })
    ;(hold as HTMLElement & { trim?: () => void }).trim = trim
  }
  const hold = spacer as HTMLElement & { trim?: () => void }
  const base = hold.offsetHeight
  const start = element.getBoundingClientRect().height
  const sync = () => { hold.style.height = base + Math.max(0, start - element.getBoundingClientRect().height) + 'px' }
  let frame = 0
  return {
    follow(animation: Animation) {
      const step = () => {
        sync()
        if (animation.playState === 'running') frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
    },
    settle() {
      cancelAnimationFrame(frame)
      if (!hold.isConnected) return
      sync()
      hold.trim?.()
    },
  }
}
