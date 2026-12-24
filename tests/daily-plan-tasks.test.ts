import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { dailyPlan, dayDeadline, defaultPlanOn, focusOpensAt, focusWindowLeft, plannedTime, MINUTE, moduleDone, moduleStats, planBasis, readPlan, recentOtherModuleNames, recordsOn, reduce, planProgress, totals, TITLE_LIMIT,
  type Plan, type Task, type TimeRecord } from '../src/model.ts'
import { groupRows, markPlanTask, moveRow, restoreRow, withTasks } from '../src/plan-list.ts'

const day = '2026-12-02', earlier = '2026-11-30'
const now = Date.parse(day + 'T12:00Z')
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/daily-plan-v8.json', import.meta.url), 'utf8'))
const save = (state: Plan, rows: Task[], asDefault = false) =>
  reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows, asDefault }, now)
const child = (id: string, done = false, estimate = 25) => ({ id, title: id, path: null, estimate, done })

test('Other suggestions use earlier saved names, newest spelling first, excluding the effective plan', () => {
  const state = readPlan(fixture())
  const other = (title: string, note: string | null = null) => ({ ...state.days[earlier][0], folder: null, title, note })
  state.days[earlier].push(other(' writing '), other(''), other('x'.repeat(TITLE_LIMIT + 1)), other('', 'Notes/Legacy.md'))
  state.days['2026-12-01'] = [other('Writing'), other(' Calls ')]
  state.days['2026-12-03'] = [other('Future')]
  // Email is already in the inherited default. The Writing folder can coexist with a named Other.
  delete state.days[day]
  assert.deepEqual(recentOtherModuleNames(state, day), ['Writing', 'Calls', 'Legacy'])
})

test('removing an Other suggestion survives reloads and preserves history until the name is used again', () => {
  const state = readPlan(fixture())
  const other = { ...state.days[earlier].find(row => !row.folder)!, id: 'old', title: ' calls ' }
  state.days[earlier].push(other)
  state.days['2026-12-01'] = [{ ...other, day: '2026-12-01', id: 'recent', title: 'Calls' }]
  assert.deepEqual(recentOtherModuleNames(state, day), ['Calls'])
  const hidden = reduce(state, { type: 'remove-module-suggestion', name: 'Calls' }, now)
  assert.deepEqual({ ...hidden, settings: state.settings }, state)
  const restored = readPlan(JSON.parse(JSON.stringify(hidden)))
  assert.deepEqual(recentOtherModuleNames(restored, day), [])
  assert.deepEqual(restored.days, state.days)
  assert.deepEqual(restored.records, state.records)
  const reused = save(restored, [...dailyPlan(restored, day), { ...other, day, id: 'new', title: 'CALLS' }])
  assert.deepEqual(recentOtherModuleNames(reused, '2026-12-03'), ['CALLS'])
})

test('v8 fixture preserves both timelines across upgrade and two reloads, without inferring task assignments from reference files', () => {
  const legacy = fixture()
  let state = readPlan(legacy)
  for (let load = 0; load < 3; load++) {
    for (const [date, expected] of [[day, ['Research','Writing','Email','Reading']], [earlier, ['Email','Writing']]] as const) {
      const rows = dailyPlan(state, date)
      assert.deepEqual(rows.map(row => row.id), expected)
      const records = recordsOn(state, date)
      assert.deepEqual(totals(records), { focus: (date === day ? 120 : 30) * MINUTE, pomodoros: date === day ? 5 : 1, other: 0, rest: 0 })
      const writing = rows.find(row => row.id === 'Writing')!
      const stats = moduleStats(records)
      assert.equal(stats.get('Writing')?.time, (date === day ? 45 : 30) * MINUTE)
      assert.equal(moduleDone(writing, stats), date === earlier)
      assert.deepEqual(rows.filter(row => row !== writing).flatMap(row => row.children ?? []), [])
      const tasks = writing.children!
      assert.equal(tasks.length, 1)
      const [task] = tasks
      assert.equal(task.title, date === day ? 'Chapter 3 outline.md' : 'Draft the cover letter')
      assert.equal(task.estimate, date === day ? 50 : 30)
      assert.equal(task.done, date === earlier)
      assert.equal(task.completedAt, undefined)
    }
    assert.deepEqual(state.records, legacy.records)
    const reloaded = readPlan(JSON.parse(JSON.stringify(state)))
    assert.deepEqual(reloaded, state)
    state = reloaded
  }
  const next = save(state, dailyPlan(state, day), true)
  assert.deepEqual(defaultPlanOn(next, day).map(row => [row.id, row.estimate, row.children]),
    [['Research', 60, undefined], ['Writing', 50, undefined], ['Email', 30, undefined], ['Reading', 25, undefined]])
})

