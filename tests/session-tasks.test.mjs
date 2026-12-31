import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyPlan, MINUTE, moduleDone, moduleStats, planBasis, readPlan, recordsOn, reduce } from '../src/model.ts'
import { assignmentGroups, assignmentsForPath, planAssignments, sessionFile, taskForPath } from '../src/plan-list.ts'
import { repairFocusTasks } from '../scripts/repair-focus-tasks.mjs'

const day = '2026-12-01', now = Date.parse(day + 'T10:00Z')
const path = 'Coding/Week 1/A.md', namesake = 'Coding/Week 2/A.md'
const planned = { id: 'exercise', path, title: 'Exercise A', done: false }
function fixture() {
  const data = emptyPlan()
  data.settings.timeZone = 'UTC'
  data.days[day] = data.tasks = [{ id: 'm', day, folder: 'Coding', note: null, title: '', estimate: 90, completedAt: null, children: [planned] }]
  return data
}

test('starting with a plan ID and the same file produces one binding through settlement, re-edit and reload', () => {
  const plan = fixture()
  const assignment = { id: planned.id, title: planned.title, path }
  const link = { url: 'https://example.org/guide' }
  const started = reduce(plan, { type: 'start-focus', id: 'round', taskId: 'm', minutes: 25, note: path,
    tasks: [assignment], links: [{ path }, link] }, now)
  assert.deepEqual(started.timer.tasks, [assignment])
  const end = now + 25 * MINUTE
  const settled = reduce(readPlan(started), { type: 'stop-focus', id: 'round', breakId: 'rest' }, end)
  const record = settled.records[0]
  assert.deepEqual(record.tasks, [assignment])
  const other = taskForPath(namesake, [planned], record.tasks)
  const edited = reduce(settled, { type: 'edit-record', id: record.id,
    record: { ...record, tasks: [other, assignment, assignment], addToPlan: [other.id] } }, end)
  const loaded = readPlan(JSON.parse(JSON.stringify(edited)))
  const saved = loaded.records[0]
  const newChild = { id: saved.tasks[0].id, title: other.title, path: namesake }
  assert.notEqual(newChild.id, other.id)
  assert.deepEqual(saved.tasks, [newChild, assignment])
  assert.deepEqual(loaded.days[day][0].children, [planned, { ...newChild, done: false }])
  assert.deepEqual(loaded.tasks, loaded.days[day])
  assert.deepEqual(saved.links, [link])
  assert.equal(saved.end - saved.start, 25 * MINUTE)
})

test('new session files stay local unless requested, and editing remarks never creates a plan task', () => {
  const state = fixture()
  const file = { ...taskForPath(namesake, [], []), comment: 'Draft' }
  const input = { kind: 'focus', type: null, taskId: 'm', title: '', start: now - 25 * MINUTE, end: now, tasks: [file] }
  const next = reduce(state, { type: 'add-record', id: 'round', record: input }, now)
  const loaded = readPlan(JSON.parse(JSON.stringify(next)))
  const edited = reduce(loaded, { type: 'edit-record', id: 'round', record: { ...loaded.records[0], comment: 'Updated' } }, now)
  assert.deepEqual(edited.records[0].tasks, [file])
  assert.deepEqual(edited.days, state.days)
  assert.deepEqual(edited.tasks, state.tasks)
})

