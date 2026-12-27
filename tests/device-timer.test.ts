import assert from 'node:assert/strict'
import test from 'node:test'
import { DeviceTimerStorage } from '../src/device-timer.ts'
import { emptyPlan, type Plan, type BreakTimer } from '../src/model.ts'

const timer: BreakTimer = { id: 'device-break', kind: 'break', startedAt: 60000, planned: 5 }

function device(initial = emptyPlan()) {
  let disk = initial
  let local: Parameters<ConstructorParameters<typeof DeviceTimerStorage>[1]>[0] | null = null
  let interrupt = false
  let writes = 0
  const adapter = new DeviceTimerStorage(() => local, value => {
    if (interrupt && !value.pending) throw Error('interrupted')
    local = structuredClone(value)
  }, async state => { disk = structuredClone(state); writes++ })
  return {adapter, get disk() { return disk }, get writes() { return writes }, interrupt() { interrupt = true }, resume() { interrupt = false }}
}

test('timer-only transitions stay on the originating device across restarts and remote plan updates', async () => {
  const a = device()
  const blank = await a.adapter.load(a.disk, true)
  await a.adapter.save({ ...blank, timer }, blank)
  assert.equal(a.writes, 0)
  assert.deepEqual((await a.adapter.load(a.disk, true)).timer, timer)
  const external = { ...a.disk, later: [{ id: 'later', text: 'Read', state: 'open' as const }] }
  assert.deepEqual((await a.adapter.load(external)).timer, timer)
  const b = device(external)
  assert.equal((await b.adapter.load(b.disk, true)).timer, null)
})

test('migrating a legacy timer persists restored focus paths before the timer settles', async () => {
  const task = { id: 'writing', title: 'Outline', folder: 'Writing', note: 'Writing/Outline.md',
    day: null, completedAt: null, estimate: null }
  const focus = { id: 'old-focus', kind: 'focus' as const, taskId: task.id, title: task.title,
    planDay: '1970-01-01', type: null, start: 0, end: timer.startedAt, planned: null }
  const a = device({ ...emptyPlan(), tasks: [task], records: [focus], timer })
  const before = await a.adapter.load(a.disk, true)
  assert.deepEqual(before.timer, timer)
  assert.equal(a.disk.timer, null)
  const restoredFocus = { ...focus, folder: task.folder, note: task.note }
  assert.deepEqual(a.disk.records, [restoredFocus])
  const record = { id:timer.id, kind:'break' as const, taskId:null, title:'', type:null, start:60000, end:360000, planned:5 }
  await a.adapter.save({ ...before, timer: null, records: [...before.records, record] }, before)
  assert.equal((await a.adapter.load(a.disk, true)).timer, null)
  assert.deepEqual(a.disk.records, [restoredFocus, record])
})

test('recover a handoff if interrupted after saving a completed interval to the shared file', async () => {
  const a = device()
  const restored = await a.adapter.load(a.disk,true)
  const before = { ...restored,timer }
  await a.adapter.save(before,restored)
  a.interrupt()
  const next = { ...before, timer:{ ...timer,id:'next' }, records:[{ id:timer.id,kind:'break' as const, taskId:null,title:'',type:null,start:60000,end:360000,planned:5 }] }
  await assert.rejects(a.adapter.save(next,before),/interrupted/)
  assert.equal(a.disk.timer,null)
  assert.equal(a.disk.records.length,1)
  a.resume()
  assert.deepEqual((await a.adapter.load(a.disk,true)).timer,next.timer)
})

test('reject invalid device storage before recovering or migrating either copy', async () => {
  const shared = { ...emptyPlan(), timer }
  for (const local of [{}, { timer: [] }, { timer, pending: null },
    { timer, pending: { timer, sharedDigest: 'damaged' } },
    { timer, pending: { timer: {}, sharedDigest: '0'.repeat(64) } }]) {
    const adapter = new DeviceTimerStorage(() => local, () => assert.fail('overwrote local data'),
      async () => assert.fail('overwrote shared data'))
    await assert.rejects(adapter.load(shared, true), /timer saved on this device/)
  }
})

