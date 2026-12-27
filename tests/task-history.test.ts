import assert from 'node:assert/strict'
import test from 'node:test'
import { advance, dailyPlan, defaultPlanOn, emptyPlan, planBasis, readPlan, reduce, type Plan, type Task } from '../src/model.ts'
import { mergeChecklists, reuseTask, searchHistory, taskHistory } from '../src/task-history.ts'
import { PlanStore } from '../src/store.ts'

const from = '2026-12-26', day = '2026-12-27', later = '2026-12-30'
const at = (date: string, clock = '12:00') => Date.parse(date + 'T' + clock + 'Z')
const text = { id: 'a', title: 'Draft', path: null, done: false }
const file = { id: 'b', title: 'Read', path: 'Books/Note.md', done: false }
const done = { ...text, id: 'c', title: 'Practice', done: true, completedAt: at(from) }
const books: Task = { id: 'books', title: '', folder: 'Books', note: null, estimate: 60, completedAt: null, day: from }
const other: Task = { ...books, id: 'study', folder: null, title: 'Study' }
function fixture() {
  const state = emptyPlan()
  Object.assign(state.settings, { timeZone: 'UTC', carryDay: from })
  state.days[from] = [{ ...books, children: [text, done, file] }, { ...other, children: [{ ...text, id: 'x' }] }]
  state.defaults[from] = [{ ...books, id: 'template', estimate: 90 }]
  return state
}
const reload = (state: Plan) => readPlan(JSON.parse(JSON.stringify(state)))
const save = (state: Plan, rows: Task[]) =>
  reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows }, at(day))

test('carry only open tasks with new, stable daily IDs, default budgets and no changes to past plans', () => {
  const state = fixture()
  const next = advance(state, at(day))
  const [main, extra] = next.days[day]
  assert.equal(main.estimate, 90)
  assert.equal(extra.estimate, 0)
  assert.equal(extra.title, 'Study')
  assert.deepEqual(main.children?.map(task => [task.title, task.path, task.done, task.completedAt]),
    [['Draft', null, false, undefined], ['Read', file.path, false, undefined]])
  assert.notEqual(main.children![0].id, text.id)
  assert.deepEqual(next.days[day], advance(reload(state), at(day)).days[day])
  assert.equal(next.days[from], state.days[from])
  assert.equal(next.records, state.records)
  assert.equal(next.defaults, state.defaults)
  assert.deepEqual(reload(next), next)
  assert.equal(advance(next, at(day)), next)
  const after = advance(reload(next), at(later))
  assert.deepEqual(Object.keys(after.days), [from, day, later])
  assert.deepEqual(after.days[later][0].children![0].carry, { origin: text.id, first: from, from: day })
  assert.notEqual(after.days[later][0].children![0].id, main.children![0].id)
})

test('deletions, completion, a disabled switch and skipped days cannot resurrect old tasks', () => {
  const next = advance(fixture(), at(day))
  const row = next.days[day][0]
  const edited = save(next, [{ ...row, children: [{ ...row.children![0], done: true }] }])
  assert.equal(advance(reload(edited), at(later)).days[later], undefined)
  assert.equal(advance(save(next, []), at(later)).days[later], undefined)
  const off = reduce(next, { type: 'settings', value: { carryDay: undefined } }, at(day))
  assert.equal(advance(off, at(later)), off)
  const on = reduce(off, { type: 'settings', value: { carryDay: later } }, at(later))
  assert.equal(advance(on, at(later)), on)
  assert.equal(advance(on, at('2027-01-01')).days['2027-01-01'], undefined)
  assert.equal(on.days[day], next.days[day])
})

test('saving a default preserves even an untouched rollover, its tasks and today’s budget', () => {
  const next = advance(fixture(), at(day))
  const change = (state: Plan) => reduce(state, { type: 'save-default-plan', day,
    rows: [{ ...books, day, estimate: 120 }], basis: JSON.stringify(defaultPlanOn(state, day)) }, at(day))
  const { automaticDays, ...earlier } = next
  assert.deepEqual(automaticDays, [day])
  const updated = change(reload(next))
  assert.deepEqual(change(readPlan({ ...earlier, automaticDay: day })), updated)
  assert.deepEqual(updated.days[day], next.days[day])
  assert.equal(updated.automaticDays, undefined)
  assert.equal(dailyPlan(reload(updated), later)[0].estimate, 120)
  assert.deepEqual(updated.days[day][0].children, next.days[day][0].children)
  const saved = save(next, next.days[day])
  assert.equal(change(saved).days[day], saved.days[day])
  const running = reduce(next, { type: 'start-focus', taskId: 'template', id: 'timer', minutes: 25 }, at(day))
  assert.equal(change(running).days[day], running.days[day])
})

