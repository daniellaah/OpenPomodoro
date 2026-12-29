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