test('a note-only save cannot reopen a completed module or restore removed work, even after reload', () => {
  const state = fixture()
  const done = { ...planned, done: true, completedAt: now }
  state.tasks[0].estimate = 25
  state.tasks[0].children = [done]
  const removed = { id: 'removed', title: 'Earlier draft', comment: 'Archived' }
  const record = { id: 'round', kind: 'focus', type: 'pomodoro', planDay: day, title: 'Coding', folder: 'Coding', taskId: 'm',
    planned: 25, start: now - 31 * MINUTE, end: now, tasks: [removed] }
  state.records = [record]
  const edit = patch => reduce(state, { type: 'edit-record', id: record.id, record: { ...record, ...patch } }, now)
  const saved = readPlan(JSON.parse(JSON.stringify(edit({ comment: 'Only a note' }))))
  assert.deepEqual(saved.records[0].tasks, [removed])
  assert.deepEqual(saved.days[day][0].children, [done])
  assert.ok(moduleDone(saved.days[day][0], moduleStats(recordsOn(saved, day))))
  assert.throws(() => edit({ addToPlan: ['missing'] }), /plan changed/)
  assert.throws(() => edit({ tasks: [], addToPlan: [removed.id] }), /plan changed/)
})

test('only explicitly requested assignments enter the recorded day, without changing completed tasks', () => {
  const plan = fixture()
  const later = '2026-12-02'
  plan.days[later] = plan.tasks = [{ ...plan.tasks[0], day: later }]
  const completed = { ...planned, done: true, completedAt: now }
  plan.days[day][0].children = [completed]
  const text = { id: 'draft', title: 'Write a draft' }
  const file = { ...taskForPath(namesake, [], []), comment: 'Worked on this' }
  const old = { id: 'round', planDay: day, kind: 'focus', type: 'pomodoro', title: 'Coding', folder: 'Coding', taskId: 'm',
    planned: 25, start: now, end: now + 25 * MINUTE, tasks: [file, { ...taskForPath(path, [], []), comment: 'Reviewed' }, text] }
  plan.records = [old]
  const save = (state, addToPlan) => reduce(state, { type: 'edit-record', id: old.id, record: { ...state.records[0], addToPlan } }, now + 24 * 60 * MINUTE)
  const next = save(plan, [file.id])
  assert.equal('addToPlan' in next.records[0], false)
  const savedFile = { id: next.records[0].tasks[0].id, title: file.title, path: file.path }
  assert.deepEqual(next.days[day][0].children, [{ ...savedFile, done: false }, completed])
  assert.deepEqual(next.records[0].tasks, [{ ...savedFile, comment: file.comment }, old.tasks[1], text])
  assert.deepEqual(save(next), next)
  assert.equal(next.days[later], plan.days[later])
  assert.equal(next.tasks, plan.tasks)
  const noModule = { ...plan, days: { ...plan.days, [day]: [] } }
  assert.deepEqual(save(noModule).days, noModule.days)
})

test('the file picker reserves a removed draft ID if another file reuses its old path', () => {
  const renamed = { ...taskForPath(path, [], []), path: namesake, comment: 'Revised' }
  const replacement = taskForPath(path, [], [], [renamed])
  assert.notEqual(replacement.id, renamed.id)
  assert.equal(replacement.comment, undefined)
  assert.deepEqual(taskForPath(namesake, [], [replacement], [renamed]), renamed)
})

test('adding a focus to an inherited plan keeps renamed files distinct from new files at their old paths', () => {
  const plan = fixture()
  const oldFile = taskForPath(path, [], [])
  const renamed = { id: oldFile.id, title: 'Renamed', path: namesake, done: true }
  plan.defaults[day] = [{ ...plan.tasks[0], children: [renamed] }]
  plan.days = {}
  const record = { kind: 'focus', type: null, taskId: 'm', title: '', start: now - 25 * MINUTE, end: now, tasks: [oldFile], addToPlan: [oldFile.id] }
  const next = reduce(plan, { type: 'add-record', id: 'round', record }, now)
  const [assigned] = next.records[0].tasks
  assert.equal(assigned.path, path)
  assert.notEqual(assigned.id, renamed.id)
  assert.deepEqual(next.days[day][0].children, [{ ...assigned, done: false }, renamed])
  assert.deepEqual(next.defaults[day][0].children, [renamed])
})

