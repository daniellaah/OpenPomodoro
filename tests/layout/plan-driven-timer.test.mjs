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
  estimate,
})
const writing = () => row('Writing', 250, [task(outline, 25, 'Writing/' + outline), task(draft, 50)], 'Writing')
const email = (target = 50) => row('Email', target, [task(reply, target)])
const research = (target = 240) => row('Research', target, [], 'Research')
const standard = () => [writing(), research(120), email()]

async function fixture(t, rows, time = '09:00', seed) {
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
  if (seed) await seed(page, state)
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
  if (await page.$(round)) await moduleOnly(page)
  await endBreak(page)
}
async function manual(page, id, module, minutes) {
  await page.evaluate(async ({ id, module, minutes }) => {
    const end = window.plannerTestTime, start = end - minutes * 60000
    await app.plugins.plugins['open-pomodoro'].run({ type: 'add-record', id,
      record: { kind: 'focus', type: null, taskId: module, start, end, title: module } })
  }, { id, module, minutes })
}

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

const round = '.op-round-tasks'
const boxes = '.op-record-plan-choice input'
async function moduleOnly(page) {
  await page.$eval(round + ' .modal-button-container button', el => el.click())
  await page.waitForSelector(round, { hidden: true })
}
async function select(page, parent, id) {
  await page.focus(parent + ' ' + boxes + '[value="' + id + '"]')
  await page.keyboard.press('Space')
}
const focusRecords = state => state.records.filter(record => record.kind === 'focus')

for (const width of [360, 1024]) test('record tasks once, edit after dismissal, and reload at pane width ' + width, async t => {
  const longTitle = 'Review the complete research notes for chapter three and cross-check all citations'
  const writingRow = writing()
  writingRow.children.push({ ...task(longTitle, 10), id: 'duplicate-1' }, { ...task(longTitle, 10), id: 'duplicate-2' }, task('Old', 15, null, true))
  const desktop = await fixture(t, [writingRow, research(180)])
  const { page } = desktop
  await page.setViewport({ width: width + 100, height: 900 })
  await page.$eval('.op-view', (el, width) => { el.style.width = width + 'px' }, width)
  assert.match(await panel(page), /Next · Writing/)
  if (width === 360 && process.env.OPENPOMODORO_NOW_SCREENSHOT)
    await (await page.$('.op-now')).screenshot({ path: process.env.OPENPOMODORO_NOW_SCREENSHOT })
  const timer = await start(page)
  assert.equal(timer.taskId, 'Writing')
  assert.equal(timer.planTask, undefined)
  await page.type(key('focus-later'), 'Check a citation')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.later.length === 1)
  await tick(page, 8)
  await press(page, 'expand-Writing')
  await page.click(key('done-' + outline))
  await page.waitForSelector(key('done-' + outline) + ':checked')
  await tick(page, 17)
  await menu(page, 'now-options', 'Record only 25 min & rest')
  await page.waitForSelector(round)
  const before = await read(page)
  assert.equal(before.timer.kind, 'break')
  assert.deepEqual(focusRecords(before).map(r => [r.id, r.taskId, r.end - r.start, r.planTasks ?? []]),
    [[timer.id, 'Writing', 25 * MINUTE, []]])
  assert.equal(await page.$$eval(round + ' input:checked', els => els.length), 0)
  assert.deepEqual(await page.$$eval(round + ' input', els => els.map(el => el.value).sort()),
    [outline, draft, 'duplicate-1', 'duplicate-2'].sort())
  await select(page, round, outline)
  await select(page, round, 'duplicate-2')
  assert.ok(await page.$eval(round, el => el.scrollWidth <= el.clientWidth))
  await page.click(round + ' .mod-cta')
  await page.waitForSelector(round, { hidden: true })
  const reopened = await restartAtCurrentTime(desktop)
  const saved = await read(reopened)
  const [first] = focusRecords(saved)
  assert.deepEqual(first.planTasks, [{ id: outline, title: outline }, { id: 'duplicate-2', title: longTitle }])
  assert.deepEqual(saved.days[day][0].children.filter(t => t.done).map(t => t.id).sort(), ['Old', outline].sort())
  assert.equal(await reopened.$(round), null)
  await endBreak(reopened)
  const second = await start(reopened)
  await record(reopened)
  await reopened.waitForSelector(round)
  assert.equal(await reopened.$(round + ' input[value="' + outline + '"]'), null)
  await reopened.keyboard.press('Escape')
  await reopened.waitForSelector(round, { hidden: true })
  await press(reopened, 'record-' + second.id)
  await reopened.waitForSelector('.op-record-form:not([inert])', { visible: true })
  await select(reopened, '.op-record-form', draft)
  assert.equal(await reopened.$eval('.op-record-form input:checked', el => el.value), draft)
  await reopened.focus('.op-record-form .mod-cta')
  await reopened.keyboard.press('Enter')
  await reopened.waitForFunction(() => !document.querySelector('.op-record-form'), { timeout: 4000 })
  const after = await read(reopened)
  assert.deepEqual(focusRecords(after).map(r => [r.id, r.end - r.start, r.planTasks.map(task => task.id)]),
    [[timer.id, 25 * MINUTE, [outline, 'duplicate-2']], [second.id, 25 * MINUTE, [draft]]])
})

