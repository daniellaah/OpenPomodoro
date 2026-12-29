import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyPlan, MINUTE, type Task, type TimeRecord } from '../src/model.ts'
import { createRecordLookupCache, hasPlanItem, recordLookup, resumePoint } from '../src/related-records.ts'
import { mergeChecklists } from '../src/task-history.ts'

const from = '2026-12-26', day = '2026-12-27', next = '2026-12-28'
const first = { id: '1', title: 'Lesson' }
const second = { id: '2', title: 'Lesson' }
const chapter = { id: 'ch', title: 'Study', path: null, done: false, subtasks: [first, second] }
const module: Task = { id: 'A', title: 'Books', folder: null, day: from, note: null, estimate: 60, completedAt: null, children: [chapter] }
const parent = { id: 'ch', title: 'Earlier title' }
const session: TimeRecord = {
  kind: 'focus', id: 'one', taskId: 'A', planDay: from, type: null, folder: null, title: 'Books',
  tasks: [{ ...first, parent }, { ...second, parent, comment: 'Next page' }],
  start: 0, end: 17 * MINUTE, planned: 25,
}

test('related records count shared lessons once and follow only the carried chapter across days', () => {
  const state = emptyPlan()
  state.days[from] = [module]
  const renamed = { ...module, id: 'new', day, children: [] }
  state.days[day] = mergeChecklists(state, [renamed], [module], day, from)
  state.days[next] = mergeChecklists(state, [], state.days[day], next, day)
  const [current] = state.days[next]
  const carried = current.children![0]
  const other = { ...chapter, id: 'other' }
  state.days[from][0] = { ...module, children: [chapter, other] }
  state.records = [
    session, { ...session, id: 'wrong module', taskId: 'B' },
    { ...session, id: 'wrong day', planDay: day },
    { ...session, id: 'standalone', tasks: [{ ...parent, standalone: true }] },
    { ...session, id: 'other chapter', tasks: [{ ...first, parent: { ...parent, id: other.id } }] },
    { ...session, id: 'latest', taskId: current.id, planDay: next, end: 80 * MINUTE,
      tasks: [{ ...first, parent: { ...parent, id: carried.id } }] },
  ]
  const lookup = recordLookup(state)
  assert.deepEqual(lookup(next, current, carried).map(r => r.source.id), ['latest', 'one'])
  assert.deepEqual(lookup(from, module, chapter, '1').map(r => r.source.id), ['latest', 'one'])
  assert.deepEqual(lookup(next, current, carried, '2').map(r => r.source.id), ['one'])
  assert.deepEqual(lookup(from, module, other).map(r => r.source.id), ['other chapter'])
  assert.equal(lookup(from, module, chapter)[1].items.length, 2)
  assert.equal(hasPlanItem(module, { ...first, parent }), true)
  assert.equal(hasPlanItem(module, { ...first, parent: { ...parent, id: other.id } }), false)
  assert.equal(hasPlanItem(module, { ...parent, standalone: true }), false)
})

test('related time subtracts overlaps across all sessions before selecting task links', () => {
  const state = emptyPlan()
  state.records = [
    { ...session, id: 'late', start: 10 * MINUTE, end: 30 * MINUTE },
    { ...session, id: 'early', start: 0, end: 20 * MINUTE },
  ]
  const linked = () => recordLookup(state)(from, module, chapter).map(record => record.duration / MINUTE)
  assert.deepEqual(linked(), [10, 20])
  state.records[1] = { ...state.records[1], tasks: [] }
  assert.deepEqual(linked(), [10])
})

test('resume skips completed or deleted lessons, follows plan order, and uses only the relevant note', () => {
  const carried = { ...chapter, carry: { first: from, from, origin: chapter.id } }
  const record = { day: from, duration: 17 * MINUTE, source: { ...session, comment: 'Round' }, items: session.tasks! }
  assert.deepEqual(resumePoint(day, carried, [record]), { lesson: first, note: 'Round' })
  const partly = { ...carried, subtasks: [{ ...first, completed: { day: from, at: 1 } }, second] }
  assert.deepEqual(resumePoint(day, partly, [record]), { lesson: second, note: 'Next page' })
  const latest = { ...record, source: session, items: [{ ...second, parent }] }
  assert.deepEqual(resumePoint(day, carried, [latest, record]), { lesson: second, note: 'Next page' })
  assert.deepEqual(resumePoint(day, carried, [latest, { ...record, items: [{ ...first, parent }] }]),
    { lesson: second, note: undefined })
  const removed = { ...record, items: [{ ...first, parent, id: 'removed', comment: 'unrelated' }] }
  assert.deepEqual(resumePoint(day, partly, [removed]), { lesson: second, note: undefined })
  assert.equal(resumePoint(day, { ...carried, done: true }, [record]), undefined)
  assert.equal(resumePoint(day, chapter, [record]), undefined)
})

test('lookup reuses unrelated updates but follows record edits, carry and legacy day boundaries', () => {
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const start = Date.parse(day + 'T00:05Z')
  state.days[from] = [module]
  state.records = [{ ...session, planDay: undefined, start, end: start + 17 * MINUTE }]
  const linked = createRecordLookupCache()
  const first = linked(state)
  assert.equal(linked({ ...state, later: [] }), first)
  assert.equal(first(from, module, chapter).length, 0)
  const stopped = { ...state, stops: { [from]: start + 30 * MINUTE } }
  assert.equal(linked(stopped)(from, module, chapter).length, 1)
  const shifted = { ...stopped, settings: { ...state.settings, timeZone: 'Asia/Shanghai' }, stops: { [from]: start } }
  assert.equal(linked(shifted)(from, module, chapter).length, 0)
  const west = { ...shifted, settings: { ...shifted.settings, timeZone: 'America/Los_Angeles' } }
  assert.equal(linked(west)(from, module, chapter).length, 1)
  const [current] = mergeChecklists(west, [], [module], day, from)
  const copy = current.children![0]
  assert.equal(linked(west)(day, current, copy).length, 0)
  const carried = { ...west, days: { ...west.days, [day]: [current] } }
  assert.equal(linked(carried)(day, current, copy).length, 1)
  const edited = { ...carried, records: [{ ...state.records[0], comment: 'Updated' }] }
  assert.equal(linked(edited)(day, current, copy)[0].source.comment, 'Updated')
})