test('restoring a removed plan task keeps it distinct from its completed sibling sharing a folder', () => {
  const plan = fixture()
  const folder = 'Coding/Practice'
  const finished = { id: 'one', title: 'Chapter 1', path: folder, done: true, completedAt: now }
  plan.days[day][0].children = [finished]
  const second = { id: 'two', title: 'Chapter 2', path: folder }
  const record = { id: 'round', kind: 'focus', type: null, planDay: day, title: 'Coding', folder: 'Coding', taskId: 'm',
    planned: 25, start: now - 25 * MINUTE, end: now, tasks: [{ ...second, comment: 'Second draft' }] }
  plan.records = [record]
  const next = reduce(plan, { type: 'edit-record', id: record.id, record: { ...record, addToPlan: [second.id] } }, now)
  assert.deepEqual(next.days[day][0].children, [{ ...second, done: false }, finished])
  assert.deepEqual(next.records[0].tasks, record.tasks)
})

test('a new file at a reused path cannot take over a removed plan task in an earlier record', () => {
  let state = fixture()
  state.days[day][0].children = []
  const add = (id, start) => reduce(state, { type: 'add-record', id, record: {
    kind: 'focus', type: null, taskId: 'm', title: '', start, end: start + MINUTE, tasks: [taskForPath(path, [], [])], addToPlan: ['file:' + path],
  } }, now)
  state = add('first', now - 2 * MINUTE)
  state = reduce(state, { type: 'rename-note', from: path, to: namesake }, now)
  state = reduce(state, { type: 'save-plan', day, basis: planBasis(state, day), rows: [{ ...state.days[day][0], children: [] }] }, now)
  state = add('second', now - MINUTE)
  const [first, second] = state.records
  assert.notEqual(first.tasks[0].id, second.tasks[0].id)
  state = reduce(state, { type: 'edit-record', id: first.id, record: first }, now)
  assert.deepEqual(state.records[0].tasks, first.tasks)
  assert.deepEqual(state.days[day][0].children.map(child => child.path), [path])
})

test('offline repair keeps a vault root session without a task and preserves its session note', () => {
  const record = { id: 'root-focus', kind: 'focus', type: 'pomodoro', taskId: null, planDay: day, folder: '/',
    note: null, title: 'Vault root', comment: 'Session note', planned: 25, start: now, end: now + 25 * MINUTE }
  const next = repairFocusTasks({ ...emptyPlan(), version: 10, records: [record] })
  assert.deepEqual(next.records[0].tasks, [])
  assert.equal(next.records[0].title, record.title)
  assert.equal(next.records[0].comment, record.comment)
})

test('offline repair retains the recorded module name after a folderless module is removed', () => {
  const record = { id: 'writing', kind: 'focus', type: 'pomodoro', taskId: 'removed', planDay: day, folder: null,
    note: null, title: 'Writing', comment: 'Session note', planned: 25, start: now, end: now + 25 * MINUTE }
  for (const tasks of [[], [{ id: 'outline', title: 'Outline' }]]) {
    const next = repairFocusTasks({ ...emptyPlan(), version: 10, records: [{ ...record, planTasks: tasks }] })
    assert.deepEqual(next.records[0].tasks, tasks)
    assert.equal(next.records[0].title, record.title)
    assert.equal(next.records[0].comment, record.comment)
  }
})