test('merge appends after existing open tasks, respects a checked path, and keeps independent namesakes', () => {
  const state = fixture()
  state.days[day] = [{ ...books, day, estimate: 30, children: [
    { ...text, id: 'different' }, { ...file, id: 'prior', done: true },
  ] }]
  const { children, estimate } = advance(state, at(day)).days[day][0]
  assert.equal(estimate, 30)
  assert.deepEqual(children!.map(item => item.id), ['different', 'carry:' + day + ':' + from + ':a', 'prior'])
  const named = { ...other, children: [text] }
  assert.equal(mergeChecklists(state, [], [named, { ...named, id: 'second' }], day, from).length, 2)
})

test('legacy overnight cutoff, locked dates and a running focus keep their own plan day', () => {
  const state = fixture()
  state.stops[from] = at(day, '02:00')
  assert.equal(advance(state, at(day, '01:59')), state)
  assert.ok(advance(state, at(day, '02:00')).days[day])
  state.stops[day] = at(day, '10:00')
  assert.equal(advance(state, at(day)), state)
  assert.ok(advance(state, at(later)).days[later])
  state.stops = {}
  state.timer = { kind: 'focus', startedAt: at(from, '23:50'), taskId: books.id, title: 'Books', id: 'timer', planned: 25, planDay: from }
  const active = advance(state, at(day, '00:01'))
  assert.equal(active.timer, state.timer)
  assert.ok(active.days[day])
  const settled = advance(active, at(day, '00:16'))
  assert.equal(settled.records[0].planDay, from)
  assert.equal(settled.days[day], active.days[day])
})

test('a failed rollover retries the whole snapshot and concurrent requests save just once', async () => {
  const state = fixture()
  let attempts = 0
  const store = new PlanStore(state, async () => { if (!attempts++) throw new Error('storage') }, () => {}, () => at(day))
  await assert.rejects(store.dispatch(), /storage/)
  assert.equal(store.state, state)
  await Promise.all([store.dispatch(), store.dispatch()])
  assert.equal(attempts, 2)
  assert.equal(dailyPlan(store.state, day)[0].children?.length, 2)
})

test('history searches only older tasks in the same module and reuses a clean copy of the latest match', () => {
  const { days } = fixture()
  days['2026-12-01'] = [{ ...books, children: [{ ...text, title: ' Draft ' }, file, { ...file, path: 'Books/Gone' }] }]
  days[later] = [{ ...books, children: [text] }]
  const history = taskHistory(days, day, { ...books, id: 'again', children: [file] }, [books], path => path === file.path)
  assert.deepEqual(history.map(item => [item.day, item.uses, item.status]), [
    [from, 2, undefined], [from, 1, undefined], [from, 2, 'planned'], ['2026-12-01', 1, 'missing'],
  ])
  assert.equal(searchHistory(history, 'NOTE.md')[0].task, file)
  const task = reuseTask(searchHistory(history, '  pract ')[0])
  assert.notEqual(task.id, done.id)
  assert.deepEqual(task, { id: task.id, title: 'Practice', path: null, done: false })
  assert.equal(taskHistory(days, day, { ...other, id: 'new' }, [], () => true).length, 1)
  assert.equal(reuseTask(history[2]).path, file.path)
})

test('travel west carries new work back into an existing plan without replaying deleted tasks', () => {
  const early = at(day, '03:30')
  const current = save(advance(fixture(), early), [{ ...books, day, children: [done] }])
  const west = reduce(current, { type: 'settings', value: { timeZone: 'America/Los_Angeles' } }, early)
  const local = reduce(west, { type: 'save-plan', day: from, basis: planBasis(west, from),
    rows: [{ ...books, children: [text, file, { ...text, id: 'fresh', title: 'Fresh' }] }] }, early)
  const returned = advance(reload(local), at(day))
  assert.deepEqual(returned.days[day][0].children!.map(task => task.title), ['Fresh', 'Practice'])
  assert.equal(returned.carryBaseline, undefined)
  assert.equal(advance(returned, at(day)), returned)
  const skipped = advance(local, at(later))
  assert.deepEqual(skipped.days[later][0].children!.map(task => task.title), ['Fresh'])
})

