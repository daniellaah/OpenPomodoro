import assert from 'node:assert/strict'
import test from 'node:test'
import { type TimeRecord } from '../src/model.ts'
import { restoreRound, roundBase } from '../src/pending-round.ts'

const record: TimeRecord = {
  id: 'round', kind: 'focus', type: null, title: 'Writing', taskId: 'writing',
  start: 60_000, end: 1_560_000, planned: 25,
}
const task = { id: 'outline', title: 'Outline', comment: 'Proofread' }
const draft = { tasks: [task], complete: [task], comment: 'Two sections' }
const pending = { id: record.id, start: record.start, base: roundBase(record), draft }

test('a pending round belongs to the same saved focus, even across a restart during the timer handoff', () => {
  assert.deepEqual(restoreRound([record], { id: record.id, start: record.start }), { record })
  assert.deepEqual(restoreRound([record], structuredClone(pending)), { record, draft })
  const reopening = { ...draft, complete: [], reopen: [{ ...task, completedAt: record.start }] }
  assert.deepEqual(restoreRound([record], { ...pending, draft: reopening }), { record, draft: reopening })
  assert.equal(restoreRound([], pending), undefined)
  assert.equal(restoreRound([{ ...record, kind: 'break' }], pending), undefined)
  assert.equal(restoreRound([{ ...record, start: 0 }], pending), undefined)
  assert.equal(restoreRound([record], null), undefined)
})

test('a changed record or malformed draft reopens the saved selection without applying stale edits', () => {
  const edited = { ...record, tasks: [task] }
  assert.deepEqual(restoreRound([edited], pending), { record: edited })
  for (const broken of [null, { ...draft, complete: [{}] }, { ...draft, tasks: [null] }, { ...draft, reopen: [task] }])
    assert.deepEqual(restoreRound([record], { ...pending, draft: broken }), { record })
})
