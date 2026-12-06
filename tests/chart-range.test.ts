import assert from 'node:assert/strict'
import { test } from 'node:test'
import { focusHourTicks, recordedPeriod, recordedTicks } from '../src/chart-range.ts'
import { emptyPlan, HOUR, MINUTE, wallClock, type TimeRecord } from '../src/model.ts'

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

test('focus grids cover the maximum with evenly spaced whole hours', () => {
  for (const [maximum, hours] of [
    [0, [0, 1]],
    [25 * MINUTE, [0, 1]],
    [8 * HOUR, [0, 2, 4, 6, 8]],
    [8 * HOUR + 1, [0, 2, 4, 6, 8, 10]],
    [9 * HOUR, [0, 2, 4, 6, 8, 10]],
    [24 * HOUR, [0, 5, 10, 15, 20, 25]],
  ] as const) {
    assert.deepEqual(focusHourTicks(maximum), hours.map(hour => hour * HOUR))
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