// Preserve the actual settings shape that older builds wrote to disk.
function oldPlan() {
  const state = emptyPlan()
  return { ...state, settings: { ...state.settings, moduleFolders: [] as string[] } }
}

test('a pending timer handoff from version 7 still matches its original shared digest', async () => {
  const { focusHoursChanges, ...fields } = oldPlan()
  const shared = { ...fields, version: 7, stops: { '2026-03-10': Date.parse('2026-03-10T22:30:00Z') } }
  // Produced by the version 7 storage adapter after normalizing the same fixture.
  const digest = 'cf2136b77a1aea3b597d1793545010d08549c46014ead3b98791a4ce2f774d83'
  const local = { timer: null, pending: { timer, sharedDigest: digest } }
  const adapter = new DeviceTimerStorage(() => local, () => {}, async () => {})
  const restored = await adapter.load(shared, true)
  assert.deepEqual(restored.timer, timer)
  assert.deepEqual(restored.stops, shared.stops)
  assert.deepEqual(restored.focusHoursChanges, [])
})

test('upgrading a v9 pending focus handoff preserves its device timer and explicit record assignment', async () => {
  const day = '2026-12-03'
  const row = { id: 'writer', title: '', folder: 'Writing', note: null, day, estimate: 25, completedAt: null,
    children: [{ id: 'text', title: 'Outline', path: null, estimate: 25, done: false }] }
  const planTask = { id: 'text', title: 'Outline' }
  const record = { id: 'prior', kind: 'focus' as const, type: null, taskId: row.id, title: 'Outline', folder: row.folder,
    note: null, planDay: day, planned: 25, start: 60000, end: 1560000, planTask }
  const focus = { id: 'local', kind: 'focus' as const, taskId: row.id, title: 'Outline', folder: row.folder,
    note: null, planDay: day, planned: 25, startedAt: 1620000, planTask }
  const shared = { ...oldPlan(), version: 9, days: { [day]: [row] }, tasks: [row], records: [record] }
  // Generated by the v9 DeviceTimerStorage.save at bdb98c4.
  const local = { timer: null, pending: { timer: focus, sharedDigest: '3c9da6c9727c5cde303d5c2502fe5a1a22f072b7a584208447a2b99fd52b56a4' } }
  const { planTask: bound, ...timer } = focus
  const restoredFocus = { ...timer, tasks: [bound] }
  const device = new DeviceTimerStorage(() => local, value => assert.deepEqual(value, { timer: restoredFocus }),
    async snapshot => {
      assert.equal(snapshot.version, 11)
      assert.equal(snapshot.timer, null)
      assert.deepEqual(snapshot.records[0].tasks, [planTask])
      assert.equal('planTask' in snapshot.records[0], false)
    })
  const restored = await device.load(shared, true)
  assert.deepEqual(restored.timer, restoredFocus)
})

test('a pending v11 timer matches the old digest including non-default manual goals', async () => {
  const shared = { ...oldPlan(), settings: { ...oldPlan().settings, goalHours: 9 }, goalHoursByDay: { '2026-11-28': 4 } }
  const local = { timer: null, pending: { timer, sharedDigest: '1dc5e283f58217ba1c3cbd9bb6c8f3a9a76aa49b987a7a362d221dc03c647b23' } }
  const adapter = new DeviceTimerStorage(() => local, () => {}, async () => assert.fail('rewrote the shared plan'))
  const restored = await adapter.load(shared, true)
  assert.deepEqual(restored.timer, timer)
  assert.equal('goalHoursByDay' in restored, false)
})

test('a pending v11 timer survives retirement of the folder list', async () => {
  const shared = oldPlan()
  shared.settings.moduleFolders = ['Writing']
  // Captured from the storage adapter at 2da21e7.
  const local = { timer: null, pending: { timer, sharedDigest: '68e819dc8c51de22b2185c21b8a71838e84210b5f633a85fb317c3e3c4ca91a0' } }
  const adapter = new DeviceTimerStorage(() => local, () => {}, async () => assert.fail('rewrote the shared plan'))
  const restored = await adapter.load(shared, true)
  assert.deepEqual(restored.timer, timer)
  assert.equal('moduleFolders' in restored.settings, false)
})
