import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  activePlanDay, dailyPlan, defaultPlanOn, planBasis, planModuleKey, planProgress, moduleStats, suggestedModule, shiftDay, DEFAULT_SETTINGS, advance, availableFocusMinutes, breakAfter, dayStart, emptyPlan, focusByTask, focusTimeOnDate, dayDeadline, dayGaps, gaps, phase, readPlan, readSettings, recordsOn,
  focusTypePrefix, isManualRecord, localDateTime, namedFocusKey, parseLocalDateTime, reduce, sleepOn, suggestRecordRange, taskGroup, timeOnDay, totals, wallClock, workDay,
  type Action, type Plan, type RecordInput, type Settings,
} from '../src/model.ts'
import { PlanStore } from '../src/store.ts'

const minute = 60_000
const settings: Settings = { ...DEFAULT_SETTINGS, timeZone: 'America/Los_Angeles' }
const at = (clock: string) => Date.parse('2026-11-27T' + clock + ':00-08:00')
const start = at('09:00')
const day = '2026-11-27'
const task = { title: 'Write outline', day, estimate: 50, note: null }
const plan = (budget = task.estimate): Plan => {
  const row = { ...task, estimate: budget, id: 'a', folder: null, completedAt: null }
  return { ...emptyPlan(), settings, tasks: [row], days: { [day]: [row] }, defaults: { [shiftDay(day, -1)]: [row] } }
}
const focus = (state = plan(), now = start, id = 'f1', minutes = 25) =>
  reduce(state, { type: 'start-focus', taskId: 'a', id, minutes }, now)
/** Each action at its own moment, time passing in between as the plugin lets it. */
const run = (state: Plan, ...steps: [number, Action][]) => steps.reduce((next, [now, action]) => reduce(advance(next, now), action, now), state)
const spans = (state: Plan) => state.records.map(record => [record.kind, wallClock(record.start, settings), wallClock(record.end, settings)])

test('a day starts at 04:00 in the chosen zone, through both daylight saving changes', () => {
  for (const [time, expected] of [
    ['2026-03-08T10:30:00Z', '2026-03-07'],
    ['2026-03-08T11:00:00Z', '2026-03-08'],
    ['2026-11-01T08:30:00Z', '2026-10-31'],
    ['2026-11-01T09:30:00Z', '2026-10-31'],
    ['2026-11-01T12:00:00Z', '2026-11-01'],
  ]) assert.equal(workDay(Date.parse(time), settings), expected)
  assert.equal(workDay(at('03:59'), { ...settings, dayStartHour: 0 }), day)
  assert.equal(workDay(Date.parse('2026-11-27T12:00:00Z'), { ...settings, timeZone: 'Asia/Shanghai' }), day)
  assert.equal(dayStart('2026-03-08', settings), Date.parse('2026-03-08T04:00:00-07:00'))
  assert.equal(focusTimeOnDate(day, '20:00', settings), at('20:00'))
  assert.equal(dayDeadline(plan(), day), null)
})

test('the daily sleep slot follows the wake date, survives reload, and reopens after deletion', () => {
  const empty = plan()
  const bedtime = Date.parse('2026-11-26T23:40:00-08:00')
  const sleep = { type: 'add-sleep', id: 'overnight', day, start: bedtime, end: at('03:30') } as const
  assert.equal(sleepOn(empty, day), undefined)
  assert.throws(() => reduce(empty, { ...sleep, day: '2026-11-26' }, start), /wake time/)
  const saved = readPlan(JSON.parse(JSON.stringify(reduce(empty, sleep, start))))
  assert.equal(sleepOn(saved, day)?.start, bedtime)
  assert.equal(sleepOn(saved, '2026-11-26'), undefined)
  assert.equal(sleepOn(saved, '2026-11-28'), undefined)
  assert.throws(() => reduce(saved, { ...sleep, id: 'retry' }, start), /already recorded/)
  const edited = reduce(saved, { type: 'edit-record', id: sleep.id, record: { ...saved.records[0], end: at('07:20') } }, start)
  assert.equal(sleepOn(edited, day)?.end, at('07:20'))
  assert.equal(sleepOn(reduce(edited, { type: 'delete-record', id: sleep.id }, start), day), undefined)
})

test('existing sleep entries fill the slot in wake order regardless of when they were entered', () => {
  const night = { kind: 'other', type: 'sleep', title: '', taskId: null, start: at('01:00'), end: at('06:00') } as const
  const morning = { ...night, start: at('07:00'), end: at('08:00') }
  const saved = run(plan(), [start, { type: 'add-record', id: 'second', record: morning }],
    [start, { type: 'add-record', id: 'first', record: night }])
  assert.equal(sleepOn(saved, day)?.id, 'first')
  assert.equal(totals(recordsOn(saved, day)).focus, 0)
})

test('a wall time names a moment inside its planner day, past midnight included', () => {
  assert.equal(timeOnDay(day, '09:30', settings), at('09:30'))
  assert.equal(timeOnDay(day, '01:15', settings), Date.parse('2026-11-28T01:15:00-08:00'))
  assert.equal(wallClock(timeOnDay(day, '23:59', settings), settings), '23:59')
  // 02:30 does not exist in Los Angeles on the night the clocks go forward.
  assert.throws(() => timeOnDay('2026-03-07', '02:30', settings), /does not exist/)
  assert.throws(() => timeOnDay(day, '9:30', settings), /HH:MM/)
})

test('one overnight focus belongs entirely to its start plan, including the pomodoro', () => {
  const from = at('00:00') - 10 * minute, to = from + 25 * minute
  const yesterday = shiftDay(day, -1)
  const state = advance(focus(plan(), from), to)
  const rows = recordsOn(state, yesterday)
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].start, rows[0].end], [from, to])
  assert.deepEqual(totals(rows), { focus: 25 * minute, pomodoros: 1, rest: 0, other: 0 })
  assert.deepEqual(recordsOn(state, day), [])
  assert.deepEqual(focusByTask(rows).get('a'), { time: 25 * minute, pomodoros: 1 })
})

test('daily slices and editing respect skipped and repeated local hours', () => {
  const skipped = { ...settings, dayStartHour: 2 }
  assert.equal(dayStart('2026-03-08', skipped), Date.parse('2026-03-08T10:00:00Z'))
  assert.throws(() => parseLocalDateTime('2026-03-08T02:30', skipped, start), /does not exist/)
  const repeated = { ...settings, timeZone: 'Europe/Berlin', dayStartHour: 2 }
  assert.equal(dayStart('2026-10-25', repeated), Date.parse('2026-10-25T00:00:00Z'))
  for (const utc of ['2026-10-25T00:30:00Z', '2026-10-25T01:30:00Z']) {
    const original = Date.parse(utc)
    assert.equal(parseLocalDateTime('2026-10-25T02:30', repeated, original), original)
  }
})

test('tasks are planned, ordered, renamed with their notes and deleted', () => {
  let state = run(plan(),
    [start, { type: 'add-task', id: 'b', ...task, title: 'Read notes', note: 'Notes/Chapter.md' }],
    [start, { type: 'add-task', id: 'c', ...task, day: null }],
    [start, { type: 'move-task', id: 'b', target: 'a', after: false }],
    [start, { type: 'plan-task', id: 'a', day: null }],
    [start, { type: 'rename-note', from: 'Notes', to: 'Reference' }])
  assert.deepEqual(state.tasks.map(row => [row.id, taskGroup(row, day), row.note]), [
    ['b', 'today', 'Reference/Chapter.md'], ['a', 'later', null], ['c', 'later', null],
  ])
  assert.equal(taskGroup({ ...state.tasks[0], day: '2026-11-26' }, day), 'today')
  assert.equal(taskGroup({ ...state.tasks[0], day: '2026-11-28' }, day), 'later')
  assert.throws(() => reduce(state, { type: 'edit-task', id: 'a', ...task, title: 'x'.repeat(161) }, start), /title/)
  assert.throws(() => reduce(state, { type: 'edit-task', id: 'a', ...task, estimate: 1.5 }, start), /target/)
  assert.equal(reduce(state, { type: 'move-task', id: 'b', target: 'zzz', after: true }, start), state)
  state = reduce(state, { type: 'move-task', id: 'b', target: 'c', after: true }, start)
  assert.deepEqual(state.tasks.map(row => row.id), ['a', 'c', 'b'])
  state = reduce(state, { type: 'toggle-task', id: 'b' }, start)
  assert.equal(taskGroup(state.tasks[2], day), 'done')
  assert.deepEqual(reduce(state, { type: 'delete-task', id: 'c' }, start).tasks.map(row => row.id), ['a', 'b'])
})

test('a focus is given up before 15 minutes and stopped after, and its break starts by itself', () => {
  const state = focus()
  assert.equal(phase(state, start + minute).name, 'focus')
  assert.throws(() => reduce(state, { type: 'stop-focus', id: 'f1', breakId: 'b1' }, start + 14 * minute), /15 minutes/)
  assert.throws(() => reduce(state, { type: 'discard-focus', id: 'f1' }, start + 15 * minute), /Record 15 min & rest/)
  assert.equal(reduce(state, { type: 'discard-focus', id: 'older' }, start + minute), state)
  const dropped = reduce(state, { type: 'discard-focus', id: 'f1' }, start + minute)
  assert.equal(dropped.timer, null)
  assert.equal(dropped.records.length, 0)

  // The minute label and exact timer handoff use the same saved endpoint.
  const stopped = reduce(state, { type: 'stop-focus', id: 'f1', breakId: 'b1' }, start + 16 * minute + 40_000)
  assert.deepEqual(spans(stopped), [['focus', '09:00', '09:16']])
  assert.equal(focusByTask(stopped.records).get('a')?.time, 16 * minute + 40_000)
  assert.deepEqual(stopped.timer, { planDay: day, kind: 'break', id: 'b1', startedAt: start + 16 * minute + 40_000, planned: 5 })
  assert.equal(stopped.tasks[0].completedAt, null)
  assert.throws(() => focus(state, start + minute, 'f2'), /current focus/)
})

