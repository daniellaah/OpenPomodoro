import assert from 'node:assert/strict'
import { test } from 'node:test'
import { launchTestInstance } from './obsidian.mjs'

test('a new desktop instance waits for admission while the running case can finish', async () => {
  const events = []
  let grant
  const nextGrant = new Promise(resolve => { grant = resolve })
  await launchTestInstance(() => events.push('first launch'), () => events.push('night idle'))
  const second = launchTestInstance(() => events.push('second launch'), async () => {
    events.push('waiting')
    await nextGrant
    events.push('issue grant')
  })
  events.push('first case finished')
  assert.deepEqual(events, ['night idle', 'first launch', 'waiting', 'first case finished'])
  grant()
  await second
  assert.deepEqual(events.slice(-2), ['issue grant', 'second launch'])
})
