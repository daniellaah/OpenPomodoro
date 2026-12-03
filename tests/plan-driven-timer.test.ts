import test from 'node:test'
import assert from 'node:assert/strict'
import { advance, emptyPlan, MINUTE, planBasis, readPlan, reduce, roundTasks, plannedTime, moduleStats, recordsOn, moduleCompletion, suggestedModule, totals, type Plan, type Task } from '../src/model.ts'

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
const focus = (state: Plan, id = 'timer') =>
  reduce(state, { type: 'start-focus', id, minutes: 25, taskId: 'A' }, now)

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

test('cutoff settles once and retains unfinished tasks, 40 unused minutes and next-day defaults', () => {
  const base = plan()
  const rows = [{ ...row('A'), children: [task], estimate: 90 }, row('B')]
  let state = reduce(base, { type: 'save-plan', day, basis: planBasis(base, day), rows, asDefault: true }, now)
  state = reduce(state, { type: 'set-focus-hours', day, hours: { start: '08:00', end: '20:00' } }, now)
  state = reduce(state, { type: 'add-record', id: 'previous',
    record: { kind: 'focus', type: null, title: '', taskId: 'A', start: now - 25 * MINUTE, end: now } }, now)
  const end = Date.parse(day + 'T20:00Z')
  state = reduce(state, { type: 'start-focus', id: 'focus', minutes: 25, taskId: 'A' }, end - 25 * MINUTE)
  state = readPlan(advance(state, end))
  assert.equal(advance(state, end + MINUTE), state)
  assert.equal(state.records.length, 2)
  assert.equal(state.records.at(-1)?.planTasks, undefined)
  assert.equal(state.days[day][0].children?.[0].done, false)
  const stats = moduleStats(recordsOn(state, day))
  assert.equal(plannedTime([state.days[day][0]], stats, null)(end), 40 * MINUTE)
  assert.throws(() => reduce(state, { type: 'start-focus', id: 'late', minutes: 25, taskId: 'A' }, end), /ended at/)
  const tomorrow = reduce(state, { type: 'start-focus', id: 'tomorrow', minutes: 25, taskId: 'A' }, now + 1440 * MINUTE)
  assert.deepEqual(tomorrow.days['2026-11-03'].map(row => [row.id, row.estimate, row.children]), [['A', 90, undefined], ['B', 240, undefined]])
})

