import test from 'node:test'
import assert from 'node:assert/strict'
import { advance, emptyPlan, MINUTE, planBasis, readPlan, reduce, roundTasks, plannedTime, moduleStats, recordsOn, moduleCompletion, suggestedModule, totals, type Plan, type Task } from '../src/model.ts'

const day = '2026-11-02'
const now = Date.parse(day + 'T10:00Z')
const row = (id: string): Task => ({ id, title: id, folder: null, note: null, day, estimate: 240, completedAt: null })
const task = { id: 'text', title: 'Write an outline', path: null, estimate: 25, done: false }
const save = (state: Plan, rows: Task[], time = now) => reduce(state, { type: 'save-plan', day, rows, basis: planBasis(state, day) }, time)
const plan = () => {
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  return save(state, [row('A'), row('B')])
}
const focus = (state: Plan, id = 'timer') =>
  reduce(state, { type: 'start-focus', id, minutes: 25, taskId: 'A' }, now)

test('only saving a new focus infers an opted-in gap break from exact timer boundaries', () => {
  const finish = { type: 'stop-focus', id: 'timer', breakId: 'rest' } as const
  const end = now + 25 * MINUTE
  for (const gap of [0, 1, 7 * MINUTE, 15 * MINUTE - 1, 15 * MINUTE, 16 * MINUTE]) {
    const base = plan()
    const prior = { id: 'prior', planDay: day, kind: 'focus' as const, folder: null, note: null, taskId: null, type: null, title: '',
      start: now - gap - 25 * MINUTE, end: now - gap, planned: 25 }
    base.records.push(prior)
    assert.equal(reduce(focus(base), finish, end).records.length, 2)
    const enabled = reduce(base, { type: 'settings', value: { autoBreakShortGaps: true } }, now)
    const running = focus(readPlan(enabled))
    assert.deepEqual(running.records, [prior])
    assert.deepEqual(reduce(running, { type: 'discard-focus', id: 'timer' }, now + MINUTE).records, [prior])
    const saved = reduce(running, finish, end)
    const eligible = gap > 0 && gap < 15 * MINUTE
    assert.equal(saved.records.length, eligible ? 3 : 2)
    assert.equal(saved.records.at(-1)?.id, 'timer')
    assert.equal(saved.turn?.elapsed, 25 * MINUTE)
    if (!eligible) continue
    const rest = saved.records[1]
    assert.deepEqual([rest.kind, rest.start, rest.end, rest.planDay], ['break', prior.end, now, day])
    assert.deepEqual(totals(recordsOn(saved, day)), { focus: 50 * MINUTE, pomodoros: 2, rest: gap, other: 0 })
    const deleted = reduce(readPlan(saved), { type: 'delete-record', id: rest.id, expected: rest }, end)
    assert.deepEqual(reduce(deleted, finish, end).records, [prior, saved.records.at(-1)])
    assert.deepEqual(advance(readPlan(deleted), end).records, deleted.records)
  }
})

test('gap breaks respect recorded activities, overlapping imports and the owning plan day', () => {
  const base = plan()
  base.settings.autoBreakShortGaps = true
  const prior = { id: 'prior', kind: 'focus' as const, planDay: day, taskId: null, type: null, title: '',
    start: now - 32 * MINUTE, end: now - 7 * MINUTE, planned: 25 }
  const meal = { ...prior, id: 'meal', kind: 'other' as const, type: 'meal', planned: null }
  for (const records of [
    [{ ...prior, planDay: '2026-11-01' }],
    [meal, prior], [prior, meal],
    [{ ...meal, start: now - 4 * MINUTE, end: now - 2 * MINUTE }, prior],
    [prior, { ...meal, start: now - 2 * MINUTE, end: now + MINUTE }],
    [prior, { ...meal, kind: 'break' as const, start: prior.end, end: now - MINUTE }],
  ]) {
    const running = focus({ ...base, records })
    assert.deepEqual(reduce(running, { type: 'stop-focus', id: 'timer', breakId: 'rest' }, now + 25 * MINUTE)
      .records.slice(0, -1), records)
  }
  const saved = reduce(focus({ ...base, records: [prior] }), { type: 'start-break', id: 'rest' }, now + 25 * MINUTE)
  // Older vaults may have stored this marker on an inferred break.
  const legacy = readPlan({ ...saved, records: saved.records.map((r, i) => i === 1 ? { ...r, autoGapBreak: true } : r) })
  const inferred = legacy.records[1]
  const edited = reduce(legacy, { type: 'edit-record', id: inferred.id, expected: inferred,
    record: { ...inferred, kind: 'other', type: 'meal' } }, now + 25 * MINUTE)
  assert.equal(readPlan(edited).records[1].type, 'meal')
  assert.equal(readPlan(edited).records[1].autoGapBreak, undefined)
})

