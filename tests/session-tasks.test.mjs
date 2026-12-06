import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyPlan, MINUTE, readPlan, reduce } from '../src/model.ts'
import { taskForPath } from '../src/plan-list.ts'
import { repairFocusTasks } from '../scripts/repair-focus-tasks.mjs'

const day = '2026-12-01', now = Date.parse(day + 'T10:00Z')
const path = 'Coding/Week 1/A.md', namesake = 'Coding/Week 2/A.md'
const planned = { id: 'exercise', path, title: 'Exercise A', done: false }
function fixture() {
  const data = emptyPlan()
  data.settings.timeZone = 'UTC'
  data.settings.moduleFolders = ['Coding']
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
    record: { ...record, tasks: [other, assignment, assignment] } }, end)
  const loaded = readPlan(JSON.parse(JSON.stringify(edited)))
  const saved = loaded.records[0]
  const newChild = { id: other.id, title: other.title, path: namesake }
  assert.deepEqual(saved.tasks, [newChild, assignment])
  assert.deepEqual(loaded.days[day][0].children, [planned, { ...newChild, done: false }])
  assert.deepEqual(loaded.tasks, loaded.days[day])
  assert.deepEqual(saved.links, [link])
  assert.equal(saved.end - saved.start, 25 * MINUTE)
})

test('editing an existing focus syncs every binding only to its own dated module', () => {
  const plan = fixture()
  const later = '2026-12-02'
  plan.days[later] = plan.tasks = [{ ...plan.tasks[0], day: later }]
  const completed = { ...planned, done: true, completedAt: now }
  plan.days[day][0].children = [completed]
  const text = { id: 'draft', title: 'Write a draft' }
  const file = { ...taskForPath(namesake, [], []), comment: 'Worked on this' }
  const savedFile = { id: file.id, title: file.title, path: file.path }
  const old = { id: 'round', planDay: day, kind: 'focus', type: 'pomodoro', title: 'Coding', folder: 'Coding', taskId: 'm',
    planned: 25, start: now, end: now + 25 * MINUTE, tasks: [file, { ...taskForPath(path, [], []), comment: 'Reviewed' }, text] }
  plan.records = [old]
  const save = state => reduce(state, { type: 'edit-record', id: old.id, record: state.records[0] }, now + 24 * 60 * MINUTE)
  const next = save(plan)
  assert.deepEqual(next.days[day][0].children, [{ ...savedFile, done: false }, { ...text, path: null, done: false }, completed])
  assert.deepEqual(next.records[0].tasks, [{ ...savedFile, comment: file.comment }, { id: planned.id, title: planned.title, path, comment: 'Reviewed' }, text])
  assert.deepEqual(save(next), next)
  assert.equal(next.days[later], plan.days[later])
  assert.equal(next.tasks, plan.tasks)
  const noModule = { ...plan, days: { ...plan.days, [day]: [] } }
  assert.deepEqual(save(noModule).days, noModule.days)
})

test('adding a focus to an inherited plan keeps renamed files distinct from new files at their old paths', () => {
  const plan = fixture()
  const oldFile = taskForPath(path, [], [])
  const renamed = { id: oldFile.id, title: 'Renamed', path: namesake, done: true }
  plan.defaults[day] = [{ ...plan.tasks[0], children: [renamed] }]
  plan.days = {}
  const record = { kind: 'focus', type: null, taskId: 'm', title: '', start: now - 25 * MINUTE, end: now, tasks: [oldFile] }
  const next = reduce(plan, { type: 'add-record', id: 'round', record }, now)
  const [assigned] = next.records[0].tasks
  assert.equal(assigned.path, path)
  assert.notEqual(assigned.id, renamed.id)
  assert.deepEqual(next.days[day][0].children, [{ ...assigned, done: false }, renamed])
  assert.deepEqual(next.defaults[day][0].children, [renamed])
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
