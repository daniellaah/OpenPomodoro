import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { emptyPlan, MINUTE, planBasis } from '../../src/model.ts'
import { confirmRound, openHistoryTimeline, openPlanner, openTestVault } from './obsidian.mjs'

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
// The card's title names the queue head while idle; the phase pill says it is ready.
const heading = page => page.$eval('.op-now-title', el => el.textContent)
const order = page => page.$$eval('.op-plan-module', els => els.map(el => el.dataset.sortId))
const shown = (page, id) => page.waitForSelector(key(id), { visible: true })
// Obsidian restores focus as its menu closes and the store publishes a replacement panel.
const painted = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
async function press(page, id) {
  await shown(page, id)
  await page.focus(key(id))
  await page.keyboard.press('Enter')
  await painted(page)
  // An unfolding list moves the rows below it; wait for it so a click lands where it was aimed.
  await page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running'
    && animation.effect?.getTiming().iterations !== Infinity && animation.effect?.target?.closest?.('.op-view')))
}
async function tick(page, minutes) {
  await page.evaluate(minutes => {
    window.plannerTestTime += minutes * 60000
    app.plugins.plugins['open-pomodoro'].tick()
  }, minutes)
}
async function start(page, length = 25) {
  for (let i = 25; i < length; i += 5) await press(page, 'longer')
  assert.equal(await page.$eval(key('now-main'), el => el.textContent), 'Start ' + length + 'm')
  await press(page, 'now-main')
  // A resize redraw can replace the focused button before Enter arrives; press again if the timer did not start.
  if (!await page.waitForSelector('[data-face="focus"]', { timeout: 2000 }).catch(() => null)) {
    if (!(await read(page)).timer) await press(page, 'now-main')
    await page.waitForSelector('[data-face="focus"]')
  }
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
  // Early (from 15 minutes) and overtime saves are both the card's main button; Discard only shows before 15 minutes.
  if (how === 'bell') await menu(page, 'now-options', 'Record only ' + minutes + 'm & rest')
  else await press(page, 'now-main')
  await page.waitForSelector('[data-face="break"]')
}
async function endBreak(page) {
  await press(page, 'now-other')
  await page.waitForSelector('[data-face="break"]', { hidden: true })
}
async function session(page, length = 25) {
  await start(page, length)
  await record(page, length)
  await confirmRound(page)
  await endBreak(page)
}
async function manual(page, id, module, minutes) {
  await page.evaluate(async ({ id, module, minutes }) => {
    const end = window.plannerTestTime, start = end - minutes * 60000
    await app.plugins.plugins['open-pomodoro'].run({ type: 'add-record', id,
      record: { kind: 'focus', type: null, taskId: module, start, end, title: module } })
  }, { id, module, minutes })
}