test('a timer spends its original turn when the holder is back at the front before settlement', () => {
  for (const change of ['reorder', 'remove', 'target']) {
    let state = focus(plan())
    const [a, b] = state.days[day]
    state = save(state, change === 'reorder' ? [b, a] : change === 'remove' ? [b] : [{ ...a, estimate: 0 }, b])
    state = save(state, [a, b])
    state = reduce(readPlan(state), { type: 'add-overtime', id: 'timer', breakId: 'rest' }, now + 25 * MINUTE)
    assert.equal(state.records.at(-1)?.taskId, 'A')
    assert.equal(state.turn?.elapsed, 25 * MINUTE)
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
  assert.deepEqual(state.records.at(-1)?.tasks, [])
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
  const running = readPlan({ ...base, version, pendingTarget: original.id, records: [original, oldModuleOnly], timer: { ...details, id: 'timer', startedAt: now } })
  assert.equal('pendingTarget' in running, false)
  assert.equal(running.records[1].tasks, undefined)
  assert.deepEqual(running.records[0].tasks, [selected])
  assert.equal(running.days[day][0].children![0].completedAt, undefined)
  const removed = save(running, [row('B')])
  const saved = reduce(removed, { type: 'stop-focus', id: 'timer', breakId: 'rest' }, now + 15 * MINUTE)
  let restored = saved
  for (let i = 0; i < 2; i++) restored = readPlan(JSON.parse(JSON.stringify(restored)))
  assert.deepEqual(restored, saved)
  const record = restored.records.at(-1)!
  assert.deepEqual([record.taskId, record.folder, record.title, record.tasks, record.note, record.links],
    ['A', 'Writing', 'Notes', [selected], 'Writing/Notes', [{ path: 'References.md' }]])
  assert.deepEqual(totals(recordsOn(restored, day)), { focus: 65 * MINUTE, pomodoros: 3, rest: 0, other: 0 })
})

test('a focus can link tasks from its re-added folder without changing the original record owner', () => {
  const original = { ...row('A'), folder: 'Coding' }
  const initial = emptyPlan()
  initial.settings.timeZone = 'UTC'
  let state = focus(save(initial, [original]))
  state = save(state, [])
  const child = { ...task, path: 'Coding/Two Sum.md', title: 'Two Sum.md' }
  const replacement = { ...original, id: 'new-row', children: [child] }
  state = save(state, [replacement])
  const end = now + 25 * MINUTE
  state = reduce(state, { type: 'stop-focus', id: 'timer', breakId: 'rest' }, end)
  const record = state.records[0]
  assert.deepEqual(roundTasks(state, record), [child])
  assert.deepEqual(roundTasks(state, { ...record, taskId: null }), [child])
  assert.deepEqual(roundTasks(state, { ...record, folder: null, taskId: replacement.id, activityName: 'Coding' }), [])
  const assignment = { id: child.id, title: child.title, path: child.path }
  state = reduce(state, { type: 'edit-record', id: record.id, record: { ...record, tasks: [assignment] } }, end)
  assert.deepEqual(state.records[0], { ...record, tasks: [assignment] })
  assert.equal(state.records[0].taskId, original.id)
  state = reduce(state, { type: 'rename-note', from: child.path, to: 'Coding/Pair.md' }, end)
  assert.deepEqual(state.records[0].tasks, [{ id: child.id, title: 'Pair.md', path: 'Coding/Pair.md' }])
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

test('one extra round can use a finished module while preserving the automatic turn', () => {
  let state = save(plan(), [row('A'), { ...row('B'), estimate: 180, children: [{ ...task, done: true }] }])
  state = reduce(state, { type: 'add-record', id: 'prior', record: { kind: 'focus', type: null, taskId: 'B',
    title: 'B', start: now - 200 * MINUTE, end: now } }, now)
  state = reduce(focus(state), { type: 'stop-focus', id: 'timer', breakId: 'rest' }, now + 25 * MINUTE)
  const turn = state.turn
  const manual = { type: 'start-focus' as const, manualDay: day, id: 'extra', taskId: 'B', minutes: 25 }
  for (const taskId of ['B', 'missing']) {
    assert.throws(() => reduce(state, { ...manual, taskId }, now + 30 * MINUTE, row => row.id !== 'B'), /plan for this date/)
  }
  assert.throws(() => reduce(state, { ...manual, manualDay: '2026-11-01' }, now + 30 * MINUTE), /plan for this date/)
  const zero = save(state, [row('A'), { ...row('B'), estimate: 0 }], now + 30 * MINUTE)
  assert.throws(() => reduce(zero, manual, now + 30 * MINUTE), /plan for this date/)
  state = reduce(state, manual, now + 30 * MINUTE)
  assert.ok(state.timer?.kind === 'focus' && state.timer.taskId === 'B')
  assert.deepEqual(state.turn, turn)
  state = reduce(readPlan(state), { type: 'stop-focus', id: 'extra', breakId: 'rest-again' }, now + 55 * MINUTE)
  assert.equal(state.records.at(-1)?.taskId, 'B')
  assert.deepEqual(state.turn, turn)
  assert.equal(suggestedModule(state, day)?.id, 'A')
})

test('only the runnable head starts and task attribution is separate from completion', () => {
  const a = { ...row('A'), children: [task, { ...task, id: 'another' }, { ...task, id: 'before', done: true }] }
  let state = save(plan(), [a, row('B')])
  assert.throws(() => reduce(state, { type: 'start-focus', id: 'wrong', taskId: 'B', minutes: 25 }, now), /plan for this date/)
  state = focus(state)
  assert.ok(state.timer?.kind === 'focus' && !state.timer.tasks?.length)
  state = reduce(state, { type: 'save-plan', day, basis: planBasis(state, day),
    rows: [{ ...a, children: a.children.map(child => child === task ? { ...child, done: true } : child) }, row('B')] }, now + 8 * MINUTE)
  state = reduce(readPlan(state), { type: 'start-break', id: 'rest' }, now + 25 * MINUTE)
  const record = state.records[0]
  const candidates = roundTasks(state, record)
  assert.deepEqual(candidates.map(task => [task.id, task.completedAt]), [['text', now + 8 * MINUTE], ['another', undefined], ['before', undefined]])
  assert.deepEqual(record.tasks, [])
  const selected = candidates.map(({ id, title }) => ({ id, title }))
  state = reduce(state, { type: 'edit-record', id: record.id, expected: record, record: { ...record, tasks: selected } }, now + 25 * MINUTE)
  state = readPlan(JSON.parse(JSON.stringify(state)))
  assert.deepEqual(state.records[0].tasks, selected)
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

test('an exceeded budget keeps the module in the queue until its checklist is finished', () => {
  const a = { ...row('A'), estimate: 60, children: ['1','2','3','4'].map(id => ({ ...task, id })) }
  let state = save(plan(), [a, row('B')])
  state = reduce(state, { type: 'add-record', id: 'prior', record: {
    kind: 'focus', taskId: 'A', type: null, title: '', start: now - 50 * MINUTE, end: now } }, now)
  state = reduce(focus(state), { type: 'start-break', id: 'break' }, now + 25 * MINUTE)
  const stats = moduleStats(recordsOn(state, day))
  assert.equal(moduleCompletion(a, stats), undefined)
  assert.equal(plannedTime([a], stats, null)(now), 0)
  assert.equal(totals(recordsOn(state, day)).focus, 75 * MINUTE)
  assert.deepEqual(state.days[day].map(row => row.id), ['A','B'])
  assert.equal(state.days[day][0].children?.filter(task => !task.done).length, 4)
  const done = { ...a, children: a.children.map(child => ({ ...child, done: true })) }
  state = save(state, [done, row('B')])
  assert.deepEqual(state.days[day].map(row => row.id), ['B','A'])
  state = save(state, [{ ...done, estimate: 100 }, row('B')])
  assert.deepEqual(state.days[day].map(row => row.id), ['B','A'])
  assert.equal(plannedTime([state.days[day][1]], stats, null)(now), 25 * MINUTE)
})

test('finishing the checklist keeps the module eligible for its remaining minutes', () => {
  const a = { ...row('A'), estimate: 90, children: [task] }
  let state = save(plan(), [a])
  state = reduce(state, { type: 'add-record', id: 'prior', record: {
    kind: 'focus', taskId: 'A', type: null, title: '', start: now - 35 * MINUTE, end: now } }, now)
  state = focus(state)
  const completed = { ...a, children: [{ ...task, done: true }] }
  state = reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows: [completed] }, now + 8 * MINUTE)
  state = reduce(state, { type: 'start-break', id: 'break' }, now + 25 * MINUTE)
  assert.equal(state.records.at(-1)?.taskId, 'A')
  assert.equal(suggestedModule(readPlan(state), day)?.id, 'A')
  const stats = moduleStats(recordsOn(state, day))
  assert.equal(moduleCompletion(completed, stats), undefined)
  assert.equal(plannedTime([completed], stats, null)(now), 30 * MINUTE)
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

test('checking the last task keeps live minutes counting down and only saved focus can meet the target', () => {
  const base = save(plan(), [{ ...row('A'), estimate: 50, children: [task] }, row('B')])
  const used = reduce(base, { type: 'add-record', id: 'previous', record: {
    kind: 'focus', type: null, taskId: 'A', title: '', start: now - 25 * MINUTE, end: now } }, now)
  const started = focus(used)
  const [a, b] = started.days[day]
  const marked = reduce(started, { type: 'save-plan', day, basis: planBasis(started, day),
    rows: [{ ...a, children: [{ ...task, done: true }] }, b] }, now + 8 * MINUTE)
  assert.equal(suggestedModule(marked, day)?.id, 'A')
  assert.deepEqual(marked.days[day].map(row => row.id), ['A', 'B'])
  const current = marked.days[day][0], stats = moduleStats(recordsOn(marked, day))
  assert.equal(moduleCompletion(current, stats, 'A'), undefined)
  assert.equal(plannedTime([current], stats, marked.timer?.kind === 'focus' ? marked.timer : null)(now + 8 * MINUTE), 17 * MINUTE)
  const moved = save(marked, [b, current])
  assert.deepEqual(moved.days[day].map(row => row.id), ['B', 'A'])
  const discarded = reduce(marked, { type: 'discard-focus', id: 'timer' }, now + 10 * MINUTE)
  assert.deepEqual(discarded.days[day].map(row => row.id), ['A', 'B'])
  const saved = reduce(marked, { type: 'start-break', id: 'rest' }, now + 25 * MINUTE)
  assert.deepEqual(saved.days[day].map(row => row.id), ['B', 'A'])
  assert.equal(moduleCompletion(saved.days[day][1], moduleStats(recordsOn(saved, day))), 'tasks')
  assert.deepEqual([saved.turn?.holder, saved.turn?.elapsed, saved.turn?.rotatedFrom], ['B', 0, undefined])
})

test('turn checks only at starts and saves, ignoring idle reorder, manual records and prior edits', () => {
  let state = plan(), time = now
  function session(id: string, taskId: string) {
    state = reduce(state, { type: 'start-focus', id, taskId, minutes: 25 }, time)
    time += 25 * MINUTE
    state = reduce(state, { type: 'start-break', id: 'break-' + id }, time)
    time += 5 * MINUTE
  }
  session('one', 'A')
  session('two', 'A')
  const [a, b] = state.days[day]
  state = save(state, [b, a])
  state = save(readPlan(state), [a, b])
  state = reduce(state, { type: 'add-record', id: 'manual', record: { kind: 'focus', type: null, taskId: 'A', title: '',
    start: now - 90 * MINUTE, end: now - 30 * MINUTE } }, time)
  const first = state.records[0]
  state = reduce(state, { type: 'edit-record', id: first.id, record: { ...first, start: now - 15 * MINUTE } }, time)
  assert.equal(state.turn?.elapsed, 50 * MINUTE)
  session('three', 'A')
  assert.equal(state.turn?.elapsed, 75 * MINUTE)
  state = reduce(state, { type: 'start-focus', id: 'four', taskId: 'A', minutes: 25 }, time)
  state = save(state, [b, a])
  time += 25 * MINUTE
  state = reduce(state, { type: 'start-break', id: 'break-four' }, time)
  assert.equal(state.records.at(-1)?.taskId, 'A')
  assert.deepEqual(state.days[day].map(row => row.id), ['B', 'A'])
  assert.deepEqual([state.turn?.holder, state.turn?.elapsed, state.turn?.rotatedFrom], ['B', 0, undefined])
  session('five', 'B')
  state = save(state, [a, b])
  state = reduce(state, { type: 'start-focus', id: 'six', taskId: 'A', minutes: 25 }, time)
  assert.deepEqual([state.turn?.holder, state.turn?.elapsed], ['A', 0])
})

test('when a 100-minute turn spends the full budget, ending wins over rotation across reloads', () => {
  let state = save(plan(), [{ ...row('A'), estimate: 100 }, row('B')])
  let time = now
  for (let round = 1; round <= 4; round++) {
    const id = String(round)
    state = reduce(state, { type: 'start-focus', id, taskId: 'A', minutes: 25 }, time)
    time += 25 * MINUTE
    state = reduce(state, { type: 'start-break', id: 'rest' + id }, time)
    time += 5 * MINUTE
  }
  const restored = readPlan(state)
  assert.equal(moduleCompletion(restored.days[day][1], moduleStats(recordsOn(restored, day))), 'budget')
  assert.deepEqual([restored.turn?.holder, restored.turn?.elapsed, restored.turn?.rotatedFrom], ['B', 0, undefined])
})

test('eligible slots rotate without displacing a hidden row or a zero-budget row', () => {
  const a = row('A'), b = row('B'), hidden = row('missing'), zero = { ...row('zero'), estimate: 0 }
  const ordered = [a, hidden, zero, b]
  let state: Plan = { ...plan(), days: { [day]: ordered } }
  const available = (row: Task) => row.id !== 'missing'
  for (const i of [0, 1]) {
    const start = now + i * 50 * MINUTE
    state = reduce(state, { type: 'start-focus', id: 'focus' + i, taskId: 'A', minutes: 45 }, start, available)
    state = reduce(state, { type: 'start-break', id: 'break' + i }, start + 45 * MINUTE, available)
  }
  assert.deepEqual(state.days[day].map(row => row.id), ['B', 'missing', 'zero', 'A'])
  assert.equal(suggestedModule(state, day, available)?.id, 'B')
})

test('remaining budget and focus-hours warning follow overtime, retained time and edits before discard', () => {
  const initial = save(plan(), [{ ...row('A'), estimate: 100, children: [task] }, { ...row('B'), estimate: 60 }])
  const budget = (state: Plan, at: number) => {
    const timer = state.timer?.kind === 'focus' ? state.timer : null
    const remaining = plannedTime(state.days[day], moduleStats(recordsOn(state, day)), timer)(at) / MINUTE
    const windowLeft = 150 - (at - now) / MINUTE
    return [remaining, remaining - windowLeft]
  }
  const at10 = now + 10 * MINUTE, at32 = now + 32 * MINUTE
  const started = focus(initial)
  assert.deepEqual(budget(initial, now), [160, 10])
  assert.deepEqual(budget(started, at10), [150, 10])
  assert.deepEqual(budget(started, at32), [128, 10])
  const planned = reduce(started, { type: 'start-break', id: 'rest' }, at32)
  assert.deepEqual(budget(readPlan(planned), at32), [135, 17])
  const full = reduce(started, { type: 'add-overtime', id: 'timer', breakId: 'rest' }, at32)
  assert.deepEqual(budget(readPlan(full), at32), [128, 10])
  for (const target of [100, 120]) {
    const [a, b] = started.days[day]
    const edited = reduce(started, { type: 'save-plan', rows: [{ ...a, estimate: target }, b], day, basis: planBasis(started, day) }, now + 5 * MINUTE)
    const discarded = reduce(edited, { type: 'discard-focus', id: 'timer' }, at10)
    assert.deepEqual(budget(readPlan(discarded), at10), [target + 60, target - 80])
  }
  const nearlyDone = reduce(initial, { type: 'add-record', id: 'prior', record: {
    kind: 'focus', type: null, title: '', taskId: 'A', start: now - 90 * MINUTE, end: now } }, now)
  const running = focus(nearlyDone)
  assert.equal(budget(nearlyDone, now)[0], 70)
  assert.equal(budget(running, at10)[0], 60)
  assert.equal(budget(running, at32)[0], 60)
  assert.equal(budget(reduce(running, { type: 'start-break', id: 'rest' }, at32), at32)[0], 60)
})

test('remaining time uses the same overlap accounting as the module row and only includes visible modules', () => {
  const rows = [{ ...row('A'), estimate: 100 }, { ...row('B'), estimate: 60 }]
  const base = save(plan(), rows)
  const manual = { kind: 'focus' as const, type: null, taskId: 'A', title: 'A', planDay: day, planned: null }
  const overlapping = readPlan({ ...base, records: [
    { ...manual, id: 'first', start: now - 30 * MINUTE, end: now - 10 * MINUTE },
    { ...manual, id: 'second', start: now - 20 * MINUTE, end: now },
  ] })
  const stats = moduleStats(recordsOn(overlapping, day))
  assert.equal(plannedTime(rows, stats, null)(now), 130 * MINUTE)
  assert.equal(plannedTime([rows[0]], stats, null)(now), 70 * MINUTE)
  assert.equal(plannedTime([rows[1]], stats, null)(now), 60 * MINUTE)
  assert.equal(suggestedModule(overlapping, day, row => row.id !== 'A')?.id, 'B')
})

test('undo restores a finished module in place and raising its target reopens it with all tasks checked', () => {
  const a = { ...row('A'), estimate: 60, children: [{ ...task, done: true, completedAt: now }] }
  const closed = { ...row('closed'), estimate: 0 }
  const spent = reduce(plan(), { type: 'add-record', id: 'prior', record: { kind: 'focus', taskId: 'A', title: '', type: null,
    start: now - 75 * MINUTE, end: now } }, now)
  const base = save(spent, [row('B'), a, closed])
  const removed = save(base, [row('B'), closed])
  const undo = reduce(removed, { type: 'save-plan', day, rows: [row('B'), a, closed], basis: planBasis(removed, day),
    restoreModulePosition: { id: a.id, indexInGroup: 0 } }, now)
  assert.deepEqual(undo.days[day].map(row => row.id), ['B', 'A', 'closed'])
  const stats = moduleStats(recordsOn(undo, day))
  assert.equal(moduleCompletion(undo.days[day][1], stats), 'tasks')
  const changed = { ...a, estimate: 120 }
  const raised = save(undo, [changed, row('B'), closed])
  assert.deepEqual(raised.days[day].map(row => row.id), ['B','A','closed'])
  assert.equal(moduleCompletion(changed, stats), undefined)
  assert.equal(plannedTime([changed], stats, null)(now), 45 * MINUTE)
})

test('a holder that ends during its break and re-enters starts a fresh turn, even when it is still first', () => {
  const a = { ...row('A'), children: [task] }
  const base = save(plan(), [a])
  const resting = reduce(focus(base), { type: 'start-break', id: 'rest' }, now + 25 * MINUTE)
  assert.equal(resting.turn?.elapsed, 25 * MINUTE)
  for (const ended of [{ ...a, estimate: 25, children: [{ ...task, done: true }] }, { ...a, estimate: 25, children: [] }]) {
    const finished = save(resting, [ended])
    assert.equal(suggestedModule(finished, day), undefined)
    const reopened = save(readPlan(finished), [a])
    const withSecond = save(reopened, [a, row('B')])
    const next = reduce(readPlan(withSecond), { type: 'start-focus', id: 'next', minutes: 25, taskId: 'A' }, now + 30 * MINUTE)
    assert.deepEqual([next.turn?.holder, next.turn?.elapsed], ['A', 0])
  }
})

test('a folder missing at a turn checkpoint rejoins after the current head', () => {
  const [b, a] = ['B', 'A'].map(id => ({ ...row(id), folder: id, title: '' }))
  for (const sessions of [1, 4]) {
    let bExists = false
    const available = (row: Task) => row.folder !== 'B' || bExists
    const initial = emptyPlan()
    initial.settings.timeZone = 'UTC'
    let state = save(initial, [b, a]), time = now
    for (let i = 0; i < sessions; i++) {
      state = reduce(state, { type: 'start-focus', id: 'focus' + i, taskId: 'A', minutes: 25 }, time, available)
      time += 25 * MINUTE
      state = reduce(state, { type: 'start-break', id: 'rest' + i }, time, available)
      time += 5 * MINUTE
    }
    assert.deepEqual(state.days[day].map(row => row.id), ['B', 'A'])
    state = readPlan(JSON.parse(JSON.stringify(state)))
    bExists = true
    state = reduce(state, { type: 'refresh-module-availability' }, time, available)
    assert.deepEqual(state.days[day].map(row => row.id), ['A', 'B'])
    assert.equal(state.turn?.elapsed, (sessions === 1 ? 25 : 0) * MINUTE)
    assert.equal(reduce(state, { type: 'refresh-module-availability' }, time, available), state)
    assert.deepEqual(readPlan(state), state)
    const remainingRounds = sessions === 1 ? 3 : 4
    for (let i = 0; i < remainingRounds; i++) {
      assert.equal(suggestedModule(state, day, available)?.id, 'A')
      state = reduce(state, { type: 'start-focus', id: 'again' + i, taskId: 'A', minutes: 25 }, time, available)
      time += 25 * MINUTE
      state = reduce(state, { type: 'start-break', id: 'pause' + i }, time, available)
      time += 5 * MINUTE
    }
    assert.equal(suggestedModule(state, day, available)?.id, 'B')
  }
})

for (const ends of ['during the break', 'on timer save']) {
  test('a folder restored after the last holder ends ' + ends + ' follows the reopened module', () => {
    const initial = emptyPlan()
    initial.settings.timeZone = 'UTC'
    const folders = new Set(['A'])
    const available = (row: Task) => !!row.folder && folders.has(row.folder)
    const b = { ...row('B'), folder: 'B', title: '' }
    const a = { ...row('A'), folder: 'A', title: '', estimate: ends === 'on timer save' ? 25 : 120 }
    const end = now + 25 * MINUTE
    let state = save(initial, [b, a])
    state = reduce(state, { type: 'start-focus', id: 'first', taskId: 'A', minutes: 25 }, now, available)
    state = reduce(state, { type: 'start-break', id: 'break' }, end, available)
    if (ends === 'during the break') state = save(state, [b, { ...a, estimate: 25 }], end)
    assert.equal(suggestedModule(state, day, available), undefined)
    state = save(readPlan(state), [b, { ...a, estimate: 120 }], end)
    folders.add('B')
    state = reduce(readPlan(state), { type: 'refresh-module-availability' }, end, available)
    assert.deepEqual(state.days[day].map(row => row.id), ['A', 'B'])
    state = reduce(readPlan(state), { type: 'start-focus', id: 'next', taskId: 'A', minutes: 25 }, end, available)
    assert.equal(state.turn?.elapsed, 0)
    assert.notEqual(state.turn?.id, 'first')
  })
}

test('restoring a planned folder clears only its own absence during a running turn', () => {
  const initial = emptyPlan()
  initial.settings.timeZone = 'UTC'
  const folders = new Set(['A'])
  const available = (row: Task) => !!row.folder && folders.has(row.folder)
  const rows = ['B', 'C', 'A'].map(id => ({ ...row(id), folder: id, title: '' }))
  const running = reduce(save(initial, rows), { type: 'start-focus', id: 'first', taskId: 'A', minutes: 25 }, now, available)
  folders.add('B')
  const restored = reduce(running, { type: 'refresh-module-availability' }, now, available)
  assert.deepEqual(restored.unavailableModules, { day, ids: ['C'] })
  assert.deepEqual(restored.days[day].map(row => row.id), ['A', 'C', 'B'])
  assert.deepEqual(restored.timer, running.timer)
  assert.deepEqual(restored.turn, running.turn)
})

test('historical additions leave a locked queue alone', () => {
  const [b, a] = ['B', 'A'].map(folder => ({ ...row(folder.toLowerCase()), folder, title: '' }))
  const initial = emptyPlan()
  initial.settings.timeZone = 'UTC'
  const state = save(initial, [b, a])
  state.unavailableModules = { day, ids: ['b'] }
  state.stops[day] = now
  const yesterday = '2026-11-01'
  const saved = reduce(state, { type: 'save-plan', day: yesterday, historical: true,
    basis: planBasis(state, yesterday), rows: [{ ...b, id: 'prior' }] }, now)
  assert.deepEqual(saved.days[day], state.days[day])
})

test('a saved v10 turn restores missing folders behind its holder on the original day', () => {
  const [b, a] = ['B', 'A'].map(id => ({ ...row(id), folder: id, title: '' }))
  const initial = emptyPlan()
  initial.settings.timeZone = 'UTC'
  const state = readPlan({ ...save(initial, [b, a]), defaults: { [day]: [b, a] },
    turn: { day, holder: 'A', id: 'first', elapsed: 25 * MINUTE, unavailable: ['B'] } })
  assert.equal(suggestedModule(state, day)?.id, 'A')
  assert.equal(suggestedModule(state, '2026-11-03')?.id, 'B')
  const restored = reduce(state, { type: 'refresh-module-availability' }, now)
  assert.deepEqual(restored.days[day].map(row => row.id), ['A', 'B'])
  assert.equal(restored.turn?.elapsed, 25 * MINUTE)
})

test('comment-only record edits preserve the original multi-reference assignment after a plan edit', () => {
  const content = [{ type: 'file' as const, path: 'Study/Part.md' }, { type: 'text' as const, text: ' and ' },
    { type: 'file' as const, path: 'Study/Review.md' }]
  const initial = { ...task, title: 'Part and Review', content }
  const module = { ...row('A'), children: [initial] }
  const end = now + 25 * MINUTE
  let state = reduce(focus(save(plan(), [module])), { type: 'stop-focus', id: 'timer', breakId: 'rest' }, end)
  const assignment = { id: initial.id, title: initial.title, content }
  state = reduce(state, { type: 'edit-record', id: 'timer', record: { ...state.records[0], tasks: [assignment] } }, end)
  state = save(state, [{ ...module, children: [task] }], end)
  const record = state.records[0]
  assert.deepEqual(record.tasks, [assignment])
  state = reduce(state, { type: 'edit-record', id: record.id, record: { ...record, comment: 'Reviewed' } }, end)
  assert.deepEqual(readPlan(state).records[0].tasks, [assignment])
})

test('old text assignments cannot absorb a later plan reference through backfill or rename', () => {
  const module = { ...row('A'), children: [task] }
  const end = now + 25 * MINUTE
  let state = reduce(focus(save(plan(), [module])), { type: 'stop-focus', id: 'timer', breakId: 'rest' }, end)
  const assigned = { id: task.id, title: task.title }
  state = reduce(state, { type: 'edit-record', id: 'timer', record: { ...state.records[0], tasks: [assigned] } }, end)
  const path = 'Study/Review.md'
  const content = [{ type: 'text' as const, text: 'Another ' }, { type: 'file' as const, path }]
  state = save(state, [{ ...module, children: [{ ...task, title: 'Another Review', path, content }] }], end)
  const record = { ...state.records[0], comment: 'Done', tasks: [{ ...assigned, path }] }
  state = reduce(state, { type: 'edit-record', id: 'timer', record }, end)
  assert.deepEqual(state.records[0].tasks, [assigned])
  state = reduce(state, { type: 'rename-note', from: path, to: 'New.md' }, end)
  assert.deepEqual(state.records[0].tasks, [assigned])
})
