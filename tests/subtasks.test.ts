import assert from 'node:assert/strict'
import test from 'node:test'
import { advance, dailyPlan, emptyPlan, planBasis, readPlan, reduce, type Plan, type Task } from '../src/model.ts'
import { addRecordTasksToPlan, checkPlanTask, planAssignments, parseSubtasks, taskSnapshot, withSubtaskTitle, withSubtasks, type PlanTask } from '../src/plan-list.ts'
import { mergeChecklists, reuseTask, sameHistoryItem, taskHistory } from '../src/task-history.ts'

const first = '2026-12-27', second = '2026-12-28', third = '2026-12-31'
const at = (day: string) => Date.parse(day + 'T12:00Z')
const chapter: PlanTask = { id: 'ch07', title: 'Ch07.md', path: 'Study/Ch07.md', done: false }
const row: Task = { id: 'study', folder: 'Study', note: null, title: '', estimate: 120, day: first, completedAt: null }
const lessons = parseSubtasks('- [x] L1\r\n- [ ] L2\nL3', first, at(first))
const partial = withSubtasks(chapter, lessons, at(first))
function fixture(task = partial) {
  const plan = emptyPlan()
  Object.assign(plan.settings, { carryDay: first, timeZone: 'UTC' })
  plan.defaults[first] = [row]
  plan.days[first] = [{ ...row, children: [task] }]
  return plan
}
const reload = (state: Plan) => readPlan(JSON.parse(JSON.stringify(state)))
const child = (state: Plan, day: string) => dailyPlan(state, day)[0].children![0]
function save(state: Plan, day: string, task: PlanTask) {
  const module = dailyPlan(state, day)[0]
  return reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows: [{ ...module, children: [task] }] }, at(day))
}

test('paste supports Markdown and plain lines, including duplicate names, without creating session assignments', () => {
  const items = parseSubtasks('  * [X] Read \r\n\n - [ ] Read\n- [x]\n+ Practice\n  Quiz ', first, at(first))
  assert.deepEqual(items.map(item => item.title), ['Read', 'Read', 'Practice', 'Quiz'])
  assert.deepEqual(items.map(item => !!item.completed), [true, false, false, false])
  assert.equal(new Set(items.map(item => item.id)).size, 4)
  assert.deepEqual(taskSnapshot(partial), taskSnapshot(chapter))
})

test('checking a carried chapter preserves older marks and reopening changes only the current plan', () => {
  const plan = advance(reload(fixture()), at(second))
  const finish = checkPlanTask(child(plan, second), true, second, at(second))
  const saved = reload(save(plan, second, finish))
  const now = { day: second, at: at(second) }
  assert.deepEqual(child(saved, second).subtasks!.map(item => item.completed), [lessons[0].completed, now, now])
  assert.equal(child(saved, second).completedAt, at(second))
  const reopen = checkPlanTask(child(saved, second), false, second, at(second))
  const updated = reload(save(saved, second, reopen))
  assert.equal(child(updated, second).done, false)
  assert.equal(child(updated, second).completedAt, undefined)
  assert.ok(child(updated, second).subtasks!.every(item => !item.completed))
  assert.deepEqual(child(updated, first), partial)
})

test('partial chapter carries across skipped days once, keeps daily history and stops after completion', () => {
  const plan = advance(reload(fixture()), at(second))
  const today = child(plan, second)
  assert.equal(today.path, chapter.path)
  assert.equal(plan.days[second][0].estimate, 120)
  assert.deepEqual(today.subtasks, lessons)
  const more = today.subtasks!.map((item, i) => i === 1 ? { ...item, completed: { day: second, at: at(second) } } : item)
  const next = advance(reload(save(plan, second, withSubtasks(today, more, at(second)))), at(third))
  assert.equal(advance(next, at(third)), next)
  const last = child(next, third)
  const finished = more.map(item => item.completed ? item : { ...item, completed: { day: third, at: at(third) } })
  const saved = reload(save(next, third, withSubtasks(last, finished, at(third))))
  assert.deepEqual([first, second, third].map(day => child(saved, day).subtasks!.filter(item => item.completed).length), [1, 2, 3])
  assert.equal(child(saved, third).completedAt, at(third))
  assert.equal(child(saved, third).done, true)
  assert.equal(advance(saved, at('2027-01-01')).days['2027-01-01'], undefined)
  const reopened = withSubtasks(child(saved, third), more, at(third))
  assert.equal(reopened.done, false)
  assert.equal(reopened.completedAt, undefined)
  assert.deepEqual(withSubtasks(partial, [], at(first)), chapter)
})

