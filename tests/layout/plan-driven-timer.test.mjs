import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { emptyPlan, MINUTE } from '../../src/model.ts'
import { openPlanner, openTestVault } from './obsidian.mjs'

const day = '2026-11-30'
const at = time => Date.parse(day + 'T' + time + ':00Z')
const key = id => '[data-op-focus="' + id + '"]'
const outline = 'Chapter 3 outline.md'
const draft = 'Draft the cover letter'
const reply = 'Reply to review comments'
const task = (title, estimate, path = null, done = false) => ({ id: title, title, path, estimate, done })
const row = (id, estimate, children = [], folder = null) => ({
  id, title: folder ? '' : id, folder, children, note: null, completedAt: null, day,
  estimate: children.length ? children.reduce((total, item) => total + item.estimate, 0) : estimate,
})
const writing = () => row('Writing', 0, [task(outline, 25, 'Writing/' + outline), task(draft, 50)], 'Writing')
const email = (target = 50) => row('Email', 0, [task(reply, target)])
const research = (target = 240) => row('Research', target, [], 'Research')
const standard = () => [writing(), research(120), email()]

async function fixture(t, rows, time = '09:00') {
  const desktop = await openTestVault(t)
  const { page, vault } = desktop
  page.setDefaultTimeout(6000)
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  state.settings.moduleFolders = ['Writing', 'Research']
  state.tasks = state.days[day] = rows
  state.focusHoursChanges = [{ from: day, hours: { start: '08:00', end: '22:00' }, timeZone: 'UTC' }]
  await page.evaluate(async outline => {
    app.vault.setConfig('nativeMenus', false)
    await app.vault.createFolder('Writing')
    await app.vault.createFolder('Research')
    await app.vault.create('Writing/' + outline, '')
  }, outline)
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(state))
  await openPlanner(page, vault, 'en', at(time))
  await page.evaluate(() => { if (app.setting.activeTab?.containerEl.isConnected) app.setting.close() })
  return desktop
}

const read = page => page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state)
const panel = page => page.$eval('.op-now', el => el.innerText)
const order = page => page.$$eval('.op-plan-module', els => els.map(el => el.dataset.sortId))
const shown = (page, id) => page.waitForSelector(key(id), { visible: true })
// Obsidian restores focus as its menu closes and the store publishes a replacement panel.
const painted = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
async function press(page, id) {
  await shown(page, id)
  await page.focus(key(id))
  await page.keyboard.press('Enter')
  await painted(page)
}
async function tick(page, minutes) {
  await page.evaluate(minutes => {
    window.plannerTestTime += minutes * 60000
    app.plugins.plugins['open-pomodoro'].tick()
  }, minutes)
}
async function start(page, length = 25) {
  for (let i = 25; i < length; i += 5) await press(page, 'longer')
  assert.equal(await page.$eval(key('now-main'), el => el.textContent), 'Start ' + length + ' min')
  await press(page, 'now-main')
  await page.waitForSelector('[data-face="focus"]')
  return (await read(page)).timer
}
async function menu(page, trigger, text) {
  await press(page, trigger)
  await page.waitForSelector('.menu-item')
  await page.$$eval('.menu-item', (els, text) => els.find(el => el.textContent === text).click(), text)
  await page.waitForSelector('.menu-item', { hidden: true })
  await painted(page)
}
async function record(page, minutes = 25, how = 'bell') {
  await tick(page, minutes)
  if (how === 'bell') await menu(page, 'now-options', 'Record only ' + minutes + ' min & rest')
  else await press(page, how === 'early' ? 'now-other' : 'now-main')
  await page.waitForSelector('[data-face="break"]')
}
async function endBreak(page) {
  await press(page, 'now-other')
  await page.waitForSelector('[data-face="break"]', { hidden: true })
}
async function session(page, length = 25) {
  await start(page, length)
  await record(page, length)
  await endBreak(page)
}
async function manual(page, id, module, minutes) {
  await page.evaluate(async ({ id, module, minutes }) => {
    const end = window.plannerTestTime, start = end - minutes * 60000
    await app.plugins.plugins['open-pomodoro'].run({ type: 'add-record', id,
      record: { kind: 'focus', type: null, taskId: module, start, end, title: module } })
  }, { id, module, minutes })
}

