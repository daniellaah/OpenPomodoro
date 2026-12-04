import assert from 'node:assert/strict'
import { test } from 'node:test'
import { historyTicks, recordedPeriod, recordedTicks } from '../src/chart-range.ts'
import { emptyPlan, MINUTE, wallClock, type TimeRecord } from '../src/model.ts'

const full = { begin: 0, end: 1440 * MINUTE }
function span(type: string, start: number, end: number): TimeRecord {
  return { id: type, kind: 'other', type, start: start * MINUTE, end: end * MINUTE,
    title: '', taskId: null, planned: null }
}

test('recorded period covers sleep, naps and other activities, including sub-minute records', () => {
  const sleep = span('sleep', 2, 400), empty = span('meal', 20, 20)
  assert.deepEqual(recordedPeriod(full, [sleep, empty]), { begin: 0, end: 415 * MINUTE })
  const displayed = [sleep, span('meal', 800, 800.5), empty, span('nap', 500, 520)]
  assert.deepEqual(recordedPeriod(full, displayed), { begin: 0, end: 815.5 * MINUTE })
  assert.deepEqual(recordedPeriod(full, [span('nap', 1438, 1439)]), { begin: 1380 * MINUTE, end: full.end })
  assert.equal(recordedPeriod({ begin: 0, end: 60 * MINUTE }, [span('meal', 20, 21)]), null)
})

test('historical grids cover the plotted total and goal with 3–5 uniform, whole-unit labels', () => {
  for (const minutes of [0, 1, 26, 60, 75, 119.9, 120, 120.1, 153, 311, 1440, 1501]) {
    const ticks = historyTicks(minutes * MINUTE)
    const top = ticks.at(-1)!
    assert.ok(top >= minutes * MINUTE && ticks.length >= 3 && ticks.length <= 5)
    assert.equal(ticks[0], 0)
    const unit = top <= 120 * MINUTE ? 5 * MINUTE : 60 * MINUTE
    assert.ok(ticks.every((value, i) => value % unit === 0 && value === i * ticks[1]))
  }
})

test('recorded tick times follow the planner clock, including fractional offsets and a repeated hour', () => {
  for (const [timeZone, begin, end, expected] of [
    ['Asia/Kathmandu', '2026-11-24T00:08Z', '2026-11-24T02:08Z', ['06:00', '06:30', '07:00', '07:30']],
    ['America/New_York', '2026-11-01T04:10Z', '2026-11-01T07:30Z', ['01:00', '01:00', '02:00']],
  ] as const) {
    const settings = { ...emptyPlan().settings, timeZone }
    const ticks = [...recordedTicks({ begin: Date.parse(begin), end: Date.parse(end) }, settings)]
    assert.deepEqual(ticks.map(tick => wallClock(tick, settings)), expected)
  }
})