test('command settlement drops removed choices and a locked day rejects an open selection', async t => {
  const { page } = await fixture(t, [writing()], '21:00')
  const command = id => page.evaluate(id => app.commands.executeCommandById('open-pomodoro:' + id), id)
  const first = await start(page)
  await press(page, 'expand-Writing')
  await tick(page, 15)
  await command('stop-focus')
  await page.waitForSelector(round)
  await select(page, round, draft)
  await select(page, round, outline)
  // Another planner can remove a task while the first window has the prompt open.
  await page.$eval(key('plan-edit'), button => button.click())
  await page.$eval(key('remove-' + outline), button => button.click())
  await page.$eval(key('plan-edit'), button => button.click())
  await page.waitForSelector(round + ' .op-task-action[value="' + outline + '"]', { hidden: true })
  await page.click(round + ' .mod-cta')
  await page.waitForSelector(round, { hidden: true })
  const saved = (await read(page)).records.find(record => record.id === first.id)
  assert.deepEqual(saved.tasks.map(task => task.id), [draft])
  assert.equal(saved.end - saved.start, 15 * MINUTE)

  await endBreak(page)
  const second = await start(page)
  await tick(page, 30)
  await command('start-break')
  await page.waitForSelector(round)
  await select(page, round, draft)
  await tick(page, 15)
  await page.waitForSelector(round + ' [role="alert"]:not([hidden])')
  assert.match(await page.$eval(round + ' [role="alert"]:not([hidden])', el => el.textContent), /plan day is locked/i)
  await confirmRound(page)
  const locked = (await read(page)).records.find(record => record.id === second.id)
  assert.deepEqual(locked.tasks ?? [], [])
  assert.equal(locked.end - locked.start, 30 * MINUTE)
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

test('a temporarily unavailable folder keeps its turn if another module never starts', async t => {
  const desktop = await fixture(t, [research(), email()])
  const { page } = desktop
  await session(page)
  const before = await read(page)
  assert.equal(before.turn.elapsed, 25 * MINUTE)
  await page.evaluate(() => app.vault.delete(app.vault.getFolderByPath('Research'), true))
  await page.waitForFunction(() => document.querySelector('.op-now-title').textContent === 'Email')
  assert.equal(await heading(page), 'Email')
  await page.evaluate(() => app.vault.createFolder('Research'))
  await page.waitForFunction(() => document.querySelector('.op-now-title').textContent === 'Research')

  const reopened = await restartAtCurrentTime(desktop)
  const after = await read(reopened)
  assert.deepEqual(after.turn, before.turn)
  assert.deepEqual(after.records, before.records)
  await start(reopened)
  const { turn } = await read(reopened)
  assert.equal(turn.holder, 'Research')
  assert.deepEqual(turn, before.turn)
})

const round = '.op-round-tasks'
test('restoring a vault folder preserves the current module’s new 90-minute turn', async t => {
  const desktop = await fixture(t, [research(), row('Email', 300)])
  const { page } = desktop
  const availability = visible => page.evaluate(async visible => {
    if (visible) await app.vault.createFolder('Research')
    else await app.vault.delete(app.vault.getFolderByPath('Research'), true)
  }, visible)
  await availability(false)
  for (let i = 0; i < 4; i++) await session(page)
  assert.equal((await read(page)).turn.elapsed, 0)
  await availability(true)
  await page.waitForFunction(() => [...document.querySelectorAll('.op-plan-module')].map(el => el.dataset.sortId).join(',') === 'Email,Research')
  const reopened = await restartAtCurrentTime(desktop)
  assert.equal(await heading(reopened), 'Email')
  for (let i = 0; i < 4; i++) await session(reopened)
  assert.equal(await heading(reopened), 'Research')
})

const actions = '.op-record-plan-choice .op-task-action'
async function select(page, parent, id) {
  if (await page.$(parent + ' .op-plan-candidates:not([open])')) {
    await page.focus(parent + ' .op-plan-candidates > summary')
    await page.keyboard.press('Enter')
    await page.waitForSelector(parent + ' .op-plan-candidates[open]')
  }
  await page.focus(parent + ' ' + actions + '[value="' + id + '"]')
  await page.keyboard.press('Space')
  await page.waitForSelector(parent + ' .op-task-entry .op-task-action[value="' + id + '"]')
}
const focusRecords = state => state.records.filter(record => record.kind === 'focus')

for (const width of [360, 1024]) test('record tasks once, edit after dismissal, and reload at pane width ' + width, async t => {
  const longTitle = 'Review the complete research notes for chapter three and cross-check all citations'
  const writingRow = writing()
  const path = width === 360 ? 'Writing/' + longTitle + '.md' : null
  writingRow.children.push({ ...task(longTitle, 10, path), id: 'duplicate-1' }, { ...task(longTitle, 10, path), id: 'duplicate-2' }, task('Old', 15, null, true))
  const desktop = await fixture(t, [writingRow, research(180)])
  const { page } = desktop
  if (path) await page.evaluate(async path => { await app.vault.create(path, '') }, path)
  async function checkDuplicateLabels(page, parent) {
    const labels = await page.$$eval(parent + ' .op-task-action[value^="duplicate-"]', buttons =>
      buttons.map(button => [button.parentElement.querySelector('.op-session-title').textContent, button.getAttribute('aria-label')]))
    assert.equal(labels.length, 2)
    assert.notEqual(labels[0][0], labels[1][0])
    for (const [visible, accessible] of labels) assert.equal(accessible, 'Link to session · ' + visible)
  }
  await page.setViewport({ width: width + 100, height: 900 })
  await page.$eval('.op-view', (el, width) => { el.style.width = width + 'px' }, width)
  assert.equal(await heading(page), 'Writing')
  assert.match(await panel(page), /Ready/)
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
  await page.waitForSelector('.op-child-line[data-done="true"]:last-child ' + key('done-' + outline))
  await page.waitForSelector(key('done-' + outline) + ':checked')
  await tick(page, 17)
  await menu(page, 'now-options', 'Record only 25m & rest')
  await page.waitForSelector(round)
  const before = await read(page)
  assert.equal(before.timer.kind, 'break')
  assert.deepEqual(focusRecords(before).map(r => [r.id, r.taskId, r.end - r.start, r.tasks ?? []]),
    [[timer.id, 'Writing', 25 * MINUTE, []]])
  assert.equal(await page.$$eval(round + ' .op-task-entry .op-task-action', els => els.length), 0)
  assert.deepEqual(await page.$$eval(round + ' .op-round-tree > .op-task-candidate .op-task-action', els => els.map(el => el.value)),
    before.days[day][0].children.map(task => task.id))
  assert.equal(await page.$(round + ' .op-session-status'), null)
  assert.ok(await page.$eval(round + ' .op-task-candidate .op-task-action', button =>
    !button.textContent && !!button.querySelector('svg')))
  await checkDuplicateLabels(page, round)
  await select(page, round, outline)
  await select(page, round, 'duplicate-2')
  assert.ok(await page.$eval(round, el => el.scrollWidth <= el.clientWidth))
  await page.click(round + ' .mod-cta')
  await page.waitForSelector(round, { hidden: true })
  const reopened = await restartAtCurrentTime(desktop)
  const saved = await read(reopened)
  const [first] = focusRecords(saved)
  assert.deepEqual(first.tasks, [{ id: outline, title: outline, path: 'Writing/' + outline }, { id: 'duplicate-2', title: longTitle, ...(path && { path }) }])
  assert.deepEqual(saved.days[day][0].children.filter(t => t.done).map(t => t.id).sort(), ['Old', outline].sort())
  assert.equal(await reopened.$(round), null)
  await endBreak(reopened)
  const second = await start(reopened)
  await record(reopened)
  await reopened.waitForSelector(round)
  assert.ok(await reopened.$(round + ' .op-round-tree > .op-task-candidate .op-task-action[value="' + outline + '"]'))
  await reopened.keyboard.press('Escape')
  await painted(reopened)
  assert.ok(await reopened.$(round))
  await confirmRound(reopened)
  await press(reopened, 'record-' + second.id)
  await reopened.waitForSelector('.op-record-form:not([inert])', { visible: true })
  await checkDuplicateLabels(reopened, '.op-record-form')
  await select(reopened, '.op-record-form', draft)
  assert.equal(await reopened.$eval('.op-record-form .op-task-entry .op-task-action', el => el.value), draft)
  await reopened.focus('.op-record-form .mod-cta')
  await reopened.keyboard.press('Enter')
  await reopened.waitForFunction(() => !document.querySelector('.op-record-form'), { timeout: 4000 })
  const after = await read(reopened)
  assert.deepEqual(focusRecords(after).map(r => [r.id, r.end - r.start, r.tasks.map(task => task.id)]),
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
  await confirmRound(page)
  assert.equal((await read(page)).turn.elapsed, 20 * MINUTE)
  await tick(page, 5)
  await endBreak(page)
  assert.equal((await read(page)).turn.elapsed, 20 * MINUTE)
})

test('a module over its target with unchecked tasks can start another focus', async t => {
  const { page } = await fixture(t, [row('Writing', 60, [task('A', 25), task('B', 25)], 'Writing'), research(120)])
  await manual(page, 'previous', 'Writing', 50)
  await start(page)
  await record(page)
  await page.waitForSelector(round)
  await confirmRound(page)
  const state = await read(page)
  assert.deepEqual(await order(page), ['Writing','Research'])
  assert.equal(focusRecords(state).reduce((n, r) => n + r.end-r.start, 0), 75 * MINUTE)
  assert.ok(state.days[day].find(module => module.id === 'Writing').children.every(child => !child.done))
  await endBreak(page)
  assert.equal((await start(page)).taskId, 'Writing')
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
  assert.equal(await heading(reopened), 'Research')
})

test('legacy removed, module-only and running links keep their IDs and metadata through two restarts', async t => {
  const assignment = { id: outline, title: outline }
  const removed = { id: '0001', title: 'Removed 0001' }
  const review = task('Design review', 90)
  const writing = row('Writing', 135, [task(outline, 100, 'Writing/' + outline), task(draft, 35)], 'Writing')
  const desk = await fixture(t, [writing, row('Research', 90, [review], 'Research'),
    row('Reading', 1500, [task('R1', 1000), task('R2', 500)]), row('Zero', 0)], '10:25', async (page, state) => {
    state.version = 9
    state.records = [{ id: 'previous', planTask: removed, taskId: 'removed-writing-row', folder: 'Writing', note: null,
      start: at('08:00'), end: at('08:25') }, { id: 'module-only', taskId: 'Research', folder: 'Research',
      note: 'Research/Design.md', links: [{ url: 'https://example.org/design' }], comment: 'Reviewed examples',
      start: at('09:00'), end: at('09:25') }].map(r => ({ kind: 'focus', planDay: day, planned: 25, type: null, title: r.folder, ...r }))
    await page.evaluate(({ day, outline, startedAt, assignment }) => {
      app.saveLocalStorage('open-pomodoro:device-timer', { timer: {
        id: 'already-running', kind: 'focus', activityName: 'Writing', folder: 'Writing', taskId: 'Writing', note: 'Writing/' + outline,
        title: outline, planDay: day, planned: 25, planTask: assignment, startedAt,
      }})
      return app.vault.create('Research/Design.md', '')
    }, { day, outline, startedAt: at('10:00'), assignment })
  })
  let page = desk.page
  assert.equal((await read(page)).timer.id, 'already-running')
  await tick(page, 5)
  await menu(page, 'now-options', 'Record only 25m & rest')
  await page.waitForSelector('[data-face="break"]')
  await page.waitForSelector(round)
  assert.equal(await page.$eval(round + ' .op-task-entry .op-task-action', input => input.value), outline)
  await page.keyboard.press('Escape')
  await confirmRound(page)
  const records = focusRecords(await read(page))
  assert.deepEqual(records.map(r => [r.id, r.tasks ?? [], r.end-r.start]), [
    ['previous', [removed], 25*MINUTE], ['module-only', [], 25*MINUTE], ['already-running', [assignment], 25*MINUTE],
  ])
  const timeline = () => page.$$eval('.op-record[data-kind=focus]', items => items.map(item => [
    item.dataset.opFocus, item.querySelector('.op-record-time').textContent, item.querySelector('.op-record-length').textContent,
  ]))
  const before = await timeline()
  for (let load = 0; load < 2; load++) {
    const clock = await page.evaluate(() => window.plannerTestTime)
    page = await desk.restart()
    await openPlanner(page, desk.vault, 'en', clock)
    const state = await read(page)
    assert.deepEqual(focusRecords(state), records)
    assert.deepEqual(state.days[day].map(row => row.estimate), [135, 90, 1500, 0])
    assert.deepEqual(await timeline(), before)
    assert.equal(await page.$(round), null)
  }
  for (const [id, choose, excluded] of [['module-only', review.id, outline], ['previous', outline, review.id]]) {
    // Activate the exact edit button while the restored timeline is still scrolling.
    await page.$eval(key('record-' + id), button => button.click())
    const form = await page.waitForSelector('.op-record-form:not([inert])', { visible: true })
    await form.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)))
    assert.equal(await page.$('.op-record-form .op-task-action[value="' + excluded + '"]'), null)
    await select(page, '.op-record-form', choose)
    await page.$eval('.op-record-form .mod-cta', button => button.click())
    await page.waitForFunction(() => !document.querySelector('.op-record-form'), { timeout: 4000 })
  }
  assert.deepEqual(focusRecords(await read(page)), [
    { ...records[0], tasks: [removed, { ...assignment, path: 'Writing/' + outline }] },
    { ...records[1], tasks: [{ id: review.id, title: review.title }] }, records[2],
  ])
  assert.deepEqual(await timeline(), before)
  await page.locator(key('record-summary-previous')).click()
  assert.deepEqual(await page.$$eval(key('timeline-record-previous') + ' details[open] .op-record-plan-task',
    spans => spans.map(span => span.textContent)), [outline, removed.title])
})