test('named modules allow promoted vault files and do not cross-match identically named defaults', () => {
  const state = fixture()
  state.days[from] = [{ ...other, children: [file] }]
  state.defaults[from] = [other, { ...other, id: 'namesake' }]
  const peers = dailyPlan(state, day)
  assert.equal(taskHistory(state.days, day, peers[1], peers, () => true).length, 0)
  const [item] = taskHistory(state.days, day, peers[0], peers, () => true)
  assert.equal(item.status, undefined)
  assert.equal(reuseTask(item).path, file.path)
})

test('legacy dates reusing module and child IDs roll over into a readable snapshot', () => {
  const state = fixture()
  const otherFolder = { ...books, folder: 'Other' }
  state.defaults[from] = [otherFolder, { ...books, id: 'books:2', folder: 'Third' }]
  const next = advance(reload(state), at(day))
  assert.deepEqual(next.days[day].map(row => row.id), ['books', 'books:2', 'books:3', 'study'])
  assert.deepEqual(reload(next), next)
  state.days[day] = [{ ...books, day, children: [{ ...done, id: 'carry:' + day + ':' + from + ':a' }] }]
  const merged = advance(reload(state), at(day))
  assert.equal(merged.days[day][0].children!.length, 3)
  assert.deepEqual(reload(merged), merged)
})

test('legacy note-backed modules match displayed names instead of empty titles', () => {
  const state = fixture()
  const legacy = { ...other, title: '', note: 'Work/Study.md', children: [text] }
  state.days[from] = [legacy]
  const wrong = { ...other, id: 'new', title: '', note: 'Work/Exercise.md' }
  assert.equal(taskHistory(state.days, day, wrong, [wrong], () => true).length, 0)
  const target = { ...other, id: 'new', title: 'Study' }
  assert.equal(taskHistory(state.days, day, target, [target], () => true).length, 1)
  state.defaults[from] = [target]
  assert.equal(advance(reload(state), at(day)).days[day].length, 1)
})

test('undo on a revisited day does not recreate a task removed on the later day', () => {
  const now = at(day, '03:30')
  const current = save(advance(fixture(), now), [])
  const west = reduce(current, { type: 'settings', value: { timeZone: 'America/Los_Angeles' } }, now)
  const remove = reduce(west, { type: 'save-plan', day: from, basis: planBasis(west, from), rows: [] }, now)
  const undo = reduce(remove, { type: 'save-plan', day: from, basis: planBasis(remove, from),
    rows: west.days[from], restoredModule: west.days[from][0] }, now)
  assert.deepEqual(advance(reload(undo), at(day)).days[day], [])
})

test('earlier focus leaves future automatic plan live for default budget changes', () => {
  const now = at(day, '03:30')
  const current = advance(fixture(), now)
  const west = reduce(current, { type: 'settings', value: { timeZone: 'America/Los_Angeles' } }, now)
  const running = reduce(west, { type: 'start-focus', taskId: books.id, id: 'timer', minutes: 25 }, now)
  assert.deepEqual(running.automaticDays, [day])
  const changed = reduce(running, { type: 'save-default-plan', day: from, rows: [{ ...books, estimate: 120 }],
    basis: JSON.stringify(defaultPlanOn(running, from)) }, now)
  assert.equal(changed.days[day][0].estimate, 120)
  assert.deepEqual(changed.days[day][0].children, current.days[day][0].children)
  assert.equal(changed.days[from][0].estimate, 60)
})

test('v8 tasks with the same generated ID on different dates keep both titles through later days', () => {
  const state = fixture()
  state.days[from] = [{ ...books, title: 'Draft' }]
  state.days[day] = [{ ...books, day, title: 'Read' }]
  const upgraded = readPlan({ ...state, version: 8 })
  const merged = advance(upgraded, at(day))
  assert.deepEqual(merged.days[day][0].children!.map(task => task.title), ['Read', 'Draft'])
  const next = advance(reload(merged), at(later))
  assert.deepEqual(reload(next).days[later][0].children!.map(task => task.title), ['Read', 'Draft'])
})

