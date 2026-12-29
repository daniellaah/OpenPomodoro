import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { DeviceTimerStorage } from '../src/device-timer.ts'
import {
  activePlanDay, advance, dayDeadline, dayLocked, emptyPlan, nextOpenFocusHoursDay, focusHoursOn,
  extensionTime, extensionWindow, focusOpensAt, FOCUS_OPTIONS, planBasis, readPlan, reduce, type FocusHours, type Plan,
} from '../src/model.ts'

const day = '2026-03-10'
const next = '2026-03-11'
const at = (date: string, clock: string) => Date.parse(date + 'T' + clock + ':00Z')
const hours = { start: '08:00', end: '22:30' }
const cutoff = at(day, hours.end)
const task = { id: 'work', title: 'Read', folder: null, note: null, day, completedAt: null, estimate: 25 }

function versionSeven(stops: Record<string, number> = {}) {
  const { focusHoursChanges, ...snapshot } = emptyPlan()
  return readPlan({ ...snapshot, version: 7, stops, settings: { ...snapshot.settings, timeZone: 'UTC' },
    days: { [day]: [task] }, defaults: { [day]: [task] } })
}

const set = (state: Plan, value: FocusHours | null, now: number) =>
  reduce(state, { type: 'set-focus-hours', day: activePlanDay(state, now), hours: value }, now)
const start = (state: Plan, now: number, minutes = 25) =>
  reduce(state, { type: 'start-focus', taskId: task.id, id: 'focus', minutes }, now)
const recurring = () => set(versionSeven(), hours, at(day, '07:00'))

test('version 7 deadlines keep their exact cutoff and locks without creating focus hours', () => {
  const past = '2026-03-08'
  const priorStop = at('2026-03-09', '01:00')
  const migrated = versionSeven({ [past]: priorStop, [day]: cutoff })
  assert.equal(dayDeadline(migrated, past), priorStop)
  assert.equal(dayLocked(migrated, past, cutoff), true)
  assert.equal(dayLocked(migrated, '2026-03-09', cutoff), false)
  assert.equal(dayLocked(migrated, day, at(day, '20:00')), false)
  assert.equal(dayLocked(migrated, day, cutoff), true)
  assert.equal(dayDeadline(migrated, day), cutoff)
  assert.throws(() => start(migrated, at(day, '22:06')), /finish by 22:30/)
  assert.equal(focusHoursOn(migrated, next), null)
  assert.equal(dayDeadline(migrated, next), null)
  assert.equal(start(migrated, at(next, '09:00')).timer?.kind, 'focus')
})

test('a window saved during an overnight legacy day starts after its original rollover', () => {
  const stamp = at(next, '01:00')
  const now = at(next, '00:30')
  const old = versionSeven({ [day]: stamp })
  assert.equal(activePlanDay(old, now), day)
  assert.equal(dayDeadline(old, next), null)
  assert.equal(nextOpenFocusHoursDay(old, day, now), next)
  const saved = readPlan(set(old, hours, now))
  for (const state of [old, saved, set(saved, null, now)]) {
    assert.equal(activePlanDay(state, stamp - 1), day)
    assert.equal(activePlanDay(state, stamp), next)
    assert.equal(dayDeadline(state, day), stamp)
    assert.equal(start(state, now).timer?.planDay, day)
    assert.throws(() => start(state, now, 35), /finish by 01:00/)
    assert.equal(dayLocked(state, day, stamp), true)
  }
  assert.throws(() => start(saved, at(next, '07:30')), /starts at 08:00/)
  assert.equal(start(saved, at(next, '08:00')).timer?.planDay, next)
  assert.throws(() => start(saved, at(next, '22:06')), /finish by 22:30/)
})

test('a start gates only new focus, and the same daily hours survive reload and skipped days', () => {
  const saved = readPlan(JSON.parse(JSON.stringify(recurring())))
  for (const date of [day, next, '2026-04-19']) {
    assert.deepEqual(focusHoursOn(saved, date), hours)
    assert.equal(dayLocked(saved, date, at(date, '07:30')), false)
    assert.throws(() => start(saved, at(date, '07:30')), /starts at 08:00/)
    assert.equal(start(saved, at(date, '08:00')).timer?.kind, 'focus')
    assert.equal(start(saved, at(date, '22:05')).timer?.kind, 'focus')
    assert.throws(() => start(saved, at(date, '22:06')), /finish by 22:30/)
    assert.equal(dayLocked(saved, date, at(date, '22:30')), true)
  }
})