test('offline repair consolidates identified files and retains titles, remarks, reference links and unrelated vault data', () => {
  const plan = fixture()
  const assignment = { id: planned.id, title: planned.title }
  const link = { url: 'https://example.org/reference' }
  const outside = { path: 'Resources/Guide.md' }
  const record = { id: 'r', kind: 'focus', type: null, taskId: 'm', planDay: day, folder: 'Coding', title: planned.title,
    note: path, comment: 'Draft', planTasks: [assignment], additionalTasks: [{ title: 'Second pass', note: path, comment: 'Reviewed' }],
    links: [{ path }, { path: namesake }, outside, link], planned: 25, start: now, end: now + 25 * MINUTE }
  const rest = { id: 'b', kind: 'break', type: null, taskId: null, planDay: day, title: '', planned: 5, start: record.end, end: record.end + 5 * MINUTE }
  const old = { ...plan, version: 10, records: [record, rest] }
  const before = structuredClone(old)
  assert.throws(() => readPlan(old), /repair-focus-tasks/)
  const next = repairFocusTasks(old)
  assert.deepEqual(old, before)
  const [fixed] = next.records
  assert.deepEqual(fixed.tasks, [{ ...assignment, path, comment: 'Draft\nSecond pass\nReviewed' }, taskForPath(namesake, [planned], [])])
  assert.deepEqual(fixed.links, [outside, link])
  for (const key of ['id', 'taskId', 'planDay', 'start', 'end', 'planned']) assert.equal(fixed[key], record[key])
  for (const key of ['note', 'additionalTasks', 'planTasks']) assert.equal(key in fixed, false)
  assert.deepEqual(next.records[1], rest)
  assert.deepEqual({ ...next, records: [], version: 10 }, { ...old, records: [] })
  assert.deepEqual(readPlan(next).records, next.records)
  assert.equal(repairFocusTasks(next), next)
  assert.throws(() => repairFocusTasks({ ...old, records: [{ ...record, planTasks: [assignment, assignment] }] }), /Invalid task assignment/)
})

test('chapter-scoped lesson links survive reload and never double-count or mark a task done', () => {
  const state = fixture()
  const lesson = { id: planned.id, title: 'Review', path }
  const chapters = state.tasks[0].children = ['exercise', 'other'].map(id => ({
    id, title: id, path: null, done: false, subtasks: [lesson],
  }))
  const [first, a, , b] = planAssignments(chapters)
  const input = { kind: 'focus', type: null, taskId: 'm', title: '', start: now - 25 * MINUTE, end: now,
    tasks: [a, first, { ...b, comment: 'Revisit' }, a] }
  const result = reduce(state, { type: 'add-record', id: 'round', record: input }, now)
  const loaded = readPlan(JSON.parse(JSON.stringify(result)))
  const record = loaded.records[0]
  assert.deepEqual(record.tasks, [a, first, { ...b, comment: 'Revisit' }])
  assert.deepEqual(loaded.tasks[0].children, chapters)
  assert.deepEqual([...moduleStats(recordsOn(loaded, day)).values()], [{ time: 25 * MINUTE, pomodoros: 1 }])
  assert.deepEqual(assignmentGroups(record.tasks).map(g => [g.heading.id, g.linked, g.lessons.length]),
    [['exercise', true, 1], ['other', false, 1]])
  const edit = tasks => reduce(loaded, { type: 'edit-record', id: record.id, record: { ...record, tasks } }, now)
  assert.deepEqual(edit([b]).records[0].tasks, [{ ...b, comment: 'Revisit' }])
  assert.throws(() => edit([{ ...a, parent: { id: 'gone', title: 'Wrong chapter' } }]), /Choose a task/)
  for (const invalid of [[a, a], [{ ...a, parent: { id: 'broken' } }], [{ ...a, parent: a }], [{ ...a, standalone: true }]]) {
    assert.throws(() => readPlan({ ...loaded, records: [{ ...record, tasks: invalid }] }))
  }
})