test('v9 timer and single-task records retain their explicit assignments, including after module removal and two reloads', () => {
  const module = { ...row('A'), folder: 'Writing', children: [{ ...task, path: 'Writing/Notes', title: 'Notes' }], estimate: 25 }
  const initial = emptyPlan()
  initial.settings.timeZone = 'UTC'
  const base = save(initial, [module, row('B')])
  const selected = { id: 'text', title: 'Notes' }
  const old = { version: 9, kind: 'focus' as const, taskId: 'A', title: 'Notes', folder: 'Writing', note: 'Writing/Notes',
    planDay: day, planned: 25, planTask: selected, links: [{ path: 'References.md' }] }
  const { version, ...details } = old
  const original = { ...details, id: 'old', type: null, start: now - 60 * MINUTE, end: now - 35 * MINUTE }
  const { planTask: _, ...unassigned } = original
  const oldModuleOnly = { ...unassigned, id: 'module-only', start: now - 34 * MINUTE, end: now - 9 * MINUTE }
  const running = readPlan({ ...base, version, records: [original, oldModuleOnly], timer: { ...details, id: 'timer', startedAt: now } })
  assert.equal(running.records[1].planTasks, undefined)
  assert.deepEqual(running.records[0].planTasks, [selected])
  assert.equal(running.days[day][0].children![0].completedAt, undefined)
  const removed = save(running, [row('B')])
  const saved = reduce(removed, { type: 'stop-focus', id: 'timer', breakId: 'rest' }, now + 15 * MINUTE)
  let restored = saved
  for (let i = 0; i < 2; i++) restored = readPlan(JSON.parse(JSON.stringify(restored)))
  assert.deepEqual(restored, saved)
  const record = restored.records.at(-1)!
  assert.deepEqual([record.taskId, record.folder, record.title, record.planTasks, record.note, record.links],
    ['A', 'Writing', 'Notes', [selected], 'Writing/Notes', [{ path: 'References.md' }]])
  assert.deepEqual(totals(recordsOn(restored, day)), { focus: 65 * MINUTE, pomodoros: 3, rest: 0, other: 0 })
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

test('only the runnable head starts and task attribution is separate from completion', () => {
  const a = { ...row('A'), children: [task, { ...task, id: 'another' }, { ...task, id: 'before', done: true }] }
  let state = save(plan(), [a, row('B')])
  assert.throws(() => reduce(state, { type: 'start-focus', id: 'wrong', taskId: 'B', minutes: 25 }, now), /plan for this date/)
  state = focus(state)
  assert.ok(state.timer?.kind === 'focus' && !state.timer.planTask)
  state = reduce(state, { type: 'save-plan', day, basis: planBasis(state, day),
    rows: [{ ...a, children: a.children.map(child => child === task ? { ...child, done: true } : child) }, row('B')] }, now + 8 * MINUTE)
  state = reduce(readPlan(state), { type: 'start-break', id: 'rest' }, now + 25 * MINUTE)
  const record = state.records[0]
  const candidates = roundTasks(state, record)
  assert.deepEqual(candidates.map(task => [task.id, task.completedAt]), [['text', now + 8 * MINUTE], ['another', undefined]])
  assert.equal(record.planTasks, undefined)
  const selected = candidates.map(({ id, title }) => ({ id, title }))
  state = reduce(state, { type: 'edit-record', id: record.id, expected: record, record: { ...record, planTasks: selected } }, now + 25 * MINUTE)
  state = readPlan(JSON.parse(JSON.stringify(state)))
  assert.deepEqual(state.records[0].planTasks, selected)
  assert.equal(state.days[day][0].children![1].done, false)
  assert.deepEqual(totals(recordsOn(state, day)), { focus: 25 * MINUTE, pomodoros: 1, rest: 0, other: 0 })
})

test('rotation at 90 actual minutes survives breaks and reloads, with or without another module', () => {
  for (const rounds of [[25,25,25,25], [45,45]]) {
    for (const single of [false, true]) {
      let state = save(plan(), single ? [row('A')] : [row('A'), row('B')])
      let time = now, elapsed = 0
      for (const minutes of rounds) {
        assert.equal(suggestedModule(state, day)?.id, 'A')
        const id = 'focus-' + time
        state = reduce(state, { type: 'start-focus', minutes, taskId: 'A', id }, time)
        time += minutes * MINUTE
        state = reduce(state, { type: 'start-break', id: 'break-' + time }, time)
        state = readPlan(JSON.parse(JSON.stringify(state)))
        elapsed += minutes
        assert.equal(state.turn?.elapsed, (elapsed >= 90 ? 0 : elapsed) * MINUTE)
        time += 5 * MINUTE
      }
      assert.equal(suggestedModule(state, day)?.id, single ? 'A' : 'B')
    }
  }
})

test('an exceeded budget ends the module with its checklist intact; increasing the budget requeues it last', () => {
  const a = { ...row('A'), estimate: 60, children: ['1','2','3','4'].map(id => ({ ...task, id })) }
  let state = save(plan(), [a, row('B')])
  state = reduce(state, { type: 'add-record', id: 'prior', record: {
    kind: 'focus', taskId: 'A', type: null, title: '', start: now - 50 * MINUTE, end: now } }, now)
  state = reduce(focus(state), { type: 'start-break', id: 'break' }, now + 25 * MINUTE)
  const stats = moduleStats(recordsOn(state, day))
  assert.equal(moduleCompletion(a, stats), 'budget')
  assert.equal(plannedTime([a], stats, null)(now), 0)
  assert.equal(totals(recordsOn(state, day)).focus, 75 * MINUTE)
  assert.deepEqual(state.days[day].map(row => row.id), ['B','A'])
  assert.equal(state.days[day][1].children?.filter(task => !task.done).length, 4)
  state = save(state, [{ ...a, estimate: 100 }, row('B')])
  assert.deepEqual(state.days[day].map(row => row.id), ['B','A'])
  assert.equal(plannedTime([state.days[day][1]], stats, null)(now), 25 * MINUTE)
})

test('finishing the checklist releases the unused budget; reopening restores its remaining minutes', () => {
  const a = { ...row('A'), estimate: 90, children: [task] }
  let state = save(plan(), [a])
  state = reduce(state, { type: 'add-record', id: 'prior', record: {
    kind: 'focus', taskId: 'A', type: null, title: '', start: now - 35 * MINUTE, end: now } }, now)
  state = focus(state)
  const completed = { ...a, children: [{ ...task, done: true }] }
  state = reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows: [completed] }, now + 8 * MINUTE)
  state = reduce(state, { type: 'start-break', id: 'break' }, now + 25 * MINUTE)
  assert.equal(state.records.at(-1)?.taskId, 'A')
  assert.equal(suggestedModule(state, day), undefined)
  const stats = moduleStats(recordsOn(state, day))
  assert.equal(moduleCompletion(completed, stats), 'tasks')
  assert.equal(plannedTime([completed], stats, null)(now), 0)
  assert.equal(totals(recordsOn(state, day)).focus, 60 * MINUTE)
  for (const children of [[task], [...completed.children, { ...task, id: 'new' }], []]) {
    const queued = save(state, [{ ...completed, children }])
    assert.equal(suggestedModule(queued, day)?.id, 'A')
    assert.equal(plannedTime(queued.days[day], stats, null)(now), 30 * MINUTE)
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