test('early and overtime finishes keep exact timestamps and count elapsed focus', () => {
  const from = start + 30_000
  const state = focus(plan(), from)
  for (const [type, minutes] of [['stop-focus', 15], ['add-overtime', 25]] as const) {
    const elapsed = minutes * minute + 40_000
    const end = from + elapsed
    const saved = reduce(state, { type, id: 'f1', breakId: 'b1' }, end)
    const [record] = saved.records
    assert.deepEqual([record.start, record.end], [from, end])
    assert.equal(totals(saved.records).focus, elapsed)
    assert.equal(saved.timer?.startedAt, end)
    assert.throws(() => reduce(state, { type: 'discard-focus', id: 'f1' }, end), {
      message: `This focus is long enough to count. Choose “Record ${minutes} min & rest”.`,
    })
  }
})

test('a pomodoro left to run out waits in overtime until its extra time is added or its break taken', () => {
  const renamed = reduce(focus(), { type: 'edit-task', id: 'a', ...task, title: 'Updated outline' }, start + minute)
  const late = start + 32 * minute + 5_000
  const waiting = advance(renamed, late)
  assert.equal(waiting, renamed)
  assert.equal(phase(waiting, late).name, 'overtime')
  assert.equal(waiting.records.length, 0)
  assert.throws(() => reduce(waiting, { type: 'add-overtime', id: 'f1', breakId: 'b1' }, start + 25 * minute - 1), /no extra/)
  const atBell = reduce(waiting, { type: 'add-overtime', id: 'f1', breakId: 'b1' }, start + 25 * minute)
  assert.deepEqual(spans(atBell), [['focus', '09:00', '09:25']])
  assert.equal(atBell.timer?.kind, 'break')
  assert.throws(() => reduce(waiting, { type: 'start-break', id: 'b1' }, start + 20 * minute), /current focus/)

  const added = reduce(waiting, { type: 'add-overtime', id: 'f1', breakId: 'b1' }, late)
  assert.deepEqual(spans(added), [['focus', '09:00', '09:32']])
  assert.equal(added.records[0].title, task.title)
  assert.equal(added.timer?.kind, 'break')

  // Taking the break records the planned 25 minutes: what ran past them is not focus.
  const rested = reduce(waiting, { type: 'start-break', id: 'b1', minutes: 10 }, late)
  assert.deepEqual(spans(rested), [['focus', '09:00', '09:25']])
  assert.deepEqual(rested.timer, { planDay: day, kind: 'break', id: 'b1', startedAt: late, planned: 10 })
  // Stopping the focus records the same overtime as the primary button.
  assert.deepEqual(reduce(waiting, { type: 'stop-focus', id: 'f1', breakId: 'b1' }, late), added)
})

test('a break runs past its deadline for a 15 minute grace, then stands as ended there', () => {
  const resting = reduce(emptyPlan(), { type: 'settings', value: settings }, start)
  const state = reduce(resting, { type: 'start-break', id: 'b1' }, start)
  assert.equal(phase(state, start + 4 * minute).name, 'break')
  assert.equal(phase(advance(state, start + 12 * minute), start + 12 * minute).name, 'break-overtime')
  const left = advance(state, start + 3 * 60 * minute)
  assert.equal(left.timer, null)
  assert.deepEqual(spans(left), [['break', '09:00', '09:20']])

  assert.deepEqual(spans(reduce(state, { type: 'end-break', id: 'b1' }, start + 7 * minute)), [['break', '09:00', '09:07']])
  const cancelled = reduce(state, { type: 'end-break', id: 'b1' }, start + minute - 1)
  assert.equal(cancelled.timer, null)
  assert.deepEqual(cancelled.records, [])
  assert.deepEqual(spans(reduce(state, { type: 'end-break', id: 'b1' }, start + minute)), [['break', '09:00', '09:01']])
  assert.equal(reduce(state, { type: 'end-break', id: 'b1' }, start).records.length, 0)
  const longer = reduce(state, { type: 'set-break', minutes: 20 }, start + 6 * minute)
  assert.equal(phase(longer, start + 19 * minute).name, 'break')
  assert.throws(() => reduce(state, { type: 'set-break', minutes: 7 }, start), /five-minute/)

  // Starting a focus ends the open break where the focus begins.
  const next = reduce({ ...plan(), timer: state.timer }, { type: 'start-focus', id: 'f1', taskId: 'a', minutes: 30 }, start + 8 * minute)
  assert.deepEqual(spans(next), [['break', '09:00', '09:08']])
  assert.equal(next.timer?.kind, 'focus')
})

test('the third pomodoro in a row earns the long break, and ten minutes away start the count again', () => {
  let state = plan(125)
  let now = start
  const lengths: number[] = []
  for (let round = 1; round <= 4; round += 1) {
    state = focus(state, now, 'f' + round)
    now += 25 * minute
    state = reduce(state, { type: 'stop-focus', id: 'f' + round, breakId: 'b' + round }, now)
    const rest = state.timer?.planned ?? 0
    lengths.push(rest)
    now += rest * minute
    state = reduce(state, { type: 'end-break', id: 'b' + round }, now)
  }
  // The long break itself is ten minutes or more away, so the fourth begins a new count.
  assert.deepEqual(lengths, [5, 5, 15, 5])
  assert.equal(totals(recordsOn(state, day)).pomodoros, 4)
  assert.equal(focusByTask(state.records).get('a')?.time, 100 * minute)
  assert.equal(breakAfter(state, now), 5)
  assert.equal(breakAfter({ ...state, settings: { ...settings, longBreakEvery: 2 } }, at('09:55')), 15)
})

test('focus ends for the day at the chosen hour', () => {
  const limited = reduce(plan(), { type: 'set-focus-hours', day, hours: { start: '00:00', end: '20:00' } }, start)
  assert.throws(() => focus(limited, at('19:40')), /finish by 20:00/)
  assert.throws(() => focus(limited, at('20:30')), /ended at 20:00/)
  assert.equal(focus({ ...plan(), settings: { ...settings } }, at('21:00')).timer?.kind, 'focus')

  // Left unconfirmed past the hour, a pomodoro counts at its planned length and nothing follows it.
  const pending = focus(limited, at('19:30'))
  assert.equal(advance(pending, at('19:59')), pending)
  const closed = advance(pending, at('20:00'))
  assert.equal(closed.timer, null)
  assert.deepEqual(spans(closed), [['focus', '19:30', '19:55']])
  // A break still open then stops there too.
  const resting = reduce(advance(pending, at('19:56')), { type: 'start-break', id: 'b1', minutes: 15 }, at('19:56'))
  assert.deepEqual(spans(advance(resting, at('22:00'))), [['focus', '19:30', '19:55'], ['break', '19:56', '20:00']])
  // Without the hour, an unconfirmed pomodoro waits until its day is over.
  const open = focus({ ...plan(), settings: { ...settings } }, at('23:00'))
  assert.equal(advance(open, at('23:59')), open)
  assert.equal(advance(open, Date.parse('2026-11-28T00:00:00-08:00')).timer, null)
})

test('a short rest after the third pomodoro keeps the long break due', () => {
  let state = plan(200)
  let now = start
  const lengths = []
  for (let i = 1; i <= 8; i++) {
    state = focus(state, now, 'f' + i)
    now += 25 * minute
    state = reduce(state, { type: 'stop-focus', id: 'f' + i, breakId: 'b' + i }, now)
    lengths.push(state.timer?.planned)
    now += (i === 4 ? 10 : 5) * minute
  }
  assert.deepEqual(lengths, [5, 5, 15, 15, 5, 5, 15, 15])
})

test('only a saved plan item can start a focus, even if another task is still in the catalog', () => {
  const state = reduce(plan(), { type: 'add-task', id: 'later', ...task, title: 'Someday', day: null }, start)
  for (const taskId of [null, 'gone', 'later']) {
    assert.throws(() => reduce(state, { type: 'start-focus', id: 'f1', taskId, title: 'Inbox zero', minutes: 25 }, start), /plan for this date/)
  }
  assert.throws(() => focus(state, start, 'f1', 20), /25 to 60/)
})

test('metadata edits preserve imported timestamps and historical overlaps; changed ranges are checked', () => {
  const work = { id: 'work', kind: 'focus' as const, type: 'work', title: 'Project', taskId: null,
    planned: 25, start: at('08:00') + 24_434, end: at('08:25') + 26_885 }
  const rest = { ...work, id: 'rest', kind: 'break' as const, type: null, start: at('08:25'), end: at('08:30') }
  const state = readPlan({ ...plan(), records: [work, rest] })
  const edit = (record: RecordInput) => reduce(state, { type: 'edit-record', id: work.id, expected: state.records[0], record }, start)
  const updated = edit({ ...work, comment: 'reviewed' }).records[0]
  assert.deepEqual([updated.start, updated.end, updated.comment], [work.start, work.end, 'reviewed'])
  assert.throws(() => edit({ ...work, end: at('08:26') }), /overlaps/)
  assert.equal(edit({ ...work, end: at('08:24') }).records[0].start, work.start)
  assert.deepEqual(moduleStats(recordsOn(state, day)).get(focusTypePrefix + 'work'),
    { time: work.end - work.start, pomodoros: 1 })
})

test('a legacy accidental timer remains stored but leaves the entire gap available', () => {
  const entry = { kind: 'break' as const, type: null, title: '', taskId: null, planned: 5 }
  const before = { ...entry, id: 'before', start: at('08:30'), end: at('08:50') }
  const accidental = { ...entry, id: 'tap', start: at('09:48') + 56_000, end: at('09:48') + 57_000 }
  const after = { ...entry, id: 'after', start: at('09:50'), end: at('09:55') }
  const state = readPlan({ ...plan(), records: [before, accidental, after] })
  assert.deepEqual(recordsOn(state, day, false).map(record => record.id), ['before', 'after'])
  assert.deepEqual(dayGaps(state, day), [{ start: before.end, end: after.start, short: false }])
  assert.equal(totals(state.records).rest, 25 * minute)
  const saved = reduce(state, { type: 'add-record', id: 'fill', record: {
    ...entry, start: before.end, end: after.start,
  } }, at('10:00'))
  assert.equal(saved.records.find(record => record.id === accidental.id)?.end, accidental.end)
  assert.deepEqual(dayGaps(saved, day), [])
})