test('only the global carry setting applies to unfinished tasks with a legacy opt-out', () => {
  const legacy = { ...partial, skipCarry: true }
  const plan = reload(fixture(legacy))
  const next = advance(plan, at(second))
  assert.deepEqual(child(next, first), legacy)
  assert.deepEqual(child(next, second).subtasks, lessons)
  assert.equal('skipCarry' in child(next, second), false)
  const off = reduce(plan, { type: 'settings', value: { carryDay: undefined } }, at(first))
  assert.equal(advance(reload(off), at(second)).days[second], undefined)
  assert.deepEqual(mergeChecklists(plan, [row], plan.days[first], first, first), plan.days[first])
})

test('repeating from history starts a fresh checklist', () => {
  const fresh = reuseTask({ task: partial, day: first, key: 'chapter', uses: 1 })
  assert.deepEqual(fresh.subtasks?.map(item => item.title), ['L1', 'L2', 'L3'])
  assert.notEqual(fresh.subtasks![0].id, lessons[0].id)
  assert.ok(fresh.subtasks?.every(item => !item.completed))
  assert.equal(fresh.path, chapter.path)
})

test('invalid or inconsistent subtask snapshots cannot be saved or loaded', () => {
  for (const task of [{ ...partial, done: true }, { ...partial, subtasks: [lessons[1], lessons[1]] },
    { ...partial, subtasks: [{ ...lessons[1], path: ' ' }] },
    { ...partial, subtasks: [{ ...lessons[1], title: ' ' }] }, { ...partial, subtasks: [{ ...lessons[1], subtasks: lessons }] },
    { ...partial, subtasks: [{ ...lessons[1], completed: { day: 'bad', at: -1 } }] }]) {
    assert.throws(() => reload(fixture(task)))
    assert.throws(() => save(fixture(), first, task))
  }
})

test('revisiting an old plan cannot replay a deleted chapter with a legacy opt-out', () => {
  const now = Date.parse(second + 'T03:30Z')
  const legacy = { ...partial, skipCarry: true }
  const carried = advance(reload(fixture(legacy)), now)
  const removed = reduce(carried, { type: 'save-plan', day: second, basis: planBasis(carried, second),
    rows: [{ ...row, day: second }] }, now)
  const west = reduce(removed, { type: 'settings', value: { timeZone: 'America/Los_Angeles' } }, now)
  const edited = reduce(west, { type: 'save-plan', day: first, basis: planBasis(west, first),
    rows: [{ ...row, children: [partial, { ...chapter, id: 'new', path: null, title: 'New' }] }] }, now)
  const returned = advance(reload(edited), at(second))
  assert.deepEqual(dailyPlan(returned, second)[0].children?.map(task => task.title), ['New'])
  assert.equal(advance(returned, at(second)), returned)
})

test('linked lessons survive rollover, folder moves, renames and clean history reuse', () => {
  const linked = { ...partial, title: 'Review chapter', customTitle: true as const,
    subtasks: [{ ...lessons[0], path: 'Study/L1.md' }, withSubtaskTitle({ ...lessons[1], path: 'Study/L2.md' }, 'Quiz')] }
  let plan = advance(reload(fixture(linked)), at(second))
  for (const [from, to] of [['Study', 'Archive'], ['Archive/L1.md', 'Archive/Intro.md'],
    ['Archive/L2.md', 'Archive/Quiz.md'], ['Archive/Quiz.md', 'Elsewhere/Practice.md'], ['Archive/Ch07.md', 'Archive/New name.md']]) {
    plan = reload(reduce(plan, { type: 'rename-note', from, to }, at(second)))
  }
  for (const day of [first, second]) {
    const task = child(plan, day)
    assert.equal(task.title, 'Review chapter')
    assert.equal(task.path, 'Archive/New name.md')
    assert.deepEqual(task.subtasks!.map(item => [item.title, item.path]),
      [['Intro', 'Archive/Intro.md'], ['Quiz', 'Elsewhere/Practice.md']])
    assert.deepEqual(task.subtasks![0].completed, lessons[0].completed)
  }
  const module = { ...row, folder: 'Archive' }
  const history = (resolve: (path: string) => unknown) => taskHistory(plan.days, third, module, [module], resolve)[0]
  const original = history(path => path)
  assert.equal(history(path => path.includes('Intro') ? null : path).status, 'missing')
  assert.equal(sameHistoryItem(original, history(path => path.includes('Intro') ? {} : path)), false)
  const fresh = reuseTask(original)
  assert.equal(fresh.customTitle, true)
  assert.equal(fresh.subtasks![0].path, 'Archive/Intro.md')
  assert.equal(fresh.subtasks![0].completed, undefined)
  assert.equal(fresh.subtasks![1].customTitle, true)
  const binding = taskSnapshot(fresh)
  const restored = addRecordTasksToPlan([], [binding], new Set([binding.id]))
  assert.equal(restored.children[0].customTitle, true)
  assert.equal(restored.bindings[0].customTitle, true)
})