test('rotation uses four 25-minute sessions and two 45-minute sessions across restart', async t => {
  const desktop = await fixture(t, [research(250), row('Email', 180)])
  const { page } = desktop
  for (let n = 0; n < 3; n++) await session(page)
  assert.deepEqual(await order(page), ['Research','Email'])
  assert.equal((await read(page)).turn.elapsed, 75 * MINUTE)
  await session(page)
  assert.deepEqual(await order(page), ['Email','Research'])
  await session(page, 45)
  const reopened = await restartAtCurrentTime(desktop)
  assert.equal((await read(reopened)).turn.elapsed, 45 * MINUTE)
  await session(reopened, 45)
  assert.deepEqual(await order(reopened), ['Research','Email'])
})

test('discard leaves no record and early finish saves elapsed focus after subtracting breaks', async t => {
  const { page } = await fixture(t, [research(90)])
  await start(page)
  await tick(page, 10)
  await press(page, 'now-other')
  await page.locator('.modal .mod-warning').click()
  await page.waitForSelector('[data-face="ready"]')
  assert.equal((await read(page)).records.length, 0)
  await start(page)
  await record(page, 20, 'early')
  assert.equal((await read(page)).turn.elapsed, 20 * MINUTE)
  await tick(page, 5)
  await endBreak(page)
  assert.equal((await read(page)).turn.elapsed, 20 * MINUTE)
})

test('module overspend moves it to the finished group but leaves remaining tasks unchecked', async t => {
  const { page } = await fixture(t, [row('Writing', 60, [task('A', 25), task('B', 25)], 'Writing'), research(120)])
  await manual(page, 'previous', 'Writing', 50)
  await start(page)
  await record(page)
  await page.waitForSelector(round)
  await moduleOnly(page)
  const state = await read(page)
  assert.deepEqual(await order(page), ['Research','Writing'])
  assert.equal(focusRecords(state).reduce((n, r) => n + r.end-r.start, 0), 75 * MINUTE)
  assert.ok(state.days[day].find(module => module.id === 'Writing').children.every(child => !child.done))
  await endBreak(page)
  assert.equal((await start(page)).taskId, 'Research')
})