test('before opening previews the queue head, and no session fits near cutoff', async t => {
  const { page } = await fixture(t, standard(), '07:30')
  // Before focus hours the card names the opening time and the pill says it has not started; it has no buttons.
  assert.equal(await heading(page), 'Focus opens at 08:00')
  assert.equal(await page.$eval('.op-now .op-phase', el => el.dataset.phase), 'waiting')
  assert.equal(await page.$(key('now-main')), null)
  await tick(page, 14 * 60)
  await press(page, 'longer')
  assert.equal(await page.$(key('extend-deadline')), null)
  assert.equal(await page.$eval(key('longer'), el => el.disabled), true)
  assert.match(await panel(page), /Start 30m/)
  await tick(page, 6)
  // When no session fits, extend the deadline or take a break.
  await page.waitForSelector('.op-now[data-face="near"]')
  assert.equal(await page.$('.op-now-later ' + key('extend-deadline')), null)
  assert.equal(await page.$eval(key('extend-deadline'), el => el.textContent), 'Extend deadline')
  assert.equal(await page.$eval(key('now-other'), el => el.textContent), 'Break')
  for (const id of ['shorter','longer']) assert.equal(await page.$(key(id)), null)
  assert.equal(await page.$('.op-start-label'), null)
})

for (const width of [1400, 360]) test('long module titles stay on one line through focus and overtime at ' + width, async t => {
  const name = 'distributed-systems-design-review'
  const modules = [row(name, 120)]
  if (width === 1400) modules.push(email()) // Exercise both the chooser and the plain ready heading.
  const { page } = await fixture(t, modules)
  await page.setViewport({ width, height: 900 })
  const measureTitle = async () => {
    await painted(page)
    return page.$eval('.op-now-header', header => {
      const label = header.querySelector('.op-now-title span')
      const style = getComputedStyle(label)
      return {
        fullName: label.closest('[title]')?.title,
        singleLine: label.clientHeight <= parseFloat(style.lineHeight) + 1,
        truncated: label.scrollWidth > label.clientWidth && style.overflowX === 'hidden' && style.textOverflow === 'ellipsis',
        clearOfBadge: label.getBoundingClientRect().right <= header.querySelector('.op-phase').getBoundingClientRect().left,
        headerHeight: header.clientHeight,
      }
    })
  }
  assert.equal(!!await page.$(key('now-choose')), modules.length > 1)
  const ready = await measureTitle()
  assert.ok(ready.singleLine && ready.truncated && ready.clearOfBadge)
  assert.equal(ready.fullName, name)
  await start(page)
  assert.deepEqual(await measureTitle(), ready)
  await tick(page, 26)
  await page.waitForSelector('.op-now[data-face="overtime"]')
  assert.deepEqual(await measureTitle(), ready)
})

test('choose a finished module from the timer for one extra Pomodoro', async t => {
  const coding = row('Coding', 180, [task('Practice', 25, null, true)])
  const project = row('Project-Deep-Dive', 180)
  const { page } = await fixture(t, [project, coding], '18:37')
  await page.setViewport({ width: 1400, height: 950 })
  await manual(page, 'coding-so-far', 'Coding', 200)
  assert.equal(await heading(page), project.id)
  assert.equal(await page.$eval(key('now-choose'), button => getComputedStyle(button).borderWidth), '0px')
  await menu(page, 'now-choose', coding.id)
  assert.equal(await heading(page), coding.id)
  assert.equal(await page.$eval('.op-task-current', el => el.parentElement.dataset.sortId), coding.id)
  assert.ok(await page.$('.op-task-current .op-plan-check'))
  assert.ok(await page.$eval(key('now-choose') + ' > span', el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1))
  await menu(page, 'now-choose', 'Follow plan order')
  assert.equal(await heading(page), project.id)
  await menu(page, 'now-choose', coding.id)
  if (process.env.OPENPOMODORO_MODULE_SCREENSHOT) {
    await page.click('.op-now .op-phase')
    await (await page.$('.op-columns')).screenshot({ path: process.env.OPENPOMODORO_MODULE_SCREENSHOT })
  }
  assert.equal((await start(page)).taskId, coding.id)
  assert.equal(await page.$(key('now-choose')), null)
  await record(page)
  // The completed task is available to link. Dismiss the picker before using the timer behind it.
  await page.waitForSelector(round + ' .op-round-tree > .op-task-candidate .op-task-action[value="Practice"]', { visible: true })
  await confirmRound(page)
  await endBreak(page)
  assert.equal(await heading(page), project.id)
  const state = await read(page)
  assert.deepEqual(state.records.filter(r => r.kind === 'focus').map(r => [r.taskId, (r.end-r.start) / MINUTE]),
    [[coding.id, 200], [coding.id, 25]])
  assert.equal(state.days[day].find(row => row.id === coding.id).children[0].done, true)
  await page.evaluate(action => app.plugins.plugins['open-pomodoro'].run(action), {
    type: 'save-plan', day, rows: state.days[day].filter(row => row.id === coding.id), basis: planBasis(state, day),
  })
  assert.equal(await heading(page), 'Queue finished')
  await menu(page, 'now-choose', coding.id)
  await page.evaluate(() => app.commands.executeCommandById('open-pomodoro:start-focus'))
  await page.waitForSelector('[data-face="focus"]')
  assert.equal((await read(page)).timer.taskId, coding.id)
})

