import assert from 'node:assert/strict'
import test from 'node:test'
import { gapSuggestions } from '../src/gap-suggestions.ts'
import { emptyPlan, gapLabelDefaults, MAX_RECORD_MS, MINUTE, readPlan, readSettings, reduce, shiftDay, type TimeRecord } from '../src/model.ts'

const day = '2026-11-03'
const at = (date: string, time: string) => Date.parse(date + 'T' + time + 'Z')
function activity(type: string, planDay: string, time: string, minutes = 20): TimeRecord {
  const start = at(planDay, time)
  return { id: crypto.randomUUID(), kind: 'other', type, planDay, start, end: start + minutes * MINUTE,
    title: 'Fictional remark', taskId: null, planned: null }
}

test('gap history counts distinct plan days per tier and breaks ties by recency', () => {
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const gap = { start: at(day, '08:00'), end: at(day, '09:00') }
  const prior = (n: number) => shiftDay(day, -n)
  state.records = [
    activity('nap', day, '06:45'), activity('walk', prior(14), '06:50'), activity('walk', prior(1), '07:05'),
    activity('shower', prior(1), '09:55'), activity('shower', prior(1), '08:30'),
    activity('game', prior(15), '08:00'), activity('cooking', prior(-1), '08:00'),
    activity('other', day, '08:00'), activity('sleep', day, '08:00'), activity('unknown', day, '08:00'),
    { ...activity('exercise', day, '09:00'), kind: 'break' }, { ...activity('call', day, '09:00'), kind: 'focus' },
  ]
  assert.deepEqual(gapSuggestions(state, day)(gap), ['walk', 'nap', 'shower'])
  assert.deepEqual(gapSuggestions(state, day)({ start: gap.start, end: gap.start + MAX_RECORD_MS + 1 }), [])
  assert.equal(gapSuggestions(state, day)({ start: gap.start, end: gap.start + MAX_RECORD_MS }).length, 3)
})

test('same-time windows use the planner clock through DST and wrap across midnight', () => {
  const state = emptyPlan()
  state.settings.timeZone = 'America/Los_Angeles'
  state.records = [
    activity('walk', '2026-10-31', '16:45'), // 09:45 PDT, within an 08:00–09:00 PST gap + 60 min
    activity('meal', '2026-11-02', '20:00'),
    activity('nap', '2026-10-31', '07:50'), // 00:50 PDT
  ]
  const suggest = gapSuggestions(state, day)
  assert.deepEqual(suggest({ start: at(day, '16:00'), end: at(day, '17:00') }), ['walk', 'meal', 'nap'])
  assert.deepEqual(suggest({ start: at(day, '07:40'), end: at(day, '08:20') }), ['nap', 'meal', 'walk'])
  state.records = [activity('walk', '2026-11-01', '08:55', 10), activity('meal', day, '22:00')]
  // The repeated 01:00 hour is present. A 01:55–01:05 record does not span midday.
  assert.equal(gapSuggestions(state, day)({ start: at(day, '20:00'), end: at(day, '20:30') })[0], 'meal')
})

test('legacy defaults require no stored field and explicit empty and valid ordered choices round-trip', () => {
  const state = emptyPlan()
  assert.deepEqual(gapLabelDefaults(readPlan(state).settings), ['wash-up', 'meal', 'commute'])
  assert.equal(Object.hasOwn(readPlan(state).settings, 'gapLabelDefaults'), false)
  const settings = readSettings({ gapLabelDefaults: ['other', 'sleep', 'x', 'meal', 'meal', 'chores', 'shower', 'nap'] })
  assert.deepEqual(settings.gapLabelDefaults, ['meal', 'chores', 'shower'])
  assert.deepEqual(readPlan({ ...state, settings: { gapLabelDefaults: [] } }).settings.gapLabelDefaults, [])
})

