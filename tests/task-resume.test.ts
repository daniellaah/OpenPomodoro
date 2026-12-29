import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyPlan, MINUTE, type Task, type TimeRecord } from '../src/model.ts'
import { hasPlanItem } from '../src/plan-list.ts'
import { resumeHistory, resumePoint } from '../src/task-resume.ts'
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

test('resume groups lessons by round and follows only the carried chapter through the selected day', () => {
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
  const lookup = resumeHistory(state)
  assert.deepEqual(lookup(next, current, carried).map(r => r.source.id), ['latest', 'one'])
  assert.deepEqual(lookup(from, module, chapter).map(r => r.source.id), ['one'])
  assert.deepEqual(lookup(from, module, other).map(r => r.source.id), ['other chapter'])
  assert.equal(lookup(from, module, chapter)[0].items.length, 2)
  assert.equal(hasPlanItem(module, { ...first, parent }), true)
  assert.equal(hasPlanItem(module, { ...first, parent: { ...parent, id: other.id } }), false)
  assert.equal(hasPlanItem(module, { ...parent, standalone: true }), false)
})

test('resume ignores accidental timers and keeps manual focus records', () => {
  const state = emptyPlan()
  state.records = [
    { ...session, id: 'manual', planned: null, end: 30000 },
    { ...session, id: 'accidental', end: 45000 },
  ]
  assert.deepEqual(resumeHistory(state)(from, module, chapter).map(r => r.source.id), ['manual'])
})

test('resume skips completed or deleted lessons, follows plan order, and uses only the relevant note', () => {
  const carried = { ...chapter, carry: { first: from, from, origin: chapter.id } }
  const record = { day: from, source: { ...session, comment: 'Round' }, items: session.tasks! }
  assert.deepEqual(resumePoint(carried, [record]), { lesson: first, note: 'Round' })
  const partly = { ...carried, subtasks: [{ ...first, completed: { day: from, at: 1 } }, second] }
  assert.deepEqual(resumePoint(partly, [record]), { lesson: second, note: 'Next page' })
  const latest = { ...record, source: session, items: [{ ...second, parent }] }
  assert.deepEqual(resumePoint(carried, [latest, record]), { lesson: second, note: 'Next page' })
  assert.deepEqual(resumePoint(carried, [latest, { ...record, items: [{ ...first, parent }] }]),
    { lesson: second, note: undefined })
  const removed = { ...record, items: [{ ...first, parent, id: 'removed', comment: 'unrelated' }] }
  assert.deepEqual(resumePoint(partly, [removed]), { lesson: second, note: undefined })
  assert.equal(resumePoint({ ...carried, done: true }, [record]), undefined)
  assert.equal(resumePoint(chapter, [record]), undefined)
})