test('Save and Clear update today at and after the recurring cutoff, preserving earlier days', () => {
  const past = '2026-03-09'
  const saved = set(versionSeven(), hours, at(past, '07:00'))
  const extension = { ...hours, end: '23:00' }
  for (const now of [cutoff, at(day, '22:31')]) {
    const extended = readPlan(set(saved, extension, now))
    assert.equal(dayDeadline(extended, day), at(day, '23:00'))
    assert.equal(dayDeadline(extended, next), at(next, '23:00'))
    assert.equal(start(extended, now).timer?.kind, 'focus')
    assert.throws(() => start(extended, now, 35), /finish by 23:00/)
    assert.equal(dayLocked(extended, day, at(day, '23:00')), true)

    const earlier = set(saved, { ...hours, end: '21:00' }, now)
    assert.throws(() => start(earlier, now), /ended at 21:00/)
    const cleared = readPlan(set(earlier, null, now))
    for (const date of [day, next, '2026-04-19']) {
      assert.equal(dayDeadline(cleared, date), null)
      for (const minutes of FOCUS_OPTIONS) assert.equal(start(cleared, at(date, '23:59'), minutes).timer?.planned, minutes)
    }
    for (const state of [extended, earlier, cleared]) {
      assert.equal(dayDeadline(state, past), at(past, '22:30'))
      assert.equal(dayLocked(state, past, now), true)
      assert.equal(dayLocked(state, '2026-03-08', now), false)
    }
  }
})

test('reopening or moving a cutoff retains the focus recorded at the original cutoff', () => {
  const settled = advance(start(recurring(), at(day, '22:05')), cutoff)
  assert.equal(settled.records[0].end, cutoff)
  for (const value of [{ ...hours, end: '23:00' }, { ...hours, end: '20:00' }, null]) {
    const edited = readPlan(set(settled, value, at(day, '22:45')))
    assert.equal(edited.timer, null)
    assert.deepEqual(edited.records, settled.records)
    assert.deepEqual(edited.days, settled.days)
  }
})

test('early morning hours fall on one date and a past end immediately closes the open day', () => {
  const state = versionSeven()
  const now = at(day, '20:00')
  for (const invalid of [{ start: '22:00', end: '01:00' }, { start: '08:00', end: '08:00' }, { start: '08:00', end: '23:59' }]) {
    assert.throws(() => set(state, invalid, now), /later than the start time and before 23:59/)
  }
  assert.throws(() => set(state, { start: '00:00', end: '24:00' }, now), /start and an end/)
  assert.equal(dayDeadline(set(state, { start: '22:00', end: '23:58' }, now), day), at(day, '23:58'))
  const existing = { ...state, focusHoursChanges: [{ from: day, hours: { start: '22:00', end: '23:59' }, timeZone: 'UTC' }] }
  assert.equal(dayDeadline(readPlan(existing), day), at(day, '23:59'))
  const saved = set(state, { start: '00:15', end: '02:00' }, now)
  assert.equal(dayDeadline(saved, day), at(day, '02:00'))
  assert.equal(dayLocked(saved, day, now), true)
  assert.equal(activePlanDay(saved, at(next, '00:10')), next)
  assert.throws(() => start(saved, at(next, '00:10')), /starts at 00:15/)
  assert.equal(start(saved, at(next, '00:15')).timer?.kind, 'focus')
  assert.equal(dayLocked(saved, next, at(next, '02:00')), true)
})