test('a file resolves only an unambiguous lesson and preserves the recorded chapter after removal and folder moves', () => {
  const state = fixture()
  const chapter = { id: 'ch07', title: 'Week 1', path: 'Coding/Week 1', content: [{ type: 'folder', path: 'Coding/Week 1' }],
    done: false, subtasks: [{ id: 'lesson', title: 'Read A', path, customTitle: true,
      content: [{ type: 'text', text: 'Read ' }, { type: 'file', path }] }] }
  state.tasks[0].children = [chapter]
  const item = taskForPath(path, [chapter], [])
  assert.deepEqual(item, planAssignments([chapter])[1])
  assert.equal(taskForPath(path, [chapter, planned], []).standalone, true)
  const started = reduce(state, { type: 'start-focus', id: 'round', taskId: 'm', minutes: 25, tasks: [item] }, now)
  const end = now + 25 * MINUTE
  const settled = reduce(readPlan(started), { type: 'stop-focus', id: 'round', breakId: 'rest' }, end)
  const removed = reduce(settled, { type: 'save-plan', day, basis: planBasis(settled, day),
    rows: [{ ...state.tasks[0], children: [] }] }, end)
  const moved = readPlan(reduce(removed, { type: 'rename-note', from: chapter.path, to: 'Coding/Week 2' }, end))
  const record = moved.records[0]
  const edit = extra => reduce(moved, { type: 'edit-record', id: record.id, record: { ...record, ...extra } }, end)
  const edited = edit({ tasks: [{ ...item, comment: 'Revised' }] })
  const [saved] = edited.records[0].tasks
  assert.equal(saved.path, namesake)
  assert.equal(saved.parent.title, 'Week 2')
  assert.equal(saved.parent.content[0].path, 'Coding/Week 2')
  assert.equal(saved.comment, 'Revised')
  assert.deepEqual(edited.days[day][0].children, [])
  assert.throws(() => edit({ addToPlan: [saved.id] }), /plan changed/)
})

test('renaming a chapter and lesson updates linked records and a running timer, including stale saved headings', () => {
  const state = fixture()
  const folder = { type: 'folder', path: 'Coding/Week 1' }
  const chapter = { id: 'chapter', title: 'Review Week 1', path: folder.path, customTitle: true, done: true,
    content: [{ type: 'text', text: 'Review ' }, folder],
    subtasks: [{ id: 'lesson', title: 'Read', completed: { day, at: now } }] }
  state.tasks[0].children = [chapter, planned]
  const [heading, lesson] = planAssignments([chapter])
  const record = { kind: 'focus', type: null, taskId: 'm', title: '', start: now - 25 * MINUTE, end: now,
    tasks: [{ ...lesson, comment: 'Keep this note' }], comment: 'Round note' }
  const saved = reduce(state, { type: 'add-record', id: 'round', record }, now)
  const running = reduce(saved, { type: 'start-focus', id: 'timer', taskId: 'm', minutes: 25,
    tasks: [{ ...heading, comment: 'Chapter note' }, lesson] }, now)
  const renamed = { ...chapter, title: 'Week 1', customTitle: undefined, content: [folder],
    subtasks: [{ ...chapter.subtasks[0], title: 'Summarize' }] }
  const rows = [{ ...state.tasks[0], children: [renamed, planned] }]
  const updated = reduce(running, { type: 'save-plan', day, basis: planBasis(running, day), rows }, now)
  const [parent, child] = planAssignments([renamed])
  const stale = { ...updated, records: running.records, timer: running.timer }
  for (const plan of [updated, readPlan(JSON.parse(JSON.stringify(stale)))]) {
    assert.deepEqual(plan.records[0], { ...running.records[0], tasks: [{ ...child, comment: 'Keep this note' }] })
    assert.deepEqual(plan.timer, { ...running.timer, tasks: [{ ...parent, comment: 'Chapter note' }, child] })
    assert.equal(assignmentGroups(plan.timer.tasks).length, 1)
    assert.equal(readPlan(plan).timer, plan.timer)
  }
  assert.deepEqual(running.records[0].tasks, record.tasks)
})

test('editing aliases updates a linked task without retargeting earlier records to new files', () => {
  const state = fixture()
  const compare = (alias, other) => ({ id: 'compare', title: alias + ' vs B', path: null, done: false,
    content: [{ type: 'file', path, alias }, { type: 'text', text: ' vs ' }, { type: 'file', path: other, alias: 'B' }] })
  state.tasks[0].children = [compare('A', namesake)]
  const saved = reduce(state, { type: 'add-record', id: 'round', record: {
    kind: 'focus', type: null, taskId: 'm', title: '', start: now - MINUTE, end: now,
    tasks: planAssignments(state.tasks[0].children),
  } }, now)
  const save = (plan, task) => reduce(plan, { type: 'save-plan', day, basis: planBasis(plan, day),
    rows: [{ ...state.tasks[0], children: [task] }] }, now)
  const renamed = compare('First', namesake)
  const updated = save(saved, renamed)
  assert.deepEqual(updated.records[0].tasks, planAssignments([renamed]))
  const replaced = save(updated, compare('Second', 'Coding/B.md'))
  assert.deepEqual(readPlan(replaced).records, updated.records)
})

