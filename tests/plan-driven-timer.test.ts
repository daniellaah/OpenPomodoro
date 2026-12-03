import test from 'node:test'
import assert from 'node:assert/strict'
import { advance, emptyPlan, MINUTE, planBasis, readPlan, reduce, type Plan, type Task } from '../src/model.ts'

const day = '2026-11-02'
const now = Date.parse(day + 'T10:00Z')
const row = (id: string): Task => ({ id, title: id, folder: null, note: null, day, estimate: 240, completedAt: null })
const task = { id: 'text', title: 'Write an outline', path: null, estimate: 25, done: false }
const save = (state: Plan, rows: Task[]) => reduce(state, { type: 'save-plan', day, rows, basis: planBasis(state, day) }, now)
const plan = () => {
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  return save(state, [row('A'), row('B')])
}
const focus = (state: Plan, id = 'timer', planTaskId?: string) =>
  reduce(state, { type: 'start-focus', id, minutes: 25, taskId: 'A', planTaskId }, now)

test('a timer cannot spend a later turn of the same holder after reorder, removal or target change', () => {
  for (const change of ['reorder', 'remove', 'target']) {
    let state = focus(plan())
    const [a, b] = state.days[day]
    state = save(state, change === 'reorder' ? [b, a] : change === 'remove' ? [b] : [{ ...a, estimate: 0 }, b])
    state = save(state, [a, b])
    state = reduce(readPlan(state), { type: 'add-overtime', id: 'timer', breakId: 'rest' }, now + 25 * MINUTE)
    assert.equal(state.records.at(-1)?.taskId, 'A')
    assert.equal(state.turn?.elapsed ?? 0, 0)
    assert.deepEqual(state.days[day].map(row => row.id), ['A', 'B'])
  }
})

test('unattended timer recordings count once toward the turn and never open a target question', () => {
  const base = plan()
  const rows = [{ ...row('A'), children: [task], estimate: task.estimate }, row('B')]
  let state = reduce(save(base, rows), { type: 'set-focus-hours', day, hours: { start: '08:00', end: '10:25' } }, now)
  state = advance(focus(state, 'focus', 'text'), now + 25 * MINUTE)
  assert.equal(state.pendingTarget, undefined)
  assert.equal(state.turn?.elapsed, 25 * MINUTE)
  assert.equal(advance(state, now + 26 * MINUTE), state)
  assert.equal(state.records.length, 1)
})

test('removed running module keeps its captured title, task, linked items and record', () => {
  const base = emptyPlan()
  base.settings.timeZone = 'UTC'
  const module = { ...row('A'), folder: 'Writing', children: [{ ...task, path: 'Writing/Notes', title: 'Notes' }], estimate: 25 }
  const state = save(base, [module, row('B')])
  const running = reduce(state, { type: 'start-focus', id: 'timer', taskId: 'A', planTaskId: 'text', minutes: 25,
    note: 'Writing/Notes', links: [{ path: 'References.md' }] }, now)
  const removed = save(running, [row('B')])
  assert.equal(removed.timer?.id, 'timer')
  const saved = reduce(readPlan(removed), { type: 'stop-focus', id: 'timer', breakId: 'rest' }, now + 15 * MINUTE)
  const record = saved.records[0]
  assert.deepEqual([record.taskId, record.folder, record.title, record.planTask?.id, record.note, record.links],
    ['A', 'Writing', 'Notes', 'text', 'Writing/Notes', [{ path: 'References.md' }]])
  assert.equal(saved.pendingTarget, undefined)
})

test('editing and deleting a timed record preserve the time its turn already counted', () => {
  const running = focus(plan())
  const state = reduce(running, { type: 'start-break', id: 'rest' }, now + 25 * MINUTE)
  const record = state.records[0]
  const edited = reduce(state, { type: 'edit-record', id: record.id, record: { ...record, end: now + 20 * MINUTE } }, now + 26 * MINUTE)
  const deleted = reduce(edited, { type: 'delete-record', id: record.id }, now + 26 * MINUTE)
  assert.equal(edited.turn?.elapsed, 25 * MINUTE)
  assert.equal(deleted.turn?.elapsed, 25 * MINUTE)
})

test('a zero-minute task and an already completed task never open the target question', () => {
  for (const selected of [{ ...task, estimate: 0 }, { ...task, done: true }]) {
    const module = { ...row('A'), children: [selected], estimate: selected.estimate }
    const state = focus(save(plan(), [module]), 'timer', task.id)
    const saved = reduce(state, { type: 'start-break', id: 'rest' }, now + 25 * MINUTE)
    assert.equal(saved.records[0].planTask?.id, task.id)
    assert.equal(saved.pendingTarget, undefined)
  }
})

test('a new plan day starts the same default module with a fresh turn', () => {
  const base = plan()
  const daily = reduce(base, { type: 'save-default-plan', rows: base.days[day], day, basis: '[]' }, now)
  const first = reduce(focus(daily), { type: 'start-break', id: 'break' }, now + 25 * MINUTE)
  const tomorrow = now + 1440 * MINUTE
  const next = reduce(advance(first, tomorrow), { type: 'start-focus', id: 'tomorrow', taskId: 'A', minutes: 25 }, tomorrow)
  assert.equal(next.turn?.elapsed, 0)
  assert.notEqual(next.turn?.id, first.turn?.id)
})
