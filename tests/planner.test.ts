import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advance, emptyPlan, focusByTask, readPlan, reduce, taskGroup, workDay } from '../src/model.ts'
import { PlanStore } from '../src/store.ts'

const minute = 60_000
const start = Date.parse('2026-11-27T17:00:00Z')
const day = workDay(start)
const task = { title: 'Write outline', day, estimate: 50, note: null }
const plan = () => reduce(emptyPlan(), { type: 'add', id: 'a', ...task }, start)
const focus = (state = plan(), now = start, id = 'f1') =>
  reduce(state, { type: 'start-focus', taskId: 'a', id, minutes: 25 }, now)

test('Today follows the Los Angeles calendar through both daylight saving transitions', () => {
  for (const [time, expected] of [
    ['2026-03-08T10:30:00Z', '2026-03-07'],
    ['2026-03-08T11:00:00Z', '2026-03-08'],
    ['2026-11-01T08:30:00Z', '2026-10-31'],
    ['2026-11-01T09:30:00Z', '2026-10-31'],
    ['2026-11-01T12:00:00Z', '2026-11-01'],
  ]) assert.equal(workDay(Date.parse(time)), expected)
})

test('Today, Later, sorting, estimates and note paths are independent from sessions', () => {
  let state = reduce(plan(), { type: 'add', id: 'b', ...task, title: 'Read notes', note: 'Notes/Chapter.md' }, start)
  state = reduce(state, { type: 'add', id: 'c', ...task, day: null }, start)
  state = reduce(state, { type: 'move', id: 'b', direction: -1 }, start)
  state = reduce(state, { type: 'postpone', id: 'a' }, start)
  state = reduce(state, { type: 'rename-note', from: 'Notes', to: 'Reference' }, start)
  assert.deepEqual(state.tasks.map(row => [row.id, taskGroup(row, day), row.note]), [
    ['b', 'today', 'Reference/Chapter.md'], ['a', 'later', null], ['c', 'later', null],
  ])
  assert.equal(taskGroup({ ...state.tasks[0], day: '2026-11-26' }, day), 'today')
  assert.equal(taskGroup({ ...state.tasks[0], day: '2026-11-28' }, day), 'later')
  assert.equal(state.tasks[0].estimate, 50)
  assert.throws(() => reduce(state, { type: 'edit', id: 'a', ...task, title: '   ' }, start), /title/)
})

test('a saved running timer restores after restart and settles exactly once at its deadline', async () => {
  const saved = JSON.stringify(focus())
  const changes: string[] = []
  let disk = ''
  let now = start + 10 * minute
  const restored = PlanStore.restore(JSON.parse(saved), async state => { disk = JSON.stringify(state) }, (_, timer) => {
    if (timer) changes.push(timer.id)
  }, () => now)

  await restored.dispatch()
  assert.equal(restored.state.timer?.endsAt, start + 25 * minute)
  assert.equal(restored.state.sessions.length, 0)
  now = start + 70 * minute
  await Promise.all([restored.dispatch(), restored.dispatch(), restored.dispatch()])
  assert.equal(restored.state.timer, null)
  assert.deepEqual(changes, ['f1'])
  assert.equal(restored.state.sessions[0].endedAt, start + 25 * minute)
  assert.equal(restored.state.breakReady, 5)
  assert.equal(restored.state.tasks[0].completedAt, null)
  assert.deepEqual(readPlan(JSON.parse(disk)), restored.state)
})

test('an early finish counts actual focus and leaves task completion under user control', () => {
  const state = focus()
  assert.throws(() => reduce(state, { type: 'finish-focus', id: 'f1' }, start + 14 * minute), /15 minutes/)
  const finished = reduce(state, { type: 'finish-focus', id: 'f1' }, start + 16 * minute)
  assert.equal(focusByTask(finished.sessions).get('a'), 16 * minute)
  assert.equal(finished.tasks[0].completedAt, null)
  const done = reduce(finished, { type: 'toggle', id: 'a' }, start + 17 * minute)
  assert.equal(taskGroup(done.tasks[0], day), 'done')
})

test('discard and stale controls never settle another task or record partial time', () => {
  const state = focus()
  assert.equal(reduce(state, { type: 'discard-focus', id: 'older' }, start + minute), state)
  assert.equal(reduce(state, { type: 'discard-focus', id: 'f1' }, start + minute).sessions.length, 0)
  assert.throws(() => reduce(state, { type: 'discard-focus', id: 'f1' }, start + 15 * minute), /Finish early/)
  const renamed = reduce(state, { type: 'edit', id: 'a', ...task, title: 'Updated outline' }, start + minute)
  const finished = advance(renamed, start + 25 * minute)
  assert.equal(finished.sessions[0].kind === 'focus' && finished.sessions[0].title, task.title)
})

test('long-break cycle resets after a continuous 15 minute idle interval', () => {
  let state = plan()
  let now = start
  for (let index = 1; index <= 3; index += 1) {
    state = focus(state, now, 'focus-' + index)
    now += 25 * minute
    state = advance(state, now)
    assert.equal(state.breakReady, index === 3 ? 15 : 5)
    state = reduce(state, { type: 'start-break', id: 'break-' + index }, now)
    now += (index === 3 ? 15 : 5) * minute
    state = advance(state, now)
  }
  const fourth = advance(focus(state, now, 'focus-4'), now + 25 * minute)
  assert.equal(fourth.breakReady, 5)
  assert.equal(fourth.sessions.filter(item => item.kind === 'break').length, 3)
  assert.equal(focusByTask(fourth.sessions).get('a'), 100 * minute)
})

test('serialized writes allow one concurrent start; a failed save publishes no state', async () => {
  let fail = true
  const store = PlanStore.restore(plan(), async () => {
    if (fail) throw new Error('disk unavailable')
  }, () => {}, () => start)
  await assert.rejects(store.dispatch({ type: 'start-focus', taskId: 'a', id: 'failed', minutes: 25 }), /disk unavailable/)
  assert.equal(store.state.timer?.kind ?? 'idle', 'idle')

  fail = false
  const results = await Promise.allSettled([
    store.dispatch({ type: 'start-focus', taskId: 'a', id: 'f1', minutes: 25 }),
    store.dispatch({ type: 'start-focus', taskId: 'a', id: 'f2', minutes: 25 }),
  ])
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected'])
  assert.equal(store.state.timer?.id, 'f1')
})

test('broken or newer state cannot be treated as an empty plan', () => {
  assert.throws(() => readPlan({ ...plan(), version: 2 }), /could not be read/)
  assert.throws(() => readPlan({ ...focus(), tasks: [] }), /conflicting/)
})
