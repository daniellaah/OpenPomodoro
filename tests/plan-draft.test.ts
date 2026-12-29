import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyPlan, reduce, type Task } from '../src/model.ts'
import { PlanDraft } from '../src/plan-draft.ts'

const day = '2026-12-02'
const noon = Date.parse(day + 'T12:00Z')
const module = (id: string, estimate: number): Task =>
  ({ id, title: id, folder: null, estimate, day, note: null, completedAt: null })

function fixture() {
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  state.days[day] = [module('Reading', 60), module('Study', 1500)]
  return state
}

test('minute drafts track stable IDs across reorder, removal and undo while preserving legacy targets', () => {
  const state = fixture()
  const draft = new PlanDraft(state, day)
  const [reading, study] = draft.rows
  assert.equal(draft.dirty, false)
  for (const value of ['', ' 2', '-1', '1.5', '1e2', '1441', '1501']) {
    draft.set(study, value)
    assert.equal(draft.invalid, study)
    assert.equal(draft.dirty, true)
  }
  draft.stage(state, [reading], noon)
  assert.equal(draft.invalid, undefined)
  draft.stage(state, [study, reading], noon)
  assert.equal(draft.invalid, study)
  draft.set(study, '1500')
  draft.set(reading, '0')
  assert.deepEqual(draft.preview().map(row => row.estimate), [1500, 0])
  draft.set(study, '1440')
  assert.deepEqual(draft.preview().map(row => row.estimate), [1440, 0])
  assert.deepEqual(state, fixture())
})

test('an untouched plan follows external changes, a changed draft cannot overwrite them', () => {
  const state = fixture()
  const draft = new PlanDraft(state, day)
  const external = reduce(state, { type: 'save-plan', day, basis: draft.basis, rows: [module('Study', 70)] }, noon)
  draft.refresh(external)
  assert.deepEqual(draft.preview(), external.days[day])
  draft.set(draft.rows[0], '90')
  draft.refresh(state)
  assert.equal(draft.preview()[0].estimate, 90)
  assert.throws(() => draft.stage(state, [], noon), /plan changed/)
  assert.throws(() => reduce(state, { type: 'save-plan', day, basis: draft.basis, rows: draft.preview() }, noon), /plan changed/)
  assert.deepEqual(state, fixture())
})

test('sorting protects reopened rows already in the queue but later reopenings join the back', () => {
  const state = fixture()
  const [a, b, c, d] = [module('A', 10), module('B', 10), module('C', 0), module('D', 10)]
  state.days[day] = [a, b, c]
  const draft = new PlanDraft(state, day)
  draft.stage(state, [b, a, c], noon, true)
  draft.stage(state, [b, a, c, d], noon)
  draft.set(c, '30')
  const result = reduce(state, { type: 'save-plan', day, basis: draft.basis, rows: draft.preview(),
    reorderedModules: draft.reorderedModules }, noon)
  assert.deepEqual(result.days[day].map(item => item.id), ['B', 'A', 'D', 'C'])
})

test('a manually placed module keeps its position through undo and changes to its draft budget', () => {
  const state = fixture()
  const reading = module('Reading', 60), email = module('Email', 0)
  state.days[day] = [reading, email]
  const reopened = { ...email, children: [{ id: 'reply', title: 'Reply', path: null, done: false }] }
  const draft = new PlanDraft(state, day)
  const savedOrder = () => reduce(state, { type: 'save-plan', day, basis: draft.basis, rows: draft.preview(),
    reorderedModules: draft.reorderedModules }, noon).days[day].map(row => row.id)
  draft.stage(state, [reading, reopened], noon)
  draft.stage(state, [reopened, reading], noon, true)
  draft.stage(state, [reading], noon)
  assert.deepEqual(savedOrder(), ['Reading'])
  draft.stage(state, [reopened, reading], noon)
  assert.deepEqual(savedOrder(), ['Email', 'Reading'])
  draft.set(reopened, '30')
  draft.stage(state, [email, reading], noon)
  assert.deepEqual(savedOrder(), ['Email', 'Reading'])
  // Another sort uses the pending 30 minutes even though the saved module was finished.
  draft.stage(state, [reading, email], noon, true)
  draft.stage(state, [email, reading], noon, true)
  assert.deepEqual(savedOrder(), ['Email', 'Reading'])
})

test('a pending external budget follows a drop but cannot silently change a removed row or completion group', () => {
  const state = fixture()
  const draft = new PlanDraft(state, day)
  const [reading, study] = draft.rows
  const external = structuredClone(state)
  external.days[day][0].estimate = 90
  draft.set(reading, '7')
  draft.refresh(external)
  draft.set(reading, '60')
  assert.throws(() => draft.stage(external, [study], noon), /plan changed/)
  external.days[day][0].estimate = 0
  assert.throws(() => draft.stage(external, [study, reading], noon, true), /plan changed/)
  external.days[day][0].estimate = 90
  draft.stage(external, [study, reading], noon, true)
  assert.deepEqual(draft.preview().map(row => row.estimate), [1500, 90])
  assert.equal(draft.refreshPending, false)
  assert.deepEqual(draft.original, external.days[day])
})

test('disjoint budget updates still apply after an earlier sync and removal undo', () => {
  const state = fixture()
  state.days[day].push(module('Work', 45))
  const draft = new PlanDraft(state, day)
  const external = structuredClone(state)
  for (const [index, minutes] of [[0, 90], [1, 30]]) {
    const removed = draft.rows[2]
    draft.set(removed, '7')
    external.days[day][index].estimate = minutes
    const synced = structuredClone(external)
    draft.refresh(synced)
    draft.set(removed, '45')
    draft.stage(synced, draft.rows.slice(0, 2), noon)
    draft.stage(synced, [...draft.rows, removed], noon)
    assert.equal(draft.dirty, false)
    assert.deepEqual(draft.rows, synced.days[day])
  }
})