test('an edited chapter keeps previous links separate until the user reselects a lesson', () => {
  const state = fixture()
  const chapter = folder => ({
    id: 'chapter', title: 'ML', path: folder, customTitle: true, done: false,
    content: [{ type: 'folder', path: folder, alias: 'ML' }],
    subtasks: ['A', 'B'].map(id => ({ id, title: id, path: folder + '/' + id + '.md' })),
  })
  const original = chapter('Coding/Week 1')
  state.tasks[0].children = [original]
  const [, previous] = planAssignments([original])
  const input = { kind: 'focus', type: null, taskId: 'm', title: '', start: now - 25 * MINUTE, end: now, tasks: [previous] }
  const saved = reduce(state, { type: 'add-record', id: 'round', record: input }, now)
  const updated = chapter('Coding/Week 2')
  const changed = reduce(saved, { type: 'save-plan', day, basis: planBasis(saved, day),
    rows: [{ ...state.tasks[0], children: [updated] }] }, now)
  const [heading, current, second] = planAssignments([updated])
  const edit = (plan, tasks) => readPlan(reduce(plan, { type: 'edit-record', id: 'round',
    record: { ...plan.records[0], tasks } }, now))
  const mixed = edit(changed, [{ ...previous, comment: 'Preserve' }, second, { ...heading, comment: 'Chapter note' }])
  const [oldGroup, newGroup] = assignmentGroups(mixed.records[0].tasks)
  assert.deepEqual([oldGroup.linked, oldGroup.heading.path, oldGroup.lessons[0].path], [false, original.path, path])
  assert.deepEqual([newGroup.linked, newGroup.heading.path, newGroup.lessons[0].id], [true, updated.path, 'B'])
  const relink = taskForPath(namesake, [updated], [])
  const result = edit(mixed, [relink, second, heading])
  assert.deepEqual(result.records[0].tasks[0], { ...current, comment: 'Preserve' })
  assert.equal(assignmentGroups(result.records[0].tasks).length, 1)
})

test('both paths find a multi-reference lesson without turning a session-only choice into a plan assignment', () => {
  const state = fixture()
  const lesson = { id: 'compare', title: 'Compare A vs B', content: [
    { type: 'text', text: 'Compare ' }, { type: 'file', path }, { type: 'text', text: ' vs ' },
    { type: 'file', path: namesake, alias: 'B' },
  ] }
  const children = state.tasks[0].children
  children.push({ id: 'c', title: 'Chapter', path: null, done: false, subtasks: [lesson] })
  const choices = assignmentsForPath(path, children)
  assert.deepEqual(choices.map(item => item.id), [planned.id, lesson.id])
  assert.deepEqual(assignmentsForPath(namesake, children), [choices[1]])
  const tasks = [choices[1], sessionFile(path, children, [])]
  const result = reduce(state, { type: 'add-record', id: 'manual', record: {
    kind: 'focus', taskId: 'm', title: '', type: null, start: now - MINUTE, end: now, tasks,
  } }, now)
  assert.deepEqual(readPlan(result).records[0].tasks, tasks)
  assert.deepEqual(result.days[day][0].children, children)
})

