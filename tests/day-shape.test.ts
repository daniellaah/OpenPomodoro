import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bestAlignment, dayShape, wakeGap } from '../src/day-shape.ts'
import { emptyPlan, MINUTE, readSettings, type TimeRecord } from '../src/model.ts'

const day = '2026-12-01'
const at = (time: string, date = day) => Date.parse(date + 'T' + time + ':00Z')
const record = (type: string, start: number, end: number): TimeRecord => ({
  id: type + start, kind: type === 'focus' ? 'focus' : 'other', type: type === 'focus' ? null : type,
  title: '', planned: null, taskId: null, start, end,
})
function plan(...records: TimeRecord[]) {
  const state = emptyPlan()
  state.settings = { ...state.settings, timeZone: 'UTC' }
  state.records = records
  return state
}
const sleep = record('sleep', at('00:21'), at('07:17'))
const focus = record('focus', at('09:44'), at('10:09'))

test('wake to first focus uses accounted focus and excludes naps from wake time', () => {
  const nap = record('nap', at('13:00'), at('13:30'))
  const shape = dayShape(plan(nap, focus, sleep), day, at('15:00'))
  assert.equal(shape.begin, sleep.start)
  assert.deepEqual(shape.shades.map(r => r.id), [sleep.id, nap.id])
  assert.deepEqual(wakeGap(shape, at('15:00')), { kind: 'fixed', wake: sleep.end, end: focus.start, duration: 147 * MINUTE })
  const covered = record('focus', at('06:00'), at('07:00'))
  assert.equal(dayShape(plan(sleep, covered), day, at('08:30')).first, null)
})

test('an overnight sleep extends the axis and the next night shades the end of a past day', () => {
  const overnight = record('sleep', at('23:30', '2026-11-30'), at('07:00'))
  const tonight = record('sleep', at('22:00'), at('07:00', '2026-12-02'))
  const shape = dayShape(plan(tonight, overnight), day, tonight.end)
  assert.equal(shape.begin, overnight.start)
  assert.deepEqual(shape.shades.map(r => r.id), [overnight.id, tonight.id])
})

test('an all-nighter retains the 02:00 focus and never redefines it at 14:00', () => {
  const early = record('focus', at('02:00'), at('04:00'))
  const lateSleep = record('sleep', at('08:00'), at('12:00'))
  const shape = dayShape(plan(record('focus', at('14:00'), at('14:25')), lateSleep, early), day, at('15:00'))
  assert.equal(shape.begin, early.start)
  assert.deepEqual(wakeGap(shape, at('15:00')), { kind: 'before', wake: lateSleep.end, first: early.start })
})

test('today’s unfinished interval advances by the minute, a past day has no interval, and missing sleep has no wake time', () => {
  const shape = dayShape(plan(sleep), day, at('08:30'))
  for (const [stamp, minutes] of [[at('08:30'), 73], [at('08:31'), 74]]) {
    assert.deepEqual(wakeGap(shape, stamp), { kind: 'ongoing', wake: sleep.end, end: stamp, duration: minutes * MINUTE })
  }
  const tomorrow = at('09:00', '2026-12-02')
  assert.deepEqual(wakeGap(dayShape(plan(sleep), day, tomorrow), tomorrow), { kind: 'none', wake: sleep.end })
  const missing = dayShape(plan(focus), day, at('15:00'))
  assert.equal(missing.begin, at('00:00'))
  assert.equal(missing.sleep, undefined)
  assert.deepEqual(wakeGap(missing, at('15:00')), { kind: 'missing' })
})

test('after midnight the saved plan deadline determines which wake interval is live', () => {
  const next = '2026-12-02'
  const now = at('01:30', next)
  const first = record('sleep', at('00:00'), at('07:30'))
  const second = record('sleep', at('22:00'), at('00:30', next))
  const state = plan(first, second)
  assert.equal(state.settings.dayStartHour, 4)
  const gap = (date: string) => wakeGap(dayShape(state, date, now), now)
  assert.deepEqual(gap(day), { kind: 'none', wake: first.end })
  assert.deepEqual(gap(next), { kind: 'ongoing', wake: second.end, end: now, duration: 60 * MINUTE })
  state.stops[day] = at('02:00', next)
  assert.deepEqual(gap(day), { kind: 'ongoing', wake: first.end, end: now, duration: 18 * 60 * MINUTE })
  assert.deepEqual(gap(next), { kind: 'none', wake: second.end })
})

test('starting a focus timer fixes the interval immediately, including at wake time', () => {
  const state = plan(sleep)
  for (const [start, minutes] of [[at('09:44'), 147], [at('08:31'), 74], [sleep.end, 0]]) {
    state.timer = { kind: 'focus', id: 'timer', startedAt: start, planned: 25, taskId: null, title: '' }
    assert.deepEqual(wakeGap(dayShape(state, day, start), start), { kind: 'fixed', wake: sleep.end, end: start, duration: minutes * MINUTE })
  }
})

test('wake alignment shifts the best curve by one hour and preserves the preference when either sleep is missing', () => {
  const previous = '2026-11-30'
  const a = record('sleep', at('00:00'), at('07:00'))
  const b = record('sleep', at('00:00', previous), at('06:00', previous))
  const state = plan(a, b)
  const dayOffset = at('00:00') - at('00:00', previous)
  assert.equal(bestAlignment(state, day, previous).offset, dayOffset)
  state.settings.bestAlignment = 'wake'
  for (const records of [[a], [b], [a, b]]) {
    state.records = records
    const enabled = records.length === 2
    assert.deepEqual(bestAlignment(state, day, previous), { available: enabled, aligned: enabled, offset: dayOffset + (enabled ? 60 * MINUTE : 0) })
    assert.equal(state.settings.bestAlignment, 'wake')
  }
  assert.equal(readSettings({}).bestAlignment, 'clock')
  assert.equal(readSettings({ bestAlignment: 'x' }).bestAlignment, 'clock')
  assert.equal(readSettings(JSON.parse(JSON.stringify(state.settings))).bestAlignment, 'wake')
})