test('the start command follows the reordered queue, reports an ended queue and opens an empty plan', async t => {
  const { page } = await fixture(t, [research(100), { ...writing(), estimate: 180 }])
  const command = () => page.evaluate(() => app.commands.executeCommandById('open-pomodoro:start-focus'))
  assert.ok(await page.$(key('now-choose')))
  await page.click('.op-plan-module[data-sort-id=Writing] .op-module-line .op-plan-label')
  assert.equal(await heading(page), 'Research')
  await press(page, 'plan-edit')
  await page.focus(key('grip-Writing'))
  await page.keyboard.press('ArrowUp')
  assert.equal(await heading(page), 'Research')
  await press(page, 'plan-edit')
  await page.waitForFunction(() => document.querySelector('.op-now-title').textContent.includes('Writing'))
  await command()
  await page.waitForSelector('[data-face="focus"]')
  const timer = (await read(page)).timer
  assert.equal(timer.taskId, 'Writing')
  assert.equal(timer.planTask, undefined)
  await tick(page, 15)
  await press(page, 'now-main')
  await page.waitForSelector(round)
  await confirmRound(page)
  await endBreak(page)
  const replaceRows = async rows => page.evaluate(action => app.plugins.plugins['open-pomodoro'].run(action),
    { type: 'save-plan', day, rows, basis: planBasis(await read(page), day) })
  await tick(page, 100)
  await manual(page, 'spent-research', 'Research', 100)
  // Clicking the label above already opened the module's tasks: a row click toggles them.
  if (await page.$eval(key('expand-Writing'), el => el.getAttribute('aria-expanded')) !== 'true') await press(page, 'expand-Writing')
  for (const id of [outline, draft]) {
    await page.$eval(key('done-' + id), box => box.click())
    await page.waitForFunction((day, id) => app.plugins.plugins['open-pomodoro'].store.state.days[day]
      .find(row => row.id === 'Writing').children.find(task => task.id === id).done, {}, day, id)
  }
  await tick(page, 132)
  await manual(page, 'writing-to-147', 'Writing', 132)
  assert.equal(await heading(page), 'Writing')
  await press(page, 'plan-edit')
  assert.ok(await page.$(key('grip-Writing')))
  await press(page, 'plan-edit')
  await tick(page, 33)
  await manual(page, 'remaining-writing', 'Writing', 33)
  assert.ok(await page.$('.op-plan-module[data-sort-id=Writing] .op-plan-check'))
  const count = (await read(page)).records.length
  assert.equal(await page.$eval('.op-now-title', el => el.textContent), 'Queue finished')
  // With the queue ended the card's next step is more plan.
  assert.equal(await page.$eval(key('now-main'), el => el.textContent), 'Add module')
  await command()
  await page.waitForFunction(() => [...document.querySelectorAll('.notice')].some(el => el.innerText.includes('Queue finished')))
  assert.equal((await read(page)).timer, null)
  assert.equal((await read(page)).records.length, count)
  await replaceRows([])
  await command()
  await page.waitForSelector('.op-plan-picker .prompt-input', { visible: true })
})

test('a midnight settlement without a cutoff stays editable on the original plan day', async t => {
  const desktop = await fixture(t, [writing()], '23:00', (_page, state) => { state.focusHoursChanges = [] })
  const { page } = desktop
  const timer = await start(page)
  await tick(page, 61)
  await page.waitForFunction(() => !app.plugins.plugins['open-pomodoro'].store.state.timer)
  const [saved] = focusRecords(await read(page))
  assert.equal(await page.$(round), null)
  assert.deepEqual([saved.id, saved.taskId, saved.planDay, saved.start, saved.end, saved.tasks ?? []],
    [timer.id, 'Writing', day, at('23:00'), at('23:25'), []])
  await page.$eval(key('previous-day'), button => button.click())
  await openHistoryTimeline(page)
  await page.$eval(key('record-' + saved.id), button => button.click())
  await page.waitForSelector('.op-record-form:not([inert])', { visible: true })
  await select(page, '.op-record-form', draft)
  await page.$eval('.op-record-form .mod-cta', button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-record-form'))
  const reopened = await restartAtCurrentTime(desktop)
  assert.deepEqual(focusRecords(await read(reopened)), [{ ...saved, tasks: [{ id: draft, title: draft }] }])
  assert.equal(await reopened.$(round), null)
})

test('reopening after cutoff settles the interrupted focus once and keeps the record read-only', async t => {
  const desktop = await fixture(t, [writing()], '21:35')
  const { page, vault } = desktop
  const running = await start(page)
  await tick(page, 5)
  await page.evaluate(() => app.plugins.disablePluginAndSave('open-pomodoro'))
  const reopened = await desktop.restart()
  await openPlanner(reopened, vault, 'en', at('22:10'))
  await reopened.waitForSelector(key('timeline-record-' + running.id))
  const state = await read(reopened)
  assert.deepEqual(state.records.map(r => [r.id, r.taskId, r.end-r.start, r.tasks ?? []]), [[running.id, 'Writing', 25*MINUTE, []]])
  assert.equal(state.timer, null)
  assert.equal(await reopened.$(key('record-' + running.id)), null)
  assert.equal(await reopened.$(round), null)
})

test('early and overtime saves through the timer card both open a picker and preserve elapsed time', async t => {
  const { page } = await fixture(t, [writing()])
  for (const [length, action] of [[15, 'early'], [32, 'overtime']]) {
    const timer = await start(page)
    await record(page, length, action)
    await page.waitForSelector(round)
    assert.equal(await page.$(round + ' .op-task-entry .op-task-action'), null)
    await confirmRound(page)
    const saved = focusRecords(await read(page)).find(record => record.id === timer.id)
    assert.deepEqual([saved.end-saved.start, saved.tasks ?? []], [length*MINUTE, []])
    await endBreak(page)
  }
})

test('link lessons independently at settlement, reopen, annotate, undo and link their parent', async t => {
  const chapter = 'ch07-video-recommendation-system'
  const folder = 'Writing/' + chapter
  const files = ['01-problem-framing-and-requirements', '02-data-strategy-and-feature-engineering', '03-model-evaluation']
  const lessons = files.map((name, i) => ({
    id: 'lesson-' + i, title: 'Review ' + name + ' and take notes', path: folder + '/' + name + '.md', customTitle: true,
    content: [{ type: 'text', text: 'Review ' }, { type: 'file', path: folder + '/' + name + '.md' }, { type: 'text', text: ' and take notes' }],
    ...(i === 0 && { completed: { day, at: at('08:55') } }),
  }))
  const course = { ...task(chapter, 90, folder), subtasks: lessons }
  const desktop = await fixture(t, [row('Writing', 120, [course, task('Summarize the chapter', 10)], 'Writing')], '09:00',
    async page => page.evaluate(async ({ folder, lessons }) => {
      await app.vault.createFolder(folder)
      for (const lesson of lessons) await app.vault.create(lesson.path, '')
    }, { folder, lessons }))
  const { page } = desktop
  const timer = await start(page)
  await record(page)
  await page.waitForSelector(round)
  const toggle = round + ' .op-session-toggle'
  await page.focus(toggle)
  await page.keyboard.press('Space')
  await page.waitForSelector(toggle + '[aria-expanded=true]')
  await select(page, round, 'lesson-1')
  assert.equal(await page.$$eval(round + ' .op-task-entry', els => els.length), 1)
  assert.equal(await page.$eval(round + ' .op-round-tree > .op-task-candidate > .op-session-task-line .op-session-title', el => el.title), folder)
  if (process.env.OPENPOMODORO_LESSONS_DIR)
    await (await page.$('.modal:has(.op-round-tasks)')).screenshot({ path: join(process.env.OPENPOMODORO_LESSONS_DIR, 'record-lessons.png') })
  await select(page, round, 'lesson-0')
  await page.click(round + ' .mod-cta')
  await page.waitForSelector(round, { hidden: true })
  const next = await restartAtCurrentTime(desktop)
  const [saved] = focusRecords(await read(next))
  assert.deepEqual(saved.tasks.map(item => [item.id, item.parent.id]), [['lesson-1', chapter], ['lesson-0', chapter]])
  assert.equal(saved.end - saved.start, 25 * MINUTE)
  await press(next, 'record-summary-' + timer.id)
  const detail = key('timeline-record-' + timer.id) + ' .op-record-expanded'
  assert.equal(await next.$eval(detail + ' .op-session-context button', el => el.ariaLabel), 'Open ' + folder)
  assert.deepEqual(await next.$$eval(detail + ' .op-session-lessons a', els => els.map(el => el.textContent)), files.slice(0, 2))
  if (process.env.OPENPOMODORO_LESSONS_DIR)
    await (await next.$(key('timeline-record-' + timer.id))).screenshot({ path: join(process.env.OPENPOMODORO_LESSONS_DIR, 'record-lesson-timeline.png') })
  // A chapter added from a folder can have only a path and no README or rich label.
  const reveal = async button => {
    await next.locator(button).click()
    await next.waitForSelector('.nav-folder-title[data-path="' + folder + '"]', { visible: true, timeout: 4000 })
    await next.evaluate(() => app.workspace.leftSplit.collapse())
    await painted(next)
  }
  await reveal(detail + ' .op-session-context button')
  await next.setViewport({ width: 360, height: 940 })
  await press(next, 'record-' + timer.id)
  const form = '.op-record-form'
  await next.waitForSelector(form + ':not([inert])', { visible: true })
  await reveal(form + ' .op-session-context button')
  assert.deepEqual(await next.$$eval(form + ' .op-task-entry', rows => rows.map(row => row.dataset.taskId)), ['lesson-0', 'lesson-1'])
  const lesson = form + ' .op-task-entry[data-task-id="lesson-1"]'
  await next.locator(lesson + ' .op-edit-task-note').click()
  await next.type(lesson + ' input', 'Compare features')
  await next.locator(lesson + ' .op-task-action').click()
  await next.locator(form + ' .op-undo-unlink').click()
  assert.equal(await next.$eval(lesson + ' input', el => el.value), 'Compare features')
  await select(next, form, chapter)
  await select(next, form, 'lesson-2')
  assert.ok(await next.$eval(form + ' .op-record-plan-choice', el => el.scrollWidth <= el.clientWidth + 1))
  await next.$eval(form + ' .mod-cta', el => el.click())
  await next.waitForSelector(form, { hidden: true })
  const after = await read(next)
  const [edited] = focusRecords(after)
  assert.equal(edited.tasks.length, 4)
  assert.equal(edited.tasks[0].comment, 'Compare features')
  assert.deepEqual(after.days[day][0].children[0], course)
})

test('returning to a module restores session links, notes and pending removals', async t => {
  const { page } = await fixture(t, standard())
  const timer = await start(page)
  await record(page)
  await select(page, round, draft)
  await page.click(round + ' .mod-cta')
  await page.waitForSelector(round, { hidden: true })
  const form = '.op-record-form'
  const edit = async () => {
    await press(page, 'record-' + timer.id)
    await page.waitForSelector(form + ':not([inert])', { visible: true })
  }
  const choose = async title => {
    await page.locator(form + ' button[aria-haspopup=menu]:has(.op-picker-chevron)').click()
    await page.waitForSelector('.op-focus-menu-option')
    await page.$$eval('.op-focus-menu-option', (els, title) => els.find(el => el.textContent === title).closest('.menu-item').click(), title)
    await page.waitForSelector('.menu-item', { hidden: true })
    await painted(page)
  }
  await edit()
  await choose('Email')
  assert.ok(await page.$(form + ' .op-module-change:not([hidden])'))
  assert.equal(await page.$(form + ' .op-task-entry'), null)
  if (process.env.OP_REVIEW_DIR) await (await page.$(form)).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'record-switch.png') })
  await page.locator(form + ' .op-plan-candidates > summary').click()
  await page.locator(form + ' .op-task-candidate .op-task-action').click()
  await choose('Writing')
  assert.ok(await page.$(form + ' .op-module-change[hidden]'))
  await page.click('.op-plan-heading')
  await painted(page)
  await page.locator(form + ':not([inert]) .op-edit-task-note').click()
  await page.type(form + ' .op-assignment-comment', 'Next steps')
  await page.locator(form + ' .op-task-entry .op-task-action').click()
  await choose('Email')
  assert.equal(await page.$eval(form + ' .op-task-entry', el => el.dataset.taskId), reply)
  await choose('Writing')
  await page.locator(form + ' .op-undo-unlink').click()
  await page.$eval(form + ' .mod-cta', el => el.click())
  await page.waitForSelector(form, { hidden: true })
  await edit()
  const [saved] = focusRecords(await read(page))
  assert.deepEqual(saved.tasks.map(task => [task.id, task.comment]), [[draft, 'Next steps']])
})