test('Add record finds saveable time on either side of a record that crosses midnight', () => {
  const tomorrow = shiftDay(day, 1)
  const nextMidnight = at('23:59') + minute
  const overnight = { id: 'overnight', kind: 'break' as const, type: null, title: '', taskId: null, planned: null,
    start: at('23:35'), end: nextMidnight + 10 * minute + 500 }
  const now = overnight.end + minute
  const state = { ...plan(), records: [overnight] }
  const save = (selected: string, records = state.records) => {
    const current = { ...state, records }
    const range = suggestRecordRange(current, selected, now)
    assert.ok(range)
    const added = reduce(current, { type: 'add-record', id: 'new', record: { ...overnight, ...range } }, now).records.at(-1)!
    assert.deepEqual([added.start, added.end, added.planDay], [range.start, range.end, selected])
    return range
  }
  assert.deepEqual(save(tomorrow), { start: overnight.end, end: now })
  const earlier = { ...overnight, id: 'earlier', start: at('22:00'), end: at('23:34') }
  for (const end of [nextMidnight, overnight.end]) {
    assert.deepEqual(save(day, [{ ...overnight, end }, earlier]), { start: earlier.end, end: overnight.start })
  }
  assert.ok(save(day).end <= overnight.start)
  assert.equal(suggestRecordRange({ ...state, records: [{ ...overnight, start: at('00:00') }] }, day, now), null)
})

test('manual handoffs trim seconds at either edge, preserving one-minute and contained conflicts', () => {
  const prior = { id: 'rest', kind: 'break' as const, type: null, title: '', planned: 5, taskId: null,
    start: at('08:00'), end: at('08:05') + 51_000 }
  const next = { ...prior, id: 'next', start: at('08:29') + 40_000, end: at('08:35') }
  const state = { ...plan(), records: [next, prior] }
  const add = (from: number, to: number) => reduce(state, { type: 'add-record', id: 'meal',
    record: { kind: 'other', type: 'meal', title: '', taskId: null, start: from, end: to } }, start)
  const added = add(at('08:05'), at('08:30')).records.at(-1)!
  assert.deepEqual([added.start, added.end], [prior.end, next.start])
  assert.throws(() => add(at('08:05'), at('08:06')), /at least one minute/)
  assert.throws(() => add(at('08:04'), at('08:30')), /overlaps/)
  assert.throws(() => add(at('08:01'), at('08:03')), /overlaps/)
  assert.throws(() => add(at('07:59'), at('08:06')), /overlaps/)
})

test('overlapping time is credited once across daily totals, modules, tasks, and personal best', () => {
  const first = { id: 'f1', kind: 'focus' as const, folder: 'A', type: null, title: 'One', taskId: 'a',
    planned: 25, start: at('08:00'), end: at('08:25') + 51_000 }
  const second = { ...first, id: 'f2', folder: 'B', taskId: 'b', start: at('08:25'), end: at('08:50') }
  const inside = { ...first, id: 'rest', kind: 'break' as const, start: at('08:05'), end: at('08:06') }
  const state = { ...plan(), records: [second, inside, first] }
  const rows = recordsOn(state, day)
  assert.deepEqual(totals(rows), { focus: 50 * minute, pomodoros: 2, rest: 0, other: 0 })
  assert.equal(moduleStats(rows).get('B')?.time, 25 * minute - 51_000)
  assert.equal(focusByTask(rows).get('b')?.time, 25 * minute - 51_000)
})

test('short gaps extend existing non-focus rows in the daily view without changing source times', () => {
  const row = (id: string, kind: RecordInput['kind'], start: string, end: string) => ({
    id, kind, type: null, title: id, taskId: null, planned: null, start: at(start), end: at(end),
  })
  const state = { ...plan(), records: [
    row('first', 'focus', '09:00', '09:25'), row('rest', 'break', '09:27', '09:30'),
    row('meal', 'other', '09:33', '09:58'), row('next', 'focus', '10:00', '10:25'),
    row('later', 'focus', '10:28', '10:53'), row('last', 'break', '10:58', '11:05'),
  ] }
  const records = recordsOn(state, day)
  assert.deepEqual(records.map(r => [r.start, r.end]), [
    [at('09:00'), at('09:25')], [at('09:25'), at('09:33')], [at('09:33'), at('10:00')],
    [at('10:00'), at('10:25')], [at('10:28'), at('10:53')], [at('10:58'), at('11:05')],
  ])
  assert.deepEqual(totals(records), { focus: 75 * minute, rest: 15 * minute, other: 27 * minute, pomodoros: 3 })
  assert.deepEqual(recordsOn(state, day, false).map(r => [r.start, r.end]), state.records.map(r => [r.start, r.end]))
  assert.deepEqual([records[1].source.start, records[1].source.end], [at('09:27'), at('09:30')])
  assert.deepEqual(dayGaps(state, day), [
    { start: at('10:25'), end: at('10:28'), short: true },
    { start: at('10:53'), end: at('10:58'), short: false },
  ])
})

test('a break filling a selected gap belongs to its displayed plan day after a timezone change', () => {
  const owner = shiftDay(day, -1)
  const left = { id: 'left', kind: 'focus' as const, type: null, title: '', taskId: null, planned: 25,
    start: at('09:00'), end: at('09:25'), planDay: owner }
  const right = { ...left, id: 'right', start: at('09:32'), end: at('09:57') }
  const state = { ...plan(), records: [left, right] }
  const gap = { day: owner, start: left.end, end: right.start }
  const record = { kind: 'break' as const, type: null, title: '', taskId: null, start: gap.start, end: gap.end }
  const next = reduce(state, { type: 'add-record', id: 'rest', record, gap }, at('10:00'))
  assert.equal(next.records.at(-1)?.planDay, owner)
  assert.deepEqual(dayGaps(next, owner), [])
  assert.equal(totals(recordsOn(next, owner)).rest, 7 * minute)
})

test('partial focus fills leave both confirmed remainders visible after restoring the plan', () => {
  const first = { id: 'first', kind: 'focus' as const, type: null, title: '', taskId: 'a', planned: 25,
    start: at('09:00'), end: at('09:25') + 59_900 }
  const timer = { id: 'next', kind: 'focus' as const, title: '', taskId: 'a', planned: 25, startedAt: at('09:32') }
  const state = { ...plan(), records: [first], timer }
  const gap = { day, start: first.end, end: timer.startedAt }
  const now = at('09:33')
  const partial = reduce(state, { type: 'add-record', id: 'partial', gap, record: {
    ...first, start: at('09:26'), end: at('09:31'),
  } }, now)
  const restored = readPlan(partial)
  assert.deepEqual(dayGaps(restored, day), [
    { start: first.end, end: at('09:26'), short: true },
    { start: at('09:31'), end: timer.startedAt, short: true },
  ])
  const record = { kind: 'other' as const, type: 'meal', title: '', taskId: null, start: first.end, end: at('09:26') }
  assert.throws(() => reduce(restored, { type: 'add-record', id: 'tiny', record }, now), /at least one minute/)
  assert.throws(() => reduce(restored, { type: 'add-record', id: 'tiny', record, gap }, now), /gap has changed/)
  const tiny = reduce(restored, { type: 'add-record', id: 'tiny', record, gap: { day, start: record.start, end: record.end } }, now)
  assert.equal(recordsOn(tiny, day).find(r => r.id === 'tiny')?.source.end, record.end)
  assert.deepEqual(dayGaps(tiny, day), [{ start: at('09:31'), end: timer.startedAt, short: true }])
})

test('short gaps absorb into the outer edge even when the clock crosses 04:00', () => {
  const rest = { id: 'rest', kind: 'break' as const, type: null, title: '', taskId: null, planned: 5,
    start: at('03:49'), end: at('03:59') }
  const nested = { ...rest, id: 'nested', kind: 'focus' as const, start: at('03:55'), end: at('03:58') }
  const next = { ...nested, id: 'next', start: at('04:02'), end: at('04:27') }
  const state = { ...plan(), records: [nested, next, rest] }
  assert.equal(totals(recordsOn(state, shiftDay(day, -1))).rest, 0)
  assert.equal(totals(recordsOn(state, day)).rest, 13 * minute)
  assert.equal(totals(recordsOn(state, day)).focus, 25 * minute)
})

test('gaps require two confirmed endpoints from the same plan day', () => {
  const left = { id: 'left', kind: 'focus' as const, type: null, taskId: null, planned: null, title: '',
    start: at('03:30'), end: at('03:57') }
  const right = { ...left, id: 'right', start: at('04:03'), end: at('04:30') }
  const later = { ...right, id: 'later', start: right.start + 3 * 86400000, end: right.end + 3 * 86400000 }
  const state = readPlan({ ...plan(), records: [later, left, right] })
  assert.deepEqual(dayGaps(state, shiftDay(day, -1)), [])
  assert.deepEqual(dayGaps(state, day), [{ start: left.end, end: right.start, short: false }])
  assert.deepEqual(dayGaps(state, shiftDay(day, 1)), [])
})

test('next-day deadlines own early morning tasks, sleep owns its wake date, and closure locks every record operation', () => {
  const previous = shiftDay(day, -1)
  for (const clock of ['02:00', '04:00']) {
    const stamp = at(clock)
    const withStop = readPlan({ ...plan(), version: 7, stops: { [previous]: stamp } })
    assert.equal(activePlanDay(withStop, stamp - 1), previous)
    assert.equal(activePlanDay(withStop, stamp), day)
    const data = { kind: 'other' as const, type: 'meal', taskId: null, title: '', start: at('00:10'), end: at('00:30') }
    const saved = reduce(withStop, { type: 'add-record', id: 'meal', record: data }, stamp - 1)
    assert.equal(saved.records[0].planDay, previous)
    const slept = reduce(saved, { type: 'add-sleep', id: 'night', day, start: at('00:40'), end: at('01:30') }, stamp)
    assert.equal(slept.records[1].planDay, day)
    for (const action of [{ type: 'edit-record', id: 'meal', record: data }, { type: 'delete-record', id: 'meal' },
      { type: 'add-record', id: 'again', record: { ...data, start: at('00:00'), end: at('00:05') } }] as const) {
      assert.throws(() => reduce(slept, action, stamp), /locked/)
    }
    assert.equal(readPlan({ ...slept, stops: {} }).records[0].planDay, previous)
    assert.equal(focusTimeOnDate(previous, clock, settings), stamp - 24 * 60 * minute)
  }
})

