import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyPlan, readPlan, reduce, type Plan } from '../src/model.ts'
import { PlanStore } from '../src/store.ts'

const now = Date.parse('2026-12-30T16:00Z')
const day = '2026-01-01'
const save = (text: string, expected?: string) => ({ type: 'save-reflection' as const, day, expected, text })

test('old plans need no migration and cleared dates stay distinct from new ones', () => {
  const state = readPlan(emptyPlan())
  assert.equal('reflections' in state, false)
  const cleared = reduce(state, save(''), now)
  const customized = reduce(cleared, { type: 'settings', value: { reflectionPrompt: '' } }, now)
  assert.equal(readPlan(customized).settings.reflectionPrompt, '')
  assert.deepEqual(readPlan(customized).reflections, { [day]: '' })
  assert.equal(reduce(cleared, save(''), now), cleared)
  assert.throws(() => reduce(cleared, save('stale'), now), /reflection has changed/)
})

test('locked dates without records accept long Markdown without changing the timer or plan', () => {
  const state = emptyPlan()
  state.timer = { id: 'rest', kind: 'break', startedAt: now, planned: 5 }
  const text = '# A title\n\n## Heading\n' + ' **text**  \n'.repeat(2000)
  const next = reduce(state, save(text), now)
  assert.deepEqual(next, { ...state, reflections: { [day]: text } })
  const another = reduce(next, { ...save('second'), day: '2026-01-02' }, now)
  assert.deepEqual(readPlan(another).reflections, { [day]: text, '2026-01-02': 'second' })
  assert.equal(reduce(another, save('', text), now).reflections?.[day], '')
})

test('invalid reflection dates or values never silently replace saved content', () => {
  const state = emptyPlan()
  for (const reflections of [[], null, { '2026-02-29': 'bad' }, { [day]: 7 }]) {
    assert.throws(() => readPlan({ ...state, reflections }))
  }
  assert.throws(() => reduce(state, { ...save('text'), day: '2026-02-29' }, now), /valid plan date/)
})

test('queued saves check the latest reflection, and failed writes leave the last committed version intact', async () => {
  const writes: Plan[] = []
  const store = new PlanStore(emptyPlan(), async next => {
    if (next.reflections?.[day] === 'fail') throw new Error('disk full')
    writes.push(next)
  }, () => {}, () => now)
  const first = store.dispatch(save('first'))
  const stale = store.dispatch(save('stale'))
  await first
  await assert.rejects(stale, /reflection has changed/)
  await assert.rejects(store.dispatch(save('fail', 'first')), /disk full/)
  assert.equal(store.state.reflections?.[day], 'first')
  await store.dispatch(save('first', 'first'))
  await store.dispatch(save('last', 'first'))
  assert.deepEqual(writes.map(state => state.reflections?.[day]), ['first', 'last'])
})