test('day and record changes protect edited notes and wait for a successful save', async t => {
  const { page } = await fixture(t, standard())
  await manual(page, 'first-note', 'Writing', 15)
  await tick(page, 20)
  await manual(page, 'second-note', 'Email', 15)
  const form = '.op-record-form'
  const note = form + ' .op-task-comment-input'
  const leave = '.op-leave-record'
  await press(page, 'record-first-note')
  await page.locator(note).fill('Continue tomorrow')
  const attempt = async (where, action) => {
    await press(page, where)
    await page.waitForSelector(leave, { visible: true })
    if (process.env.OP_REVIEW_DIR && action === '.op-keep-editing')
      await (await page.$('.modal:has(.op-leave-record)')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'record-leave.png') })
    await page.locator(leave + ' ' + action).click()
    await page.waitForSelector(leave, { hidden: true })
  }
  await attempt('previous-day', '.op-keep-editing')
  assert.equal(await page.$eval(note, el => el.value), 'Continue tomorrow')
  await page.locator('.op-form-time input').fill('0')
  await attempt('record-second-note', '.mod-cta')
  assert.equal(await page.$eval(note, el => el.value), 'Continue tomorrow')
  await page.locator('.op-form-time input').fill('15')
  await attempt('record-second-note', '.mod-cta')
  await page.waitForFunction(selector => document.querySelector(selector)?.value === '', {}, note)
  await page.locator(note).fill('Discard this')
  await attempt('previous-day', '.mod-warning')
  await page.waitForSelector(key('next-day') + ':not(:disabled)')
  const records = focusRecords(await read(page))
  assert.equal(records.find(r => r.id === 'first-note').comment, 'Continue tomorrow')
  assert.ok(!records.find(r => r.id === 'second-note').comment)
})

test('file choices disambiguate multi-reference lessons, standalone work and references', async t => {
  const a = 'Writing/' + outline, b = 'Writing/Examples.md'
  const lesson = { id: 'compare', title: 'Compare A and B', content: [
    { type: 'text', text: 'Compare ' }, { type: 'file', path: a, alias: 'A' },
    { type: 'text', text: ' and ' }, { type: 'file', path: b, alias: 'B' },
  ] }
  const module = writing()
  module.children.push({ ...task('Chapter', 25), subtasks: [lesson] })
  const { page } = await fixture(t, [module], '09:00', page => page.evaluate(async path => { await app.vault.create(path, '') }, b))
  await manual(page, 'compare-files', 'Writing', 15)
  const form = '.op-record-form'
  const pick = async path => {
    await page.locator(form + ' .op-add-task-file').click()
    await page.locator('.op-path-result[data-path="' + path + '"]').click()
    await page.waitForSelector('.op-path-choices', { visible: true })
    assert.match(await page.$eval('.op-path-choices', el => el.textContent), /Writing › Chapter › Compare A and B/)
  }
  await press(page, 'record-compare-files')
  await pick(a)
  if (process.env.OP_REVIEW_DIR)
    await (await page.$('.modal:has(.op-path-choices)')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'record-path.png') })
  await page.locator('.op-path-choices button ::-p-text(Compare A and B)').click()
  await pick(b)
  assert.ok(await page.$('.op-path-choices button:disabled'))
  await page.locator('.op-path-choices ::-p-text(Add as reference)').click()
  await pick(a)
  await page.locator('.op-path-choices ::-p-text(Session only)').click()
  await page.$eval(form + ' .mod-cta', el => el.click())
  await page.waitForSelector(form, { hidden: true })
  const saved = await read(page)
  const [item, file] = saved.records[0].tasks
  assert.equal(item.parent.id, 'Chapter')
  assert.equal(item.id, lesson.id)
  assert.equal(file.standalone, true)
  assert.equal(file.path, a)
  assert.deepEqual(saved.records[0].links, [{ path: b }])
  assert.deepEqual(saved.days[day][0].children, module.children)
})