test('another day’s sleep occupies real time without becoming a duplicate row or an editable gap', () => {
  const before = { id: 'first', kind: 'break' as const, type: null, taskId: null, title: '', planned: null,
    planDay: day, start: at('00:00'), end: at('00:10') }
  const next = { ...before, id: 'next', start: at('00:13'), end: at('00:23') }
  const sleep = { ...before, id: 'night', planDay: shiftDay(day, 1), kind: 'other' as const, type: 'sleep',
    start: at('00:10'), end: at('00:14') }
  const state = { ...plan(), records: [before, sleep, next] }
  assert.deepEqual(dayGaps(state, day, false, minute), [])
  assert.deepEqual(recordsOn(state, day).map(r => r.id), ['first', 'next'])
  assert.equal(totals(recordsOn(state, day)).rest, 19 * minute)
})

test('sleep keeps its actual boundaries and only adjacent waking activities absorb short gaps', () => {
  const sleep = { id: 'sleep', kind: 'other' as const, type: 'sleep', title: '', taskId: null, planned: null,
    start: at('06:00'), end: at('09:00') }
  const rest = { ...sleep, id: 'rest', kind: 'break' as const, type: null, start: at('05:45'), end: at('05:58') }
  const focus = { ...rest, id: 'focus', kind: 'focus' as const, start: at('09:02'), end: at('09:27') }
  const state = { ...plan(), records: [focus, sleep, rest] }
  const rows = recordsOn(state, day)
  assert.deepEqual(rows.map(r => [r.start, r.end]), [[rest.start, sleep.start], [sleep.start, sleep.end], [focus.start, focus.end]])
  assert.deepEqual(dayGaps(state, day, true, minute), [{ start: sleep.end, end: focus.start, short: true }])
  const after = { ...rest, start: focus.start, end: focus.end }
  assert.equal(recordsOn({ ...state, records: [after, sleep] }, day)[1].start, sleep.end)
})

test('imported sleep is excluded from manual reporting while manually entered sleep still counts', () => {
  const sleep = { id: 'job-search:sleep:123', kind: 'other' as const, type: 'sleep', title: '', taskId: null,
    planned: null, start: at('05:00'), end: at('08:00') }
  assert.equal(isManualRecord(sleep), false)
  assert.equal(isManualRecord({ ...sleep, id: 'manual-sleep' }), true)
})

test('records are written, corrected and deleted without overlapping', () => {
  const now = at('12:00')
  const meal: RecordInput = { kind: 'other', type: 'meal', title: '', taskId: null, start: at('11:00') + 30_000, end: at('11:30') }
  let state = run(focus(plan(100)), [start + 25 * minute, { type: 'stop-focus', id: 'f1', breakId: 'b1' }], [start + 30 * minute, { type: 'end-break', id: 'b1' }],
    [now, { type: 'add-record', id: 'r1', record: meal }])
  assert.deepEqual(spans(state), [['focus', '09:00', '09:25'], ['break', '09:25', '09:30'], ['other', '11:00', '11:30']])
  assert.deepEqual(gaps(recordsOn(state, day), now), [{ start: at('09:30'), end: at('11:00') }, { start: at('11:30'), end: now }])
  assert.deepEqual(gaps(recordsOn(state, day), null).length, 1)

  const refuse = (change: Partial<RecordInput>, reason: RegExp, id = 'r2') =>
    assert.throws(() => reduce(state, { type: 'add-record', id, record: { ...meal, start: at('10:00'), end: at('10:30'), ...change } }, now), reason)
  refuse({ end: at('11:10') }, /overlaps the record from 11:00 to 11:30/)
  refuse({ start: at('09:10'), end: at('09:20') }, /overlaps/)
  refuse({ end: at('10:00') }, /after the start/)
  refuse({ start: at('11:40'), end: at('12:01') }, /future/)
  refuse({ type: null }, /Say what this time was/)
  refuse({}, /already added/, 'r1')
  refuse({ kind: 'focus', taskId: 'gone' }, /plan for this date/)

  // A recorded focus session adds one pomodoro to both the task and the day.
  state = reduce(state, { type: 'add-record', id: 'r2', record: { kind: 'focus', type: null, title: 'Catch-up', taskId: 'a', start: at('10:00'), end: at('10:40') } }, now)
  assert.deepEqual(focusByTask(state.records).get('a'), { time: 65 * minute, pomodoros: 2 })
  assert.deepEqual(totals(recordsOn(state, day)), { focus: 65 * minute, pomodoros: 2, rest: 5 * minute, other: 30 * minute })

  // A timer's record keeps that it came from the timer when its times are corrected; a record may keep its own place.
  state = reduce(state, { type: 'edit-record', id: 'f1', record: { kind: 'focus', type: null, title: 'Write outline', taskId: 'a', start: at('08:55'), end: at('09:25') } }, now)
  assert.equal(state.records.find(record => record.id === 'f1')?.planned, 25)
  assert.deepEqual(spans(state)[0], ['focus', '08:55', '09:25'])
  state = reduce(state, { type: 'delete-record', id: 'r1' }, now)
  assert.equal(state.records.length, 3)
  assert.throws(() => reduce(state, { type: 'edit-record', id: 'r1', record: meal }, now), /no longer available/)

  // Nothing can be written over a running timer.
  const running = focus(state, now, 'f2')
  assert.throws(() => reduce(running, { type: 'add-record', id: 'r3', record: { ...meal, start: at('11:50'), end: at('12:05') } }, now + 10 * minute), /running timer/)
})

test('a saved running timer is restored after a restart and passing time is written once', async () => {
  const saved = JSON.stringify(reduce(focus(), { type: 'stop-focus', id: 'f1', breakId: 'b1' }, start + 25 * minute))
  let writes = 0
  let disk = ''
  let now = start + 27 * minute
  const restored = PlanStore.restore(JSON.parse(saved), async state => {
    writes += 1
    disk = JSON.stringify(state)
  }, () => {}, () => now)
  await restored.dispatch()
  assert.equal(restored.state.timer?.kind, 'break')
  assert.equal(writes, 0)
  now = start + 90 * minute
  await Promise.all([restored.dispatch(), restored.dispatch(), restored.dispatch()])
  const afterDeadline = restored.state
  assert.equal(afterDeadline.timer, null)
  assert.equal(writes, 1)
  assert.deepEqual(spans(restored.state), [['focus', '09:00', '09:25'], ['break', '09:25', '09:45']])
  assert.deepEqual(readPlan(JSON.parse(disk)), restored.state)

  // A file that changed underneath replaces the state without being written back.
  await restored.replace(JSON.parse(saved))
  assert.equal(restored.state.timer?.id, 'b1')
  assert.equal(writes, 1)
  await assert.rejects(restored.replace({ version: 9 }), /could not be read/)
  assert.equal(restored.state.timer?.id, 'b1')
})

test('writes are serialized: one of two starts wins, and a failed save publishes nothing', async () => {
  let fail = true
  const store = PlanStore.restore(plan(), async () => {
    if (fail) throw new Error('disk unavailable')
  }, () => {}, () => start)
  await assert.rejects(store.dispatch({ type: 'start-focus', taskId: 'a', id: 'failed', minutes: 25 }), /disk unavailable/)
  const afterFailedSave = store.state
  assert.equal(afterFailedSave.timer, null)

  fail = false
  const results = await Promise.allSettled([
    store.dispatch({ type: 'start-focus', taskId: 'a', id: 'f1', minutes: 25 }),
    store.dispatch({ type: 'start-focus', taskId: 'a', id: 'f2', minutes: 25 }),
  ])
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected'])
  assert.equal(store.state.timer?.id, 'f1')
})

test('an empty external reload keeps history and the running timer through the next save', async () => {
  const before = reduce(focus(), { type: 'stop-focus', id: 'f1', breakId: 'b1' }, start + 25 * minute)
  const writes: Plan[] = []
  const store = PlanStore.restore(before, async next => { writes.push(next) }, () => {}, () => start + 26 * minute)
  for (const value of [null, undefined]) {
    await assert.rejects(store.replace(value), /could not reload/)
    assert.deepEqual(store.state, before)
  }
  assert.equal(writes.length, 0)
  await store.dispatch({ type: 'add-task', id: 'b', ...task })
  assert.deepEqual(writes[0].records, before.records)
  assert.deepEqual(writes[0].timer, before.timer)
  assert.deepEqual(writes[0].tasks.map(task => task.id), ['a', 'b'])
  await store.replace(emptyPlan())
  assert.deepEqual(store.state, emptyPlan())
})

test('saved data from the first layout is upgraded; broken or newer data is never taken for an empty plan', () => {
  const first = {
    version: 1, breakReady: null,
    tasks: [{ id: 'a', ...task, completedAt: null }],
    sessions: [
      { kind: 'focus', id: 'f1', taskId: 'a', title: 'Write outline', startedAt: start + 20_000, endsAt: start + 20_000 + 25 * minute, endedAt: start + 20_000 + 25 * minute },
      { kind: 'break', id: 'b1', minutes: 5, startedAt: start + 26 * minute, endsAt: start + 31 * minute, endedAt: start + 30 * minute },
    ],
    timer: { kind: 'focus', id: 'f2', taskId: 'a', title: 'Write outline', startedAt: start + 40 * minute, endsAt: start + 70 * minute },
  }
  const upgraded = readPlan(first)
  assert.deepEqual(upgraded.records.map(record => [record.kind, record.start, record.end, record.planned, record.taskId]), [
    ['focus', start + 20_000, start + 20_000 + 25 * minute, 25, 'a'], ['break', start + 26 * minute, start + 30 * minute, 5, null],
  ])
  assert.deepEqual(upgraded.timer, { folder: null, note: null, kind: 'focus', id: 'f2', taskId: 'a', title: 'Write outline', startedAt: start + 40 * minute, planned: 30 })
  assert.deepEqual(upgraded.settings, DEFAULT_SETTINGS)
  assert.deepEqual(readPlan(JSON.parse(JSON.stringify(upgraded))), upgraded)

  assert.deepEqual(readPlan(null), emptyPlan())
  assert.throws(() => readPlan({ ...plan(), version: emptyPlan().version + 1 }), /could not be read/)
  assert.throws(() => readPlan({ ...plan(), records: [{ id: 'r' }] }), /could not be read/)
  assert.throws(() => readPlan({ ...plan(), tasks: [...plan().tasks, ...plan().tasks] }), /same ID/)
  // A record whose task was deleted is still a record.
  const stopped = reduce(focus(), { type: 'stop-focus', id: 'f1', breakId: 'b1' }, start + 25 * minute)
  assert.equal(readPlan(reduce(stopped, { type: 'delete-task', id: 'a' }, start + 26 * minute)).records[0].taskId, 'a')
})