test('carried modules avoid IDs reserved by the catalog, timer and records and remain editable', () => {
  const state = fixture()
  const current = { ...books, folder: 'Current' }
  state.defaults[from] = [current]
  state.tasks = [current, { ...books, id: 'books:2', folder: 'Archive' }]
  state.timer = { id: 'books:3', kind: 'break', startedAt: at(day), planned: 5, planDay: day }
  state.records = [{ id: 'books:4', kind: 'break', type: null, taskId: null, title: '', planned: 5,
    start: at(from), end: at(from, '12:05'), planDay: from }]
  const next = reload(advance(state, at(day)))
  assert.equal(next.days[day][1].id, 'books:5')
  const edited = save(next, next.days[day].map(row => ({ ...row, estimate: 45 })))
  assert.ok(reload(edited).days[day].every(row => row.estimate === 45))
})

test('a task reopened on a revisited date continues on the next day', () => {
  const now = at(day, '03:30')
  const current = advance(fixture(), now)
  const west = reduce(current, { type: 'settings', value: { timeZone: 'America/Los_Angeles' } }, now)
  const reopened = reduce(west, { type: 'save-plan', day: from, basis: planBasis(west, from),
    rows: [{ ...books, children: [text, file, { ...done, done: false, completedAt: undefined }] }] }, now)
  const returned = advance(reload(reopened), at(day))
  assert.deepEqual(returned.days[day][0].children!.map(task => task.title), ['Draft', 'Read', 'Practice'])
})

test('rollover protects detached session assignments and recognizes distinct tasks sharing a path', () => {
  const state = fixture()
  const paired = { ...file, id: 'paired', title: 'Part two' }
  state.days[from] = [{ ...books, children: [file, paired] }]
  state.days[day] = [{ ...books, day, children: [{ ...file, id: 'first', carry: { first: from, origin: file.id, from } }] }]
  const detached = 'carry:' + day + ':' + from + ':paired'
  state.records = [{ id: 'focus', kind: 'focus', type: null, taskId: books.id, title: 'Books', planned: 25,
    start: at(day, '09:00'), end: at(day, '09:25'), planDay: day, tasks: [{ id: detached, title: 'Removed' }] }]
  state.settings.carryDay = day
  state.carryBaseline = { [from]: [JSON.stringify([books.id, file.id])] }
  const next = reload(advance(state, at(day)))
  assert.deepEqual(next.days[day][0].children!.map(item => item.title), ['Read', 'Part two'])
  assert.notEqual(next.days[day][0].children![1].id, detached)
  assert.deepEqual(next.records[0].tasks, state.records[0].tasks)
})

test('saving defaults after crossing the date line only updates later automatic plans', () => {
  const state = fixture()
  const future = '2026-12-28'
  const next = advance(state, at(future))
  const revisited = reduce(next, { type: 'save-plan', day: from, basis: planBasis(next, from),
    rows: [{ ...books, children: [{ ...text, id: 'fresh' }] }] }, at(from))
  const middle = reload(advance(revisited, at(day)))
  assert.deepEqual(middle.automaticDays, [future, day])
  const changed = reduce(middle, { type: 'save-default-plan', day, rows: [{ ...books, day, estimate: 120 }],
    basis: JSON.stringify(defaultPlanOn(middle, day)) }, at(day))
  assert.deepEqual(changed.days[day], middle.days[day])
  assert.equal(changed.days[future][0].estimate, 120)
  assert.deepEqual(save(changed, changed.days[day]).automaticDays, [future])
})

test('editing a virtual default snapshots today and rejects a stale import', () => {
  const state = fixture()
  const before = dailyPlan(state, day)
  const updated = reload(reduce(state, { type: 'save-default-plan', day, basis: JSON.stringify(defaultPlanOn(state, day)),
    rows: [] }, at(day)))
  assert.deepEqual(dailyPlan(updated, day), before)
  assert.deepEqual(dailyPlan(updated, later), [])
  const copy = { type: 'save-default-plan' as const, day, basis: '[]', fromPlan: planBasis(updated, day), rows: before }
  assert.throws(() => reduce(save(updated, []), copy, at(day)), /plan changed/)
})
