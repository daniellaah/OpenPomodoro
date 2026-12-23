import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dayShape, wakeGap, focusAverages } from '../src/day-shape.ts'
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

test('the best seven use full-day focus in the previous 30 plan days, even after ten days off', () => {
  const session = (date: string, from: string, to: string) => record('focus', at(from, date), at(to, date))
  const state = plan(
    ...[10, 11, 12, 13, 14, 15].map(d => session('2026-11-' + d, '14:00', '16:00')),
    session('2026-11-01', '09:00', '09:30'), session('2026-11-01', '17:00', '18:00'),
    session('2026-11-20', '08:00', '09:00'), // More focus at noon, less across the day.
    session('2026-10-31', '08:00', '20:00'), session(day, '08:00', '20:00'),
  )
  const { best, recent } = focusAverages(state, day)
  assert.equal(recent.total, 0)
  assert.equal(best.through(at('12:00')), 30 * MINUTE / 7)
  assert.equal(best.through(at('15:00')), (30 + 6 * 60) * MINUTE / 7)
  assert.equal(best.total, (90 + 6 * 120) * MINUTE / 7)
})

test('the best seven favor recent ties and rank only accounted focus', () => {
  const days = Array.from({ length: 7 }, (_, i) => '2026-11-' + (24 + i))
  const state = plan(
    ...days.map(date => record('focus', at('14:00', date), at('15:00', date))),
    record('focus', at('09:00', '2026-11-23'), at('10:00', '2026-11-23')),
    record('nap', at('07:00', '2026-11-22'), at('09:30', '2026-11-22')),
    record('focus', at('08:00', '2026-11-22'), at('10:00', '2026-11-22')),
  )
  const { best, recent } = focusAverages(state, day)
  assert.equal(best.total, 60 * MINUTE)
  assert.equal(best.through(at('12:00')), 0)
  assert.equal(recent.total, best.total)
})

test('the 7-day comparison lines up wall-clock time even when an older vault chose wake alignment', () => {
  const previous = '2026-11-30'
  const a = record('sleep', at('00:00'), at('07:00'))
  const b = record('sleep', at('00:00', previous), at('06:00', previous))
  const state = plan(a, b, record('focus', at('09:00', previous), at('09:30', previous)))
  assert.deepEqual(focusAverages(state, day).recent.edges, [at('09:00'), at('09:30')])
  state.settings.bestAlignment = 'wake'
  assert.deepEqual(focusAverages(state, day).recent.edges, [at('09:00'), at('09:30')])
  // The stored preference itself is still read and written unchanged.
  assert.equal(readSettings({}).bestAlignment, 'clock')
  assert.equal(readSettings({ bestAlignment: 'x' }).bestAlignment, 'clock')
  assert.equal(readSettings(JSON.parse(JSON.stringify(state.settings))).bestAlignment, 'wake')
})

for (const [day, previous, sourceOffset, targetOffset] of [
  ['2026-03-08', '2026-03-07', '-08:00', '-07:00'],
  ['2026-11-01', '2026-10-31', '-07:00', '-08:00'],
]) {
  test('the chart and summary compare 09:00 at the same local time on ' + day, () => {
    const start = Date.parse(previous + 'T09:00:12.345' + sourceOffset)
    const target = Date.parse(day + 'T09:00:12.345' + targetOffset)
    const state = plan(record('focus', start, start + 30 * MINUTE))
    state.settings.timeZone = 'America/Los_Angeles'
    for (const average of Object.values(focusAverages(state, day))) {
      assert.deepEqual(average.edges, [target, target + 30 * MINUTE])
      assert.equal(average.through(target + 15 * MINUTE), 15 * MINUTE / 7)
      assert.equal(average.through(target + 30 * MINUTE), 30 * MINUTE / 7)
    }
  })
}

test('focus in a skipped target hour is credited at the clock jump', () => {
  const start = Date.parse('2026-03-07T01:30:00-08:00')
  const state = plan({ ...record('focus', start, start + 120 * MINUTE), planDay: '2026-03-07' })
  state.settings.timeZone = 'America/Los_Angeles'
  const average = focusAverages(state, '2026-03-08').recent
  const jump = Date.parse('2026-03-08T03:00:00-07:00')
  assert.equal(average.through(jump - 1), (30 * MINUTE - 1) / 7)
  assert.equal(average.through(jump), 90 * MINUTE / 7)
  assert.equal(average.total, 120 * MINUTE / 7)
})

test('both occurrences of a repeated historical hour contribute their elapsed focus', () => {
  const start = Date.parse('2026-11-01T01:00:00-07:00')
  const state = plan({ ...record('focus', start, start + 120 * MINUTE), planDay: '2026-11-01' })
  state.settings.timeZone = 'America/Los_Angeles'
  const average = focusAverages(state, '2026-11-02').recent
  assert.equal(average.through(Date.parse('2026-11-02T01:30:00-08:00')), 60 * MINUTE / 7)
  assert.equal(average.total, 120 * MINUTE / 7)
})