test('reassigning an active timer preserves timing, rejects stale edits and never checks off a task', () => {
  const state = reduce(fixture(), { type: 'start-focus', id: 'timer', taskId: 'm', minutes: 25 }, now)
  const action = { type: 'set-focus-tasks', id: 'timer', expected: [], tasks: planAssignments([planned]) }
  const changed = readPlan(reduce(state, action, now + MINUTE))
  assert.deepEqual(changed.timer, { ...state.timer, tasks: action.tasks })
  assert.throws(() => reduce(changed, action, now + MINUTE), /changed/)
  assert.throws(() => reduce(state, { ...action, tasks: [{ id: 'missing', title: 'Unknown' }] }, now), /plan/)
  assert.equal(changed.days[day][0].children[0].done, false)
})

test('settlement completes only explicit linked leaves and saves both levels of notes atomically', () => {
  const state = fixture()
  const chapter = { id: 'c', title: 'Course', path: null, done: false, subtasks: [{ id: 'one', title: 'Lesson' }] }
  state.tasks[0].children.push(chapter)
  const all = planAssignments(state.tasks[0].children)
  const record = { kind: 'focus', taskId: 'm', type: null, title: '', start: now - MINUTE, end: now }
  const initial = reduce(state, { type: 'add-record', id: 'r', record }, now)
  const edit = complete => reduce(initial, { type: 'edit-record', id: 'r', record: {
    ...record, tasks: [all[0], { ...all[2], comment: 'Next' }], comment: 'Review', complete,
  } }, now)
  assert.throws(() => edit([all[1]]), /plan changed/)
  assert.throws(() => edit([{ ...all[2], title: 'Old' }]), /plan changed/)
  assert.equal(edit([]).days[day][0].children[1].done, false)
  const result = readPlan(edit([all[2]]))
  assert.equal(result.records[0].tasks[1].comment, 'Next')
  assert.equal(result.records[0].comment, 'Review')
  assert.ok(!('complete' in result.records[0]))
  assert.equal(result.days[day][0].children[0].done, false)
  assert.equal(result.days[day][0].children[1].done, true)
  assert.deepEqual(result.days[day][0].children[1].subtasks[0].completed, { day, at: now })
})

test('reopening requires the linked leaf and its original completion, and never rewrites previous rounds', () => {
  const state = fixture()
  const at = now - 5 * MINUTE
  const chapter = { id: 'chapter', title: 'Course', path: null, done: true, completedAt: at, subtasks: [
    { id: 'one', title: 'First', completed: { day, at } },
    { id: 'two', title: 'Second', completed: { day, at } },
  ] }
  state.tasks[0].children = [{ ...planned, done: true }, chapter]
  const [task, parent, first, second] = planAssignments(state.tasks[0].children)
  const record = { kind: 'focus', taskId: 'm', type: null, title: '', start: now - MINUTE, end: now, tasks: [task, parent, first] }
  const prior = reduce(state, { type: 'add-record', id: 'earlier', record: {
    ...record, start: at - MINUTE, end: at, comment: 'Previous work',
  } }, now)
  const initial = reduce(prior, { type: 'add-record', id: 'round', record }, now)
  const edit = reopen => reduce(initial, { type: 'edit-record', id: 'round', record: { ...record, reopen } }, now)
  assert.deepEqual(edit([]).days[day], state.days[day])
  for (const invalid of [{ ...first, completedAt: at - 1 }, { ...second, completedAt: at },
    { ...parent, completedAt: at }, { ...first, title: 'Changed', completedAt: at }]) {
    assert.throws(() => edit([invalid]), /plan changed/)
  }
  const saved = readPlan(edit([{ ...task, completedAt: null }, { ...first, completedAt: at }]))
  const [plain, course] = saved.days[day][0].children
  assert.deepEqual(plain, planned)
  assert.equal(course.done, false)
  assert.ok(!('completedAt' in course))
  assert.ok(!('completed' in course.subtasks[0]))
  assert.deepEqual(course.subtasks[1], chapter.subtasks[1])
  assert.deepEqual(saved.tasks, saved.days[day])
  assert.deepEqual(saved.records, initial.records)
})
