export interface DialReading {
  text: string
  stage: string
  minutes?: number
}

/** Keep punctuation stationary. A new stage moves the whole reading once. */
export function drawDialReading(clock: HTMLElement, next: DialReading, previous?: DialReading) {
  const { text, stage, minutes } = next
  if (clock.childElementCount && text === previous?.text && stage === previous.stage) return
  const sameStage = previous?.stage === stage
  const backwards = minutes !== undefined && previous?.minutes !== undefined && minutes < previous.minutes
  clock.setAttribute('aria-label', text)
  clock.toggleClass('op-countdown-long', text.length > 5 || stage === 'done')
  const row = clock.ownerDocument.createElement('span')
  row.className = 'op-clock-reading'
  row.setAttribute('aria-hidden', 'true')
  row.toggleAttribute('data-back', backwards)
  if (previous && !sameStage && previous.text !== text) {
    row.style.setProperty('--op-stage-from', text > previous.text ? '6px' : '-6px')
    row.addClass('op-clock-stage')
  }
  for (const [index, character] of Array.from(text).entries()) {
    if (!/\d/.test(character)) {
      row.createSpan({ text: character })
      continue
    }
    const digit = row.createSpan({ cls: 'op-clock-digit' })
    digit.createSpan({ text: character })
    const old = previous?.text[index]
    if (sameStage && old && old !== character && /\d/.test(old)) digit.dataset.previous = old
  }
  clock.replaceChildren(row)
}