test('a module finishes only after its checklist and recorded minutes both reach the goal', () => {
  const coding = { ...dailyPlan(readPlan(fixture()), day)[0], folder: 'Coding', estimate: 180 }
  const checked = Array.from({ length: 7 }, (_, i) => child(String(i), true))
  const stats = (minutes: number) => new Map([['Coding', { time: minutes * MINUTE, pomodoros: 4 }]])
  assert.equal(moduleDone(withTasks(coding, checked), stats(147)), false)
  assert.equal(moduleDone(withTasks(coding, checked), stats(180)), true)
  assert.equal(moduleDone(withTasks(coding, [...checked, child('Open')]), stats(181)), false)
  assert.equal(moduleDone(withTasks(coding, []), stats(180)), true)
  for (const estimate of [null, 0]) {
    assert.equal(moduleDone(withTasks({ ...coding, estimate }, checked), stats(0)), true)
    assert.equal(moduleDone(withTasks({ ...coding, estimate }, [child('Open')]), stats(0)), false)
  }
})

test('targets, completion transitions, boundary moves and restoring a group ordinal', () => {
  let state = readPlan(fixture())
  state = { ...state, records: state.records.filter(record => record.folder === 'Writing') }
  const rows = dailyPlan(state, day)
  const writing = withTasks({ ...rows.find(row => row.id === 'Writing')!, estimate: 45 }, [child('A'), child('B'), child('C', true)])
  const research = { ...rows[0], estimate: 30 }, email = rows.find(row => row.id === 'Email')!
  const done = (row: { done: boolean }) => row.done
  const children = writing.children!
  assert.deepEqual(moveRow(children, 'C', 'A', done), children)
  assert.deepEqual(moveRow(children, 'B', 'C', done), children)
  const mixed = [...children, child('D', true)]
  assert.deepEqual(moveRow(mixed, 'D', 'A', done).map(c => c.id), ['A','B','D','C'])
  assert.deepEqual(moveRow(mixed, 'A', 'D', done).map(c => c.id), ['B','A','C','D'])
  assert.deepEqual(groupRows([...children, child('D')], done).map(c => c.id), ['A','B','D','C'])
  state = save(state, [writing, research, email])
  const finished = withTasks(writing, children.map(task => ({ ...task, done: true })))
  state = save(state, [finished, research, email])
  assert.deepEqual(state.days[day].map(row => row.id), ['Research','Email','Writing'])
  const undo = restoreRow([child('C', true)], child('A'), 0, done)
  state = save(state, [research, email, withTasks(writing, undo)])
  assert.deepEqual(state.days[day].map(row => row.id), ['Research','Email','Writing'])
  const zero = withTasks(email, [child('Reply', false, 0)])
  assert.equal(zero.estimate, email.estimate)
  assert.equal(moduleDone(zero, new Map()), false)
  assert.equal(moduleDone(withTasks(zero, [child('Reply', true, 0)]), new Map()), false)
  assert.equal(moduleDone(withTasks(zero, []), new Map()), false)
  assert.equal(withTasks(withTasks(email, [child('Reply', false, 20)]), []).estimate, email.estimate)
  const large = withTasks(writing, [child('A', false, 1440), child('B', false, 1440)])
  const restored = readPlan(save(state, [large], true))
  assert.equal(dailyPlan(restored, day)[0].estimate, writing.estimate)
  assert.equal(defaultPlanOn(restored, day)[0].estimate, writing.estimate)
})


function oldLargeBudget() {
  const snapshot = { ...readPlan(fixture()), version: 9 }
  const row = snapshot.days[day][1]
  row.children = [child('A', false, 800), child('B', false, 800)]
  row.estimate = 1600
  return readPlan(snapshot)
}

test('marked time survives target edits, reordering and reload; reopening clears the previous mark', () => {
  let state = readPlan(fixture())
  const module = dailyPlan(state, day)[0]
  const marked = markPlanTask(child('Draft'), true, now)
  const children = [marked, child('Outline', true)]
  state = save(state, [withTasks(module, children)])
  const moved = moveRow(children, 'Draft', 'Outline', task => task.done)
  state = save(state, [withTasks(module, moved.map(task => ({ ...task, estimate: 15 })))])
  const [legacy, draft] = readPlan(JSON.parse(JSON.stringify(state))).days[day][0].children!
  assert.equal(legacy.completedAt, undefined)
  assert.equal(draft.completedAt, now)
  const reopened = markPlanTask(draft, false, now + MINUTE)
  assert.equal(reopened.completedAt, undefined)
  assert.equal(markPlanTask(reopened, true, now + 2 * MINUTE).completedAt, now + 2 * MINUTE)
})