test('focus a lesson directly, revise the running selection and retain it at settlement', async t => {
  const chapter = { ...task('Ch07', 60), subtasks: [{ id: 'one', title: '01 Problem framing' }, { id: 'two', title: '02 Feature strategy' }] }
  const { page } = await fixture(t, [email(), row('Study', 90, [chapter])])
  await page.setViewport({ width: 1320, height: 1050 })
  await press(page, 'expand-Study')
  await press(page, 'subtasks-Ch07')
  await page.locator('.op-subtask[data-sort-id=two] .op-item-start').click()
  await page.waitForSelector('.op-focus-name')
  const timer = (await read(page)).timer
  assert.equal(timer.taskId, 'Study')
  assert.equal(timer.tasks[0].parent.id, 'Ch07')
  assert.equal(timer.tasks[0].id, 'two')
  assert.match(await panel(page), /Feature strategy/)
  assert.ok(await page.$eval('.op-focus-name', name => name.clientWidth > 0 && name.clientWidth >= name.scrollWidth))
  await page.mouse.move(0, 0)
  await painted(page)
  if (process.env.OP_REVIEW_DIR)
    await (await page.$('.op-columns')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'focus-lesson.png') })
  await press(page, 'focus-items')
  await page.locator(round + ' .op-task-entry .op-task-action').click()
  await page.locator(round + ' .mod-cta').click()
  await page.waitForSelector(round, { hidden: true })
  assert.deepEqual((await read(page)).timer.tasks, [])
  await press(page, 'focus-items')
  await select(page, round, 'one')
  await page.locator(round + ' .mod-cta').click()
  await page.waitForSelector(round, { hidden: true })
  assert.equal((await read(page)).timer.startedAt, timer.startedAt)
  await record(page)
  await page.waitForSelector(round + ' .op-task-entry[data-task-id=one]')
  assert.equal(focusRecords(await read(page))[0].tasks[0].id, 'one')
  assert.deepEqual((await read(page)).days[day].find(row => row.id === 'Study').children[0], chapter)
})

test('linking a lesson leaves it open and settlement can reopen a completed lesson without unlinking it', async t => {
  const chapter = { ...task('Study notes', 60), subtasks: [
    { id: 'one', title: 'Outline', path: 'Writing/' + outline, customTitle: true },
    { id: 'two', title: 'Review', completed: { day, at: at('08:45') } },
  ] }
  const desktop = await fixture(t, [row('Study', 90, [chapter])])
  const { page } = desktop
  await press(page, 'expand-Study')
  await press(page, 'subtasks-Study notes')
  await page.locator('.op-subtask[data-sort-id=one] .op-item-start').click()
  await page.waitForSelector('.op-focus-name')
  await record(page)
  const check = id => round + ' [data-task-id=' + id + '] .op-complete-choice input'
  await page.waitForSelector(check('one'))
  assert.equal(await page.$eval(check('one'), el => el.checked), false)
  await select(page, round, 'two')
  assert.deepEqual((await read(page)).days[day][0].children[0], chapter)
  assert.deepEqual(await page.$eval(check('two'), el => [el.checked, el.disabled]), [true, false])
  if (process.env.OP_REVIEW_DIR) {
    await page.focus(check('two'))
    await (await page.$('.modal:has(.op-round-tasks)')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'reopen-lesson.png') })
  }
  await page.locator(check('two')).click()
  await page.locator(round + ' [data-task-id=two] .op-task-action').click()
  await select(page, round, 'two')
  assert.equal(await page.$eval(check('two'), el => el.checked), true)
  await page.locator(check('two')).click()
  assert.equal(await page.$eval(round + ' [data-task-id=two] .op-session-title', el => getComputedStyle(el).textDecorationLine), 'none')
  assert.deepEqual((await read(page)).days[day][0].children[0], chapter)
  const reopened = await restartAtCurrentTime(desktop)
  await reopened.waitForSelector(check('two'))
  assert.equal(await reopened.$eval(check('two'), el => el.checked), false)
  await confirmRound(reopened)
  const saved = await read(reopened)
  assert.deepEqual(saved.days[day][0].children[0].subtasks.map(item => item.completed), [undefined, undefined])
  assert.deepEqual(focusRecords(saved).map(row => row.tasks.map(item => item.id)), [['one', 'two']])
})

test('settlement checks a whole chapter across search results and keeps individual edits', async t => {
  const prior = { day, at: at('08:15') }
  const chapter = { ...task('Ch07', 60), subtasks: [
    { id: 'one', title: '01 Requirements', completed: prior },
    { id: 'two', title: '02 Features' },
    { id: 'three', title: '03 Model' },
  ] }
  const other = { ...task('Ch08', 30), subtasks: [{ id: 'two', title: 'Other lesson' }] }
  const { page } = await fixture(t, [row('Study', 90, [chapter, other])])
  await start(page)
  await record(page)
  await select(page, round, 'Ch07')
  await select(page, round, 'two')
  const check = id => round + ' [data-task-id="' + id + '"] > .op-session-task-line .op-complete-choice input'
  const parent = check('Ch07')
  const checks = () => page.$$eval(round + ' .op-complete-choice input', els => els.map(el => el.indeterminate ? 'mixed' : el.checked))
  assert.deepEqual(await checks(), ['mixed', false])
  await page.locator(round + ' [data-task-id=two] .op-edit-task-note').click()
  await page.locator(round + ' .op-assignment-comment:not([hidden])').fill('Keep this note')
  const search = round + ' input[type=search]'
  await page.locator(search).fill('Features')
  assert.equal(await page.$(round + ' [data-task-id=three]'), null)
  await page.focus(parent)
  await page.keyboard.press('Space')
  assert.ok(await page.$(parent + ':checked:focus'))
  await page.$eval(search, el => { el.focus(); el.select() })
  await page.keyboard.press('Backspace')
  assert.deepEqual(await checks(), [true, true, true])
  assert.equal(await page.$eval(round + ' .op-round-toolbar span', el => el.innerText), '3 linked')
  await page.click(parent)
  assert.deepEqual(await checks(), [false, false, false, false])
  await page.click(check('one'))
  assert.deepEqual(await checks(), ['mixed', true, false, false])
  await page.click(parent)
  assert.deepEqual(await checks(), [true, true, true, true])
  await page.click(check('three'))
  assert.deepEqual(await checks(), ['mixed', true, true, false])
  assert.deepEqual((await read(page)).days[day][0].children, [chapter, other])
  const left = selector => page.$eval(selector, el => el.getBoundingClientRect().left)
  assert.equal(await left(check('one')), await left(round + ' [data-task-id=Ch07] > .op-session-task-line .op-session-task-info'))
  assert.equal(await left(check('one')), await left(check('three')))
  if (process.env.OP_REVIEW_DIR) {
    await page.mouse.move(0, 0)
    await (await page.$('.modal.op-settlement')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'chapter-checks.png') })
  }
  await confirmRound(page)
  const saved = await read(page)
  const [course, untouched] = saved.days[day][0].children
  assert.equal(course.done, false)
  assert.deepEqual(course.subtasks.map(item => item.completed), [prior, { day, at: at('09:25') }, undefined])
  assert.deepEqual(untouched, other)
  assert.equal(focusRecords(saved)[0].tasks.find(item => item.id === 'two').comment, 'Keep this note')
})