test('moving the start during focus leaves it running until the usual recording action', () => {
  const running = start(recurring(), at(day, '08:05'))
  const changed = set(running, { ...hours, start: '09:00' }, at(day, '08:10'))
  assert.deepEqual(changed.timer, running.timer)
  const now = at(day, '08:30')
  const completed = reduce(advance(changed, now), { type: 'add-overtime', id: 'focus', breakId: 'rest' }, now)
  assert.deepEqual(completed.records, reduce(running, { type: 'add-overtime', id: 'focus', breakId: 'rest' }, now).records)
  assert.deepEqual(completed.records.map(record => [record.start, record.end]), [[at(day, '08:05'), now]])
  assert.throws(() => start(completed, at(day, '08:35')), /starts at 09:00/)
})

test('manual breaks run normally before the start and settle at the end', () => {
  const saved = recurring()
  const begin = (time: number) => reduce(saved, { type: 'start-break', id: 'break', minutes: 15 }, time)
  const running = begin(at(day, '07:30'))
  const changed = set(running, { ...hours, start: '09:00' }, at(day, '07:35'))
  assert.deepEqual(changed.timer, running.timer)
  const finish = (state: Plan) => reduce(state, { type: 'end-break', id: 'break' }, at(day, '07:40'))
  assert.deepEqual(finish(changed).records, finish(running).records)
  const late = advance(begin(at(day, '22:25')), cutoff)
  assert.equal(late.timer, null)
  assert.equal(late.records[0].end, cutoff)
  assert.throws(() => begin(cutoff), /ended at 22:30/)
})

test('changing the planner time zone preserves past cutoff instants', () => {
  const saved = recurring()
  const moved = reduce(saved, { type: 'settings', value: { timeZone: 'Europe/Berlin' } }, at(next, '08:00'))
  assert.equal(dayDeadline(moved, day), cutoff)
  assert.equal(focusOpensAt(moved, next), at(next, '07:00'))
  assert.equal(dayDeadline(moved, next), at(next, '21:30'))
})

async function saveInSystemZone(t: TestContext, window = hours) {
  const original = process.env.TZ
  t.after(() => {
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  })
  process.env.TZ = 'UTC'
  const plan = versionSeven()
  plan.settings.timeZone = ''
  const storage = new DeviceTimerStorage(() => null, () => {}, async () => {})
  const loaded = await storage.load(plan, true, at(day, '07:00'))
  return set(loaded, window, at(day, '07:00'))
}

test('reloading a closed planner day in another system zone keeps its cutoff and refuses focus', async t => {
  const saved = await saveInSystemZone(t)
  // A Clear scheduled for tomorrow by a previous version remains scheduled on upgrade.
  const snapshot = JSON.stringify({ ...saved, focusHoursChanges: [
    { from: next, hours: null, timeZone: 'UTC' }, ...saved.focusHoursChanges,
  ] })
  const now = at(day, '22:40')
  for (const zone of ['UTC', 'America/Los_Angeles']) {
    process.env.TZ = zone
    const storage = new DeviceTimerStorage(() => null, () => {}, async () => {})
    const restored = await storage.load(JSON.parse(snapshot), true, now)
    assert.equal(activePlanDay(restored, now), day)
    assert.equal(dayDeadline(restored, day), cutoff)
    assert.equal(dayLocked(restored, day, now), true)
    assert.throws(() => start(restored, now), /Focus ended/)
    assert.equal(dayDeadline(restored, next), null)
  }
})

test('after a system zone move, later focus windows open and end on the local calendar date', async t => {
  const saved = await saveInSystemZone(t)
  process.env.TZ = 'America/Los_Angeles'
  let disk = structuredClone(saved)
  const storage = new DeviceTimerStorage(() => null, () => {}, async state => { disk = structuredClone(state) })
  const moved = await storage.load(disk, true, at(day, '22:40'))
  assert.equal(dayDeadline(moved, day), cutoff)
  assert.equal(focusOpensAt(moved, next), at(next, '15:00'))
  assert.equal(dayDeadline(moved, next), at('2026-03-12', '05:30'))
  assert.equal(dayDeadline(readPlan(disk), next), at('2026-03-12', '05:30'))
})