test('1–4, 8–9: keyboard Start, file link, Later, target answers, completion during focus and visible rotation', async t => {
  const { page } = await fixture(t, standard())
  await page.$eval('.op-view', el => { el.style.width = '360px' })
  assert.match(await panel(page), /Next · Writing · Chapter 3 outline.md/)
  if (process.env.OPENPOMODORO_NOW_SCREENSHOT) await (await page.$('.op-now')).screenshot({ path: process.env.OPENPOMODORO_NOW_SCREENSHOT })
  const timer = await start(page)
  assert.equal(timer.note, 'Writing/' + outline)
  await page.type(key('focus-later'), 'Check a citation')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.later.length === 1)
  assert.equal((await read(page)).later[0].text, 'Check a citation')
  assert.equal((await read(page)).timer.id, timer.id)
  await record(page)
  await shown(page, 'now-done')
  await shown(page, 'now-later')
  const input = key('now-extension')
  await page.locator(input).fill('10')
  await press(page, 'now-extend')
  await page.waitForSelector(input, { hidden: true })
  const saved = (await read(page)).days[day][0]
  assert.deepEqual([saved.estimate, saved.children[0].estimate], [85, 35])
  await endBreak(page)
  await start(page)
  await record(page)
  await tick(page, 2)
  await press(page, 'now-done')
  const completed = (await read(page)).days[day][0].children.find(child => child.id === outline)
  assert.equal(completed.completedAt, await page.evaluate(() => Date.now()))
  assert.ok(completed.completedAt > (await read(page)).records.at(-1).end)
  await page.waitForSelector(input, { hidden: true })
  assert.match(await panel(page), /Up next · Writing · Draft the cover letter/)
  assert.deepEqual((await read(page)).days[day][0].children.map(child => child.id), [draft, outline])
  await endBreak(page)
  assert.equal((await start(page)).title, draft)
  await press(page, 'expand-Writing')
  await page.focus(key('done-' + draft))
  await page.keyboard.press('Space')
  await page.waitForFunction(() => document.querySelector('.op-plan-module').dataset.sortId === 'Research')
  assert.equal((await read(page)).timer.planTask.id, draft)
  await record(page)
  assert.equal((await read(page)).records.at(-1).planTask.id, draft)
  assert.equal(await page.$(input), null)
  await endBreak(page)
  assert.deepEqual(await order(page), ['Research', 'Email', 'Writing'])
  for (let i = 0; i < 3; i++) await session(page)
  assert.deepEqual(await order(page), ['Email', 'Research', 'Writing'])
  assert.match(await panel(page), /Next · Email · Reply to review comments/)
  assert.match(await panel(page), /90-minute turn on Research/)
})

test('5–7: complete rotation cycle, fresh turn for a single module and one-session override', async t => {
  const { page } = await fixture(t, ['A','B','C'].map(id => row(id, 0, [task(id + ' work', 240)])))
  await menu(page, 'now-choose', 'B work')
  await session(page)
  assert.deepEqual(await order(page), ['A','B','C'])
  assert.match(await panel(page), /Next · A · A work/)
  for (const expected of [['B','C','A'], ['C','A','B'], ['A','B','C']]) {
    for (let i = 0; i < 3; i++) await session(page)
    assert.deepEqual(await order(page), expected)
  }
  for (const id of ['A','B']) {
    await press(page, 'expand-' + id)
    await page.click(key('done-' + id + ' work'))
    await page.waitForSelector('.op-plan-module[data-sort-id="' + id + '"][data-done=true]')
    if (id === 'A') assert.deepEqual(await order(page), ['B','C','A'])
  }
  for (let i = 0; i < 3; i++) await session(page)
  assert.deepEqual(await order(page), ['C','A','B'])
  assert.equal((await read(page)).turn.elapsed, 0)
})

test('10: mixed session lengths across a desktop restart, manual time, overtime and early recording', async t => {
  const desktop = await fixture(t, [research(), email(120)])
  let page = desktop.page
  await session(page, 45)
  assert.deepEqual(await order(page), ['Research','Email'])
  page = await desktop.restart()
  await openPlanner(page, desktop.vault, 'en', at('09:45'))
  assert.equal((await read(page)).turn.elapsed, 45 * MINUTE)
  await session(page, 30)
  assert.deepEqual(await order(page), ['Email','Research'])
  assert.match(await panel(page), /90-minute turn on Research/)
  await tick(page, 40)
  await manual(page, 'manual-email', 'Email', 40)
  await start(page)
  await record(page, 30, 'overtime')
  await endBreak(page)
  assert.equal((await read(page)).turn.elapsed, 30 * MINUTE)
  await start(page, 50)
  await record(page, 20, 'early')
  assert.deepEqual(await order(page), ['Research','Email'])
})