test('settlement filters a single chapter tree, annotates and completes only the chosen leaf', async t => {
  const chapter = { ...task('Ch07', 60), subtasks: [
    { id: 'one', title: '01 Requirements', completed: { day, at: at('08:15') } },
    { id: 'two', title: '02 Features', path: 'Writing/' + outline, customTitle: true, content: [
      { type: 'file', path: 'Writing/' + outline, alias: '02 Features' },
    ] },
    { id: 'three', title: '03 Model' },
  ] }
  const { page } = await fixture(t, [row('Study', 90, [chapter])])
  await start(page)
  await record(page)
  await page.waitForSelector(round)
  assert.deepEqual(await page.$$eval(round + ' .modal-button-container button', els => els.map(el => el.innerText)), ['Confirm'])
  assert.ok(await page.$eval(round, el => [...el.closest('.modal').querySelectorAll(':scope > .modal-close-button, :scope > .modal-header-button')]
    .every(button => !button.offsetWidth)))
  const search = round + ' input[type=search]'
  await page.locator(search).fill('Writing/Chapter')
  assert.equal(await page.$(round + ' [data-task-id=three]'), null)
  await select(page, round, 'two')
  await page.$eval(search, el => { el.focus(); el.select() })
  await page.keyboard.press('Backspace')
  await page.waitForSelector(round + ' [data-task-id=one]')
  assert.equal(await page.$$eval(round + ' [data-task-id=Ch07]', els => els.length), 1)
  assert.ok(await page.$(round + ' [data-task-id=one] .op-task-done'))
  assert.equal(await page.$(round + ' .op-round-status'), null)
  assert.equal(await page.$eval(round + ' .op-round-toolbar span', el => el.innerText), '1 linked')
  await page.locator(round + ' .op-edit-task-note').click()
  await page.locator(round + ' .op-assignment-comment').fill('Check coverage')
  await page.locator(round + ' .op-complete-choice input').click()
  await page.locator(round + ' .op-round-note input').fill('Course notes')
  if (process.env.OP_REVIEW_DIR)
    await (await page.$('.modal:has(.op-round-tasks)')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'round-tree.png') })
  await page.locator(round + ' .mod-cta').click()
  await page.waitForSelector(round, { hidden: true })
  const state = await read(page)
  assert.deepEqual(state.records[0].tasks.map(item => [item.id, item.comment]), [['two', 'Check coverage']])
  assert.equal(state.records[0].comment, 'Course notes')
  const saved = state.days[day][0].children[0]
  assert.equal(saved.done, false)
  assert.deepEqual(saved.subtasks.map(item => !!item.completed), [true, true, false])
})

test('settlement keeps orphaned notes available and drops hidden completion after a concurrent change', async t => {
  const { page } = await fixture(t, [writing()])
  await start(page)
  await record(page)
  await select(page, round, draft)
  await page.locator(round + ' .op-complete-choice input').click()
  await select(page, round, outline)
  await page.locator(round + ' [data-task-id="' + outline + '"] .op-edit-task-note').click()
  await page.locator(round + ' .op-assignment-comment:not([hidden])').fill('Recover me')
  await page.evaluate(async day => {
    const store = app.plugins.plugins['open-pomodoro'].store
    const copy = JSON.parse(JSON.stringify(store.state))
    const module = copy.days[day][0]
    module.children.shift()
    module.children[0].subtasks = [{ id: 'new', title: 'New lesson' }]
    await store.replace(copy)
  }, day)
  await page.waitForSelector('.op-round-recovery textarea')
  assert.equal(await page.$eval('.op-round-recovery textarea', el => el.value), 'Recover me')
  // The old leaf check must not transfer to the newly created checklist.
  assert.equal(await page.$('.op-complete-choice input:checked, .op-complete-choice input:indeterminate'), null)
  assert.ok(await page.$('.op-complete-choice input:enabled'))
  await page.locator('.op-round-recovery button').click()
  await page.locator(round + ' .mod-cta').click()
  await page.waitForSelector(round, { hidden: true })
  const saved = await read(page)
  assert.deepEqual(focusRecords(saved)[0].tasks.map(item => item.id), [draft])
  assert.equal(saved.days[day][0].children[0].subtasks[0].completed, undefined)
})

test('a lesson-only record follows its completed chapter title on load and when edited in the planner', async t => {
  const folder = { type: 'folder', path: 'Writing/Ch01' }
  const parent = suffix => ({ id: 'chapter', title: 'Ch01' + suffix, path: folder.path, customTitle: true,
    content: [folder, { type: 'text', text: suffix }] })
  const lesson = { id: 'one', title: '01 Framework' }
  const chapter = { ...parent('!'), done: true, subtasks: [{ ...lesson, completed: { day, at: at('08:30') } }] }
  const { page } = await fixture(t, [row('Writing', 90, [chapter], 'Writing')], '09:00', async (page, state) => {
    await page.evaluate(async path => { await app.vault.createFolder(path) }, folder.path)
    state.records = [{ id: 'review', kind: 'focus', title: 'Writing', type: null, planDay: day, taskId: 'Writing',
      folder: 'Writing', start: at('08:05'), end: at('08:30'), planned: 25,
      tasks: [{ ...lesson, parent: parent(' and take notes'), comment: 'Keep this note' }] }]
  })
  await press(page, 'record-summary-review')
  const detail = key('timeline-record-review') + ' details[open]'
  const title = () => page.$eval(detail + ' .op-session-context', el => el.textContent)
  assert.equal(await title(), 'Ch01!')
  await press(page, 'expand-Writing')
  await press(page, 'plan-edit')
  await page.$eval(key('edit-task-chapter'), button => button.click())
  await page.waitForSelector('.op-composer:focus')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-composer', { hidden: true })
  await press(page, 'plan-edit')
  assert.equal(await title(), 'Ch01')
  assert.equal(await page.$eval(detail + ' .op-session-context button', el => el.ariaLabel), 'Open ' + folder.path)
  assert.equal(await page.$eval(detail + ' .op-record-comment', el => el.textContent), 'Keep this note')
  if (process.env.OPENPOMODORO_LESSONS_DIR)
    await (await page.$(key('timeline-record-review'))).screenshot({ path: join(process.env.OPENPOMODORO_LESSONS_DIR, 'renamed-chapter.png') })
})

test('a saved shared round still locates the exact lesson and the planner offers only direct focus', async t => {
  const parent = { id: 'Ch07', title: 'Ch07 · Video recommendation' }
  const lessons = [{ id: 'one', title: '01 Requirements' }, { id: 'two', title: '02 Features', path: 'Writing/' + outline, customTitle: true }]
  const chapter = { ...task('Ch07', 60), ...parent, subtasks: lessons }
  const { page } = await fixture(t, [row('Study', 90, [chapter])], '09:00', async (_, state) => {
    state.records = [{ id: 'shared', kind: 'focus', title: 'Study', type: null, planDay: day, taskId: 'Study', folder: null,
      start: at('08:05'), end: at('08:22'), planned: 25, comment: 'Compare both approaches',
      tasks: [{ ...lessons[0], parent }, { ...lessons[1], parent, comment: 'Check feature coverage' }] }]
  })
  await press(page, 'record-summary-shared')
  const detail = key('timeline-record-shared') + ' details[open]'
  assert.match(await page.$eval(detail, el => el.innerText), /Check feature coverage/)
  assert.match(await page.$eval(detail, el => el.innerText), /Compare both approaches/)
  await page.locator(detail + ' .op-session-lessons li:last-child .op-locate-task').click()
  await page.waitForSelector('.op-subtask[data-sort-id="two"]:focus')
  await page.keyboard.press('Space')
  await painted(page)
  assert.equal((await read(page)).timer, null)
  const lesson = '.op-subtask[data-sort-id="two"]'
  await page.hover(lesson)
  assert.equal(await page.$('.op-child-list .op-item-actions button:not(.op-item-start)'), null)
  await page.locator(lesson + ' .op-item-start').click()
  await page.waitForSelector('[data-face="focus"]')
  assert.equal((await read(page)).timer.tasks[0].id, 'two')
})