test('legacy focus paths are recovered field by field from the owning plan, then the catalog', () => {
  const row = { ...plan().tasks[0], folder: 'Coding', note: 'Coding/Plan.md' }
  const previous = shiftDay(day, -1)
  const base = { kind: 'focus' as const, type: null, title: row.title, taskId: row.id,
    planDay: previous, start, end: start + 25 * minute, planned: 25 }
  const catalogOnly = { ...row, id: 'catalog-only', note: 'Coding/Catalog.md' }
  const raw = { ...plan(), tasks: [{ ...row, note: 'Coding/New.md' }, catalogOnly],
    days: { [previous]: [row], [day]: [{ ...row, note: 'Coding/Today.md' }] },
    records: [
      { ...base, id: 'no-folder', note: 'Session.md' },
      { ...base, id: 'no-note', folder: 'Archived' },
      { ...base, id: 'neither' },
      { ...base, id: 'null-folder', folder: null },
      { ...base, id: 'null-note', note: null },
      { ...base, id: 'both-null', folder: null, note: null },
      { ...base, id: 'catalog', taskId: catalogOnly.id },
    ] }
  const migrated = readPlan(raw)
  assert.deepEqual(migrated.records.map(r => [r.folder, r.note]), [
    ['Coding', 'Session.md'], ['Archived', row.note], ['Coding', row.note],
    [null, row.note], ['Coding', null], [null, null], ['Coding', catalogOnly.note],
  ])
  const edited = reduce(migrated, { type: 'save-plan', day: previous, historical: true,
    basis: planBasis(migrated, previous), rows: [{ ...row, note: 'Coding/Edited.md' }] }, start)
  assert.deepEqual(edited.records, migrated.records)
  assert.deepEqual(readPlan(JSON.parse(JSON.stringify(edited))), edited)
})

test('a deleted task keeps its history and folderless statistics when a namesake is planned', () => {
  const namesake = { ...plan().tasks[0], folder: 'Writing', note: 'Writing/Outline.md' }
  const record = { id: 'session', kind: 'focus' as const, type: null, title: namesake.title,
    taskId: 'deleted', start, end: start + 25 * minute, planned: 25 }
  const migrated = readPlan({ ...plan(), tasks: [namesake], days: { [day]: [namesake] }, records: [record] })
  assert.deepEqual(migrated.records, [{ ...record, planDay: day, folder: null, note: null }])
  const reusedId = { ...namesake, id: record.taskId }
  const edited = reduce(migrated, { type: 'save-plan', day, basis: planBasis(migrated, day), rows: [reusedId] }, record.end)
  const restored = readPlan(JSON.parse(JSON.stringify(edited)))
  assert.deepEqual(restored.records, migrated.records)
  const rows = recordsOn(restored, day)
  const expected = { time: 25 * minute, pomodoros: 1 }
  assert.deepEqual(moduleStats(rows), new Map([[planModuleKey({ id: record.taskId, folder: null }), expected]]))
  assert.deepEqual(focusByTask(rows), new Map([[record.taskId, expected]]))
})

test('legacy folder lists have no effect on saved plans, defaults or carry settings', () => {
  const state = plan()
  const [base] = state.tasks
  const coding = { ...base, folder: 'Coding' }
  const design = { ...base, folder: 'System Design', id: 'design' }
  const legacy = { ...state, settings: {}, days: { [day]: [coding] }, defaults: { [day]: [coding, design] } }
  const expected = readPlan({ ...legacy, settings: { carryDay: day } })
  for (const moduleFolders of [[], ['System Design'], ['No longer in the plan']]) {
    const imported = readPlan({ ...legacy, settings: { carryDay: day, moduleFolders } })
    assert.equal('moduleFolders' in imported.settings, false)
    assert.deepEqual(imported, expected)
    assert.deepEqual(readPlan(JSON.parse(JSON.stringify(imported))), expected)
  }
})

test('settings fall back to their defaults one by one, and a day cannot move under a running timer', () => {
  assert.deepEqual(readSettings({ focusMinutes: 50, shortBreak: 7, timeZone: 'Mars/Olympus', dayStartHour: 6, focusEndHour: 5, goalHours: 0 }), {
    ...DEFAULT_SETTINGS, focusMinutes: 50, dayStartHour: 6,
  })
  assert.throws(() => reduce(focus(), { type: 'settings', value: { ...settings, dayStartHour: 5 } }, start), /running timer/)
  assert.equal(reduce(focus(), { type: 'settings', value: { ...settings, notifications: false } }, start).settings.notifications, false)
})

test('Other items have independent identities, targets, defaults and historical records', () => {
  const empty = { ...emptyPlan(), settings }
  const rows = ['Outline', 'Practice'].map((title, index) => ({ ...task, title, id: String(index), folder: null, completedAt: null }))
  let state = reduce(empty, { type: 'save-plan', day, basis: planBasis(empty, day), rows, asDefault: true }, start)
  assert.deepEqual(dailyPlan(readPlan(state), shiftDay(day, 1)).map(row => row.title), ['Outline', 'Practice'])
  state = reduce(state, { type: 'start-focus', id: 'timer', taskId: '0', minutes: 25 }, start)
  state = reduce(state, { type: 'stop-focus', id: 'timer', breakId: 'rest' }, start + 25 * minute)
  const entry: RecordInput = { kind: 'focus', type: null, taskId: '1', title: '', start: at('08:00'), end: at('08:10') }
  state = reduce(state, { type: 'add-record', id: 'manual', record: entry }, start + 26 * minute)
  const stats = moduleStats(recordsOn(state, day))
  assert.equal(planProgress([rows[0]], stats).focus, 25 * minute)
  assert.equal(planProgress([rows[1]], stats).focus, 10 * minute)
  const renamed = { ...rows[1], title: 'Practice questions' }
  state = reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows: [rows[0], renamed] }, start + 26 * minute)
  assert.equal(state.records.find(row => row.id === 'manual')?.title, renamed.title)
  assert.equal(state.records.find(row => row.id === 'timer')?.title, rows[0].title)
  const stale = { ...state, records: state.records.map(row => row.id === 'manual' ? { ...row, title: 'Practice' } : row) }
  assert.deepEqual(readPlan(stale).records, state.records)
  state = reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows: [rows[0]] }, start + 26 * minute)
  state = reduce(state, { type: 'edit-record', id: 'manual', record: { ...entry, end: at('08:12') } }, start + 26 * minute)
  assert.equal(state.records.find(row => row.id === 'manual')?.title, renamed.title)
  assert.throws(() => reduce(state, { type: 'add-record', id: 'later', record: { ...entry, start: at('08:15'), end: at('08:20') } }, start + 26 * minute), /plan for this date/)
  assert.throws(() => reduce(state, { type: 'edit-record', id: 'manual', record: { ...entry, start: entry.start - 86400000, end: entry.end - 86400000 } }, start + 26 * minute), /plan for this date/)
})

test('version two keeps task identities, links and focus history when folder categories are introduced', () => {
  const state = reduce(focus(), { type: 'stop-focus', id: 'f1', breakId: 'b' }, start + 25 * minute)
  const old = { ...state, version: 2, tasks: [{ id: 'a', ...task, note: 'Notes/Outline.md', completedAt: null }] }
  const restored = readPlan(old)
  assert.deepEqual(restored.tasks, [{ ...old.tasks[0], folder: null }])
  assert.deepEqual(restored.records, old.records)
  assert.deepEqual(restored.timer, old.timer)
  assert.deepEqual(readPlan(JSON.parse(JSON.stringify(restored))), restored)
})

test('editing target minutes preserves the category and task detail and accepts an empty target', () => {
  const state = reduce(plan(), { type: 'add-task', id: 'coding', folder: 'Study/Coding', ...task, note: 'Study/Coding/Notes.md' }, start)
  const original = state.tasks.find(row => row.id === 'coding')!
  for (const estimate of [0, 120, null]) {
    const next = reduce(state, { type: 'set-estimate', id: 'coding', estimate }, start)
    assert.deepEqual(next.tasks.find(row => row.id === 'coding'), { ...original, estimate })
    assert.deepEqual(next.tasks.find(row => row.id === 'a'), state.tasks.find(row => row.id === 'a'))
  }
  for (const estimate of [-1, 1.5, 1441]) {
    assert.throws(() => reduce(state, { type: 'set-estimate', id: 'coding', estimate }, start), /whole target/)
  }
})

test('quick editing one part of a task preserves the other, including after an intervening edit', () => {
  let state = reduce(plan(), { type: 'set-task-detail', id: 'a', note: 'Study/Outline.md' }, start)
  state = reduce(state, { type: 'set-task-detail', id: 'a', title: 'New outline' }, start)
  assert.deepEqual([state.tasks[0].title, state.tasks[0].note], ['New outline', 'Study/Outline.md'])
  state = reduce(state, { type: 'set-task-detail', id: 'a', note: null }, start)
  assert.deepEqual([state.tasks[0].title, state.tasks[0].note], ['New outline', null])
})

test('queued settings edits retain the daily focus hours', async () => {
  const store = new PlanStore(plan(), async () => {}, () => {}, () => start)
  await Promise.all([
    store.dispatch({ type: 'set-focus-hours', day, hours: { start: '00:00', end: '11:00' } }),
    store.dispatch({ type: 'settings', value: { dayStartHour: 5 } }),
  ])
  assert.equal(dayDeadline(store.state, day), at('11:00'))
})

test('focus choices include an exact fit and distinguish insufficient time before cutoff', () => {
  const cutoff = at('20:00')
  assert.deepEqual(availableFocusMinutes(cutoff, cutoff - 30 * minute), [25, 30])
  assert.deepEqual(availableFocusMinutes(cutoff, cutoff - 30 * minute + 1), [25])
  assert.deepEqual(availableFocusMinutes(cutoff, cutoff - 15 * minute), [])
  assert.deepEqual(availableFocusMinutes(null, cutoff), [25, 30, 35, 40, 45, 50, 55, 60])
})

