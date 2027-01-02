import assert from 'node:assert/strict'
import test from 'node:test'
import { labelOf, moveContent, pathsOf, validContent } from '../src/task-content.ts'
import { historyKey } from '../src/task-history.ts'
import { sameAssignment, syncAssignmentTitle } from '../src/plan-list.ts'

const path = 'A/README.md'
const section = (heading: string, alias?: string) => ({
  id: 'task', done: false, ...labelOf([{ type: 'file', path, heading, alias }]), path,
})

test('heading links keep vault paths separate through rename and validation', () => {
  const task = section('项目#准备')
  assert.equal(task.title, 'README#项目#准备')
  assert.deepEqual(pathsOf(task), [path])
  const moved = moveContent(task, () => 'B/Plan.md')
  assert.equal(moved.title, 'Plan#项目#准备')
  assert.ok(validContent(JSON.parse(JSON.stringify(moved))))
  assert.equal(moveContent(section('项目', 'Review'), () => 'Plan.md').title, 'Review')
  for (const heading of [null, '', 1, 'a\nb']) {
    assert.equal(validContent({ path, title: 'A', content: [{ type: 'file', path, heading, alias: 'A' }] }), false)
  }
  assert.equal(validContent({ path, title: 'A', content: [{ type: 'folder', path, heading: 'B', alias: 'A' }] }), false)
})

test('history distinguishes headings and label sync keeps the original section of recorded work', () => {
  const first = section('First', 'Read')
  const second = section('Second', 'Read')
  const whole = { id: 'task', title: 'Read', path, done: false }
  assert.notEqual(historyKey(section('First')), historyKey(section('Second')))
  assert.notEqual(historyKey(section('First')), historyKey(whole))
  assert.equal(sameAssignment(first, second), false)
  assert.equal(syncAssignmentTitle(first, [second]), first)
  assert.equal(syncAssignmentTitle(whole, [first]), whole)
  assert.equal(syncAssignmentTitle(first, [whole]), first)
  assert.equal(syncAssignmentTitle(first, [section('First', 'Study')]).title, 'Study')
})