test('saving a task aggregate as default preserves next-day remove and undo without raising the manual limit', () => {
  let state = oldLargeBudget()
  const row = dailyPlan(state, day)[1]
  state = save(state, [row])
  state = reduce(state, { type: 'save-default-plan', day, basis: JSON.stringify(defaultPlanOn(state, day)),
    fromPlan: planBasis(state, day), rows: dailyPlan(state, day) }, now)
  const tomorrow = '2026-12-03'
  const [inherited] = dailyPlan(state, tomorrow)
  assert.equal(inherited.estimate, 1600)
  assert.equal(inherited.children, undefined)
  const saveTomorrow = (rows: Task[], restoredModule?: Task) => reduce(state, { type: 'save-plan', day: tomorrow, historical: true,
    basis: planBasis(state, tomorrow), rows, restoredModule }, now + 24 * 60 * MINUTE)
  state = saveTomorrow([])
  assert.deepEqual(dailyPlan(state, tomorrow), [])
  assert.throws(() => saveTomorrow([{ ...inherited, estimate: 1601 }]), /1,440 minutes/)
  state = saveTomorrow([inherited], inherited)
  assert.deepEqual(dailyPlan(state, tomorrow), [inherited])
  state = saveTomorrow([{ ...inherited, estimate: 1440 }])
  assert.throws(() => saveTomorrow([inherited]), /1,440 minutes/)
})

test('undo uses the saved module after a focus record freezes the day and Settings changes the default', () => {
  let state = oldLargeBudget()
  const [first, writing, last] = dailyPlan(state, day)
  state = save(state, [first, writing, last])
  state = reduce(state, { type: 'save-default-plan', day, basis: JSON.stringify(defaultPlanOn(state, day)),
    fromPlan: planBasis(state, day), rows: dailyPlan(state, day) }, now)
  const date = '2026-12-03', noon = now + 24 * 60 * MINUTE
  state = reduce(state, { type: 'add-record', id: 'morning-focus', record: { kind: 'focus', type: null,
    title: '', taskId: writing.id, start: noon - 25 * MINUTE, end: noon } }, noon)
  const original = state.days[date]
  const removed = original[1]
  assert.equal(removed.estimate, 1600)
  assert.equal(removed.children, undefined)
  const records = state.records
  assert.equal(records.at(-1)?.taskId, removed.id)
  const defaults = defaultPlanOn(state, date)
  state = reduce(state, { type: 'save-default-plan', day: date, basis: JSON.stringify(defaults),
    rows: defaults.map(row => row.id === removed.id ? { ...row, estimate: 60 } : row) }, noon)
  const saveRows = (rows: Task[], restoredModule?: Task) => reduce(state, { type: 'save-plan', day: date,
    basis: planBasis(state, date), historical: true, rows, restoredModule }, noon)
  state = saveRows(original.filter(row => row.id !== removed.id))
  assert.deepEqual(state.records, records)
  assert.throws(() => saveRows(original), /1,440 minutes/)
  const remaining = dailyPlan(state, date)
  assert.throws(() => saveRows([...remaining, { ...removed, estimate: 1601 }], removed), /1,440 minutes/)
  state = saveRows(restoreRow(remaining, removed, 1, () => false), removed)
  assert.deepEqual(dailyPlan(state, date), original)
  assert.deepEqual(state.records, records)
  assert.equal(defaultPlanOn(state, date)[1].estimate, 60)
})