test('one deadline picker reopens the plan, keeps midnight focus on it and switches at the extended cutoff', async t => {
  const desktop = await fixture(t, [writing()], '22:45', async (_page, state) => {
    state.settings.carryDay = day
    state.focusHoursChanges[0].hours.end = '23:00'
  })
  const { page } = desktop
  const extend = key('extend-deadline')
  const picker = '.op-deadline-form'
  const time = picker + ' input'
  const screenshot = async (selector, name) => {
    if (process.env.OP_DEADLINE_SCREENSHOTS) await (await page.$(selector)).screenshot({
      path: join(process.env.OP_DEADLINE_SCREENSHOTS, name + '.png'),
    })
  }
  assert.equal(await page.$eval(extend, el => el.textContent), 'Extend deadline')
  await tick(page, 30)
  await page.waitForSelector('.op-now-closed')
  await page.click(extend)
  await page.waitForSelector(time)
  assert.deepEqual(await page.$$eval(picker + ' :is(input,select)', fields => fields.map(el => el.type)), ['time'])
  const setTime = value => page.$eval(time, (el, value) => {
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return el.closest('.op-deadline-form').querySelector('.mod-cta').disabled
  }, value)
  assert.equal(await setTime('12:00'), true)
  assert.equal(await setTime('03:00'), false)
  assert.match(await page.$eval(picker, el => el.textContent), /2026-12-01 03:00/)
  await painted(page)
  await screenshot('.modal:has(.op-deadline-form)', 'extend-deadline')
  await page.click(picker + ' .mod-cta')
  await page.waitForSelector('.op-extended-until')
  await tick(page, 35)
  await page.setViewport({ width: 1280, height: 960 })
  await painted(page)
  await screenshot('.op-now', 'extended-timer')
  const timer = await start(page)
  await tick(page, 15)
  const reopened = await restartAtCurrentTime(desktop)
  assert.equal((await read(reopened)).timer.planDay, day)
  assert.match(await panel(reopened), /Next day 03:00/)
  await tick(reopened, 175)
  await reopened.waitForFunction(() => !app.plugins.plugins['open-pomodoro'].store.state.timer)
  const state = await read(reopened)
  assert.deepEqual(state.records.map(r => [r.id, r.planDay, r.end-r.start]), [[timer.id, day, 25*MINUTE]])
  assert.equal(state.settings.carryDay, '2026-12-01')
  assert.equal(state.focusHoursChanges[0].hours.end, '23:00')
  assert.equal(await reopened.$(extend), null)
  await reopened.$eval(key('previous-day'), button => button.click())
  await openHistoryTimeline(reopened)
  await reopened.waitForSelector(key('timeline-record-' + timer.id))
  assert.equal(await reopened.$(key('record-' + timer.id)), null)
})

test('Chinese morning recovery, repeat extension and early finish share one deadline control', async t => {
  const { page, vault } = await fixture(t, [writing()], '21:00', async (_page, state) => {
    state.settings.carryDay = day
  })
  await openPlanner(page, vault, 'zh', at('23:30') + 60 * MINUTE)
  const extend = key('extend-deadline')
  for (const time of ['03:00', '04:00']) {
    await shown(page, 'extend-deadline')
    assert.equal(await page.$eval(extend, el => el.textContent), '延长 deadline')
    await page.click(extend)
    await page.waitForSelector('.op-deadline-form')
    await page.$eval('.op-deadline-form input', (el, time) => {
      el.value = time
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, time)
    await page.keyboard.press('Enter')
    await page.waitForFunction(time => document.querySelector('.op-extended-until')?.textContent.includes('次日 ' + time), {}, time)
  }
  await press(page, 'finish-day')
  await page.waitForSelector('.op-form .mod-warning')
  await page.click('.op-form .mod-warning')
  await page.waitForSelector('.op-now[data-face=waiting]')
  assert.equal(await page.$(extend), null)
  assert.equal((await read(page)).extensions[day].finished, true)
})

test('settlement waits for explicit confirmation, restores the draft and writes the original interval once', async t => {
  const desktop = await fixture(t, [writing()])
  const { page } = desktop
  const timer = await start(page)
  await press(page, 'focus-items')
  await select(page, round, outline)
  await page.locator(round + ' .mod-cta').click()
  await page.waitForSelector(round, { hidden: true })
  await record(page)
  const checkbox = round + ' .op-task-entry > .op-session-task-line > .op-complete-choice input'
  await page.waitForSelector(checkbox)
  assert.equal(await page.$eval(checkbox, el => el.checked), false)
  await page.locator(checkbox).click()
  await page.locator(round + ' .op-edit-task-note').click()
  await page.locator(round + ' .op-assignment-comment').fill('Proofread')
  await select(page, round, draft)
  const note = round + ' .op-round-note input'
  await page.locator(note).fill('Two sections')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await page.mouse.click(8, 8)
  await painted(page)
  assert.ok(await page.$(round))
  const before = await read(page)
  assert.deepEqual(before.records[0].tasks.map(task => task.id), [outline])
  assert.equal(before.records[0].comment, undefined)
  assert.equal(before.days[day][0].children[0].done, false)

  const reopened = await restartAtCurrentTime(desktop)
  await reopened.waitForSelector(checkbox)
  assert.equal(await reopened.$eval(note, el => el.value), 'Two sections')
  assert.deepEqual(await reopened.$$eval(checkbox, els => els.map(el => el.checked)), [true, false])
  assert.ok(await reopened.$$eval(checkbox, els => els.every(el => {
    const line = el.closest('.op-session-task-line')
    const info = line.querySelector('.op-session-task-info')
    return el.getBoundingClientRect().right <= info.getBoundingClientRect().left && info.clientHeight < 32
  })))
  if (process.env.OP_REVIEW_DIR)
    await (await reopened.$('.modal:has(.op-round-tasks)')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'confirmation.png') })
  await reopened.locator(round + ' .mod-cta').click()
  await reopened.waitForSelector(round, { hidden: true })
  const after = await read(reopened)
  assert.equal(after.records.length, 1)
  const [saved] = after.records
  assert.deepEqual([saved.id, saved.end - saved.start, saved.comment], [timer.id, 25 * MINUTE, 'Two sections'])
  assert.deepEqual(saved.tasks.map(item => [item.id, item.comment]), [[outline, 'Proofread'], [draft, undefined]])
  assert.deepEqual(after.days[day][0].children.filter(item => item.done).map(item => item.id), [outline])
  assert.equal(await reopened.evaluate(() => app.loadLocalStorage('open-pomodoro:pending-round')), null)
})

test('unlinking the last inherited task clears its check and confirms an empty selection', async t => {
  const { page } = await fixture(t, [writing()])
  await start(page)
  await press(page, 'focus-items')
  await select(page, round, draft)
  await page.locator(round + ' .mod-cta').click()
  await page.waitForSelector(round, { hidden: true })
  await record(page)
  await page.locator(round + ' .op-complete-choice input').click()
  await page.locator(round + ' .op-task-entry .op-task-action').click()
  assert.equal(await page.$(round + ' .op-complete-choice'), null)
  await confirmRound(page)
  const state = await read(page)
  assert.deepEqual(state.records[0].tasks, [])
  assert.equal(state.records[0].taskId, 'Writing')
  assert.ok(state.days[day][0].children.every(item => !item.done))
})

test('closing the window that hosts settlement reopens the pending draft in the planner', async t => {
  const { page } = await fixture(t, [writing()])
  const timer = await start(page)
  await tick(page, 25)
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
  await page.waitForFunction(() => app.setting.activeTab?.containerEl.querySelector('.op-settings'))
  // Desktop versions with inline settings have no secondary window to close.
  if (await page.evaluate(() => app.setting.activeTab.containerEl.doc === document)) return t.skip('Inline settings')
  await page.waitForFunction(() => activeDocument === app.setting.activeTab.containerEl.doc)
  await page.evaluate(async id => {
    await app.plugins.plugins['open-pomodoro'].run({ type: 'stop-focus', id, breakId: 'rest' })
    const host = app.setting.activeTab.containerEl.doc
    host.querySelector('.op-settlement .op-task-action').click()
    host.querySelector('.op-settlement input[type=checkbox]').click()
    app.setting.close()
  }, timer.id)
  await page.waitForSelector('.op-settlement input:checked')
  assert.equal((await read(page)).days[day][0].children[0].done, false)
  await confirmRound(page)
  assert.deepEqual((await read(page)).records[0].tasks.map(item => item.id), [outline])
})