test('quick labels reuse precise manual entry validation, retaining the timeline owner after a zone change', () => {
  const state = emptyPlan()
  state.settings.timeZone = 'America/Los_Angeles'
  state.records = [activity('walk', day, '02:00', 25), activity('meal', day, '03:15', 25)]
  state.records[0].end += 123
  state.records[1].start += 456
  const gap = { day, start: state.records[0].end, end: state.records[1].start }
  const action = { type: 'label-gap', labels: ['commute'], gap, id: 'label' } as const
  const now = at(day, '20:00')
  const quick = reduce(state, action, now)
  const manual = reduce(state, { type: 'add-record', id: action.id, gap,
    record: { kind: 'other', type: 'commute', title: '', taskId: null, start: gap.start, end: gap.end } }, now)
  assert.equal(manual.records.at(-1)?.planDay, shiftDay(day, -1))
  assert.deepEqual(quick.records.at(-1), { ...manual.records.at(-1), planDay: day })
  assert.deepEqual(readPlan(JSON.parse(JSON.stringify(quick))).records, quick.records)
  assert.throws(() => reduce(quick, { ...action, id: 'second' }, now), /gap has changed/)
  assert.throws(() => reduce({ ...state, stops: { [day]: now } }, action, now), /locked/)
  for (const label of ['sleep', 'other', 'Dentist']) assert.throws(() => reduce(state, { ...action, labels: [label] }, now))
})

test('applying several labels preserves the full gap, guards, and ordinary single-record edits', () => {
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const now = at(day, '10:00')
  state.records = [activity('meal', day, '06:40'), activity('walk', day, '08:00')]
  state.records[0].end += 123
  state.records[1].start += 456
  const gap = { day, start: state.records[0].end, end: state.records[1].start }
  const action = { type: 'label-gap', id: 'routine', labels: ['wash-up', 'meal', 'commute'], gap } as const
  const saved = reduce(state, action, now)
  const record = saved.records.at(-1)!
  assert.deepEqual([record.type, ...(record.additionalTypes ?? [])], action.labels)
  assert.deepEqual([record.start, record.end, record.planDay], [gap.start, gap.end, day])
  assert.deepEqual(saved.records.slice(0, -1), state.records)
  assert.deepEqual(readPlan(JSON.parse(JSON.stringify(saved))).records, saved.records)
  // Each selected activity supplies history, including the non-default choices when reordered.
  state.settings.gapLabelDefaults = ['nap']
  const bounds = state.records.map(record => ({ ...record, kind: 'break' as const }))
  const selected = reduce({ ...state, records: bounds }, { ...action, labels: ['exercise', 'rest', 'chat'] }, now)
  assert.deepEqual(gapSuggestions(selected, shiftDay(day, 1))(gap), ['chat', 'exercise', 'rest'])
  assert.throws(() => reduce(saved, { ...action, id: 'again' }, now), /gap has changed/)
  assert.throws(() => reduce({ ...state, stops: { [day]: now } }, action, now), /locked/)
  for (const labels of [[], ['meal', 'meal'], ['meal', 'sleep'], ['other', 'walk'], ['walk', 'unknown']]) {
    assert.throws(() => reduce(state, { ...action, labels }, now))
  }

  const edit = { ...record, title: 'A routine', links: [{ path: 'Journal.md' }], end: gap.end - MINUTE }
  const changed = reduce(saved, { type: 'edit-record', id: record.id, record: edit }, now)
  assert.deepEqual(changed.records.at(-1), edit)
  const single = { ...edit, type: 'commute', additionalTypes: undefined }
  const one = reduce(changed, { type: 'edit-record', id: record.id, record: single }, now)
  const manual = reduce(state, { type: 'add-record', id: record.id, record: single, gap }, now)
  assert.deepEqual(one.records, manual.records)
  for (const kind of ['focus', 'break'] as const) {
    changed.days[day] = [{ id: 'study', title: 'Study', folder: null, day, estimate: 25, note: null, completedAt: null }]
    const converted = reduce(changed, { type: 'edit-record', id: record.id, record: { ...edit, kind, taskId: 'study' } }, now)
    const result = converted.records.at(-1)!
    assert.equal(result.type, null)
    assert.equal(Object.hasOwn(result, 'additionalTypes'), false)
    assert.deepEqual(result.links, edit.links)
  }
})