test('the v3 migration preserves timers and history, deduplicates dated modules and keeps loose thoughts', () => {
  const todayTask = { id: 'coding', folder: 'Coding', ...task, completedAt: null }
  const legacy = { ...emptyPlan(), version: 3, settings, tasks: [todayTask, { ...todayTask, id: 'extra', title: 'Second note' }, { ...todayTask, id: 'loose', day: null }] }
  const timer = { kind: 'focus', id: 'timer', taskId: 'extra', title: 'Second note', planned: 25, startedAt: start }
  const value = readPlan({ ...legacy, timer })
  assert.equal(dailyPlan(value, day).length, 1)
  assert.deepEqual(value.later.map(note => note.id), ['extra', 'loose'])
  assert.deepEqual(value.timer, { ...timer, folder: 'Coding', note: null })
  const recorded = reduce(value, { type: 'stop-focus', id: 'timer', breakId: 'rest' }, start + 25 * minute)
  assert.deepEqual(moduleStats(recordsOn(recorded, day)).get('Coding'), { time: 25 * minute, pomodoros: 1 })
  assert.deepEqual(readPlan(JSON.parse(JSON.stringify(recorded))), recorded)
})

test('explicitly saved defaults carry the plan forward while actuals stay on their own day', () => {
  const initial = { ...emptyPlan(), settings }
  const linked = { id: 'coding', folder: 'Coding', ...task, estimate: 25, completedAt: null }
  const design = { ...linked, id: 'design', folder: 'Design', title: '' }
  const action: Extract<Action, {type: 'save-plan'}> = { type: 'save-plan', day, basis: planBasis(initial, day), rows: [linked, design], asDefault: true }
  let state = reduce(initial, action, start)
  assert.throws(() => reduce(state, action, start), /changed/)
  assert.throws(() => reduce(state, { ...action, basis: planBasis(state, day), rows: [linked, linked] }, start), /unique/)
  assert.equal(suggestedModule(state, day)?.id, 'coding')
  state = reduce(state, { type: 'start-focus', taskId: 'coding', minutes: 25, id: 'timer' }, start)
  state = reduce(state, { type: 'stop-focus', id: 'timer', breakId: 'rest' }, start + 25 * minute)
  assert.equal(suggestedModule(state, day)?.id, 'design')
  state = reduce(state, { type: 'end-break', id: 'rest' }, start + 26 * minute)
  assert.equal(dailyPlan(state, day).find(row => row.id === linked.id)?.title, linked.title)
  const tomorrow = shiftDay(day, 1)
  assert.deepEqual(dailyPlan(state, tomorrow).map(row => [row.folder,row.title,row.estimate]), [['Coding','',25],['Design','',25]])
  assert.equal(moduleStats(recordsOn(state, tomorrow)).size, 0)
  assert.deepEqual(readPlan(state), state)
})

test('only an explicit default carries edits or an empty plan into future days', () => {
  const row = { id: 'coding', folder: 'Coding', ...task, note: 'Coding/Outline.md', completedAt: null }
  const tomorrow = shiftDay(day, 1)
  const save = (state: Plan, rows: typeof row[], asDefault = false) =>
    reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows, asDefault }, start)
  let state = save({ ...emptyPlan(), settings }, [row])
  assert.deepEqual(dailyPlan(state, tomorrow), [])
  state = save(state, [row], true)
  assert.deepEqual(dailyPlan(state, day), [row])
  const blank = { ...row, title: '', note: null }
  assert.deepEqual(state.defaults[day], [blank])
  // Previously saved v7 templates could contain links and titles.
  const upgraded = readPlan({ ...state, defaults: { [day]: [row] } })
  assert.deepEqual(upgraded.defaults[day], [blank])
  assert.deepEqual(dailyPlan(upgraded, day), [row])
  assert.deepEqual(dailyPlan(upgraded, tomorrow), [{ ...blank, day: tomorrow }])
  state = save(state, [])
  assert.deepEqual(dailyPlan(state, day), [])
  assert.deepEqual(dailyPlan(readPlan(state), tomorrow), [{ ...blank, day: tomorrow }])
  state = save(state, [], true)
  assert.deepEqual(dailyPlan(readPlan(state), tomorrow), [])
})

test('settings edit the same dated default without overwriting a saved day or its linked task', () => {
  const initial = { ...emptyPlan(), settings }
  const row = { ...task, id: 'code', folder: 'Coding', note: 'Coding/Outline.md', completedAt: null }
  const saved = reduce(initial, { type: 'save-plan', day, basis: planBasis(initial, day), rows: [row], asDefault: true }, start)
  const defaults = defaultPlanOn(saved, day)
  const updated = { ...defaults[0], estimate: 90 }
  const edit = { type: 'save-default-plan' as const, day, basis: JSON.stringify(defaults), rows: [updated] }
  const next = readPlan(reduce(saved, edit, start))
  assert.deepEqual(defaultPlanOn(next, day), [updated])
  assert.deepEqual(dailyPlan(next, day), [row])
  assert.deepEqual(next.tasks, saved.tasks)
  assert.deepEqual(dailyPlan(next, shiftDay(day, 1)), [{ ...updated, day: shiftDay(day, 1) }])
  assert.throws(() => reduce(next, edit, start), /changed/)
})

test('legacy automatic routines leave saved days, focus records and active timers intact on upgrade', () => {
  const tracked = focus()
  const row = tracked.tasks[0]
  const record = { id: 'old-record', kind: 'focus', title: row.title, type: null, taskId: row.id,
    start: start - 40 * minute, end: start - 15 * minute, planned: 25 }
  const migrated = readPlan({ ...tracked, version: 6, records: [record], days: { [day]: [row] },
    routines: { [day]: [row] } })
  assert.deepEqual(migrated.days[day], [row])
  assert.deepEqual(dailyPlan(migrated, day), [row])
  assert.deepEqual(dailyPlan(migrated, shiftDay(day, 1)), [])
  assert.deepEqual(migrated.timer, tracked.timer)
  assert.deepEqual(migrated.records, [{ ...record, planDay: day, folder: null, note: null }])
  assert.deepEqual(readPlan(migrated), migrated)
})

test('Later notes are independent of modules; Undo cannot overwrite another change', () => {
  let state = reduce(emptyPlan(), { type: 'park', id: 'p', text: ' Follow up ' }, start)
  assert.equal(state.tasks.length, 0)
  assert.equal(state.later[0].text, 'Follow up')
  state = reduce(state, { type: 'park-state', id: 'p', expected: 'open', value: 'done' }, start)
  assert.throws(() => reduce(state, { type: 'park-state', id: 'p', expected: 'open', value: 'dropped' }, start))
  assert.equal(reduce(state, { type: 'park-state', id: 'p', expected: 'done', value: 'open' }, start).later[0].state, 'open')
})

test('Later edits check the saved text and open state when each queued write runs', async () => {
  const long = 'A'.repeat(320)
  const store = PlanStore.restore({ ...emptyPlan(), later: [
    { id: 'first', state: 'open', text: long }, { id: 'second', state: 'open', text: 'B' },
  ] }, async () => {}, () => {}, () => start)
  const edit = { type: 'edit-park', id: 'first', expected: long, text: long + ' corrected' } as const
  const saved = store.dispatch(edit)
  const stale = store.dispatch({ ...edit, text: 'stale' })
  await saved
  await assert.rejects(stale, /changed/)
  const after = store.state
  assert.deepEqual(after.later, [
    { id: 'first', state: 'open', text: edit.text }, { id: 'second', state: 'open', text: 'B' },
  ])
  await assert.rejects(store.dispatch({ ...edit, expected: edit.text, text: '  ' }), /thought/)
  await assert.rejects(store.dispatch({ ...edit, id: 'second', expected: 'B', text: long }), /300/)
  await assert.rejects(store.dispatch({ ...edit, id: 'missing' }), /changed/)
  assert.equal(store.state, after)
  for (const value of ['done', 'dropped'] as const) {
    await store.dispatch({ type: 'park-state', id: 'first', expected: 'open', value })
    await assert.rejects(store.dispatch({ ...edit, expected: edit.text, text: 'stale' }), /changed/)
    await store.dispatch({ type: 'park-state', id: 'first', expected: value, value: 'open' })
  }
})

test('manual focus beyond the deadline remains visible in daily totals', () => {
  const record: RecordInput = { kind: 'focus', type: 'pomodoro', title: '', taskId: 'a', start: at('19:55'), end: at('20:05') }
  const limited = reduce(plan(), { type: 'set-focus-hours', day, hours: { start: '00:00', end: '20:00' } }, start)
  assert.throws(() => reduce(limited, { type: 'add-record', id: 'late', record }, at('21:00')), /locked/)
  const logged = readPlan({ ...limited, records: [{ ...record, id: 'late', planned: null }] })
  assert.equal(totals(recordsOn(logged, day)).focus, 10 * minute)
  const other = reduce(plan(), { type: 'add-record', id: 'late', record: { ...record, kind: 'other' } }, at('21:00'))
  const prior = { ...other.records[0], id: 'before', start: at('19:05'), end: at('19:35') }
  assert.deepEqual(gaps([prior, other.records[0]], null), [{ start: at('19:35'), end: at('19:55') }])
  assert.throws(() => reduce(other, { type: 'edit-record', id: 'late', expected: prior, record }, at('21:00')), /changed/)
})

test('daily focus hours can extend the cutoff or be cleared', () => {
  const state = plan()
  const stop = (clock: string) => reduce(state, { type: 'set-focus-hours', day, hours: { start: '00:00', end: clock } }, start)
  assert.equal(dayDeadline(readPlan(stop('17:30')), day), at('17:30'))
  assert.throws(() => focus(stop('17:30'), at('17:06')), /17:30/)
  assert.equal(focus(stop('21:30'), at('21:05')).timer?.kind, 'focus')
  const cleared = reduce(stop('17:30'), { type: 'set-focus-hours', day, hours: null }, start)
  assert.equal(dayDeadline(readPlan(cleared), day), null)
  assert.equal(dayDeadline(stop('17:30'), shiftDay(day, 1)), at('17:30') + 24 * 60 * minute)
})