test('a westward move preserves a date whose early window already closed ahead of the destination calendar', async t => {
  const early = { start: '00:15', end: '02:00' }
  const saved = await saveInSystemZone(t, early)
  const now = at(next, '05:00')
  const originalEnd = at(next, '02:00')
  assert.equal(dayLocked(saved, next, now), true)
  assert.equal(dayDeadline(saved, next), originalEnd)

  process.env.TZ = 'America/Los_Angeles'
  let disk = structuredClone(saved)
  const storage = new DeviceTimerStorage(() => null, () => {}, async state => { disk = structuredClone(state) })
  const moved = await storage.load(disk, true, now)
  assert.equal(activePlanDay(moved, now), day)
  const localHalfPastMidnight = Date.parse('2026-03-11T00:30:00-07:00')
  const cleared = set(moved, null, now)
  const extended = set(moved, hours, now)
  assert.equal(dayDeadline(cleared, day), null)
  assert.equal(dayDeadline(cleared, '2026-03-12'), null)
  assert.equal(dayDeadline(extended, day), Date.parse('2026-03-10T22:30:00-07:00'))
  assert.equal(dayDeadline(extended, '2026-03-12'), Date.parse('2026-03-12T22:30:00-07:00'))
  for (const plan of [moved, readPlan(disk), cleared, extended]) {
    assert.equal(dayDeadline(plan, next), originalEnd)
    assert.equal(activePlanDay(plan, localHalfPastMidnight), next)
    assert.equal(dayLocked(plan, next, localHalfPastMidnight), true)
    assert.throws(() => start(plan, localHalfPastMidnight), /Focus ended/)
  }
  assert.equal(dayDeadline(moved, '2026-03-12'), Date.parse('2026-03-12T02:00:00-07:00'))
})

test('crossing the date line updates the intervening open day and preserves the later closed day', () => {
  const plan = emptyPlan()
  plan.settings.timeZone = 'Pacific/Kiritimati'
  const now = Date.parse('2026-03-12T00:20:00+14:00')
  const old = set(plan, { start: '00:05', end: '00:15' }, Date.parse('2026-03-12T00:00:00+14:00'))
  const moved = reduce(old, { type: 'settings', value: { timeZone: 'Etc/GMT+12' } }, now)
  assert.equal(activePlanDay(moved, now), '2026-03-10')
  assert.equal(dayDeadline(moved, '2026-03-11'), null)
  assert.equal(dayLocked(moved, '2026-03-12', now), true)

  const window = { start: '08:00', end: '21:00' }
  const saved = readPlan(set(moved, window, now))
  for (const date of ['2026-03-10', '2026-03-11', '2026-03-13']) {
    assert.deepEqual(focusHoursOn(saved, date), window)
    assert.equal(dayDeadline(saved, date), Date.parse(date + 'T21:00:00-12:00'))
  }
  assert.equal(dayDeadline(saved, '2026-03-12'), Date.parse('2026-03-12T00:15:00+14:00'))
  assert.equal(dayLocked(saved, '2026-03-12', now), true)
})

const overnight = at(next, '03:00')
const extend = (state: Plan, now: number, until = overnight) =>
  reduce(state, { type: 'extend-deadline', day, until }, now)

test('one time picker resolves the next valid clock after the deadline up to the next opening', () => {
  const state = recurring()
  for (const now of [at(day, '22:15'), cutoff, at(day, '23:15'), at(next, '00:30')]) {
    const range = extensionWindow(state, now)!
    assert.equal(range.day, day)
    assert.equal(extensionTime(range, '03:00', state.settings), overnight)
    assert.equal(extensionTime(range, '08:00', state.settings), at(next, '08:00'))
    assert.throws(() => extensionTime(range, '08:01', state.settings), /later deadline/)
    assert.throws(() => extensionTime(range, '22:30', state.settings), /later deadline/)
    assert.throws(() => extend(state, now, at(next, '08:01')), /deadline changed/)
    const saved = readPlan(extend(state, now))
    assert.equal(dayDeadline(saved, day), overnight)
    assert.equal(focusOpensAt(saved, day), at(day, '08:00'))
    assert.equal(activePlanDay(saved, overnight - 1), day)
    assert.equal(activePlanDay(saved, overnight), next)
    assert.equal(dayDeadline(saved, next), at(next, hours.end))
    assert.equal(dayLocked(saved, day, overnight), true)
    assert.equal(extensionWindow(saved, overnight), null)
    assert.equal(start(saved, at(next, '02:35')).timer?.planDay, day)
    assert.throws(() => start(saved, at(next, '02:36')), /finish by 03:00/)
    assert.throws(() => set(saved, { ...hours, start: '01:00' }, now), /overlaps/)
  }
  const range = extensionWindow(state, cutoff)!
  assert.equal(extensionTime(range, '23:45', state.settings), at(day, '23:45'))
  assert.equal(extensionTime(range, '00:00', state.settings), at(next, '00:00'))
  assert.throws(() => extend(state, overnight), /deadline changed/)
  assert.equal(extensionWindow(versionSeven({ [day]: cutoff }), cutoff), null)
  assert.equal(extensionWindow(versionSeven(), cutoff), null)
  assert.throws(() => readPlan({ ...state, extensions: { [day]: { until: '03:00' } } }), /could not be read/)
})