test('lesson history is scoped to its parent path and disables planned and missing notes', () => {
  const plan = fixture({ ...partial, subtasks: [{ ...lessons[0], path: 'Study/L1.md' }, { ...lessons[1], path: 'Lost.md' }] })
  plan.days[first][0].children!.push({ ...partial, id: 'another', path: 'Elsewhere/Ch07.md' })
  const parent = { ...chapter, subtasks: [{ id: 'today', title: 'Custom name', path: 'Study/L1.md' }] }
  const history = taskHistory(plan.days, second, row, [row], path => path !== 'Lost.md', parent)
  assert.deepEqual(history.map(item => [item.task.title, item.status]), [['L1', 'planned'], ['L2', 'missing']])
})

test('multi-reference labels stay one assignment across rename, history, focus restoration and carry', () => {
  const content = [
    { type: 'text' as const, text: 'Review ' }, { type: 'folder' as const, path: 'Courses/Study' },
    { type: 'text' as const, text: ' and ' }, { type: 'file' as const, path: 'Courses/Study/Intro.md' },
  ]
  const task = { ...partial, path: null, title: 'Review Study and Intro', content }
  const original = fixture(task)
  const moved = reduce(original, { type: 'rename-note', from: 'Courses/Study', to: 'Courses/ML' }, at(first))
  const saved = reload(advance(moved, at(second)))
  const carried = child(saved, second)
  assert.equal(carried.title, 'Review ML and Intro')
  assert.equal(carried.content![3].type, 'file')
  assert.equal(task.content[1].path, 'Courses/Study')
  const assignment = taskSnapshot(carried)
  const restored = addRecordTasksToPlan([], [assignment], new Set([assignment.id]))
  assert.deepEqual(restored.children[0].content, carried.content)
  assert.equal(restored.bindings.length, 1)
  const history = taskHistory(saved.days, third, row, [row], path => path)
  assert.deepEqual(reuseTask(history[0]).content, carried.content)
  assert.equal(taskHistory(saved.days, third, row, [row], path => !path.endsWith('.md'))[0].status, 'missing')
  assert.throws(() => reload(fixture({ ...task, title: 'inconsistent' })))
})

test('a lesson keeps its recorded chapter across carry and later edits to either day', () => {
  const initial = reload(fixture())
  const [, , lesson] = planAssignments([partial])
  const now = at(first)
  const before = reduce(initial, { type: 'add-record', id: 'round', record: {
    kind: 'focus', type: null, taskId: row.id, title: '', start: now - 1500000, end: now, tasks: [lesson],
  } }, now)
  const next = advance(reload(before), at(second))
  const carried = child(next, second)
  const [, , copy] = planAssignments([carried])
  assert.equal(copy.id, lesson.id)
  assert.notEqual(copy.parent?.id, lesson.parent?.id)
  const changed = save(next, second, { ...carried, title: 'Practice', subtasks: [{ id: copy.id, title: 'Redo' }] })
  const loaded = reload(changed)
  assert.deepEqual(loaded.records[0].tasks, [lesson])
  assert.equal(loaded.records[0].planDay, first)
  assert.equal(child(loaded, first).subtasks![1].completed, undefined)
})