test('11: discard, overtime crossing the target, defer and start the next session without answering', async t => {
  const { page } = await fixture(t, [row('Writing', 0, [task('Fix figure captions', 30)], 'Writing')])
  await start(page)
  await tick(page, 10)
  await press(page, 'now-other')
  await page.locator('.modal .mod-warning').click()
  await shown(page, 'now-main')
  assert.equal((await read(page)).records.length, 0)
  await start(page)
  await tick(page, 25)
  assert.equal(await page.$(key('now-done')), null)
  await record(page, 6, 'overtime')
  await press(page, 'now-later')
  await endBreak(page)
  await start(page)
  await record(page)
  await shown(page, 'now-done')
  await endBreak(page)
  await start(page)
  assert.equal((await read(page)).pendingTarget, undefined)
  await record(page)
  await shown(page, 'now-done')
})

for (const automatic of [true, false]) test('12: cutoff ' + (automatic ? 'records focus silently' : 'dismisses the open target question'), async t => {
  const { page } = await fixture(t, [row('Writing', 0, [task('Fix figure captions', 25)], 'Writing')], automatic ? '21:35' : '21:20')
  await start(page)
  if (!automatic) { await record(page); await shown(page, 'now-done') }
  await tick(page, automatic ? 25 : 15)
  await page.waitForSelector('.op-now-closed')
  const state = await read(page)
  assert.equal(state.records[0].end - state.records[0].start, 25 * MINUTE)
  assert.equal(state.pendingTarget, undefined)
  assert.equal(state.days[day][0].children[0].done, false)
  assert.equal(state.days[day][0].estimate, 25)
  assert.equal(await page.$(key('plan-add')), null)
})

test('13: Change lists manual-only and completed work in plan order', async t => {
  const { page } = await fixture(t, [row('Admin', 0), row('Writing', 25, [task('Outline the talk', 25, null, true)], 'Writing')])
  assert.match(await panel(page), /Nothing left/)
  await press(page, 'now-choose')
  assert.deepEqual(await page.$$eval('.menu-item-title', els => els.map(el => el.textContent)), ['Admin','Writing (done)','Outline the talk (done)'])
  await page.keyboard.press('Escape')
  await menu(page, 'now-choose', 'Admin')
  await session(page)
  assert.equal((await read(page)).records.at(-1).taskId, 'Admin')
  assert.match(await panel(page), /Nothing left/)
  await menu(page, 'now-choose', 'Outline the talk (done)')
  await session(page)
  assert.equal((await read(page)).records.at(-1).planTask.id, 'Outline the talk')
  assert.equal((await read(page)).pendingTarget, undefined)
})

test('14: before opening previews work, fitting durations shrink, and no session fits near cutoff', async t => {
  const { page } = await fixture(t, standard(), '07:30')
  assert.match(await panel(page), /Focus opens at 08:00/)
  assert.match(await panel(page), /Up next · Writing · Chapter 3 outline.md/)
  assert.ok(await page.$(key('now-choose')))
  assert.equal(await page.$(key('now-main')), null)
  await tick(page, 14 * 60)
  await press(page, 'longer')
  assert.equal(await page.$eval(key('longer'), el => el.disabled), true)
  assert.match(await panel(page), /Start 30 min/)
  await tick(page, 6)
  assert.match(await panel(page), /No time for a session before 22:00/)
  for (const id of ['now-main','now-choose','shorter','longer']) assert.equal(await page.$(key(id)), null)
})

test('15: missing file keeps its title and record assignment without a dangling link', async t => {
  const { page } = await fixture(t, standard())
  await page.evaluate(async path => app.vault.delete(app.vault.getFileByPath(path)), 'Writing/' + outline)
  const timer = await start(page)
  assert.deepEqual([timer.title, timer.planTask.id, timer.note], [outline, outline, null])
  await record(page)
  assert.equal((await read(page)).records.at(-1).planTask.id, outline)
})

test('16: removing the running task preserves history, the following selection and Undo', async t => {
  const { page } = await fixture(t, standard())
  const timer = await start(page)
  await press(page, 'expand-Writing')
  await menu(page, 'menu-' + outline, 'Remove task')
  assert.equal((await read(page)).timer.id, timer.id)
  await record(page)
  const state = await read(page)
  assert.deepEqual([state.records.at(-1).taskId, state.records.at(-1).planTask.id, state.pendingTarget], ['Writing', outline, undefined])
  assert.match(await panel(page), /Up next · Writing · Draft the cover letter/)
  await press(page, 'record-' + timer.id)
  await page.waitForSelector('.op-record-plan-choice')
  assert.equal(await page.$eval('.op-record-plan-choice', el => el.selectedOptions[0].textContent), outline + ' (removed)')
  await page.keyboard.press('Escape')
  await press(page, 'plan-undo')
  await page.waitForSelector(key('target-' + outline))
  assert.match(await page.$eval('.op-child-line[data-sort-id="' + outline + '"] .op-plan-amount', el => el.textContent), /25 \/ 25/)
})