test('reopen only an untouched morning and carry the final checklist once, even after a restart', () => {
  const state = recurring()
  state.settings.carryDay = day
  const child = { id: 'a', title: 'A', path: null, done: false }
  state.days[day] = [{ ...task, children: [child, { ...child, id: 'b', title: 'B' }] }]
  const now = at(next, '00:30')
  const rolled = readPlan(advance(state, now))
  assert.equal(rolled.days[next][0].children?.length, 2)
  const edited = reduce(rolled, { type: 'save-plan', day: next, basis: planBasis(rolled, next), rows: [] }, now)
  assert.throws(() => extend(edited, now), /deadline changed/)
  const resting = reduce(rolled, { type: 'start-break', id: 'rest' }, now)
  assert.throws(() => extend(resting, now), /deadline changed/)
  assert.throws(() => extend(advance(resting, at(next, '01:00')), at(next, '01:00')), /deadline changed/)
  const reopened = readPlan(extend(rolled, now))
  assert.equal(reopened.days[next], undefined)
  assert.equal(reopened.settings.carryDay, day)
  const completed = reduce(reopened, { type: 'save-plan', day, basis: planBasis(reopened, day),
    rows: [{ ...task, children: [{ ...child, done: true }, { ...child, id: 'b', title: 'B' }] }] }, now)
  const finish = { type: 'finish-day', day, expected: overnight } as const
  const later = extend(completed, now, at(next, '04:00'))
  assert.throws(() => reduce(later, finish, now), /deadline changed/)
  for (const closed of [advance(completed, overnight), reduce(completed, finish, now)]) {
    const saved = readPlan(closed)
    assert.equal(saved.settings.carryDay, next)
    assert.deepEqual(saved.days[next][0].children?.map(item => item.title), ['B'])
    assert.deepEqual(advance(saved, overnight), saved)
    assert.equal(extensionWindow(saved, overnight), null)
  }
  const early = readPlan(reduce(extend(state, cutoff), finish, at(day, '23:00')))
  assert.equal(dayLocked(early, day, at(day, '23:00')), true)
  assert.equal(extensionWindow(early, now), null)
})

test('recurring overnight hours and one-off extensions respect the planner zone and daylight saving gaps', () => {
  const state = versionSeven()
  state.settings.timeZone = 'America/New_York'
  const evening = Date.parse('2026-03-07T21:00:00-05:00')
  const saved = readPlan(set(state, { start: '08:00', end: '03:00', nextDay: true }, evening))
  const stop = Date.parse('2026-03-08T03:00:00-04:00')
  assert.equal(dayDeadline(saved, '2026-03-07'), stop)
  assert.equal(activePlanDay(saved, stop - 1), '2026-03-07')
  assert.equal(activePlanDay(saved, stop), '2026-03-08')
  assert.equal(dayDeadline(saved, '2026-03-08'), Date.parse('2026-03-09T03:00:00-04:00'))
  assert.throws(() => set(state, { ...hours, nextDay: true }, evening), /next focus start/)
  const range = extensionWindow(set(state, hours, evening), evening)!
  assert.throws(() => extensionTime(range, '02:30', state.settings), /does not exist/)
  assert.equal(extensionTime(range, '03:00', state.settings), stop)
})