test('the next module follows the plan regardless of weekly allocation or manual records', () => {
  const initial = plan()
  const a = { ...initial.tasks[0], folder: 'A', estimate: 150 }
  const b = { ...a, id: 'b', folder: 'B' }
  const rows = [a, b]
  let state = reduce({ ...emptyPlan(), settings }, { type: 'save-plan', day, basis: planBasis(emptyPlan(), day), rows, asDefault: true }, start)
  const record: RecordInput = { taskId: 'a', kind: 'focus', type: null, title: 'reading', start: start - 24 * 60 * minute, end: start - (24 * 60 - 30) * minute }
  const yesterday = shiftDay(day, -1)
  state = reduce(state, { type: 'save-plan', day: yesterday, historical: true, basis: planBasis(state, yesterday), rows }, start)
  state = reduce(state, { type: 'add-record', id: 'yesterday', record }, start)
  assert.equal(suggestedModule(state, day)?.id, 'a')
  const session = { ...record, start, end: start + 85 * minute }
  state = reduce(state, { type: 'add-record', id: 'first', record: session }, session.end)
  assert.equal(suggestedModule(state, day)?.id, 'a')
  state = reduce(state, { type: 'edit-record', id: 'first', record: { ...session, end: start + 90 * minute } }, start + 90 * minute)
  assert.equal(suggestedModule(state, day)?.id, 'a')
  assert.equal(suggestedModule(state, day, row => row.id !== 'a')?.id, 'b')
  assert.equal(suggestedModule(state, day, () => false), undefined)
})

test('a break can span the day boundary and a record keeps the note selected at the start of focus', () => {
  const initial = { ...emptyPlan(), settings: { ...settings } }
  const resting = reduce(initial, { type: 'start-break', id: 'break', minutes: 15 }, at('03:55'))
  assert.equal(advance(resting, at('04:01')).timer?.kind, 'break')
  assert.deepEqual(spans(advance(resting, at('04:45'))), [['break', '03:55', '04:25']])
  const row = { ...plan().tasks[0], folder: 'Coding', note: 'Coding/A.md' }
  let state = reduce(initial, { type: 'save-plan', day, basis: planBasis(initial, day), rows: [row], asDefault: true }, start)
  state = reduce(state, { type: 'start-focus', id: 'f1', taskId: row.id, note: 'Coding/Session.md', minutes: 25 }, start)
  state = reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows: [{ ...row, note: 'Coding/B.md' }] }, start + minute)
  state = reduce(state, { type: 'stop-focus', id: 'f1', breakId: 'rest' }, start + 25 * minute)
  assert.deepEqual(state.records[0].tasks, [{ id: 'file:Coding/Session.md', standalone: true, title: 'Session.md', path: 'Coding/Session.md' }])
  state = reduce(state, { type: 'rename-note', from: 'Coding/Session.md', to: 'Coding/Archived.md' }, start + 25 * minute)
  assert.deepEqual(state.records[0].tasks, [{ id: 'file:Coding/Session.md', standalone: true, title: 'Archived.md', path: 'Coding/Archived.md' }])
  assert.equal(readPlan(state).days[day][0].note, 'Coding/B.md')
})

test('minute deadlines survive reload, ignore legacy closures, and reopen at the planner day boundary', () => {
  const oldSettings = { focusEndHour: 20, timeZone: settings.timeZone }
  const old = readPlan({ ...plan(), version: 4, routines: {}, closed: [day], settings: oldSettings })
  assert.equal(dayDeadline(old, day), null)
  const legacyTimer = { ...focus(), version: 5, routines: {}, settings: oldSettings }
  assert.equal(dayDeadline(readPlan(legacyTimer), day), at('20:00'))
  assert.equal(dayDeadline(readPlan({ ...legacyTimer, stops: { [day]: at('08:00') } }), day), at('20:00'))
  assert.equal(dayDeadline(readPlan({ ...legacyTimer, settings: { ...oldSettings, focusEndHour: null } }), day), null)
  assert.equal(dayDeadline(readPlan({ ...old, version: 5, routines: {}, stops: { [day]: at('22:00') } }), day), at('22:00'))
  const state = reduce(old, { type: 'set-focus-hours', day, hours: { start: '00:00', end: '20:17' } }, start)
  assert.deepEqual(readPlan(state), state)
  const exact = focus(state, at('19:52'))
  assert.equal(advance(exact, at('20:17')).timer, null)
  assert.throws(() => focus(state, at('19:52') + 1), /finish by 20:17/)
  assert.throws(() => focus(state, at('20:17')), /ended at 20:17/)
  const tomorrow = shiftDay(day, 1)
  const nextPlan = reduce(state, { type: 'save-plan', day: tomorrow, basis: planBasis(state, tomorrow),
    rows: state.days[day].map(row => ({ ...row, day: tomorrow })) }, at('00:00') + 24 * 60 * minute)
  assert.equal(focus(nextPlan, at('00:00') + 24 * 60 * minute).timer?.kind, 'focus')
  assert.equal(focus(nextPlan, at('04:00') + 24 * 60 * minute).timer?.kind, 'focus')
  assert.equal(focusTimeOnDate(day, '01:30', settings), at('01:30'))
  const shorter = reduce(exact, { type: 'set-focus-hours', day, hours: { start: '00:00', end: '19:58' } }, at('19:53'))
  assert.equal(advance(shorter, at('19:57')), shorter)
  assert.deepEqual(phase(shorter, at('19:57')), { name: 'focus', timer: shorter.timer, endsAt: at('19:58') })
  assert.deepEqual(spans(advance(shorter, at('20:30'))), [['focus', '19:52', '19:58']])
  const immediate = reduce(exact, { type: 'set-focus-hours', day, hours: { start: '00:00', end: '19:00' } }, at('19:55'))
  assert.equal(immediate.timer, null)
  assert.deepEqual(spans(immediate), [['focus', '19:52', '19:55']])
  assert.equal(totals(readPlan(immediate).records).pomodoros, 1)
})

test('daily focus hours use the first valid minute after a skipped time and first occurrence of a repeated time', () => {
  assert.equal(focusTimeOnDate('2026-03-08', '02:30', settings), Date.parse('2026-03-08T03:00:00-07:00'))
  const berlin = { ...settings, timeZone: 'Europe/Berlin' }
  assert.equal(focusTimeOnDate('2026-03-29', '02:30', berlin), Date.parse('2026-03-29T03:00:00+02:00'))
  assert.equal(focusTimeOnDate('2026-10-25', '02:30', berlin), Date.parse('2026-10-25T02:30:00+02:00'))
})

test('unplanned historical focus contributes to totals separately from a named Other plan item', () => {
  const state = plan()
  const record = { kind: 'focus', title: 'Work', type: null, taskId: 'a', planned: 25 } as const
  state.records = [
    { ...record, id: 'one', start, end: start + 27 * minute },
    { ...record, id: 'two', start: start + 27 * minute, end: start + 52 * minute },
    { ...record, id: 'manual', taskId: null, planned: null, start: start + 52 * minute, end: start + 140 * minute },
    { ...record, id: 'rest', kind: 'break', taskId: null, start: start + 140 * minute, end: start + 145 * minute },
  ]
  const end = start + 150 * minute
  const rows = [{ ...state.tasks[0], estimate: 140 }]
  const saved = readPlan(reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows, asDefault: true }, end))
  assert.deepEqual(dailyPlan(saved, day), rows)
  assert.equal(dailyPlan(saved, shiftDay(day, 1))[0].title, rows[0].title)
  const stats = moduleStats(recordsOn(saved, day))
  assert.deepEqual(stats.get(null), { time: 88 * minute, pomodoros: 1 })
  assert.deepEqual(stats.get(planModuleKey(rows[0])), { time: 52 * minute, pomodoros: 2 })
  assert.equal(suggestedModule(saved, day)?.id, rows[0].id)
  assert.equal(totals(recordsOn(saved, day)).focus, 140 * minute)
})

test('a planned-time menu choice applies only to the focus that opened the menu', () => {
  const action = { type: 'start-break', id: 'rest', focusId: 'f1' } as const
  const now = start + 32 * minute
  const active = focus()
  const done = reduce(active, action, now)
  assert.equal(done.records[0].end - done.records[0].start, 25 * minute)
  assert.equal(done.timer?.kind, 'break')
  const idle = plan()
  assert.equal(reduce(idle, action, now), idle)
  const other = focus(plan(), start, 'f2')
  assert.equal(reduce(other, action, now), other)
})

test('legacy manual goals are ignored while the saved plan and records survive an upgrade', () => {
  const original = plan()
  const imported = readPlan({ ...original, settings: { ...original.settings, goalHours: 7 }, goalHoursByDay: { [day]: 4 } })
  assert.deepEqual(imported, readPlan(original))
  assert.equal('goalHours' in imported.settings, false)
  assert.equal('goalHoursByDay' in imported, false)
})

test('manual folder focus keeps its attribution and words across reload, moves and a range-only edit', () => {
  const record = { kind: 'focus' as const, type: null, title: 'Original task', folder: 'Coding', note: 'Coding/A.md',
    links: [{ path: 'Coding/References.md' }, { url: 'https://example.org/' }],
    additionalTasks: [{ title: 'Second task', note: 'Coding/B.md', comment: 'Try DP' }],
    taskId: null, comment: 'Found a fix', start: at('08:00'), end: at('08:20') }
  let state = readPlan({ ...plan(), records: [{ ...record, id: 'manual', planned: null }] })
  state = reduce(state, { type: 'rename-note', from: 'Coding', to: 'Archive/Coding' }, start)
  state = reduce(state, { type: 'edit-record', id: 'manual', record: { ...state.records[0], end: at('08:23') } }, start)
  const restored = readPlan(JSON.parse(JSON.stringify(state)))
  assert.deepEqual(restored.records[0], { ...record, planDay: day, id: 'manual', planned: null, end: at('08:23'),
    links: [{ path: 'Archive/Coding/References.md' }, { url: 'https://example.org/' }],
    folder: 'Archive/Coding', note: 'Archive/Coding/A.md', additionalTasks: [{ title: 'Second task', note: 'Archive/Coding/B.md', comment: 'Try DP' }] })
  assert.deepEqual(moduleStats(recordsOn(restored, day)).get('Archive/Coding'), { time: 23 * minute, pomodoros: 1 })
  const edited = reduce(restored, { type: 'edit-record', id: 'manual', record: { ...restored.records[0], kind: 'break', title: 'Outside' } }, start)
  assert.equal(edited.records[0].folder, undefined)
  assert.equal(edited.records[0].note, null)
  assert.equal(edited.records[0].comment, undefined)
  assert.equal(edited.records[0].additionalTasks, undefined)
  const cleared = reduce(edited, { type: 'edit-record', id: 'manual', record: { ...edited.records[0], links: [] } }, start)
  assert.equal(readPlan(cleared).records[0].links, undefined)
})