test('editing and clearing a task keeps record links, module time and the last removed assignment', () => {
  let state = readPlan(fixture())
  const edit = (record: TimeRecord, changes: Partial<TimeRecord>) => {
    state = reduce(state, { type: 'edit-record', id: record.id, expected: record, record: { ...record, ...changes } }, now)
    return state.records.find(item => item.id === record.id)!
  }
  const assigned = state.records.find(record => record.taskId === 'Writing' && record.planDay === day)!
  const originalTask = state.days[day].find(row => row.id === 'Writing')!.children![0]
  const snapshot = { id: originalTask.id, title: originalTask.title }
  let record = edit(assigned, { tasks: [snapshot] })
  state = save(state, state.days[day].map(row => withTasks(row, [])))
  record = edit(record, {})
  assert.deepEqual(record.tasks, [{ ...snapshot, path: originalTask.path }])
  record = edit(record, { tasks: [] })
  assert.deepEqual(record.tasks, [])
  const restored = dailyPlan(state, day).find(row => row.id === 'Writing')!.children!
  assert.deepEqual(restored, [{ ...snapshot, path: originalTask.path, done: false }])
  assert.deepEqual(edit(record, { tasks: [snapshot] }).tasks, [{ ...snapshot, path: originalTask.path }])
  assert.deepEqual(record.links, assigned.links)
  assert.equal(record.note, assigned.note)
  assert.equal(moduleStats(recordsOn(state, day)).get('Writing')?.time, 45 * MINUTE)
})

test('430 minutes of module budgets have 405 left after a live round settles, regardless of task estimates', () => {
  let state: Plan = { ...readPlan(fixture()), records: [], timer: null }
  const [first, second] = dailyPlan(state, day)
  state = save(state, [{ ...first, estimate: 250 }, { ...second, estimate: 180 }], true)
  const amount = (time: number) => {
    const stats = moduleStats(recordsOn(state, day))
    const timer = state.timer?.kind === 'focus' ? state.timer : null
    return plannedTime(dailyPlan(state, day), stats, timer)(time) / MINUTE
  }
  state = save(state, state.days[day].map((row, index) => index ? row : withTasks(row, Array.from({ length: 10 }, (_, i) => child(String(i))))))
  assert.equal(amount(now), 430)
  assert.equal(planProgress(dailyPlan(state, day), new Map()).target / MINUTE, 430)
  assert.deepEqual(dailyPlan(state, '2026-12-03').map(row => [row.estimate, row.children]), [[250, undefined], [180, undefined]])
  state = reduce(state, { type: 'start-focus', id: 'focus', taskId: first.id, minutes: 25 }, now)
  assert.equal(amount(now + 15 * MINUTE), 415)
  assert.equal(amount(now + 25 * MINUTE), 405)
  state = reduce(state, { type: 'stop-focus', id: 'focus', breakId: 'break' }, now + 25 * MINUTE)
  assert.equal(amount(now + 25 * MINUTE), 405)
  state = reduce(state, { type: 'start-focus', id: 'discard', taskId: first.id, minutes: 25 }, now + 30 * MINUTE)
  assert.equal(amount(now + 31 * MINUTE), 404)
  state = reduce(state, { type: 'discard-focus', id: 'discard' }, now + 31 * MINUTE)
  assert.equal(amount(now + 31 * MINUTE), 405)
})

test('remaining clock minutes include the whole unopened window and exclude legacy deadlines', () => {
  const state = readPlan(fixture())
  state.focusHoursChanges = [{ from: earlier, hours: { start: '08:00', end: '22:00' }, timeZone: 'UTC' }]
  const open = focusOpensAt(state, day)!, close = dayDeadline(state, day)!
  const left = (now: number) => focusWindowLeft(focusOpensAt(state, day), dayDeadline(state, day), now)
  assert.equal(left(open - 60 * MINUTE), 14 * 60 * MINUTE)
  assert.equal(left(open), 14 * 60 * MINUTE)
  assert.equal(left(open + 1), (14 * 60 - 1) * MINUTE)
  assert.equal(left(close - 1), 0)
  assert.equal(left(close), null)
  state.stops[day] = close
  assert.equal(left(open), null)
  delete state.stops[day]
  state.focusHoursChanges = []
  assert.equal(left(open), null)
})

test('stale Later moves cannot remove an edited note or change the plan after cutoff', () => {
  const state = readPlan(fixture())
  const note = { id: 'later-printer', text: 'Call the printer', state: 'open' as const }
  state.later = [note]
  const rows = dailyPlan(state, day)
  const moved = withTasks(rows[0], [child(note.text)])
  const action = { type: 'save-plan' as const, day, basis: planBasis(state, day), rows: [moved, ...rows.slice(1)],
    laterTransfer: { note, moduleId: moved.id } }
  assert.throws(() => reduce({ ...state, later: [{ ...note, text: 'Edited' }] }, action, now), /note has changed/)
  const cutoff = now + MINUTE
  assert.throws(() => reduce({ ...state, stops: { [day]: cutoff } }, action, cutoff), /locked/)
  assert.deepEqual(state.later, [note])
  assert.deepEqual(dailyPlan(state, day), rows)
})
