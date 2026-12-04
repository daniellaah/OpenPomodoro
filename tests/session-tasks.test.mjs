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
  const saved = readPlan(JSON.parse(JSON.stringify(edited))).records[0]
  assert.deepEqual(saved.tasks, [other, assignment])
  assert.deepEqual(saved.links, [link])
  assert.equal(saved.end - saved.start, 25 * MINUTE)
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