test('a historical activity outside the picker keeps its ID, duration and notes on round trip', () => {
  const record = { kind: 'other' as const, type: 'retired-activity', title: 'Original words', taskId: null,
    id: 'archived', planned: null, start: at('08:00'), end: at('08:15') }
  const state = readPlan({ ...plan(), records: [record] })
  assert.deepEqual(state.records, [{ ...record, planDay: day }])
  const edited = reduce(state, { type: 'edit-record', id: record.id, record: { ...record, end: at('08:18') } }, start)
  assert.deepEqual(edited.records[0], { ...record, planDay: day, end: at('08:18'), note: null })
})

test('reused focus categories accumulate separately from Other and same-named vault folders', () => {
  const base = { kind: 'focus' as const, type: null, title: '', folder: null, taskId: null }
  const details = [{ activityName: 'Coding' }, { activityName: 'Coding' }, { folder: 'Coding', title: 'A' }, { title: 'Other task' }]
  const state = readPlan({ ...plan(), records: details.map((item, index) => ({ ...base, ...item, planned: null, id: 'focus-' + index,
    start: at('08:00') + index * 10 * minute, end: at('08:10') + index * 10 * minute })) })
  const stats = moduleStats(recordsOn(state, day))
  assert.equal(stats.get(namedFocusKey('Coding'))?.time, 20 * minute)
  assert.equal(stats.get('Coding')?.time, 10 * minute)
  assert.equal(stats.get(null)?.time, 10 * minute)
})

test('a named off-plan timer preserves its optional task and never advances a same-named folder', () => {
  const folder = { ...task, folder: 'Coding', id: 'coding', completedAt: null }
  const initial = { ...emptyPlan(), settings, days: { [day]: [folder] }, tasks: [folder] }
  for (const title of ['', 'Review plugin']) {
    let state = readPlan({ ...initial, timer: { kind: 'focus', id: 'free', taskId: null, activityName: 'Coding', folder: null, title, planned: 25, startedAt: start } })
    state = reduce(readPlan(state), { type: 'stop-focus', id: 'free', breakId: 'rest' }, start + 25 * minute)
    assert.deepEqual([state.records[0].activityName, state.records[0].title, state.records[0].folder], ['Coding', title, null])
    state = reduce(state, { type: 'start-focus', id: 'planned', taskId: 'coding', minutes: 25 }, start + 30 * minute)
    state = reduce(state, { type: 'stop-focus', id: 'planned', breakId: 'rest2' }, start + 55 * minute)
    const records = recordsOn(readPlan(state), day)
    assert.deepEqual(planProgress(dailyPlan(state, day), moduleStats(records)), { focus: 25 * minute, target: 50 * minute, pomodoros: 1 })
    assert.equal(totals(records).focus, 50 * minute)
    assert.equal(totals(records).pomodoros, 2)
  }
})

test('Later restores only distinct notes with literal states and keeps a valid plan on failed reload', async () => {
  const later = ['open', 'done', 'dropped'].map(state => ({ id: state, text: 'Follow up', state }))
  const saved = { ...emptyPlan(), later }
  const store = PlanStore.restore(saved, async () => assert.fail('wrote during reload'), () => assert.fail('published invalid data'))
  const current = store.state
  assert.deepEqual(current.later, later)
  for (const invalid of [[{ ...later[0], state: ['open'] }], [{ ...later[0], state: 'unexpected' }], [later[0], later[0]]]) {
    const input = { ...saved, later: invalid }
    const original = structuredClone(input)
    assert.throws(() => readPlan(input), /could not be read/)
    await assert.rejects(store.reload(async () => readPlan(input)), /could not be read/)
    assert.deepEqual(input, original)
    assert.equal(store.state, current)
  }
})

test('editing an end to Now preserves exact seconds on minute-aligned and precise records', () => {
  const now = Date.parse('2026-01-02T07:10:47Z')
  for (const seconds of [0, 15]) {
    const record = { id: 'fictional-focus', kind: 'focus', type: null, title: 'Write outline', taskId: 'a',
      planned: 25, planDay: '2026-01-01', start: Date.parse('2026-01-02T06:40:00Z') + seconds * 1000,
      end: Date.parse('2026-01-02T06:55:00Z') + seconds * 2000 } as const
    const state = { ...plan(), records: [record] }
    const saved = reduce(state, { type: 'edit-record', id: record.id, record: { ...record, end: now } }, now)
    assert.deepEqual(saved.records[0], { ...record, note: null, folder: null, end: now })
    assert.equal(localDateTime(saved.records[0].end, settings), '2026-01-01T23:10')
    assert.deepEqual(readPlan(JSON.parse(JSON.stringify(saved))).records, saved.records)
    const movedStart = Date.parse('2026-01-02T06:39:00Z')
    const moved = reduce(state, { type: 'edit-record', id: record.id, record: { ...record, start: movedStart, end: now } }, now)
    assert.equal(moved.records[0].start, movedStart)
    assert.equal(moved.records[0].end, now)
  }
})

test('Now end-only edits keep manual plan-day, lock and maximum-length rules across midnight', () => {
  const start = Date.parse('2026-01-02T07:50:00Z')
  const now = Date.parse('2026-01-02T08:10:00Z')
  const record = { id: 'fictional-midnight', kind: 'focus', type: null, title: 'Write outline', taskId: 'a',
    planned: 25, planDay: '2026-01-01', start, end: start + 5 * minute } as const
  const state = { ...plan(), records: [record] }
  const edit = (state: Plan, end: number, clock = now) => reduce(state, { type: 'edit-record', id: record.id, record: { ...record, end } }, clock)
  const manual = parseLocalDateTime('2026-01-02T00:10', settings, record.end)
  assert.deepEqual(edit(state, now), edit(state, manual))
  assert.equal(edit(state, now).records[0].planDay, record.planDay)
  const locked = { ...state, stops: { '2026-01-01': now - minute } }
  for (const end of [now, manual]) assert.throws(() => edit(locked, end), /locked/)
  const tooLong = start + 24 * 60 * minute + minute
  for (const end of [tooLong, parseLocalDateTime('2026-01-02T23:51', settings, record.end)]) {
    assert.throws(() => edit(state, end, tooLong), /at most 24 hours/)
  }
  const changed = { ...record, end: now }
  assert.throws(() => reduce({ ...state, records: [changed] }, {
    type: 'edit-record', id: record.id, expected: record, record: { ...record, end: now },
  }, now), /changed/)
})

test('renaming onto a missing module never persists duplicate paths in a day or default', async () => {
  for (const source of ['days', 'defaults'] as const) {
    const state = emptyPlan()
    state.settings = settings
    const rows = ['Books', 'Reading'].map(folder => ({ ...task, title: '', id: folder, folder, completedAt: null }))
    state.tasks = rows
    state[source][day] = rows
    let writes = 0
    const store = new PlanStore(readPlan(state), async () => { writes++ }, () => {}, () => start)
    await assert.rejects(store.dispatch({ type: 'rename-note', from: 'Books', to: 'Reading' }), /conflicts/)
    assert.equal(writes, 0)
    assert.deepEqual(readPlan(store.state)[source][day], rows)
  }
})

test('regenerating today keeps completed and open work, focus, and the running timer in their original modules', () => {
  const state = focus()
  const row = state.days[day][0]
  const coding = { ...row, id: 'code', title: '', folder: 'Coding', children: [
    { id: 'one', title: 'Review', done: false, path: null, subtasks: [{ id: 'sub', title: 'Read' }] },
    { id: 'two', title: 'Ship', done: true, path: null, completedAt: start - minute },
  ] }
  const extra = { ...row, id: 'extra', title: 'Other', children: [coding.children[1]] }
  const logged = { ...row, id: 'logged', title: 'Logged' }
  state.days[day] = [row, coding, extra, logged, { ...row, id: 'unused', title: 'Empty' }]
  state.tasks = state.days[day]
  state.records = [{ kind: 'focus', id: 'earlier', planDay: day, title: 'Logged', taskId: 'logged',
    start: start - 30 * minute, end: start - 5 * minute, planned: 25, type: null, folder: null, note: null }]
  state.defaults[day] = [
    { ...row, id: 'new', title: 'New', estimate: 35 },
    { ...row, id: 'template-code', title: '', folder: 'Coding', estimate: 120 },
  ]
  const before = structuredClone(state)
  const regenerate = (state: Plan) => reduce(state, { type: 'regenerate-plan', day, basis: planBasis(state, day) }, start)
  const next = regenerate(state)
  assert.deepEqual(next.days[day], [state.defaults[day][0], { ...coding, estimate: 120 },
    { ...row, estimate: 0 }, { ...extra, estimate: 0 }, { ...logged, estimate: 0 }])
  assert.deepEqual(next.defaults, before.defaults)
  assert.deepEqual(next.records, before.records)
  assert.deepEqual(next.timer, before.timer)
  assert.deepEqual(state, before)
  assert.deepEqual(regenerate(next), next)
  assert.deepEqual(readPlan(next).days[day], next.days[day])
})

test('regeneration matches unambiguous custom names and refuses stale, empty and past plans', () => {
  const state = plan()
  const original = state.days[day][0]
  state.defaults[day] = [{ ...original, id: 'different', estimate: 80 }]
  const action = { type: 'regenerate-plan', day, basis: planBasis(state, day) } as const
  const next = reduce(state, action, start)
  assert.deepEqual(next.days[day], [{ ...original, estimate: 80 }])
  assert.throws(() => reduce(next, action, start), /changed/)
  assert.throws(() => reduce(state, action, start + 24 * 60 * minute), /changed|locked/)
  state.defaults[day] = []
  assert.throws(() => reduce(state, { ...action, basis: planBasis(state, day) }, start), /changed/)
})
