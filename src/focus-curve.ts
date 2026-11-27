import type { Session } from './model.ts'

const minute = 60_000
const day = 24 * 60 * minute
const offsetFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', timeZoneName: 'longOffset',
})
const clockFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit',
})

function dayStart(date: string) {
  const midday = new Date(date + 'T12:00:00Z')
  const zone = offsetFormat.formatToParts(midday).find(part => part.type === 'timeZoneName')?.value
  return Date.parse(date + 'T04:00:00' + zone?.slice(3))
}

export function renderFocusCurve(parent: HTMLElement, date: string, sessions: Session[], focusMs: number) {
  if (!focusMs) return
  const begin = dayStart(date)
  const tomorrow = new Date(Date.parse(date + 'T00:00:00Z') + day).toISOString().slice(0, 10)
  const end = dayStart(tomorrow)
  const ceiling = Math.ceil(focusMs / (30 * minute)) * 30 * minute
  const left = 45
  const right = 967
  const top = 12
  const bottom = 149
  const x = (time: number) => left + (right - left) * Math.min(1, Math.max(0, (time - begin) / (end - begin)))
  const y = (total: number) => bottom - (bottom - top) * total / ceiling

  const svg = parent.createSvg('svg', {
    cls: 'op-focus-curve', attr: { viewBox: '0 0 1000 174', role: 'img', 'aria-label': 'Cumulative focus over the workday' },
  })
  const plot = svg.createSvg('g', { attr: { 'aria-hidden': 'true' } })
  for (const total of [0, ceiling / 2, ceiling]) {
    const line = String(y(total))
    plot.createSvg('line', { attr: { x1: left, x2: right, y1: line, y2: line } })
    plot.createSvg('text', { attr: { x: left - 8, y: y(total) + 4, 'text-anchor': 'end' } }).textContent = Math.round(total / minute) + 'm'
  }
  const ticks = [begin, begin + 8 * 60 * minute, begin + 16 * 60 * minute, end]
  for (const [index, instant] of ticks.entries()) {
    plot.createSvg('text', { attr: {
      x: x(instant), y: 170, 'text-anchor': index === 0 ? 'start' : instant === end ? 'end' : 'middle',
    } }).textContent = clockFormat.format(instant)
  }

  let elapsed = 0
  let last = begin
  const points = [[left, bottom]]
  for (const session of sessions) {
    if (session.kind !== 'focus') continue
    points.push([x(session.startedAt), y(elapsed)])
    elapsed += session.endedAt - session.startedAt
    last = session.endedAt
    points.push([x(last), y(elapsed)])
  }
  const path = points.map(([at, height], index) => (index ? 'L' : 'M') + at + ',' + height).join(' ')
  plot.createSvg('path', { cls: 'op-curve-fill', attr: { d: path + ' L' + x(last) + ',' + bottom + ' Z' } })
  plot.createSvg('path', { cls: 'op-curve-line', attr: { d: path } })
  plot.createSvg('circle', { attr: { cx: x(last), cy: y(elapsed), r: '4' } })
}