test('cutoff saves the running module once with no prompt and preserves the next day’s starting plan', async t => {
  const desktop = await fixture(t, [row('Writing', 90, [task(outline, 25)], 'Writing')], '21:35', async (_page, state) => {
    state.defaults[day] = [research(180)]
  })
  const { page } = desktop
  await manual(page, 'past-focus', 'Writing', 25)
  const timer = await start(page)
  await tick(page, 25)
  await page.waitForSelector('.op-now-closed')
  const reopened = await restartAtCurrentTime(desktop)
  const state = await read(reopened)
  assert.equal(state.timer, null)
  assert.deepEqual(focusRecords(state).map(r => [r.id, r.taskId, r.end-r.start]), [['past-focus', 'Writing', 25*MINUTE], [timer.id, 'Writing', 25*MINUTE]])
  assert.deepEqual([state.days[day][0].estimate, state.days[day][0].children[0].done], [90, false])
  assert.equal(await reopened.$(round), null)
  assert.equal(await reopened.$(key('now-main')), null)
  await tick(reopened, 11 * 60)
  assert.match(await panel(reopened), /Next · Research/)
})

test('upgrading a locally running v9 focus keeps prior and active associations through two restarts', async t => {
  const writing = row('Writing', 90, [task(outline, 25, 'Writing/' + outline), task(draft, 65)], 'Writing')
  const assignment = { id: outline, title: outline }
  const desktop = await fixture(t, [writing], '09:08', async (page, state) => {
    state.version = 9
    state.records = [{ id: 'previous', kind: 'focus', planDay: day, planned: 25, taskId: 'Writing', folder: 'Writing', note: 'Writing/' + outline,
      links: [{ url: 'https://example.org/outline' }], comment: 'Reviewed examples',
      type: null, title: outline, planTask: assignment, start: at('08:00'), end: at('08:25') }]
    await page.evaluate(({ day, outline, startedAt, assignment }) => app.saveLocalStorage('open-pomodoro:device-timer', { timer: {
      id: 'already-running', kind: 'focus', activityName: 'Writing', folder: 'Writing', taskId: 'Writing', note: 'Writing/' + outline,
      title: outline, planDay: day, planned: 25, planTask: assignment, startedAt,
    }}), { day, outline, startedAt: at('09:00'), assignment })
  })
  let page = desktop.page
  assert.equal((await read(page)).timer.id, 'already-running')
  await tick(page, 17)
  await menu(page, 'now-options', 'Record only 25 min & rest')
  await page.waitForSelector(round)
  await page.keyboard.press('Escape')
  await page.waitForSelector(round, { hidden: true })
  const records = focusRecords(await read(page))
  assert.deepEqual(records.map(r => [r.id, r.planTasks, r.end-r.start]), [
    ['previous', [assignment], 25*MINUTE], ['already-running', [assignment], 25*MINUTE],
  ])
  for (let load = 0; load < 2; load++) {
    const clock = await page.evaluate(() => window.plannerTestTime)
    page = await desktop.restart()
    await openPlanner(page, desktop.vault, 'en', clock)
    assert.deepEqual(focusRecords(await read(page)), records)
    assert.equal((await page.$$('.op-record[data-kind=focus]')).length, 2)
    assert.equal(await page.$(round), null)
  }
  await page.$eval(key('record-previous'), button => button.click())
  await page.waitForSelector('.op-record-form:not([inert])', { visible: true })
  await page.$eval('.op-record-form input[value="' + draft + '"]', input => input.click())
  await page.$eval('.op-record-form .mod-cta', button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-record-form'), { timeout: 4000 })
  assert.deepEqual(focusRecords(await read(page)), [
    { ...records[0], planTasks: [assignment, { id: draft, title: draft }] }, records[1],
  ])
})

test('before opening previews the queue head, and no session fits near cutoff', async t => {
  const { page } = await fixture(t, standard(), '07:30')
  assert.match(await panel(page), /Focus opens at 08:00/)
  assert.match(await panel(page), /Up next · Writing/)
  assert.equal(await page.$(key('now-main')), null)
  await tick(page, 14 * 60)
  await press(page, 'longer')
  assert.equal(await page.$eval(key('longer'), el => el.disabled), true)
  assert.match(await panel(page), /Start 30 min/)
  await tick(page, 6)
  assert.match(await panel(page), /No time for a session before 22:00/)
  for (const id of ['now-main','shorter','longer']) assert.equal(await page.$(key(id)), null)
})