test('17: a leading zero-target module stays in place as the eligible holder rotates', async t => {
  const { page } = await fixture(t, [row('Admin', 0), research(), email(120)])
  assert.match(await panel(page), /Next · Research/)
  for (let i = 0; i < 3; i++) await session(page)
  assert.deepEqual(await order(page), ['Admin','Email','Research'])
  assert.match(await panel(page), /Next · Email · Reply to review comments/)
})

test('18: manual completion passes the turn, other manual records leave the timer accumulation intact', async t => {
  const { page } = await fixture(t, [research(60), email(120), row('Reading', 120)])
  await session(page)
  await tick(page, 40)
  await manual(page, 'manual-research', 'Research', 40)
  assert.deepEqual(await order(page), ['Email','Reading','Research'])
  await session(page)
  await tick(page, 20)
  await manual(page, 'manual-email', 'Email', 20)
  await session(page)
  assert.equal((await read(page)).turn.elapsed, 50 * MINUTE)
  await session(page)
  assert.deepEqual(await order(page), ['Reading','Email','Research'])
})

test('a folder task links its folder and keeps additional links independent of the plan assignment', async t => {
  const { page } = await fixture(t, [row('Writing', 25, [task('Sources', 25, 'Writing/Sources')], 'Writing')])
  await page.evaluate(async () => {
    await app.vault.createFolder('Writing/Sources')
    await app.vault.create('References.md', '')
  })
  await page.waitForSelector('.op-next-links [aria-label="Open Writing/Sources"]')
  await press(page, 'now-task')
  await page.locator('.op-path-result[data-path="References.md"]').click()
  await page.waitForSelector('.op-next-links [aria-label="Open References.md"]')
  const timer = await start(page)
  assert.deepEqual([timer.note, timer.planTask.id, timer.links], ['Writing/Sources', 'Sources', [{ path: 'References.md' }]])
  assert.match(await panel(page), /References/)
  await record(page)
  const recordSaved = (await read(page)).records.at(-1)
  assert.equal(recordSaved.note, timer.note)
  assert.deepEqual(recordSaved.links, timer.links)
})

async function restartAtCurrentTime(desktop) {
  const now = await desktop.page.evaluate(async () => {
    // openPlanner sets the fixture clock before enabling the plugin again.
    await app.plugins.disablePluginAndSave('open-pomodoro')
    return window.plannerTestTime
  })
  const page = await desktop.restart()
  await openPlanner(page, desktop.vault, 'en', now)
  return page
}

test('Not now survives restart during the same device-local break', async t => {
  const desktop = await fixture(t, standard())
  const { page } = desktop
  await start(page)
  await record(page)
  const before = await read(page)
  assert.equal(before.pendingTarget, before.records.at(-1).id)
  await press(page, 'now-later')
  await page.waitForSelector(key('now-done'), { hidden: true })

  const reopened = await restartAtCurrentTime(desktop)
  const after = await read(reopened)
  assert.equal(after.pendingTarget, undefined)
  assert.equal(await reopened.$(key('now-done')), null)
  assert.deepEqual(after.timer, before.timer)
  assert.deepEqual(after.records, before.records)
  assert.deepEqual(after.days, before.days)
  assert.equal(await reopened.evaluate(async () => (await app.plugins.plugins['open-pomodoro'].loadData()).timer), null)
})

test('a folder that regains the turn after removal starts fresh across restart', async t => {
  const desktop = await fixture(t, [research(), email()])
  const { page } = desktop
  await session(page)
  const before = await read(page)
  assert.equal(before.turn.elapsed, 25 * MINUTE)
  await page.evaluate(() => app.vault.delete(app.vault.getFolderByPath('Research')))
  await page.waitForFunction(() => !app.plugins.plugins['open-pomodoro'].store.state.turn)
  assert.match(await panel(page), /Next · Email/)
  await page.evaluate(() => app.vault.createFolder('Research'))
  await page.waitForFunction(() => document.querySelector('.op-now').innerText.includes('Next · Research'))

  const reopened = await restartAtCurrentTime(desktop)
  const after = await read(reopened)
  assert.equal(after.turn, undefined)
  assert.deepEqual(after.records, before.records)
  await start(reopened)
  const { turn } = await read(reopened)
  assert.equal(turn.holder, 'Research')
  assert.notEqual(turn.id, before.turn.id)
  assert.equal(turn.elapsed, 0)
})
