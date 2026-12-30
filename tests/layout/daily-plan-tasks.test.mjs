import assert from 'node:assert/strict'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { emptyPlan, MINUTE, planBasis } from '../../src/model.ts'
import { confirmRound, openHistoryTimeline, openPlanner, openTestVault } from './obsidian.mjs'

const day = '2026-12-02', earlier = '2026-11-30', now = Date.parse(day + 'T12:00Z')
const key = id => '[data-op-focus="' + id + '"]'
const outline = 'Writing/Chapter 3 outline.md'
const child = (id, done = false, estimate = 25, path = null) => ({ id, title: id, path, estimate, done })
const module = (id, estimate, children = []) => ({ id, title: id === 'Email' ? id : '', folder: id === 'Email' ? null : id,
  note: null, day, completedAt: null, estimate, children })
const record = (id, module, minutes, planTask) => ({ id, kind: 'focus', type: null, planDay: day, taskId: module.id, folder: module.folder,
  title: module.id, note: null, planned: null, start: now - 3 * 60 * MINUTE, end: now - (180 - minutes) * MINUTE,
  ...(planTask ? { tasks: [{ id: planTask.id, title: planTask.title }] } : {}) })
const read = page => page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state)
// Some interactions (undo, sequential entry, sorting) inspect the draft before Save & exit.
const rows = page => page.evaluate(day => {
  const planner = app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.planList
  return planner.previewRows(app.plugins.plugins['open-pomodoro'].store.state, day)
}, day)
// Saved and drawn: the plan is not waiting on a write, and no fold or unfold is still running in the view.
const settled = page => page.waitForFunction(() => !document.querySelector('.op-tasks')?.inert
  && !document.getAnimations().some(animation => animation.playState === 'running'
    && animation.effect?.getTiming().iterations !== Infinity && animation.effect?.target?.closest?.('.op-view')))
async function click(page, id) {
  const selector = key(id)
  await settled(page)
  const checkbox = await page.$eval(selector, el => { el.focus(); return el.matches('[type=checkbox]') })
  await page.keyboard.press(checkbox ? 'Space' : 'Enter')
  await settled(page)
}
const expand = async (page, id) => {
  await settled(page)
  await page.$eval(key('expand-' + id), button => { if (button.getAttribute('aria-expanded') === 'false') button.click() })
  await page.waitForSelector(key('expand-' + id) + '[aria-expanded=true]')
  await settled(page)
}
async function fixture(t, modules, records = [], folders = ['Writing','Research','Reading'], time = now, version) {
  const { page, vault } = await openTestVault(t)
  page.setDefaultTimeout(6000)
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  if (version) state.version = version
  state.tasks = state.days[new Date(time).toISOString().slice(0, 10)] = modules
  state.records = records
  await page.evaluate(async (paths, folders) => {
    for (const path of new Set(['Writing','Writing/Sources','Research','Reading', ...folders])) await app.vault.createFolder(path)
    for (const path of paths) await app.vault.create(path, '')
  }, [outline], folders)
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(state))
  await openPlanner(page, vault, 'en', time)
  await page.evaluate(() => { if (app.setting.activeTab?.containerEl.isConnected) app.setting.close() })
  return { page, vault }
}
test('expand all and filter unfinished work across modules without changing the saved plan', async t => {
  const chapter = (id, first, second) => ({ ...child(id), subtasks: [
    { id: first, title: first, completed: { day: earlier, at: Date.parse(earlier + 'T09:00Z') } },
    { id: second, title: second },
  ] })
  const writing = module('Writing', 90, [chapter('Draft chapter 3', 'Outline', 'Write the introduction'),
    child('Check citations'), { ...child('Review notes', true), completedAt: now - 30 * MINUTE }])
  const research = module('Research', 60, [chapter('Compare models', 'Pick a baseline', 'Run benchmarks'), child('Summarize findings')])
  const { page } = await fixture(t, [writing, research, module('Reading', 30, [child('Read the abstract', true)])],
    [record('session', writing, 25)])
  await page.setViewport({ width: 1450, height: 1000 })
  const original = (await read(page)).days[day]
  const count = selector => page.$$eval(selector, els => els.length)
  const totals = () => page.$$eval('.op-plan-overview strong', els => els.map(el => el.textContent))
  await click(page, 'expand-all')
  assert.deepEqual(await totals(), ['2/6', '2/4'])
  assert.equal(await count('.op-child-list'), 3)
  assert.equal(await count('.op-subtask'), 4)
  assert.equal(await page.$eval('.op-subtask:has(:checked) .op-rich-label', el => getComputedStyle(el).textDecorationLine), 'line-through')
  assert.equal(await page.$eval('[data-sort-id="Review notes"] .op-plan-reason', el => el.textContent), 'Done · 11:30')
  if (process.env.OPENPOMODORO_EXPANDED_SCREENSHOT) {
    await page.mouse.move(0, 0)
    await (await page.$('.op-columns')).screenshot({ path: process.env.OPENPOMODORO_EXPANDED_SCREENSHOT })
  }
  await click(page, 'earlier-Draft chapter 3')
  assert.equal(await count('.op-subtask'), 3)
  assert.equal(await page.$eval(key('expand-all'), el => el.textContent), 'Expand all')
  await click(page, 'expand-all')
  assert.equal(await count('.op-subtask'), 4)
  await click(page, 'expand-Writing')
  assert.equal(await count('.op-subtask'), 2)
  await click(page, 'expand-Writing')
  assert.equal(await count('.op-subtask'), 4)
  await click(page, 'unfinished-only')
  assert.equal(await count('.op-child-list'), 2)
  assert.equal(await count('.op-subtask'), 2)
  assert.equal(await count('.op-child-line[data-done=true]'), 0)
  assert.deepEqual(await totals(), ['2/6', '2/4'])
  await click(page, 'unfinished-only')
  assert.equal(await count('.op-subtask'), 4)
  await click(page, 'expand-all')
  assert.equal(await count('.op-child-list'), 0)
  assert.deepEqual((await read(page)).days[day], original)
  await click(page, 'expand-all')
  await click(page, 'unfinished-only')
  await click(page, 'subtask-Run benchmarks')
  assert.deepEqual(await totals(), ['3/6', '3/4'])
  await click(page, 'unfinished-only')
  assert.equal(await count('.op-subtask'), 4)
  assert.deepEqual((await read(page)).days[day].find(row => row.id === 'Writing'), original[0])
})

for (const history of [false, true]) {
  test('hiding earlier lessons keeps keyboard focus visible in ' + (history ? 'the history editor' : 'today’s plan'), async t => {
    const subtasks = Array.from({ length: 40 }, (_, i) => ({
      id: 'lesson-' + i, title: 'Lesson ' + i, completed: { day: earlier, at: Date.parse(earlier + 'T09:00Z') },
    }))
    const { page, vault } = await fixture(t, [
      module('Writing', 60, [{ ...child('course'), subtasks: [...subtasks, { id: 'last', title: 'Last lesson' }] }]),
      module('Reading', 30, Array.from({ length: 60 }, (_, i) => child('chapter-' + i))),
    ])
    await page.setViewport({ width: 1450, height: 800 })
    if (history) {
      await openPlanner(page, vault, 'en', now + 24 * 60 * MINUTE)
      await page.evaluate(day => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(day), day)
      await click(page, 'show-daily-plan')
      await editMode(page, true)
      await expand(page, 'Writing')
      await expand(page, 'Reading')
      await click(page, 'subtasks-course')
      await click(page, 'earlier-course')
    } else await click(page, 'expand-all')
    const button = key('earlier-course')
    await page.keyboard.press('Tab')
    await page.focus(button)
    await page.keyboard.press('Enter')
    await page.waitForSelector(button + '[aria-expanded=false]:focus')
    assert.ok(await page.$eval(button, el => {
      const box = el.getBoundingClientRect(), pane = el.closest('.op-view').getBoundingClientRect()
      const header = el.closest('.op-tasks').querySelector('.op-plan-header').getBoundingClientRect()
      return box.top >= Math.max(pane.top, header.bottom) - 1 && box.bottom <= pane.bottom
        && el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
    }))
  })
}

test('keyboard completion stays in the right checklist when task and lesson IDs repeat', async t => {
  const chapters = () => ['A', 'B'].map(id => ({ ...child(id), subtasks: [{ id: 'one', title: 'First' }] }))
  const { page } = await fixture(t, [module('Writing', 60, chapters()), module('Research', 60, chapters())])
  await click(page, 'expand-all')
  const target = '[data-sort-id="Research"] [data-sort-id="B"] ' + key('subtask-one')
  await page.focus(target)
  for (const checked of [true, false]) {
    await page.keyboard.press('Space')
    await settled(page)
    assert.equal(await page.$eval(target, el => el.checked), checked)
    assert.ok(await page.$(target + ':focus'))
    assert.equal((await page.$$('.op-subtask input:checked')).length, Number(checked))
  }
  await page.focus('[data-sort-id="Research"] ' + key('subtasks-A'))
  await page.keyboard.press('Enter')
  await settled(page)
  assert.ok(await page.$('[data-sort-id="Research"] ' + key('subtasks-A') + '[aria-expanded=false]:focus'))
})

test('editing shows filtered tasks again and retains both module scroll positions on redraw', async t => {
  const tasks = name => Array.from({ length: 25 }, (_, i) => child(name + i, i === 24))
  const { page } = await fixture(t, [module('Email', 60, tasks('chapter')), module('Research', 30, tasks('paper'))])
  await click(page, 'unfinished-only')
  await click(page, 'expand-all')
  await click(page, 'plan-edit')
  assert.equal((await page.$$('.op-child-line[data-done=true]')).length, 2)
  const scroll = set => page.$$eval('.op-task-viewport', (lists, set) => lists.map((list, i) => {
    if (set) list.scrollTop = 60 + i * 40
    return list.scrollTop
  }), set)
  assert.deepEqual(await scroll(true), [60, 100])
  await click(page, 'edit-module-Email')
  assert.deepEqual(await scroll(false), [60, 100])
})

async function menu(page, selector, label) {
  await settled(page)
  await page.$eval(selector, el => el.click())
  await page.waitForFunction(label => [...document.querySelectorAll('.menu-item')].some(el => el.textContent === label), {}, label)
  await page.$$eval('.menu-item', (items, label) => items.find(item => item.textContent === label).click(), label)
  await settled(page)
}
async function addTasks(page, moduleId) {
  await editMode(page, true)
  await click(page, 'add-task-' + moduleId)
  await click(page, 'browse-' + moduleId)
  await click(page, 'more-folder-' + moduleId)
}
// Planner mutations are only available after selecting Edit plan.
const editing = page => page.$('.op-tasks.op-plan-editing').then(Boolean)
async function editMode(page, on) {
  await settled(page)
  if (await editing(page) !== on) await click(page, 'plan-edit')
  await page.waitForFunction(on => !!document.querySelector('.op-tasks.op-plan-editing') === on, {}, on)
}
async function typeMinutes(page, id, value) {
  await editMode(page, true)
  const field = key('minutes-' + id)
  await page.focus(field)
  await page.$eval(field, el => el.select())
  await page.keyboard.type(String(value))
}
async function setTarget(page, id, value, end = 'Enter') {
  await typeMinutes(page, id, value)
  if (end !== 'save') await page.keyboard.press(end)
  await settled(page)
  await editMode(page, false)
}
async function openModulePicker(page) {
  if (await page.$(key('plan-edit'))) await editMode(page, true)
  await click(page, 'plan-add')
}
async function addModule(page, name, minutes = 25) {
  await openModulePicker(page)
  await page.waitForSelector('.prompt-input', {visible:true}); await page.type('.prompt-input', name)
  await page.keyboard.press('Enter')
  if (name !== 'Other') await page.locator('.op-path-use').click()
  await page.waitForSelector('.op-module-budget', { visible: true })
  if (name === 'Other') await page.type('input[aria-label="Other module name"]', 'Email')
  await page.locator('.op-module-budget input[type=number]').fill(String(minutes))
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-plan-picker', { hidden: true })
  const title = name === 'Other' ? 'Email' : name
  await page.waitForFunction(title => [...document.querySelectorAll('.op-module-line .op-task-title')].some(el => el.textContent === title), {}, title)
  await editMode(page, false)
  return (await rows(page)).find(row => (row.folder ?? row.title) === title).id
}
async function switchToSingle(page) {
  await page.locator('.op-batch-picker .op-batch-single').click()
  await page.waitForSelector('.op-path-picker:not(.op-batch-picker) .prompt-input', { visible: true })
}
async function addChild(page, moduleId, name, kind) {
  await expand(page, moduleId)
  const before = (await rows(page)).find(row => row.id === moduleId).children?.length ?? 0
  if (kind === 'text' || kind === 'other') {
    await editMode(page, true)
    await click(page, 'add-task-' + moduleId)
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
    await settled(page)
    await page.keyboard.press('Escape')
  } else {
    await addTasks(page, moduleId)
    await switchToSingle(page)
    await page.locator('.op-path-result[data-path="' + name + '"]').click()
    if (kind === 'folder') await page.locator('.op-path-use').click()
  }
  await editMode(page, false)
  await page.waitForFunction((id, n, day) => app.plugins.plugins['open-pomodoro'].store.state.days[day].find(row => row.id === id).children?.length === n + 1, {}, moduleId, before, day)
  return (await rows(page)).find(row => row.id === moduleId).children.find(child => child.path === name || child.title === name).id
}
async function drag(page, from, to) {
  await editMode(page, true)
  const grip = id => page.$('[data-sort-id="' + id + '"] .op-grip')
  const a = await grip(from), b = await grip(to)
  await b.scrollIntoView()
  const start = await a.boundingBox(), end = await b.boundingBox()
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 10 })
  await page.mouse.up()
}
const order = page => page.$$eval('.op-plan-module', els => els.map(el => el.dataset.sortId))
const childOrder = page => page.$$eval('.op-child-line:not(.op-child-add)', els => els.map(el => el.dataset.sortId))
async function remove(page, id, kind = 'task') {
  await editMode(page, true)
  await click(page, (kind === 'task' ? 'remove-' : 'delete-') + id)
  if (await page.$(key('plan-edit'))) await editMode(page, false)
}
const setKindField = async (page, name, value) => page.$eval('.op-record-form input[aria-label="' + name + '"]',
  (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })) }, value)
const modulePicker = '.op-record-form button[aria-label^="Activity type ·"]'
const taskPicker = '.op-record-plan-choice'
// Opening and closing forms can both have zero height. A saved editor leaves the DOM.
const recordFormClosed = page => page.waitForFunction(() => !document.querySelector('.op-record-form'))
const saveRecord = async page => {
  await page.$eval('.op-record-form .mod-cta', el => el.click())
  await recordFormClosed(page)
}

test('browse one folder level at a time and keep past focus linked when its parent is renamed', async t => {
  const { page, vault } = await fixture(t, [], [], [])
  const parent = 'interview-preparation', path = parent + '/coding'
  await page.evaluate(async (parent, path) => {
    await app.vault.createFolder(parent)
    await app.vault.createFolder(path)
    await app.vault.create(path + '/Problems.md', '')
  }, parent, path)
  const folders = () => page.$$eval('.op-module-folder', els => els.map(el => el.title))
  const enter = path => page.locator('.op-module-folder[title="' + path + '"]').click()
  const current = () => page.$eval('.op-path-trail [aria-current]', el => el.title)
  const use = '.op-path-use'
  await openModulePicker(page)
  assert.equal(await current(), '/')
  assert.deepEqual(await folders(), [parent, 'Reading', 'Research', 'Writing'])
  await page.locator(use).click()
  assert.equal(await page.$eval('.op-module-budget strong', el => el.textContent), await page.evaluate(() => app.vault.getName()))
  await page.locator('.op-module-budget button[type=button]').click()
  await enter(parent)
  assert.deepEqual(await folders(), [path])
  assert.equal(await current(), parent)
  await page.locator('.op-path-trail button[title="/"]').click()
  await enter(parent)
  await enter(path)
  assert.deepEqual(await folders(), [])
  assert.equal(await current(), path)
  assert.equal(await page.$('.op-module-budget'), null)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) await (await page.$('.op-plan-picker .prompt')).screenshot({
    path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'module-folder.png'),
  })
  await page.focus(use)
  await page.keyboard.press('Enter')
  await page.focus('.op-module-budget input[type=number]')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-plan-picker', { hidden: true })
  await settled(page)
  const [added] = await rows(page)
  assert.equal(added.folder, path)
  assert.equal('moduleFolders' in (await read(page)).settings, false)
  await page.evaluate(async path => { await app.vault.createFolder(path + '/Practice') }, path)
  await openModulePicker(page)
  await enter(parent)
  await enter(path)
  assert.equal(await page.$eval(use, el => el.disabled), true)
  await enter(path + '/Practice')
  assert.equal(await page.$eval(use, el => el.disabled), false)
  await page.keyboard.press('Escape')
  await page.evaluate(async id => {
    const plugin = app.plugins.plugins['open-pomodoro']
    await plugin.run({ type: 'start-focus', id: 'session', taskId: id, minutes: 25 })
    window.plannerTestTime += 25 * 60000
    await plugin.run({ type: 'stop-focus', id: 'session', breakId: 'rest' })
  }, added.id)
  await confirmRound(page)
  const tomorrow = now + 24 * 60 * MINUTE
  await openPlanner(page, vault, 'en', tomorrow)
  await page.evaluate(async parent => app.fileManager.renameFile(app.vault.getFolderByPath(parent), 'interview-prep'), parent)
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.records[0]?.folder === 'interview-prep/coding')
  await openPlanner(page, vault, 'en', tomorrow)
  const saved = await read(page)
  assert.equal('moduleFolders' in (await read(page)).settings, false)
  assert.equal(saved.days[day][0].folder, 'interview-prep/coding')
  const focus = saved.records.find(record => record.id === 'session')
  assert.deepEqual([focus.folder, focus.taskId, focus.end - focus.start], ['interview-prep/coding', added.id, 25 * MINUTE])
})

test('the root module shows the vault name but keeps / through planning, focus and history', async t => {
  const { page, vault } = await fixture(t, [], [], [])
  const name = await page.evaluate(() => app.vault.getName())
  const text = selector => page.$eval(selector, el => el.textContent)
  await openModulePicker(page)
  assert.equal(await text('.op-path-trail [title="/"]'), name)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) await (await page.$('.op-plan-picker .prompt')).screenshot({
    path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'vault-name.png'),
  })
  await page.locator('.op-path-use').click()
  await page.locator('.op-module-budget button[type=submit]').click()
  await page.waitForSelector('.op-module-line .op-task-title')
  assert.equal(await text('.op-module-line .op-task-title'), name)
  assert.equal('moduleFolders' in (await read(page)).settings, false)
  assert.equal((await rows(page))[0].folder, '/')
  await click(page, 'now-main')
  await page.waitForSelector('.op-running-record')
  assert.equal((await read(page)).timer.folder, '/')
  assert.equal(await text('.op-now-title'), name)
  assert.equal(await text('.op-running-record .op-record-title'), 'Focus · ' + name)
  assert.equal(await page.$eval('.op-status', el => el.ariaLabel), name)
  await page.evaluate(async () => {
    const plugin = app.plugins.plugins['open-pomodoro']
    window.plannerTestTime += 25 * 60000
    await plugin.run({ type: 'stop-focus', id: plugin.store.state.timer.id, breakId: 'rest' })
  })
  await confirmRound(page)
  const [saved] = (await read(page)).records
  assert.equal(saved.folder, '/')
  await openPlanner(page, vault, 'zh', now + 24 * 60 * MINUTE)
  await page.evaluate(day => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(day), day)
  await openHistoryTimeline(page)
  assert.equal(await text('.op-module-link'), name)
  await page.locator('.op-module-link').click()
  assert.equal(await text('.op-module-records li .op-review-title'), name)
  assert.deepEqual((await read(page)).records.find(row => row.id === saved.id), saved)
})

test('an empty legacy folder list cannot hide today’s plan, focus or checklist on upgrade', async t => {
  const folder = 'Writing/Sources'
  const task = child('Review', true)
  const writing = module(folder, 45, [task])
  const { page, vault } = await fixture(t, [writing, module('Reading', 30)], [record('session', writing, 15, task)])
  const before = await read(page)
  before.settings.moduleFolders = []
  before.settings.carryDay = day
  const { children, ...reading } = module('Reading', 30)
  before.defaults[day] = [reading]
  await page.evaluate(state => app.plugins.plugins['open-pomodoro'].saveData(state), before)
  await openPlanner(page, vault, 'en', now)
  assert.deepEqual(await order(page), [folder, 'Reading'])
  await budget(page, '1h 15m', '15m')
  await openModulePicker(page)
  await page.locator('.op-module-folder[title="Writing"]').click()
  await page.locator('.op-module-folder[title="Writing/Sources"]').click()
  assert.equal(await page.$eval('.op-path-use', el => el.disabled), true)
  await page.keyboard.press('Escape')
  await run(page, { type: 'start-focus', id: 'round', taskId: folder, minutes: 25 })
  await openPlanner(page, vault, 'en', now)
  const saved = await read(page)
  assert.equal(saved.timer.taskId, folder)
  assert.equal('moduleFolders' in saved.settings, false)
  assert.equal(saved.settings.carryDay, day)
  assert.deepEqual(saved.days, before.days)
  assert.deepEqual(saved.defaults, before.defaults)
  assert.deepEqual(saved.records, before.records)
  await run(page, { type: 'discard-focus', id: 'round' })
  await openPlanner(page, vault, 'en', now + 24 * 60 * MINUTE)
  await page.evaluate(day => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(day), day)
  await page.waitForSelector(key('expand-' + folder))
  assert.deepEqual((await read(page)).days[day], before.days[day])
})

test('a restored folder follows manual queue order after another module had a turn', async t => {
  const { page } = await fixture(t, [module('Research', 60), module('Reading', 60)], [], ['Reading'])
  await page.evaluate(() => app.vault.delete(app.vault.getFolderByPath('Research'), true))
  await page.waitForSelector('.op-folder-missing')
  await run(page, { type: 'start-focus', id: 'reading', taskId: 'Reading', minutes: 25 })
  await page.evaluate(() => { window.plannerTestTime += 25 * 60000 })
  await run(page, { type: 'stop-focus', id: 'reading', breakId: 'rest' })
  await confirmRound(page)
  await run(page, { type: 'end-break', id: 'rest' })
  await page.evaluate(() => app.vault.createFolder('Research'))
  await page.waitForSelector('.op-folder-missing', { hidden: true })
  await settled(page)
  assert.deepEqual(await order(page), ['Reading', 'Research'])
  await editMode(page, true)
  await page.focus(key('grip-Research'))
  await page.keyboard.press('ArrowUp')
  await settled(page)
  assert.deepEqual(await order(page), ['Research', 'Reading'])
  await editMode(page, false)
  assert.equal(await page.$eval('.op-now-title', el => el.textContent), 'Research')
  await run(page, { type: 'refresh-module-availability' })
  assert.deepEqual(await order(page), ['Research', 'Reading'])
})

test('planning a note uses its parent folder once even with an empty plan', async t => {
  const { page } = await fixture(t, [])
  await page.evaluate(async () => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const note = await app.vault.create('Writing/Sources/Example.md', '')
    await plugin.planNote(note)
    await plugin.planNote(note.parent)
  })
  const planned = await rows(page)
  assert.deepEqual(planned.map(row => row.folder), ['Writing/Sources'])
  assert.equal('moduleFolders' in (await read(page)).settings, false)
  await run(page, { type: 'start-focus', id: 'shortcut', taskId: planned[0].id, minutes: 25 })
  assert.equal((await read(page)).timer.folder, 'Writing/Sources')
})

test('a folder removed during selection cannot be added as a new plan row', async t => {
  const { page } = await fixture(t, [])
  const action = { type: 'save-plan', day, basis: planBasis(await read(page), day), rows: [module('Research', 60)] }
  await page.evaluate(() => app.vault.delete(app.vault.getFolderByPath('Research'), true))
  await assert.rejects(run(page, action), /existing folder/)
  assert.deepEqual(await rows(page), [])
})

test('Enter after the budget field loses focus submits once without choosing a hidden module', async t => {
  const { page } = await fixture(t, [])
  await openModulePicker(page)
  await page.locator('.op-module-other').click()
  await page.type('.op-module-budget input[type=text]', 'Email')
  await page.locator('.op-module-budget input[type=number]').fill('40')
  await page.click('.op-module-budget strong')
  await page.keyboard.press('Enter')
  assert.equal(await page.$('.op-module-budget'), null)
  await settled(page)
  assert.deepEqual((await rows(page)).map(row => [row.folder, row.title, row.estimate]), [[null, 'Email', 40]])
})

test('reuse a historical Other from the module picker with a fresh budget and checklist', async t => {
  const previous = { ...module('Email', 60, [child('Old task', true)]), day: earlier, title: 'Writing' }
  const { page, vault } = await fixture(t, [previous], [], ['Writing'], Date.parse(earlier + 'T12:00Z'))
  await openPlanner(page, vault, 'en', now)
  await openModulePicker(page)
  const choice = '.op-plan-picker .suggestion-item[title="Writing"]'
  await page.waitForSelector(choice, { visible: true })
  assert.deepEqual(await page.$$eval(choice, els => els.map(el => el.textContent)), ['Writing', 'WritingHistory'])
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) await (await page.$('.op-plan-picker .prompt')).screenshot({
    path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'reuse-other-module.png'),
  })
  await page.type('.op-plan-picker .prompt-input', 'Writ')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-module-budget input[type=number]', { visible: true })
  assert.equal(await page.$('.op-module-budget input[type=text]'), null)
  await page.locator('.op-module-budget input[type=number]').fill('35')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-plan-picker', { hidden: true })
  await settled(page)
  const [added] = await rows(page)
  assert.notEqual(added.id, previous.id)
  assert.deepEqual([added.title, added.folder, added.estimate, added.children ?? [], added.completedAt],
    ['Writing', null, 35, [], null])
  assert.deepEqual((await read(page)).days[earlier], [previous])
  await openModulePicker(page)
  await page.waitForSelector(choice, { visible: true })
  assert.deepEqual(await page.$$eval(choice, els => els.map(el => el.textContent)), ['Writing'])
})

test('group module suggestions and reveal removal only on hovered or focused History rows', async t => {
  const previous = ['Writing', 'Calls', 'Exam review', 'Weekly planning'].map(title =>
    ({ ...module('Email', 30), id: 'old-' + title, title, day: earlier }))
  const { page, vault } = await fixture(t, previous, [], ['Writing', 'Research'], Date.parse(earlier + 'T12:00Z'))
  await openPlanner(page, vault, 'en', now)
  await page.mouse.move(0, 0)
  await openModulePicker(page)
  const input = '.op-plan-picker .prompt-input'
  const remove = '.op-module-history-remove'
  const suggestions = () => page.$$eval('.op-plan-picker .suggestion-item', els =>
    els.map(el => [el.textContent, getComputedStyle(el).borderTopWidth]))
  const visibleButtons = () => page.$$eval(remove, els => els.filter(el => getComputedStyle(el).opacity === '1').map(el => el.ariaLabel))
  await page.waitForSelector(remove, { visible: true })
  assert.deepEqual(await suggestions(), [
    ['Reading', '0px'], ['Research', '0px'], ['Writing', '0px'],
    ['WritingHistory', '1px'], ['CallsHistory', '0px'], ['Exam reviewHistory', '0px'], ['Weekly planningHistory', '0px'],
    ['Other', '1px'],
  ])
  assert.deepEqual(await visibleButtons(), [])
  await page.hover('.op-module-history[title="Calls"]')
  assert.deepEqual(await visibleButtons(), ['Remove from history · Calls'])
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) await (await page.$('.op-plan-picker .prompt')).screenshot({
    path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'module-suggestions.png'),
  })
  await page.type(input, 'Writ')
  await page.waitForSelector('.op-module-history[title="Calls"]', { hidden: true })
  assert.deepEqual(await suggestions(), [['WritingHistory', '0px'], ['Writing', '1px']])
  await page.hover('.op-module-history')
  await page.locator(remove + '[aria-label="Remove from history · Writing"]').click()
  await page.waitForSelector(remove, { hidden: true })
  assert.equal(await page.$('.op-module-budget'), null)
  assert.equal(await page.$eval(input, el => el.value), 'Writ')
  assert.deepEqual(await suggestions(), [['Writing', '0px']])
  await page.keyboard.press('Escape')
  await openPlanner(page, vault, 'en', now)
  assert.deepEqual((await read(page)).days[earlier], previous)
  await page.mouse.move(0, 0)
  await openModulePicker(page)
  await page.waitForSelector(remove, { visible: true })
  assert.deepEqual(await page.$$eval('.op-module-history', els => els.map(el => el.title)), ['Calls', 'Exam review', 'Weekly planning'])
  await page.focus(remove)
  assert.deepEqual(await visibleButtons(), ['Remove from history · Calls'])
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-module-history[title="Calls"]', { hidden: true })
  assert.equal(await page.$('.op-module-budget'), null)
  assert.deepEqual((await read(page)).days[earlier], previous)
})

test('folder batches keep selection order across searches, commit once, and leave the module budget intact', async t => {
  const { page } = await fixture(t, [], [], ['Coding', 'Project-Deep-Dive'])
  const coding = await addModule(page, 'Coding', 250)
  await budget(page, '4h 10m')
  const deep = await addModule(page, 'Project-Deep-Dive', 180)
  await budget(page, '7h 10m')
  const names = ['0039 Combination Sum', '0040 Combination Sum II', '0057 Insert Interval',
    ...Array.from({ length: 7 }, (_, i) => 'Extra ' + (i + 1) + ' with a long filename to review')]
  const paths = names.map(name => 'Coding/' + name + '.md')
  await page.evaluate(async paths => { for (const path of paths) await app.vault.create(path, '') }, paths)
  const result = path => '.op-path-result[data-path="' + path + '"]'
  const search = async (query, path) => {
    await page.locator('.op-batch-picker .prompt-input').fill(query)
    await page.waitForSelector(result(path), { visible: true })
  }
  // Opening another module keeps Coding visible.
  assert.equal(await page.$eval(key('expand-' + coding), el => el.getAttribute('aria-expanded')), 'true')
  assert.equal(await page.$eval(key('expand-' + deep), el => el.getAttribute('aria-expanded')), 'true')
  await addTasks(page, coding)
  await search('Sum', paths[0])
  for (const path of paths.slice(0, 2)) await page.locator(result(path)).click()
  await search('Interval', paths[2])
  assert.equal(await page.$eval('.op-batch-footer summary', el => el.textContent), '2 selected')
  await page.focus('.op-batch-picker .prompt-input'); await page.keyboard.press('Enter')
  await search('Sum', paths[1])
  for (const path of paths.slice(0, 2)) assert.equal(await page.$eval(result(path) + ' [role=checkbox]', el => el.ariaChecked), 'true')
  assert.equal(await page.$eval('.op-batch-footer details', el => el.open), false)
  await page.locator('.op-batch-footer summary').click()
  await page.locator('.op-batch-footer button[aria-label="Remove · ' + paths[0] + '"]').click()
  assert.equal(await page.$eval(result(paths[0]) + ' [role=checkbox]', el => el.ariaChecked), 'false')
  await page.keyboard.press('Escape')
  assert.deepEqual((await rows(page))[0].children ?? [], [])
  await page.setViewport({ width: 530, height: 900 })
  await page.$eval('.op-view', el => { el.style.width = '360px' })
  await addTasks(page, coding)
  const ordered = [paths[2], paths[0], paths[1], ...paths.slice(3).reverse()]
  for (const path of ordered) {
    await search(path, path)
    await page.focus('.op-batch-picker .prompt-input')
    await page.keyboard.press('Enter')
  }
  assert.deepEqual((await rows(page))[0].children ?? [], [])
  assert.equal(await page.$eval('.op-batch-submit', el => el.textContent), 'Add to Coding (10)')
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.down(modifier); await page.keyboard.press('Enter'); await page.keyboard.up(modifier)
  await page.waitForSelector('.op-batch-picker', { hidden: true })
  await settled(page)
  const tasks = (await rows(page))[0].children
  assert.deepEqual(tasks.map(task => task.path), ordered)
  assert.equal(await page.$eval(key('remove-' + tasks[0].id), el => el.ariaLabel), 'Remove task · ' + tasks[0].title)
  await click(page, 'remove-' + tasks.at(-1).id)
  assert.equal(await page.$(key('plan-undo')), null)
  assert.deepEqual((await rows(page))[0].children.map(task => task.path), ordered.slice(0, -1))
  await addTasks(page, coding)
  await search('Interval', paths[2])
  assert.match(await page.$eval(result(paths[2]), el => el.textContent), /Already in plan/)
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.op-batch-submit', el => el.disabled), true)
  await page.keyboard.press('Escape')
  await budget(page, '7h 10m')
  await click(page, 'expand-' + deep)
  await click(page, 'add-task-' + deep)
  await page.keyboard.type('Outline next steps')
  await page.keyboard.press('Enter')
  await editMode(page, false)
  await page.waitForFunction((day, deep) => app.plugins.plugins['open-pomodoro'].store.state.days[day]
    .find(row => row.id === deep).children?.length === 1, {}, day, deep)
  await click(page, 'now-main')
  await page.waitForSelector('.op-now[data-face="focus"]')
  const { timer } = await read(page)
  assert.equal(timer.taskId, coding)
  assert.equal(timer.planTask, undefined)
})

for (const matches of [true, false]) test('Enter activates focused batch controls with ' + (matches ? 'a highlighted result' : 'no search results'), async t => {
  const { page } = await fixture(t, [module('Writing', 60)])
  const draft = 'Writing/Draft.md'
  await page.evaluate(path => app.vault.create(path, '').then(() => {}), draft)
  await addTasks(page, 'Writing')
  await page.locator('.op-path-result[data-path="' + draft + '"]').click()
  const input = '.op-batch-picker .prompt-input'
  await page.locator(input).fill('Chapter 3')
  await page.waitForSelector('.op-path-result[data-path="' + outline + '"]')
  await page.focus(input)
  await page.keyboard.press('Enter')
  if (!matches) {
    await page.locator(input).fill('no such note')
    await page.waitForSelector('.op-path-result', { hidden: true })
  }
  const activate = async selector => {
    await page.focus(selector)
    await page.keyboard.press('Enter')
  }
  await activate('.op-batch-footer summary')
  assert.equal(await page.$eval('.op-batch-footer details', el => el.open), true)
  await activate('.op-batch-footer button[aria-label="Remove · ' + draft + '"]')
  assert.equal(await page.$eval('.op-batch-footer summary', el => el.textContent), '1 selected')
  assert.ok(await page.$('.op-batch-footer summary:focus'))
  if (matches) {
    await activate('.op-batch-footer button[aria-label="Remove · ' + outline + '"]')
    assert.ok(await page.$(input + ':focus'))
    assert.ok(await page.$('.op-batch-single:not([hidden])'))
    await page.keyboard.press('Enter')
    assert.equal(await page.$eval('.op-batch-footer summary', el => el.textContent), '1 selected')
  }
  await activate('.op-batch-submit')
  await page.waitForSelector('.op-batch-picker', { hidden: true })
  await settled(page)
  assert.deepEqual((await rows(page))[0].children.map(task => task.path), [outline])
})

test('an open batch follows renamed notes and discards removed, moved or concurrently planned selections', async t => {
  const { page } = await fixture(t, [module('Writing', 90, [child('already-planned', false, 25, outline)])])
  const names = ['draft', 'gone', 'outside', 'synced', 'keep'].map(stem => 'Writing/' + stem + '.md')
  const [draft, gone, outside, synced, keep] = names
  await page.evaluate(async paths => { for (const path of paths) await app.vault.create(path, '') }, names)
  await addTasks(page, 'Writing')
  const result = path => '.op-path-result[data-path="' + path + '"]'
  for (const path of names) await page.locator(result(path)).click()

  await page.evaluate(async ({ outline, draft, gone, outside, synced, day }) => {
    const rename = (from, to) => app.fileManager.renameFile(app.vault.getFileByPath(from), to)
    await rename(outline, 'Writing/existing-renamed.md')
    await rename(draft, 'Writing/draft-renamed.md')
    await rename(outside, 'Research/outside.md')
    await app.vault.delete(app.vault.getFileByPath(gone))
    await app.vault.create(gone, '')
    const plugin = app.plugins.plugins['open-pomodoro']
    const state = structuredClone(plugin.store.state)
    state.days[day][0].estimate = 120
    state.days[day][0].children.push({ id: 'from-sync', title: 'Synced task', path: synced, done: false })
    await plugin.store.replace(state)
  }, { outline, draft, gone, outside, synced, day })
  await page.waitForFunction(() => document.querySelector('.op-batch-footer summary')?.textContent === '2 selected')
  await page.evaluate(async path => {
    await app.vault.delete(app.vault.getFileByPath(path))
    await app.vault.create(path, '')
  }, synced)
  await page.locator('.op-batch-picker .prompt-input').fill('synced')
  await page.waitForFunction(path => document.querySelector('[data-path="' + path + '"]')?.textContent.includes('Already in plan'), {}, synced)
  await page.$eval('.op-batch-picker .prompt-input', input => input.select())
  await page.keyboard.press('Backspace')
  await page.waitForSelector(result(gone))
  const renamed = 'Writing/draft-renamed.md'
  for (const path of ['Writing/existing-renamed.md', synced]) {
    assert.match(await page.$eval(result(path), el => el.textContent), /Already in plan/)
  }
  assert.equal(await page.$eval(result(gone) + ' [role=checkbox]', el => el.ariaChecked), 'false')
  await page.locator(result(renamed)).click()
  assert.equal(await page.$eval('.op-batch-footer summary', el => el.textContent), '1 selected')
  await page.locator(result(renamed)).click()
  await page.locator('.op-batch-submit').click()
  await settled(page)
  const [writing] = await rows(page)
  assert.equal(writing.estimate, 120)
  assert.deepEqual(writing.children.map(task => task.path), ['Writing/existing-renamed.md', synced, keep, renamed])
  assert.equal(writing.children[1].id, 'from-sync')
})

test('missing folders keep their visible budget while another module is edited', async t => {
  const { page } = await fixture(t, [module('Reading', 30), module('Absent folder', 60)])
  await budget(page, '1h 30m')
  assert.deepEqual(await order(page), ['Reading', 'Absent folder'])
  assert.equal(await page.$eval('.op-folder-missing', el => el.textContent), 'Missing folder')
  await setTarget(page, 'Reading', 45)
  await budget(page, '1h 45m')
  assert.deepEqual((await rows(page)).map(row => row.estimate), [45, 60])
  const saved = await rows(page)
  await editMode(page, true)
  await click(page, 'delete-Absent folder')
  await page.locator(key('removal-undo')).click()
  await page.waitForSelector('.op-folder-missing')
  assert.deepEqual(await rows(page), saved)
})

const acceptanceDay = '2026-12-10'
const onAcceptanceDay = clock => Date.parse(acceptanceDay + 'T' + clock + 'Z')
const acceptanceFolders = ['Coding', 'Project-Deep-Dive']
const headBudget = '2h 40m'

for (const scenario of ['planned break', 'full overtime', 'discard', 'edit then discard', 'budget floor', 'overlap and missing folders']) {
  test('live focus against the daily plan · ' + scenario, async t => {
    const ten = onAcceptanceDay('10:00')
    const coding = { ...module('Coding', 100, [child('0039'), child('0057')]), day: acceptanceDay }
    const deep = { ...module('Project-Deep-Dive', 60), day: acceptanceDay }
    const focus = (id, from, to) => ({ ...record(id, coding, 1), planDay: acceptanceDay, start: onAcceptanceDay(from), end: onAcceptanceDay(to) })
    const overlap = scenario === 'overlap and missing folders', floor = scenario === 'budget floor'
    const records = overlap ? [focus('one', '09:30', '09:50'), focus('two', '09:40', '10:00')]
      : floor ? [focus('ninety', '08:30', '10:00')] : []
    const { page, vault } = await fixture(t, [coding, deep], records, acceptanceFolders, ten)
    await run(page, { type: 'set-focus-hours', day: acceptanceDay, hours: { start: '08:00', end: '12:30' } })
    const expect = (focus, total = headBudget) => budget(page, total, focus)
    if (overlap) {
      await expect('30m')
      assert.match(await page.$eval('.op-plan-module[data-sort-id=Coding] .op-plan-amount', el => el.textContent), /30 \/ 100/)
      await page.evaluate(() => app.vault.delete(app.vault.getFolderByPath('Project-Deep-Dive'), true))
      await page.waitForSelector('.op-folder-missing')
      await expect('30m')
      assert.deepEqual(await order(page), acceptanceFolders)
      await page.evaluate(() => app.vault.createFolder('Project-Deep-Dive'))
      await page.waitForSelector('.op-folder-missing', { hidden: true })
      await expect('30m')
      assert.deepEqual(await order(page), acceptanceFolders)
      return
    }
    await expect(floor ? '1h 30m' : '0m')
    await click(page, 'now-main')
    await page.waitForSelector('.op-now[data-face=focus]')
    const { id } = (await read(page)).timer
    const time = clock => page.evaluate(now => {
      window.plannerTestTime = now
      app.plugins.plugins['open-pomodoro'].tick()
    }, onAcceptanceDay(clock))
    if (scenario === 'edit then discard') { await time('10:05'); await setTarget(page, 'Coding', 120) }
    await time('10:10')
    const edited = scenario === 'edit then discard'
    await expect(floor ? '1h 40m' : '10m', edited ? '3h' : headBudget)
    const discard = scenario.includes('discard')
    const full = scenario === 'full overtime'
    if (discard) {
      await run(page, { type: 'discard-focus', id })
    } else {
      await time('10:32')
      await expect(floor ? '1h 40m' : '32m')
      if (floor) assert.equal(await page.$eval('.op-actual-total', el => el.textContent), '2h2m')
      await run(page, full ? { type: 'add-overtime', id, breakId: 'break' } : { type: 'start-break', focusId: id, id: 'break' })
      await confirmRound(page)
    }
    // Recording only the planned 25 minutes leaves the overtime out of today's focus.
    const check = () => expect(floor ? '1h 40m' : discard ? '0m' : full ? '32m' : '25m', edited ? '3h' : headBudget)
    await check()
    await openPlanner(page, vault, 'en', onAcceptanceDay(discard ? '10:10' : '10:32'))
    await check()
    if (floor) { await editMode(page, true); assert.ok(await page.$(key('grip-Coding'))) }
  })
}

test('single and batch pickers distinguish matching note names, and keep legacy duplicate identities', async t => {
  const folder = 'Coding', when = onAcceptanceDay('10:00')
  const existing = 'Coding/0039.md', array = 'Coding/Array/0001 Two Sum.md', hash = 'Coding/Hash/0001 Two Sum.md', nested = 'Coding/Hash/0088.md'
  const first = child('first-0039', false, 15, existing), second = child('second-0039', true, 10, existing)
  const coding = { ...module(folder, 25, [first, second]), day: acceptanceDay }
  const oldRecord = { ...record('previous', coding, 15), planDay: acceptanceDay, start: when - 15*MINUTE, end: when, planTask: { id: second.id, title: second.title } }
  const { page, vault } = await fixture(t, [coding], [oldRecord], acceptanceFolders, when, 9)
  await page.evaluate(async files => {
    for (const path of ['Coding/Array', 'Coding/Hash']) await app.vault.createFolder(path)
    for (const path of files) await app.vault.create(path, '')
  }, [existing, array, hash, nested])
  await openPlanner(page, vault, 'en', when)
  const result = path => '.op-path-result[data-path="' + path + '"]'
  const current = async () => (await read(page)).days[acceptanceDay][0].children
  assert.deepEqual((await current()).map(task => [task.id, task.done]), [[first.id, false], [second.id, true]])
  assert.deepEqual((await read(page)).records[0].tasks, [{ id: second.id, title: second.title }])
  const open = () => addTasks(page, 'Coding')
  await open()
  assert.match(await page.$eval(result(existing), el => el.textContent), /Already in plan/)
  await page.click(result(existing))
  assert.equal(await page.$eval('.op-batch-submit', el => el.disabled), true)
  await page.click(result('Coding/Array'))
  await page.focus('.op-path-use')
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.op-path-use', el => el.ariaPressed), 'true')
  await page.click(result(array))
  await page.locator('.op-path-trail button').click()
  await page.locator('.prompt-input').fill('Two Sum')
  for (const [path, context] of [[array, 'Array/0001 Two Sum.md'], [hash, 'Hash/0001 Two Sum.md']])
    assert.equal(await page.$eval(result(path) + ' .op-path-context', el => el.textContent), context)
  await page.click(result(hash))
  await page.locator('.op-batch-footer summary').click()
  assert.deepEqual(await page.$$eval('.op-batch-footer li > span', els => els.map(el => el.textContent)),
    ['Array','Array/0001 Two Sum.md','Hash/0001 Two Sum.md'])
  await page.click('.op-batch-submit')
  await settled(page)
  await editMode(page, false)
  await openPlanner(page, vault, 'en', when)
  assert.deepEqual((await current()).map(task => task.path), [existing, 'Coding/Array', array, hash, existing])
  await open()
  await page.click(result('Coding/Array'))
  assert.equal(await page.$eval('.op-path-use', el => el.disabled), true)
  assert.ok(await page.$(result(array)))
  assert.equal(await page.$eval('.op-batch-submit', el => el.disabled), true)
  await page.keyboard.press('Escape')
  const single = async () => { await open(); await switchToSingle(page) }
  await single()
  assert.match(await page.$eval(result(existing), el => el.textContent), /Already in plan/)
  await page.click(result(existing))
  assert.ok(await page.$('.op-path-picker'))
  assert.equal((await current()).length, 5)
  await page.click(result('Coding/Hash')); await page.click(result(nested))
  await settled(page)
  for (let i = 0; i < 2; i++) {
    await click(page, 'add-task-Coding')
    await page.keyboard.type('Read notes')
    await page.keyboard.press('Enter')
    await settled(page)
    await single()
    await page.click(result('Coding/Array')); await page.click('.op-path-use')
    await settled(page)
  }
  await editMode(page, false)
  assert.deepEqual((await current()).map(task => task.path ?? task.title),
    [existing, 'Coding/Array', array, hash, nested, 'Read notes', 'Coding/Array', 'Read notes', 'Coding/Array', existing])
})

test('relinking a legacy task without a saved path keeps its edited note and exposes the planned file', async t => {
  const item = child('Outline', true, 25, outline)
  const writing = module('Writing', 25, [item])
  const legacy = { ...record('previous', writing, 25), planTask: { id: item.id, title: item.title } }
  const { page } = await fixture(t, [writing], [legacy], ['Writing'], now, 9)
  await click(page, 'record-previous')
  assert.equal(await page.$eval('.op-task-entry button.op-session-title', el => el.title), outline)
  await page.locator('.op-edit-task-note').click()
  await page.locator('.op-assignment-comment').fill('Revised outline')
  await page.locator('.op-task-entry .op-task-action').click()
  await page.locator('.op-plan-candidates > summary').click()
  await page.locator('.op-task-candidate .op-task-action').click()
  assert.equal(await page.$eval('.op-assignment-comment', el => el.value), 'Revised outline')
  await saveRecord(page)
  const saved = await read(page)
  assert.deepEqual(saved.records[0].tasks, [{ id: item.id, title: item.title, path: outline, comment: 'Revised outline' }])
  assert.deepEqual(saved.days[day][0].children, [item])
})

test('relinking a renamed session file from the folder restores the draft note and original ID', async t => {
  const writing = module('Writing', 25, [])
  const file = { id: 'file:Writing/Old.md', path: outline, title: 'Chapter 3 outline.md', standalone: true }
  const { page } = await fixture(t, [writing], [{ ...record('previous', writing, 25), tasks: [file] }])
  await click(page, 'record-previous')
  await page.locator('.op-edit-task-note').click()
  await page.locator('.op-assignment-comment').fill('Revised chapter')
  await page.locator('.op-task-entry .op-task-action').click()
  await page.locator('.op-add-task-file').click()
  await page.locator('.op-path-result[data-path="' + outline + '"]').click()
  assert.equal(await page.$eval('.op-assignment-comment', el => el.value), 'Revised chapter')
  await saveRecord(page)
  assert.deepEqual((await read(page)).records[0].tasks, [{ ...file, comment: 'Revised chapter' }])
})

test('a module can start with a zero budget and can later be given a budget inline', async t => {
  const { page } = await fixture(t, [])
  const id = await addModule(page, 'Reading', 0)
  await budget(page, '0m')
  assert.match(await page.$eval('.op-plan-module[data-sort-id="' + id + '"] .op-plan-amount', el => el.textContent), /^0 \/ 0mNo target$/)
  assert.equal((await rows(page))[0].estimate, 0)
  await setTarget(page, id, 1440)
  await budget(page, '24h')
})

test('Edit plan reveals aligned, persistent row tools and only the selected editor', async t => {
  const { page } = await fixture(t, [module('Writing', 60, [child('Chapter 3'), child('Notes', true)]), module('Email', 30)])
  await page.setViewport({ width: 1440, height: 960 })
  const add = key('add-task-Writing')
  await expand(page, 'Writing')
  assert.equal(await page.$('.op-grip, .op-plan-add-task, .op-edit-item, .op-plan-remove, .op-add-lesson, .op-plan-delete'), null)
  assert.ok(await page.$('.op-item-start'))
  await editMode(page, true)
  assert.equal(await page.$('.op-composer, .op-item-start'), null)
  assert.equal((await page.$$('.op-plan-minutes')).length, 2)
  const columns = () => page.$$eval('.op-module-line > *', els => els.map(el => el.offsetLeft))
  const opacity = id => page.$eval(key('add-task-' + id), button => getComputedStyle(button).opacity)
  await page.hover('.op-plan-heading')
  await settled(page)
  const before = await columns()
  assert.equal(await opacity('Writing'), '1')
  await page.hover('.op-module-line .op-task-title')
  await settled(page)
  assert.equal(await opacity('Writing'), '1')
  assert.equal(await opacity('Email'), '1')
  assert.deepEqual(await columns(), before)
  assert.ok(await page.$('.op-budget + .op-item-actions > ' + add + ' + .op-edit-item + .op-plan-delete'))
  await click(page, 'edit-module-Email')
  assert.equal((await page.$$('.op-plan-minutes')).length, 2)
  await page.locator(key('module-name-Email')).fill('Inbox')
  await page.locator(key('minutes-Email')).fill('45')
  await click(page, 'save-module-Email')
  assert.deepEqual((await rows(page)).map(row => [row.title, row.estimate]), [['', 60], ['Inbox', 45]])
  await page.click(add)
  await settled(page)
  assert.ok(await page.$(key('expand-Writing') + '[aria-expanded=true]'))
  assert.ok(await page.$('.op-task-viewport > .op-child-add:first-child .op-composer:focus'))
  assert.ok(await page.$('.op-child-add + [data-sort-id="Chapter 3"] + [data-sort-id="Notes"][data-done="true"]'))
  assert.equal(await page.$eval('.op-child-add', el => [...el.querySelectorAll('button')].map(b => b.innerText.trim()).filter(Boolean).join(' ')), 'Add From folder')
  assert.ok(await page.$('.op-child-add .op-task-browse'))
  assert.match(await page.$eval('.op-recent-tasks', el => el.innerText), /Chapter 3 outline/)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$('.op-tasks')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'daily-plan-tasks.png') })
  }
  await page.hover('.op-plan-heading')
  await settled(page)
  assert.equal(await opacity('Writing'), '1')
  await page.keyboard.press('Escape')
  await settled(page)
  assert.ok(await page.$('.op-recent-tasks[hidden]'))
  await page.keyboard.press('Escape')
  assert.ok(await page.$(add + ':focus-visible'))
  assert.equal(await opacity('Writing'), '1')
  await page.keyboard.press('Enter')
  await settled(page)
  await page.keyboard.type('Draft')
  await page.hover(key('expand-Email'))
  await page.click(key('add-task-Email'))
  await settled(page)
  assert.ok(await page.$(key('browse-Email')))
  assert.ok(await page.$('[data-sort-id="Email"] .op-child-add .op-composer:focus'))
  await click(page, 'add-task-Writing')
  assert.equal(await page.$eval('.op-child-add .op-composer:focus', el => el.textContent), 'Draft')
})

test('folding or switching modules hides inline entry until explicitly reopened', async t => {
  const { page } = await fixture(t, [module('Writing', 60, [child('done', true)]), module('Email', 30)])
  const input = '.op-plan-task-entry .op-composer'
  await expand(page, 'Writing')
  await editMode(page, true)
  await click(page, 'add-task-Writing')
  await page.keyboard.type('First task')
  await page.keyboard.press('Enter')
  await settled(page)
  assert.ok(await page.$(input + ':focus'))
  await page.click(key('expand-Writing'))
  await expand(page, 'Writing')
  assert.equal(await page.$(input), null)
  assert.ok(await page.$('button' + key('add-task-Writing')))
  await click(page, 'add-task-Writing')
  await page.keyboard.type('Unfinished')
  await page.click(key('expand-Email'))
  await settled(page)
  await expand(page, 'Writing')
  assert.equal(await page.$(input), null)
  await click(page, 'add-task-Writing')
  assert.equal(await page.$eval(input + ':focus', el => el.textContent), 'Unfinished')
  await page.keyboard.press('Escape')
  await click(page, 'add-task-Writing')
  assert.equal(await page.$eval(input, el => el.textContent), '')
  assert.deepEqual((await rows(page))[0].children.map(task => task.title), ['First task', 'done'])
})

test('leaving inline entry closes it without swallowing the next click or losing the draft', async t => {
  const { page } = await fixture(t, [module('Writing', 60, [child('done', true)])])
  const input = '.op-plan-task-entry .op-composer'
  const closed = () => page.waitForSelector(input, { hidden: true })
  await expand(page, 'Writing')
  await editMode(page, true)
  await click(page, 'add-task-Writing')
  await page.keyboard.type('Draft')
  await page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.render())
  await settled(page)
  assert.equal(await page.$eval(input + ':focus', el => el.textContent), 'Draft')
  await page.keyboard.press('Tab')
  assert.ok(await page.$('.op-plan-task-entry button:focus'))
  // A long press on another action must still land after the composer closes.
  await page.click(key('edit-task-done'), { delay: 750 })
  await page.waitForSelector('.op-entry-cancel')
  await page.click('.op-entry-cancel')
  await closed()
  await settled(page)
  assert.equal((await rows(page))[0].children[0].done, true)
  await click(page, 'add-task-Writing')
  await page.focus(key('edit-task-done'))
  await closed()
  assert.ok(await page.$(key('edit-task-done') + ':focus'))
  await click(page, 'add-task-Writing')
  await page.click('.op-plan-heading')
  await closed()
  await click(page, 'add-task-Writing')
  assert.equal(await page.$eval(input + ':focus', el => el.textContent), 'Draft')
  assert.equal((await rows(page))[0].children.length, 1)
})

test('plain text stays unlinked, Enter continues entry and Add closes it', async t => {
  const { page, vault } = await fixture(t, [module('Writing', 60, [child('done', true)]), module('Email', 30)])
  await expand(page, 'Writing')
  const input = '.op-plan-task-entry .op-composer'
  const submit = '.op-plan-task-entry button.mod-cta'
  await editMode(page, true)
  await click(page, 'add-task-Writing')
  assert.equal(await page.$('.op-path-picker'), null)
  assert.ok(await page.$(input + ':focus'))
  await page.keyboard.type('  ')
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval(submit, el => el.disabled), true)
  await page.keyboard.type('整理读书笔记  ')
  await page.$eval(input, el => {
    for (const key of ['Enter', 'Escape']) el.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true }))
  })
  await settled(page)
  assert.deepEqual(await childOrder(page), ['done'])
  await click(page, 'browse-Writing')
  await click(page, 'more-folder-Writing')
  await page.waitForSelector('.op-batch-picker .prompt-input')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-batch-picker', { hidden: true })
  await page.waitForSelector('button' + key('add-task-Writing') + ':focus')
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal(await page.$eval(input, el => el.textContent.trim()), '整理读书笔记')
  await page.focus(input)
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal(await page.$eval(input + ':focus', el => el.textContent), '')
  await page.keyboard.type(outline)
  await page.click(submit)
  await settled(page)
  assert.equal(await page.$('.op-child-add'), null)
  assert.ok(await page.$(key('add-task-Writing') + ':focus'))
  await click(page, 'add-task-Writing')
  assert.equal(await page.$eval(input + ':focus', el => el.textContent), '')
  for (const width of [320, 360, 740]) {
    assert.ok(await page.$eval(input, (el, width) => {
      el.closest('.op-view').style.width = width + 'px'
      const line = el.closest('.op-child-add')
      return line.scrollWidth <= line.clientWidth && el.clientWidth >= 75
    }, width))
  }
  await page.keyboard.type('Discard me')
  await page.keyboard.press('Escape')
  assert.ok(await page.$('button' + key('add-task-Writing') + ':focus'))
  await expand(page, 'Email')
  assert.equal(await page.$(key('browse-Email')), null)
  await click(page, 'add-task-Email')
  assert.equal(await page.$eval(input, el => el.textContent), '')
  await editMode(page, false)
  await openPlanner(page, vault, 'en', now)
  assert.deepEqual((await rows(page))[0].children.map(({ title, path, done }) => [title, path, done]),
    [['整理读书笔记', null, false], [outline, null, false], ['done', null, true]])
})

test('adding to a long editable historical plan keeps the focused editor in view', async t => {
  const tasks = Array.from({ length: 60 }, (_, i) => child('item-' + i))
  const { page, vault } = await fixture(t, [module('Writing', 60, tasks)])
  await openPlanner(page, vault, 'en', now + 24 * 60 * MINUTE)
  await page.evaluate(day => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(day), day)
  await click(page, 'show-daily-plan')
  await editMode(page, true)
  await click(page, 'add-task-Writing')
  await page.keyboard.type('Next chapter')
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal((await rows(page))[0].children.at(-1).title, 'Next chapter')
  assert.ok(await page.$eval('.op-plan-task-entry .op-composer:focus', input => {
    const pane = input.closest('.op-view').getBoundingClientRect()
    const field = input.getBoundingClientRect()
    return field.top >= pane.top && field.bottom <= pane.bottom
  }))
})

test('a failed plan write keeps the staged task and minutes for retry', async t => {
  const { page } = await fixture(t, [module('Writing', 60)])
  await typeMinutes(page, 'Writing', 90)
  await click(page, 'add-task-Writing')
  await page.keyboard.type('Next chapter')
  await page.click('.op-plan-task-entry button.mod-cta')
  await settled(page)
  await page.evaluate(() => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const act = plugin.act
    plugin.act = async () => { plugin.act = act; return false }
  })
  await click(page, 'plan-edit')
  assert.equal(await editing(page), true)
  assert.equal(await page.$eval(key('minutes-Writing'), input => input.value), '90')
  assert.equal((await rows(page))[0].children[0].title, 'Next chapter')
  assert.equal((await read(page)).days[day][0].children?.length ?? 0, 0)
  await editMode(page, false)
  const saved = (await read(page)).days[day][0]
  assert.equal(saved.children[0].title, 'Next chapter')
  assert.equal(saved.estimate, 90)
})

test('inline targets, typed/file/folder tasks, persistent pointer and keyboard order, and cutoff', async t => {
  const { page, vault } = await fixture(t, [])
  const writing = await addModule(page, 'Writing', 90)
  const research = await addModule(page, 'Research')
  const email = await addModule(page, 'Other')
  const file = await addChild(page, writing, outline, 'file')
  const text = await addChild(page, writing, 'Draft the cover letter', 'text')
  const folder = await addChild(page, writing, 'Writing/Sources', 'folder')
  const target = async () => (await rows(page)).find(row => row.id === writing).estimate
  assert.equal(await target(), 90)
  await setTarget(page, writing, 40, 'Escape')
  assert.equal(await target(), 90)
  await setTarget(page, writing, 60, 'save')
  assert.equal(await target(), 60)
  await drag(page, text, file)
  await settled(page)
  await page.focus(key('grip-' + research)); await page.keyboard.press('ArrowUp')
  await page.waitForFunction(id => document.querySelector('.op-plan-module').dataset.sortId === id, {}, research)
  await editMode(page, false)
  await openPlanner(page, vault, 'en', now)
  await expand(page, writing)
  assert.deepEqual(await order(page), [research, writing, email])
  assert.deepEqual(await childOrder(page), [text, file, folder])
  assert.equal(await page.$eval('.op-task-viewport', el => el.scrollHeight > el.clientHeight), false)
  for (const id of [file, text, folder]) {
    await click(page, 'done-' + id)
    await page.waitForFunction(id => [...document.querySelectorAll('.op-child-line:not(.op-child-add)')].at(-1).dataset.sortId === id, {}, id)
  }
  assert.deepEqual(await order(page), [research, writing, email])
  await editMode(page, true)
  assert.ok(await page.$(key('grip-' + writing)))
  await editMode(page, false)
  assert.deepEqual(await childOrder(page), [file, text, folder])
  assert.equal(await page.$('.op-task-viewport > :not(.op-child-line)'), null)
  await click(page, 'done-' + text)
  assert.deepEqual(await childOrder(page), [text, file, folder])
  assert.equal(await page.$('.op-module-line.op-task-done'), null)
  const long = await addChild(page, writing, 'Draft the cover letter for the research fellowship and revise the final paragraph', 'text')
  await page.setViewport({ width: 530, height: 900 })
  await page.$eval('.op-view', el => { el.style.width = '360px' })
  assert.equal(await page.$eval('.op-view', el => el.getBoundingClientRect().width), 360)
  const fits = await page.$eval('.op-child-line[data-sort-id="' + long + '"]', line => {
    const pane = line.closest('.op-view').getBoundingClientRect()
    const label = line.querySelector('.op-plan-label')
    return [...line.children].filter(el => el.getClientRects().length).every(el => el.getBoundingClientRect().left >= pane.left && el.getBoundingClientRect().right <= pane.right)
      && label.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(label).lineHeight))
      && label.scrollWidth > label.clientWidth && label.title === label.textContent
  })
  assert.equal(fits, true)
  if (process.env.OPENPOMODORO_PLAN_SCREENSHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OPENPOMODORO_PLAN_SCREENSHOT })
  await page.evaluate(async day => {
    const plugin = app.plugins.plugins['open-pomodoro']
    await plugin.run({ type: 'set-focus-hours', day, hours: { start: '08:00', end: '12:01' } })
    window.plannerTestTime += 60000
    plugin.tick()
  }, day)
  assert.equal(await page.$(key('plan-add')), null)
  assert.equal(await page.$('.op-plan-add-task'), null)
  assert.equal(await page.$eval(key('done-' + text), el => el.disabled), true)
  // After cutoff the edit button stays in place, disabled.
  assert.equal(await page.$eval(key('plan-edit'), el => el.disabled), true)
})

test('running focus and elapsed time belong to the module before attribution', async t => {
  const title = 'Chapter 3 draft'
  const { page } = await fixture(t, [module('Writing', 60, [child(title)])])
  await click(page, 'now-main')
  await page.waitForSelector('.op-running-record')
  assert.equal(await page.$eval('.op-running-record .op-record-caption', el => el.textContent), 'Focus · Writing')
  await page.evaluate(() => {
    window.plannerTestTime += 15 * 60000
    app.plugins.plugins['open-pomodoro'].tick()
  })
  assert.equal(await page.$eval('.op-running-marker', el => el.textContent), '15m')
  assert.equal(await page.$eval('.op-plan-spent-number', el => el.textContent), '15')
  assert.equal(await page.$eval('.op-plan-delta', el => el.textContent), '45m left')
  await page.locator('.op-now-actions button:first-child').click()
  await page.waitForSelector('.op-round-tasks')
  const [record] = (await read(page)).records
  assert.deepEqual([record.taskId, record.tasks ?? [], record.end - record.start], ['Writing', [], 15 * MINUTE])
  assert.equal(await page.$eval('.op-round-tasks .op-task-action', el => el.value), title)
})

test('extra minutes stay in actual focus when two modules still have time remaining', async t => {
  const modules = [module('Reading', 120), module('Writing', 180), module('Research', 120), module('Coding', 90)]
  const folders = modules.map(row => row.folder)
  let start = now - 9 * 60 * MINUTE
  const records = [74, 150, 167.5, 92.5].map((minutes, i) => {
    const end = start + minutes * MINUTE
    const entry = { ...record('round-' + i, modules[i], minutes), start, end }
    start = end
    return entry
  })
  const { page, vault } = await fixture(t, modules, records, folders)
  await openPlanner(page, vault, 'zh', now)
  await budget(page, '8h 30m', '7h 14m')
  assert.equal(await page.$eval('.op-actual-total', el => el.textContent), '8h4m')
  assert.equal(await page.$eval('.op-goal-ring', el => el.textContent), '85%')
  assert.equal(await page.$eval('.op-plan-remaining-time', el => el.textContent), '还差 1 小时 16 分钟')
  assert.deepEqual(await page.$$eval('.op-plan-delta', els => els.map(el => el.textContent)),
    ['还差 46m', '还差 30m', '超出 47m', '超出 2m'])
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await page.setViewport({ width: 1240, height: 1000 })
    const clip = await page.evaluate(() => {
      const { x, y, width, height } = document.querySelector('.op-columns').getBoundingClientRect()
      return { x, y, width, height }
    })
    await page.screenshot({ clip, path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'capped-plan-progress.png') })
  }
})

test('plan rows keep long names and progress aligned as the card narrows', async t => {
  const name = 'Machine-Learning-System-Design'
  const modules = [module('Coding', 180), module(name, 120)]
  const focus = record('coding', modules[0], 158)
  const { page, vault } = await fixture(t, modules, [focus,
    { ...record('design', modules[1], 27), start: focus.end, end: focus.end + 27 * MINUTE },
  ], modules.map(row => row.folder))
  await openPlanner(page, vault, 'zh', now)
  await page.setViewport({ width: 1440, height: 960 })
  await settled(page)
  const measure = async width => {
    await page.$eval('.op-tasks', (card, width) => { card.style.width = width + 'px' }, width)
    if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
      const list = await page.$('.op-plan-modules')
      await list.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'plan-rows-' + width + '.png') })
    }
    return page.$$eval('.op-module-line', rows => rows.map(row => {
      const rect = selector => row.querySelector(selector).getBoundingClientRect()
      const title = row.querySelector('.op-task-title')
      const track = rect('.op-target-track')
      const parts = ['.op-task-title', '.op-plan-poms', '.op-plan-spent', '.op-target-track', '.op-plan-delta'].map(rect)
      return {
        height: row.offsetHeight, overflow: row.scrollWidth > row.clientWidth,
        clipped: title.scrollWidth > title.clientWidth, tooltip: title.title,
        columns: [rect('.op-plan-poms').left, rect('.op-plan-slash').left, track.left, rect('.op-plan-delta').right],
        centers: parts.map(r => r.top + r.height / 2 - row.getBoundingClientRect().top),
        track: track.width, deltaBelow: rect('.op-plan-delta').top >= rect('.op-plan-spent').bottom,
      }
    }))
  }
  const desktop = await measure(738)
  assert.equal(desktop.length, 2)
  assert.deepEqual(desktop[0].columns, desktop[1].columns)
  for (const row of desktop) {
    assert.ok(!row.clipped && !row.overflow && row.height >= 52 && row.height <= 56, JSON.stringify(row))
    assert.ok(row.centers.every(y => Math.abs(y - row.height / 2) < 1), JSON.stringify(row))
  }
  const medium = await measure(500)
  assert.ok(medium[1].track > 0 && medium[1].track < desktop[1].track)
  assert.ok(medium[1].deltaBelow && !medium[1].overflow)
  const narrow = await measure(320)
  assert.ok(narrow[1].clipped && !narrow[1].overflow && narrow[1].deltaBelow)
  assert.equal(narrow[1].tooltip, name)
  await editMode(page, true)
  await page.focus(key('grip-' + name))
  await page.keyboard.press('Tab')
  const focused = await page.$eval('.op-module-line:focus-within .op-task-title', el => ({
    name: el.textContent, tooltip: el.title, wrapping: getComputedStyle(el).whiteSpace,
  }))
  assert.deepEqual(focused, { name, tooltip: name, wrapping: 'nowrap' })
})

test('a very narrow plan keeps the custom module name and edit controls usable', async t => {
  const { page } = await fixture(t, [module('Email', 30)])
  await editMode(page, true)
  await page.$eval('.op-tasks', card => { card.style.width = '236px' })
  assert.ok(await page.$eval('.op-module-line', row => {
    const name = row.querySelector('.op-task-title')
    const actions = row.querySelector('.op-item-actions')
    return name.clientWidth > 0 && name.scrollWidth <= name.clientWidth && row.scrollWidth <= row.clientWidth
      && name.getBoundingClientRect().bottom <= actions.getBoundingClientRect().top
  }))
  await click(page, 'edit-module-Email')
  assert.ok(await page.$eval('.op-module-editor', row => row.scrollWidth <= row.clientWidth
    && row.querySelector('.op-module-name').clientWidth > 0 && row.querySelector('.op-plan-minutes').clientWidth > 0))
})

test('plan rows use regular text and align minute slashes across mixed digit counts', async t => {
  const writing = module('Writing', 60)
  const { page } = await fixture(t, [writing, module('Reading', 120), module('Research', 10080)],
    [record('focus', writing, 75)])
  assert.equal(await page.$eval('.op-plan-module[data-sort-id="Research"] .op-plan-target-number', el => el.textContent), '10080')
  for (const selector of ['.op-task-title', '.op-tomato-times', '.op-plan-spent-number']) {
    const weights = await page.$$eval('.op-module-line ' + selector, items => items.map(el => getComputedStyle(el).fontWeight))
    assert.deepEqual(weights, ['400', '400', '400'], selector)
  }
  const positions = await page.$$eval('.op-plan-slash', items => items.map(el => el.getBoundingClientRect().left))
  assert.equal(positions.length, 3)
  assert.ok(Math.max(...positions) - Math.min(...positions) < 1, positions.join(', '))
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$('.op-tasks')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'plan-row-text.png') })
  }
})

test('editing a legacy default in the planner preserves a recorded day and its 1500-minute module', async t => {
  const { page, vault } = await fixture(t, [module('Writing', 1500, [child('A', false, 750), child('B', false, 750)]), module('Reading', 25)], [], ['Writing', 'Reading'], now, 9)
  const state = await read(page)
  state.defaults[day] = state.days[day].map(({ children, ...row }) => row)
  await page.evaluate(seed => app.plugins.plugins['open-pomodoro'].saveData(seed), state)
  await openPlanner(page, vault, 'en', now)
  const tomorrow = '2026-12-03'
  await page.evaluate(() => {
    window.plannerTestTime += 24 * 60 * 60 * 1000
    app.plugins.plugins['open-pomodoro'].tick()
  })
  await page.waitForSelector('.op-plan-module[data-sort-id="Writing"]')
  await click(page, 'add-record')
  await setKindField(page, 'Start time', tomorrow + 'T11:00')
  await setKindField(page, 'End time', tomorrow + 'T11:25')
  await menu(page, modulePicker, 'Writing')
  await saveRecord(page)
  const before = await read(page)
  assert.equal(before.records[0].taskId, 'Writing')
  assert.equal(before.days[tomorrow][0].estimate, 1500)
  assert.equal(before.days[tomorrow][0].children, undefined)

  await click(page, 'default-tab')
  await click(page, 'default-edit')
  const target = '.op-default-rows input[aria-label="Target minutes · Writing"]'
  await page.$eval(target, input => {
    input.value = '60'
    input.dispatchEvent(new Event('input'))
  })
  await page.click('.op-default-save')
  await page.waitForFunction(date => app.plugins.plugins['open-pomodoro'].store.state.defaults[date]?.[0].estimate === 60, {}, tomorrow)
  await click(page, 'today-tab')
  await page.waitForSelector('.op-plan-module[data-sort-id="Writing"]')
  assert.deepEqual((await read(page)).days[tomorrow], before.days[tomorrow])
  assert.deepEqual((await read(page)).records, before.records)
  assert.match(await page.$eval('.op-plan-module[data-sort-id="Writing"] .op-plan-amount', el => el.textContent), /25 \/ 1500/)

  const input = key('minutes-Writing')
  await typeMinutes(page, 'Writing', 1500)
  await page.keyboard.press('Enter')
  await editMode(page, false)
  await page.waitForSelector(input, { hidden: true })
  assert.equal((await read(page)).days[tomorrow][0].estimate, 1500)
  await typeMinutes(page, 'Writing', 1501)
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval(input, el => el.ariaInvalid), 'true')
  assert.equal((await read(page)).days[tomorrow][0].estimate, 1500)
  await page.keyboard.press('Escape')
  await setTarget(page, 'Writing', 600)
  assert.equal((await read(page)).days[tomorrow][0].estimate, 600)
})

test('fresh plan handles first/last targets, automatic and manual completion, and done group boundaries', async t => {
  const { page } = await fixture(t, [module('Research',30),module('Email',15)])
  const reply = await addChild(page, 'Email', 'Reply to review comments', 'other')
  assert.equal((await rows(page))[1].estimate, 15)
  assert.deepEqual(await page.$$eval('.op-plan-module[data-sort-id="Email"] .op-plan-amount', els => els.map(el => el.textContent)), ['0 / 15m15m left'])
  await editMode(page, true)
  assert.ok(await page.$(key('grip-Email')))
  await editMode(page, false)
  await click(page, 'done-' + reply)
  assert.ok(await page.$(key('done-' + reply) + ':checked:focus'))
  await page.keyboard.press('Space')
  await settled(page)
  assert.ok(await page.$(key('done-' + reply) + ':not(:checked):focus'))
  await setTarget(page, 'Email', 20)
  await remove(page, reply)
  assert.deepEqual((await rows(page)).map(row => [row.id,row.estimate]), [['Research',30],['Email',20]])
  for (const [id, minutes, hour] of [['Email',20,9],['Research',30,10]]) {
    await page.evaluate(async (id, minutes, hour, now) => {
      const start = now - (12-hour)*3600000
      await app.plugins.plugins['open-pomodoro'].run({ type: 'add-record', id: 'focus-' + id, record: { kind: 'focus', taskId: id, type: null, title: '', start, end: start + minutes*60000 } })
    }, id, minutes, hour, now)
  }
  assert.deepEqual(await order(page), ['Email','Research'])
  assert.equal((await page.$$('.op-module-line.op-task-done')).length, 2)
})

test('expanded modules show all tasks with completed tasks last across changes and reloads', async t => {
  const writing = module('Writing', 60, [child('A', true), child('B', false, 25, outline), child('C', true), child('D')])
  const { page, vault } = await fixture(t, [writing])
  await expand(page, 'Writing')
  assert.deepEqual(await childOrder(page), ['B', 'D', 'A', 'C'])
  const decoration = selector => page.$eval(selector, el => getComputedStyle(el).textDecorationLine)
  assert.equal(await decoration('[data-sort-id="C"] .op-rich-label'), 'line-through')
  assert.equal(await page.$eval('[data-sort-id="A"] .op-plan-reason', el => el.textContent), 'Done')
  assert.notEqual(await decoration(key('open-B')), 'line-through')
  await click(page, 'done-B')
  assert.deepEqual(await childOrder(page), ['D', 'A', 'C', 'B'])
  assert.equal(await decoration(key('open-B')), 'line-through')
  assert.equal(await page.$eval('[data-sort-id="B"] .op-item-actions .op-plan-reason', el => el.textContent), 'Done · 12:00')
  assert.equal(await decoration('[data-sort-id="B"] time'), 'none')
  await click(page, 'done-C')
  assert.equal(await decoration('[data-sort-id="C"] .op-rich-label'), 'none')
  assert.equal(await page.$('[data-sort-id="C"] .op-plan-reason'), null)
  assert.deepEqual(await childOrder(page), ['D', 'C', 'A', 'B'])
  assert.ok(await page.$(key('done-C') + ':not(:checked)'))
  await openPlanner(page, vault, 'zh', now)
  await expand(page, 'Writing')
  assert.deepEqual(await childOrder(page), ['D', 'C', 'A', 'B'])
  assert.ok(await page.$(key('done-B') + ':checked'))
  assert.equal(await page.$eval('[data-sort-id="B"] .op-plan-reason', el => el.textContent), '已完成 · 12:00')
})

test('drag and keyboard respect group boundaries, and removal preserves recorded time', async t => {
  const writing = module('Writing',25,[child('A'),child('B'),child('C',true)])
  const reading = module('Reading',25)
  const evidence = record('focus-A', writing, 25, writing.children[0])
  const readRecord = { ...record('focus-reading',reading,25), start: now - 60*MINUTE, end: now - 35*MINUTE }
  const { page } = await fixture(t,[writing,module('Research',30),reading],[evidence, readRecord])
  await expand(page,'Writing')
  await drag(page,'C','A')
  await page.focus('.op-child-line[data-sort-id="B"] .op-grip'); await page.keyboard.press('ArrowDown')
  assert.deepEqual(await childOrder(page), ['A','B','C'])
  const added = await addChild(page,'Writing','New task','text')
  assert.deepEqual(await childOrder(page), ['A','B',added,'C'])
  const email = await addModule(page,'Other')
  assert.deepEqual(await order(page), ['Writing','Research',email,'Reading'])
  assert.ok(await page.$(key('expand-Writing') + '[aria-expanded=true]'))
  await remove(page, added); await remove(page, 'B')
  await remove(page, 'A')
  assert.deepEqual(await order(page), ['Research',email,'Reading','Writing'])
  assert.equal(await page.$(key('plan-undo')), null)
  assert.deepEqual(await childOrder(page), ['C'])
  assert.match(await page.$eval('.op-plan-module[data-sort-id=Writing] .op-plan-amount', el => el.textContent), /25 \/ 25/)
  await remove(page, 'C')
  assert.deepEqual((await read(page)).records, [evidence, readRecord])
  await remove(page, email, 'module')
  assert.equal(await page.$(key('plan-undo')), null)
  assert.ok(!(await order(page)).includes(email))
})


test('removing a module or task offers an undo at the bottom of the pane that restores it in place', async t => {
  const writing = module('Writing', 75, [child('A'), child('B'), child('C')])
  const evidence = record('focus-A', writing, 25, writing.children[0])
  const { page } = await fixture(t, [writing, module('Research', 30), module('Reading', 25)], [evidence])
  const toast = '.workspace-leaf-content[data-type="open-pomodoro-plan"] > .op-undo-toast'
  // The prompt appears once the row is removed from the draft; a fading one is inert.
  const text = async () => {
    await page.waitForSelector(toast + ':not([inert])')
    return page.$eval(toast + ':not([inert]) .op-undo-toast-text', el => el.textContent)
  }
  const says = expected => page.waitForFunction((toast, expected) => document.querySelector(toast + ':not([inert]) .op-undo-toast-text')?.textContent === expected, {}, toast, expected)
  const gone = () => page.waitForSelector(toast, { hidden: true })
  const undoKey = async () => {
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.keyboard.down(mod); await page.keyboard.press('KeyZ'); await page.keyboard.up(mod)
    await settled(page)
  }
  const saved = async () => (await rows(page)).map(row => [row.id, (row.children ?? []).map(task => task.id)])
  const original = await saved()

  // A module: the prompt names it and its tasks, sits at the bottom centre of the pane, and Undo puts it back in place.
  await editMode(page, true)
  await click(page, 'delete-Research')
  await page.waitForSelector(toast)
  assert.equal(await text(page), 'Removed Research')
  assert.deepEqual((await saved()).map(([id]) => id), ['Writing', 'Reading'])
  // Measure once the prompt has risen into place.
  await page.$eval(toast, el => Promise.allSettled(el.getAnimations().filter(a => a.effect?.target === el).map(a => a.finished)))
  const place = await page.$eval(toast, el => {
    const box = el.getBoundingClientRect(), pane = el.parentElement.getBoundingClientRect()
    return { centred: Math.abs(box.left + box.width / 2 - (pane.left + pane.width / 2)) <= 1, bottom: Math.round(pane.bottom - box.bottom),
      outsideView: !el.closest('.op-view'), live: el.getAttribute('aria-live'), undo: el.querySelector('.op-undo-toast-undo').getAttribute('aria-label') }
  })
  assert.deepEqual(place, { centred: true, bottom: 44, outsideView: true, live: 'polite', undo: 'Undo removal · Research' })
  await page.click(key('removal-undo'))
  await gone()
  await settled(page)
  assert.deepEqual(await saved(), original)
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.opFocus), 'delete-Research')
  assert.ok(await page.$('.op-plan-module[data-sort-id="Research"] > .op-module-line.op-restored'))

  // A task, undone from the keyboard while focus is in the plan; a module's tasks are counted in its prompt.
  await expand(page, 'Writing')
  await click(page, 'remove-B')
  await page.waitForSelector(toast)
  assert.equal(await text(page), 'Removed task “B”')
  assert.deepEqual(await childOrder(page), ['A', 'C'])
  await undoKey()
  await gone()
  assert.deepEqual(await childOrder(page), ['A', 'B', 'C'])
  assert.deepEqual(await saved(), original)
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.opFocus), 'remove-B')

  // Only the latest removal is offered: removing C after A undoes C alone.
  await click(page, 'remove-A')
  await click(page, 'remove-C')
  await says('Removed task “C”')
  await page.click(key('removal-undo'))
  await gone()
  await settled(page)
  assert.deepEqual(await childOrder(page), ['B', 'C'])

  // Hovering pauses the countdown; once the pointer leaves, the prompt expires and the keyboard no longer undoes.
  await click(page, 'delete-Writing')
  await says('Removed Writing · 2 tasks')
  await page.hover(toast + ':not([inert])')
  assert.equal(await page.$eval(toast + ' .op-undo-toast-time', el => el.getAnimations()[0]?.playState), 'paused')
  await page.mouse.move(5, 5)
  await page.waitForSelector(toast, { hidden: true, timeout: 8000 })
  await page.focus(key('plan-add'))
  await undoKey()
  assert.deepEqual((await saved()).map(([id]) => id), ['Research', 'Reading'])

  // Another change to the plan withdraws the offer; the recorded focus stays either way.
  await click(page, 'delete-Reading')
  await page.waitForSelector(toast)
  await setTarget(page, 'Research', 45)
  await gone()
  assert.deepEqual((await read(page)).records, [evidence])
})

test('timeline folds plan task filenames and counts mixed links and tasks', async t => {
  const titles = ['LeetCode_0128_Longest_Consecutive_Sequence.md', 'LeetCode_1143_Longest_Common_Subsequence.md']
  const coding = module('Coding', 60, titles.map(title => child(title)))
  const saved = { ...record('tasks', coding, 30), tasks: titles.toReversed().map(title => ({ id: title, title })) }
  const link = { url: 'https://example.org/notes' }
  const mixed = { ...saved, id: 'mixed', start: saved.end, end: saved.end + 25 * MINUTE, links: [link] }
  const { page } = await fixture(t, [coding], [saved, mixed], ['Coding'])
  for (const [id, count, description] of [['tasks', 2, '2 tasks'], ['mixed', 2, '2 tasks']]) {
    const row = key('timeline-record-' + id)
    const summary = key('record-summary-' + id)
    assert.equal(await page.$eval(summary, el => el.ariaLabel), 'Focus · Coding · ' + description)
    assert.equal(await page.$eval(summary + ' .op-record-link-count', el => el.innerText), String(count))
    const folded = async () => {
      assert.equal(await page.$eval(row + ' details', el => el.open), false)
      assert.doesNotMatch(await page.$eval(row, el => el.innerText), /LeetCode|example\.org/)
    }
    await folded()
    await click(page, 'record-summary-' + id)
    assert.deepEqual(await page.$$eval(row + ' details[open] .op-record-plan-task', els => els.map(el => el.innerText)), titles)
    if (id === 'mixed') assert.equal(await page.$eval(row + ' details[open] a', el => el.href), link.url)
    if (id === 'mixed' && process.env.OPENPOMODORO_EVIDENCE_DIR) {
      await (await page.$('.op-records')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'timeline-plan-task-details.png') })
    }
    await click(page, 'record-summary-' + id)
    await folded()
  }
})

test('record editor links multiple tasks, clears or retains removed tasks, and follows vault renames', async t => {
  const writing = module('Writing', 50, [child('A', false, 25, outline), child('B'), child('C', true)])
  const { page } = await fixture(t, [writing, module('Research', 30, [child('D', true)])])
  const choose = async id => {
    const selector = taskPicker + ' .op-task-action[value="' + id + '"]'
    await page.$eval(selector, button => {
      for (let el = button.parentElement; el; el = el.parentElement) if (el.tagName === 'DETAILS') el.open = true
      button.focus()
    })
    await page.keyboard.press('Space')
  }
  const labels = () => page.$$eval(taskPicker + ' .op-session-title', els => els.map(el => el.textContent))
  const selected = () => page.$$eval(taskPicker + ' .op-task-entry', els => els.map(el => el.dataset.taskId))
  await expand(page, 'Writing')
  await click(page, 'add-record')
  await page.waitForFunction(() => !document.querySelector('.op-record-form')?.inert)
  await setKindField(page, 'Start time', day + 'T11:00')
  await setKindField(page, 'End time', day + 'T11:25')
  await menu(page, modulePicker, 'Writing')
  assert.deepEqual(await labels(), ['A', 'B', 'C'])
  assert.equal(await page.$(taskPicker + ' input[type=checkbox]'), null)
  assert.equal(await page.$eval(taskPicker + ' details', el => el.open), false)
  await page.click(taskPicker + ' summary')
  assert.equal(await page.$(taskPicker + ' details details'), null)
  await choose('C')
  assert.deepEqual(await selected(), ['C'])
  await choose('C')
  await choose('A')
  await choose('B')
  await saveRecord(page)
  const [added] = (await read(page)).records
  const edit = () => click(page, 'record-' + added.id)
  assert.deepEqual(added.tasks.map(task => task.id), ['A','B'])
  assert.match(await page.$eval('.op-plan-module[data-sort-id=Writing] .op-module-line .op-plan-amount', el => el.textContent), /25 \/ 50/)
  await click(page, 'done-B')
  await edit()
  assert.deepEqual(await selected(), ['A', 'B'])
  assert.equal(await page.$(taskPicker + ' .op-session-task-info .op-session-status'), null)
  await choose('A')
  await saveRecord(page)
  await edit()
  await menu(page, modulePicker, 'Research')
  assert.deepEqual(await selected(), [])
  assert.deepEqual(await labels(), ['D'])
  await page.$$eval('.op-record-form button', els => els.find(el => el.textContent === 'Cancel').click())
  await recordFormClosed(page)
  await remove(page, 'B')
  await edit()
  assert.deepEqual(await selected(), ['B'])
  assert.equal(await page.$eval('[data-task-id="B"] .op-session-status', el => el.textContent), 'Removed from plan')
  await page.type('.op-task-comment-input', 'Only a session note')
  await saveRecord(page)
  assert.deepEqual((await read(page)).records[0].tasks, [{ id: 'B', title: 'B' }])
  assert.equal(await page.$(key('done-B')), null)
  assert.equal((await read(page)).days[day].find(row => row.id === 'Writing').children.some(child => child.id === 'B'), false)
  await edit()
  await choose('B')
  await saveRecord(page)
  assert.deepEqual((await read(page)).records[0].tasks ?? [], [])
  await edit()
  const files = () => page.locator('.op-record-form .op-add-task-file').click()
  const addedFile = 'Writing/Second outline.md'
  await page.evaluate(path => app.vault.create(path, '').then(() => {}), addedFile)
  await files()
  await page.locator('.op-path-result[data-path="' + addedFile + '"]').click()
  await saveRecord(page)
  const local = (await read(page)).records[0].tasks[0]
  assert.equal(local.standalone, true)
  assert.equal((await read(page)).days[day].find(row => row.id === 'Writing').children.some(child => child.path === addedFile), false)
  await edit()
  await page.locator('.op-promote-task').click()
  await saveRecord(page)
  const addedId = (await read(page)).records[0].tasks[0].id
  assert.equal(await page.$eval(key('done-' + addedId), input => input.checked), false)
  await edit()
  assert.deepEqual(await selected(), [addedId])
  await choose(addedId)
  await choose('A')
  await files()
  await page.waitForSelector('.op-path-picker')
  assert.equal(await page.$('.op-path-result[data-path="' + outline + '"]'), null)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-path-picker', { hidden: true })
  await choose('A')
  await files()
  await page.locator('.op-path-result[data-path="' + outline + '"]').click()
  assert.deepEqual(await selected(), ['A'])
  await saveRecord(page)
  await page.evaluate(async path => app.fileManager.renameFile(app.vault.getFileByPath(path), 'Writing/Renamed outline.md'), outline)
  await page.waitForFunction(() => document.querySelector('.op-child-line .op-plan-label').textContent === 'Renamed outline')
  await page.evaluate(async () => app.vault.delete(app.vault.getFileByPath('Writing/Renamed outline.md')))
  const after = (await read(page)).records[0]
  assert.equal(after.tasks[0].title,'Renamed outline.md')
  assert.deepEqual(after.tasks.map(t => [t.id, t.path]), [['A', 'Writing/Renamed outline.md']])
  assert.equal(after.note, null)
  assert.equal(after.links, undefined)
  assert.match(await page.$eval('.op-child-line', el => el.textContent), /Renamed outline/)
  assert.equal(after.end - after.start, 25*MINUTE)
  await page.evaluate(async (earlier, day) => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const state = structuredClone(plugin.store.state)
    const row = { ...state.days[day][0], day: earlier, estimate: 10, children: [{ id:'previous', title:'Previous task', path:null, estimate:10, done:false }] }
    state.days[earlier] = [row]
    const start = Date.parse(earlier + 'T11:00Z')
    state.records.push({ kind:'focus', id:'prior', planDay:earlier, taskId:row.id, folder:row.folder, type:null, title:'', note:null, planned:null, start, end:start+600000 })
    await plugin.store.replace(state)
    app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(earlier)
  }, earlier, day)
  await openHistoryTimeline(page)
  await click(page,'record-prior')
  assert.deepEqual(await labels(), ['Previous task'])
  await choose('previous'); await saveRecord(page)
  assert.equal((await read(page)).records.find(r => r.id === 'prior').tasks[0].id,'previous')
})

async function timelineSnapshot(page, selected) {
  return page.evaluate(selected => {
    const view = app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view
    view.show(selected)
    view.contentEl.querySelector('[data-op-focus="history-timeline"]')?.click()
    const pane = view.contentEl
    return {
      total: pane.querySelector('.op-history-summary .op-summary-total, .op-history-metrics strong, .op-total dd')?.textContent,
      records: [...pane.querySelectorAll('.op-record[data-kind=focus]')].map(row => [
        row.dataset.opFocus, row.querySelector('.op-record-time').textContent, row.querySelector('.op-record-length').textContent,
      ]),
    }
  }, selected)
}

test('version 8 disposable vault upgrades once, preserves both days and survives two desktop restarts', async t => {
  const desktop = await openTestVault(t)
  let page = desktop.page
  const { vault } = desktop
  const dir = join(vault, '.obsidian/plugins/open-pomodoro')
  const fixture = JSON.parse(await readFile(new URL('../fixtures/daily-plan-v8.json', import.meta.url),'utf8'))
  await page.evaluate(async () => {
    for (const folder of ['Writing','Research','Research/Sources','Reading']) await app.vault.createFolder(folder)
    for (const file of ['Writing/Chapter 3 outline.md','Writing/Chapter 4 notes.md','Research/Sources/notes.md','Reading/Paper A.md']) await app.vault.create(file,'')
  })
  await writeFile(join(dir,'data.json'),JSON.stringify(fixture))
  let baseline
  // Supplying the previous release also exercises its save and visible order before swapping the plugin assets.
  if (process.env.OPENPOMODORO_PREVIOUS_ASSETS) {
    for (const file of ['main.js','styles.css','manifest.json']) await copyFile(join(process.env.OPENPOMODORO_PREVIOUS_ASSETS,file),join(dir,file))
    await openPlanner(page,vault,'en',now)
    assert.deepEqual(await page.$$eval('.op-task-title', els => els.map(el => el.textContent)), ['Research','Writing','Email','Reading'])
    assert.deepEqual((await read(page)).records, fixture.records)
    baseline = [await timelineSnapshot(page, null), await timelineSnapshot(page, earlier)]
    assert.deepEqual(baseline.map(s => s.records.length), [5, 1])
    await timelineSnapshot(page, null)
    await page.evaluate(async () => {
      const plugin = app.plugins.plugins['open-pomodoro']
      await plugin.saveData(plugin.store.state)
      await app.plugins.disablePluginAndSave('open-pomodoro')
    })
    for (const file of ['main.js','styles.css','manifest.json']) await copyFile(new URL('../../dist/'+file,import.meta.url),join(dir,file))
  }
  let disk
  for (let load = 0; load <= 2; load++) {
    if (load) page = await desktop.restart()
    await openPlanner(page,vault,'en',now)
    await page.evaluate(() => { if (app.setting.activeTab?.containerEl.isConnected) app.setting.close() })
    t.diagnostic('Checking upgraded planner on load ' + load)
    assert.deepEqual(await order(page), ['Research','Writing','Email','Reading'])
    await expand(page,'Writing')
    assert.match(await page.$eval('.op-plan-module[data-sort-id=Writing]', el => el.textContent), /45 \/ 50m.*Chapter 3 outline/)
    for (const r of fixture.records.filter(r => r.planDay === day)) {
      await page.$eval(key('record-' + r.id), button => button.click())
      const linked = await page.$$eval(taskPicker + ' .op-task-entry', els => els.map(el => el.dataset.taskId))
      assert.deepEqual(linked, [])
      await page.$$eval('.op-record-form button', els => els.find(el => el.textContent === 'Cancel').click())
      await recordFormClosed(page)
    }
    await page.evaluate(earlier => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(earlier),earlier)
    await expand(page,'Writing')
    assert.deepEqual(await order(page), ['Email','Writing'])
    assert.match(await page.$eval('.op-plan-module[data-sort-id=Writing]', el => el.textContent), /30 \/ 30m.*Draft the cover letter/)
    assert.equal(await page.$eval('.op-child-line input[type=checkbox]', el => el.checked), true)
    await openHistoryTimeline(page)
    assert.equal((await page.$$('.op-record[data-kind=focus]')).length, 1)
    const data = await readFile(join(dir,'data.json'),'utf8')
    disk ??= data
    assert.equal(data, disk)
    assert.deepEqual(JSON.parse(data).records.map(({tasks,...record}) => record), fixture.records)
    await page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(null))
    assert.equal((await page.$$('.op-record[data-kind=focus]')).length, 5)
    if (baseline) {
      const after = [await timelineSnapshot(page, null), await timelineSnapshot(page, earlier)]
      assert.deepEqual(after, baseline)
      await timelineSnapshot(page, null)
    }
  }
  assert.deepEqual((await read(page)).defaults, fixture.defaults)
})

const hours = { start: '08:00', end: '22:00' }
const printer = { id: 'printer', text: 'Call the printer', state: 'open' }
const at = (clock, date = day) => Date.parse(date + 'T' + clock + 'Z')

function budgetFixture(legacy = false) {
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  state.focusHoursChanges = [{ from: earlier, hours, timeZone: 'UTC' }]
  state.later = [printer]
  const oldRow = (id, estimate) => {
    const { children, ...row } = module(id, estimate)
    return { ...row, day: earlier }
  }
  const email = oldRow('Email', 30)
  const writing = oldRow('Writing', 50)
  const research = oldRow('Research', 60)
  const log = (id, row, time, minutes, task) => {
    const start = at(time, earlier)
    return { ...record(id, row, minutes, task), start, end: start + minutes * MINUTE, planDay: earlier,
      note: task?.path ?? row.note, planned: 25 }
  }
  if (legacy) {
    state.version = 8
    writing.note = outline
    state.days[earlier] = [writing, email]
    state.defaults[earlier] = [email]
    state.records = [log('chapter', writing, '09:00', 20)]
  } else {
    const chapter = child('Chapter 3 outline.md', false, 50, outline)
    const cover = child('Draft the cover letter', true, 30)
    const sources = child('Research/Sources', false, 60, 'Research/Sources')
    writing.children = [chapter, child('Reply to review comments', false, 30), cover]
    writing.estimate = 110
    research.children = [sources]
    state.days[earlier] = [writing, research]
    state.defaults[earlier] = [oldRow('Writing', 60), email]
    state.records = [log('chapter', writing, '08:00', 25, chapter), log('cover', writing, '09:00', 30, cover),
      log('sources', research, '10:00', 70, sources)]
  }
  state.tasks = [...state.days[earlier]]
  return state
}

async function openBudgetVault(t, clock, legacy = false) {
  const desktop = await openTestVault(t)
  const { page, vault } = desktop
  const dir = join(vault, '.obsidian/plugins/open-pomodoro')
  await page.evaluate(async outline => {
    for (const folder of ['Writing', 'Research', 'Research/Sources', 'Reading']) await app.vault.createFolder(folder)
    await app.vault.create(outline, '')
  }, outline)
  const seed = budgetFixture(legacy)
  await writeFile(join(dir, 'data.json'), JSON.stringify(seed))
  if (legacy && process.env.OPENPOMODORO_PREVIOUS_ASSETS) {
    for (const file of ['manifest.json', 'styles.css', 'main.js']) await copyFile(join(process.env.OPENPOMODORO_PREVIOUS_ASSETS, file), join(dir, file))
    await openPlanner(page, vault, 'en', at('12:00', earlier))
    assert.deepEqual((await read(page)).days[earlier], seed.days[earlier])
    assert.deepEqual((await read(page)).records, seed.records)
    await page.evaluate(async () => {
      const plugin = app.plugins.plugins['open-pomodoro']
      await plugin.run({ type: 'settings', value: { goalHours: 3 } })
      await app.plugins.disablePluginAndSave('open-pomodoro')
    })
    const saved = JSON.parse(await readFile(join(dir, 'data.json'), 'utf8'))
    assert.equal(saved.version, 8)
    assert.deepEqual(saved.records, seed.records)
    for (const file of ['manifest.json', 'styles.css', 'main.js']) await copyFile(new URL('../../dist/' + file, import.meta.url), join(dir, file))
  }
  await openPlanner(page, vault, 'en', at(clock))
  return { ...desktop, seed }
}

async function budget(page, planned, focus = '0m') {
  await page.waitForFunction((planned, focus) => {
    const panel = document.querySelector('.op-today-summary')
    if (!panel) return false
    const value = selector => panel.querySelector(selector)?.textContent.replaceAll(' ', '')
    const goal = planned === '0m' ? undefined : '/' + planned
    return value('.op-summary-goal') === goal && value('.op-summary-total') === focus
  }, { timeout: 6000 }, planned.replaceAll(' ', ''), focus.replaceAll(' ', '')).catch(async error => {
    const seen = await page.$eval('.op-today-summary', el => el.textContent).catch(() => 'no summary')
    throw new Error('Expected ' + JSON.stringify({ planned, focus }) + ', saw ' + seen, { cause: error })
  })
}

const clockTime = (page, clock) => page.evaluate(time => { window.plannerTestTime = time }, at(clock))
const run = (page, action) => page.evaluate(action => app.plugins.plugins['open-pomodoro'].run(action), action)

async function checkPrior(page, seed, legacy = false) {
  const state = await read(page)
  const prior = state.records.filter(r => r.planDay === earlier)
  assert.deepEqual(legacy ? prior.map(({ tasks, ...r }) => r) : prior, seed.records)
  if (!legacy) assert.deepEqual(state.days[earlier], seed.days[earlier])
  assert.equal(state.days['2026-12-01'], undefined)
  await page.evaluate(earlier => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(earlier), earlier)
  assert.equal(await page.$('.op-plan-budget'), null)
  assert.equal(await page.$eval('.op-history-summary .op-summary-total', el => el.textContent), legacy ? '20m' : '2h5m')
  assert.equal((await page.$$('.op-history-summary .op-tomato')).length, legacy ? 1 : 3)
  if (legacy) {
    await expand(page, 'Writing')
    assert.match(await page.$eval('.op-child-line', el => el.textContent), /Chapter 3 outline/)
    const [writing, email] = state.days[earlier]
    assert.deepEqual([writing.folder, writing.estimate, email.title, email.estimate], ['Writing', 50, 'Email', 30])
    assert.equal(state.records[0].tasks, undefined)
    assert.deepEqual(writing.children, [{ id: 'legacy-Writing', path: outline, title: 'Chapter 3 outline.md', done: false, estimate: 50 }])
  }
  await page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(null))
}

async function dragPrinter(page, moduleId, editable) {
  await settled(page)
  const from = await page.$('.op-later-list li > span'), to = await page.$(key('expand-' + moduleId))
  await to.scrollIntoView()
  await settled(page)
  const a = await from.boundingBox(), b = await to.boundingBox()
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 })
  assert.equal(await page.$eval('.op-plan-module[data-sort-id="' + moduleId + '"]', el => el.classList.contains('op-drop-module')), editable)
  await page.mouse.up()
}

test('today starts from defaults, updates its budget live, and moves Later by drag or keyboard with Undo', async t => {
  const desktop = await openBudgetVault(t, '07:00')
  const { vault, seed } = desktop
  let { page } = desktop
  for (let load = 0; load < 2; load++) {
    if (load) {
      page = await desktop.restart()
      await openPlanner(page, vault, 'en', at('07:00'))
    }
    await budget(page, '1h 30m')
    assert.deepEqual(await order(page), ['Writing', 'Email'])
    assert.equal(await page.$('.modal-container .modal:not(.mod-settings)'), null)
    for (const id of ['Writing', 'Email']) await expand(page, id)
    assert.deepEqual(await childOrder(page), [])
    assert.deepEqual(await page.$$eval('.op-plan-header button', buttons =>
      buttons.map(button => [button.ariaLabel, button.textContent])), [[null, "Today's plan"], [null, 'Default plan'], [null, 'Edit plan']])
    await editMode(page, true)
    // Each module exposes its own task action even when collapsed.
    const controls = await page.$$eval('.op-module-line button', buttons => buttons.map(button => button.ariaLabel ?? ''))
    assert.ok(controls.includes('Show tasks · Writing'))
    assert.deepEqual(controls.filter(label => label.startsWith('Add task')), ['Add task · Writing', 'Add task · Email'])
    assert.equal(await page.$('.op-child-add'), null)
    await editMode(page, false)
    await checkPrior(page, seed)
  }
  const editor = 'Reply to editor comments', figures = 'Fix figure captions', talk = 'Outline the talk'
  const research = 'Research', sources = 'Sources', reading = 'Reading', email = 'Reply to review comments'
  await run(page, { type: 'save-plan', day, basis: planBasis(await read(page), day), rows: [
    module('Writing', 85, [child(editor, false, 40), child(figures, false, 30), child(talk, false, 15)]),
    module('Email', 20, [child(email, false, 20)]),
    module(research, 25, [child(sources, false, 25, 'Research/Sources')]), module(reading, 45),
  ] })
  await expand(page, 'Writing')
  await click(page, 'done-' + talk)
  await clockTime(page, '08:01')
  await budget(page, '2h 55m')
  await clockTime(page, '10:15')
  const log = async (id, taskId, planTaskId, title, start, end) => run(page, { type: 'add-record', id,
    record: { kind: 'focus', taskId, tasks: planTaskId ? [{ id: planTaskId, title }] : undefined, type: null, title: '', start: at(start), end: at(end) } })
  await log('editor', 'Writing', editor, 'Reply to editor comments', '08:00', '08:10')
  await click(page, 'done-' + editor)
  await log('sources-1', research, sources, 'Sources', '09:00', '09:25')
  await log('sources-2', research, sources, 'Sources', '09:25', '09:50')
  await log('reading', reading, null, '', '10:00', '10:15')
  await budget(page, '2h 55m', '50m')
  await click(page, 'now-main')
  await page.waitForSelector('.op-running-record')
  await clockTime(page, '10:25')
  await budget(page, '2h 55m', '1h')
  // Under 15 minutes the record button waits; Discard gives the focus up after confirming.
  await page.locator('.op-now-actions .op-now-discard').click()
  await page.locator('.op-form .mod-warning').click()
  await budget(page, '2h 55m', '50m')
  assert.equal((await read(page)).records.length, 7)
  await clockTime(page, '21:30')
  await budget(page, '2h 55m', '50m')
  if (process.env.OPENPOMODORO_BUDGET_SCREENSHOT) await (await page.$('.op-today-summary')).screenshot({ path: process.env.OPENPOMODORO_BUDGET_SCREENSHOT })
  await click(page, 'done-' + figures)
  await budget(page, '2h 55m', '50m')
  await expand(page, 'Email')
  await click(page, 'done-' + email)
  await budget(page, '2h 55m', '50m')
  await clockTime(page, '21:31')
  await budget(page, '2h 55m', '50m')
  await run(page, { type: 'set-focus-hours', day, hours: null })
  await budget(page, '2h 55m', '50m')
  await run(page, { type: 'set-focus-hours', day, hours })
  const before = await read(page)
  await page.setViewport({ width: 1280, height: 1400 })
  for (const method of ['drag', 'keyboard']) {
    await click(page, 'later')
    if (method === 'drag') {
      await dragPrinter(page, reading, true)
    } else {
      // Start at the add field and navigate through the item and destination menus.
      await page.keyboard.down('Shift')
      await page.keyboard.press('Tab')
      await page.keyboard.up('Shift')
      assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'later-menu-printer')
      await page.keyboard.press('Enter')
      await page.waitForSelector('.menu-item')
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)))
      await page.keyboard.press('ArrowDown')
      await page.waitForSelector('.menu-item.selected')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => [...document.querySelectorAll('.menu-item-title')].some(el => el.textContent === 'Reading'))
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)))
      for (let i = 0; i < 6 && await page.evaluate(() => document.querySelector('.menu-item.selected')?.textContent !== 'Reading'); i++)
        await page.keyboard.press('ArrowDown')
      assert.equal(await page.$eval('.menu-item.selected', el => el.textContent), 'Reading')
      await page.keyboard.press('Enter')
    }
    await page.waitForSelector(key('plan-undo'), { timeout: 5000 })
    const moved = await read(page)
    const [task] = moved.days[day].find(row => row.id === reading).children
    assert.deepEqual(task, { id: task.id, title: printer.text, path: null, done: false })
    assert.deepEqual(moved.later, [])
    await click(page, 'plan-undo')
    assert.deepEqual((await read(page)).days[day], before.days[day])
    assert.deepEqual((await read(page)).later, [printer])
  }
  await clockTime(page, '22:00')
  await budget(page, '2h 55m', '50m')
  await checkPrior(page, seed)
})

test('Undo move restores Later after an overtime break settles automatically', async t => {
  const { page } = await fixture(t, [module('Reading', 45)])
  await page.setViewport({ width: 1280, height: 1400 })
  await run(page, { type: 'park', id: printer.id, text: printer.text })
  await run(page, { type: 'start-break', id: 'midday-break', minutes: 5 })
  const before = await read(page)

  await clockTime(page, '12:19')
  await page.waitForSelector('.op-now[data-face="break-overtime"]')
  await click(page, 'later')
  await dragPrinter(page, 'Reading', true)
  await page.waitForSelector(key('plan-undo'))
  const moved = await read(page)
  assert.deepEqual(moved.later, [])
  assert.equal(moved.days[day][0].children[0].title, printer.text)

  await clockTime(page, '12:20')
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.timer === null)
  const settled = await read(page)
  assert.deepEqual(settled.days, moved.days)
  assert.deepEqual(settled.records.map(r => [r.id, r.kind, r.start, r.end]), [['midday-break', 'break', at('12:00'), at('12:20')]])
  const nextTitle = () => page.$eval('.op-now-title', title => title.textContent)
  assert.equal(await nextTitle(), 'Reading')
  assert.ok(await page.$(key('plan-undo')), 'Undo move should still be available after the break is recorded')
  await click(page, 'plan-undo')
  const restored = await read(page)
  assert.deepEqual(restored.days, before.days)
  assert.deepEqual(restored.later, before.later)
  assert.deepEqual(restored.records, settled.records)
  assert.equal(await nextTitle(), 'Reading')
  await click(page, 'now-main')
  await page.waitForSelector('.op-now[data-face="focus"]')
  const { timer } = await read(page)
  assert.equal(timer.taskId, 'Reading')
  assert.equal(timer.planTask, undefined)
})

test('first open after cutoff rejects Later drops and keyboard moves, preserving note and history', async t => {
  const { page, seed } = await openBudgetVault(t, '22:05')
  await budget(page, '1h 30m')
  assert.equal(await page.$(key('plan-add')), null)
  await click(page, 'later')
  await page.setViewport({ width: 1280, height: 1400 })
  await dragPrinter(page, 'Writing', false)
  await click(page, 'later-menu-printer')
  assert.equal(await page.$eval('.menu-item', el => el.classList.contains('is-disabled')), true)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  assert.deepEqual((await read(page)).later, [printer])
  assert.equal((await read(page)).days[day], undefined)
  await checkPrior(page, seed)
})

test('upgraded pre-task vault keeps its only migrated file and focus record on the original day', async t => {
  const desktop = await openBudgetVault(t, '07:00', true)
  let { page } = desktop
  let migrated
  for (let load = 0; load < 2; load++) {
    if (load) {
      page = await desktop.restart()
      await openPlanner(page, desktop.vault, 'en', at('07:00'))
    }
    await budget(page, '30m')
    assert.deepEqual(await order(page), ['Email'])
    await expand(page, 'Email')
    assert.deepEqual(await childOrder(page), [])
    assert.equal(await page.$('.modal-container .modal:not(.mod-settings)'), null)
    const state = await read(page)
    migrated ??= state
    assert.deepEqual(state.days, migrated.days)
    assert.deepEqual(state.records, migrated.records)
    await checkPrior(page, desktop.seed, true)
  }
})

test('rollover without a timer, inline recommendations and batch history reuse survive reload', async t => {
  const yesterday = Date.parse('2026-12-01T14:00Z')
  const writing = module('Writing', 60, [
    child('Draft introduction'), child('Review examples', true), child('Outline', true, 25, outline),
    child('Check sources', true), child('Revise conclusion', true),
  ])
  writing.day = '2026-12-01'
  const { page, vault } = await fixture(t, [writing], [], ['Writing'], yesterday)
  await page.setViewport({ width: 1440, height: 960 })
  await page.evaluate(async now => {
    const plugin = app.plugins.plugins['open-pomodoro']
    await plugin.run({ type: 'settings', value: { carryDay: '2026-12-01' } })
    window.plannerTestTime = now
    window.dispatchEvent(new Event('focus'))
  }, now)
  await page.waitForFunction(day => app.plugins.plugins['open-pomodoro'].store.state.days[day]?.length, {}, day)
  assert.equal((await rows(page))[0].children.length, 1)
  await editMode(page, true)
  await click(page, 'add-task-Writing')
  assert.equal(await page.$('.op-task-carry'), null)
  assert.equal((await rows(page))[0].children[0].carry.from, '2026-12-01')
  const input = '.op-plan-task-entry .op-composer'
  const option = '.op-recent-tasks [role=option]'
  assert.deepEqual(await page.$$eval(option + ' .op-history-task-title', els => els.slice(0, 4).map(el => el.firstChild.textContent)),
    ['Review examples', 'Outline', 'Check sources', 'Revise conclusion'])
  await page.keyboard.type('Revi')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal((await rows(page))[0].children[1].title, 'Review examples')
  assert.ok(await page.$(input + ':focus'))
  await page.keyboard.type('Rev')
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal((await rows(page))[0].children[2].title, 'Rev')
  assert.equal(await page.$('.op-suggestion-popup:popover-open'), null)
  await page.keyboard.press('ArrowDown')
  assert.ok(await page.$('.op-suggestion-popup:popover-open [aria-selected=true]'))
  await page.keyboard.press('Escape')
  assert.ok(await page.$(input + ':focus'))
  assert.equal(await page.$('.op-recent-tasks:not([hidden])'), null)
  await click(page, 'history-Writing')
  await click(page, 'more-history-Writing')
  const choices = '.op-history-choice'
  await page.waitForSelector(choices, { visible: true })
  assert.equal((await page.$$(choices + ' input:disabled')).length, 2)
  await page.type('.op-task-history input[type=search]', 'Chapter')
  assert.equal((await page.$$(choices)).length, 1)
  await page.click('.op-history-day button')
  await page.$eval('.op-task-history input[type=search]', el => { el.focus(); el.select() })
  await page.keyboard.press('Backspace')
  await page.click(choices + ' input:enabled:not(:checked)')
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$('.modal:has(.op-task-history)')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'task-history.png') })
  }
  await page.keyboard.down('Control')
  await page.keyboard.press('Enter')
  await page.keyboard.up('Control')
  await page.waitForSelector('.op-task-history', { hidden: true })
  await editMode(page, false)
  await openPlanner(page, vault, 'zh', now)
  const tasks = (await rows(page))[0].children
  assert.deepEqual(tasks.map(task => task.title), ['Draft introduction', 'Review examples', 'Rev', 'Outline', 'Check sources'])
  assert.equal(tasks[3].path, outline)
  assert.ok(tasks.every(task => !task.done && !task.completedAt))
  assert.equal((await read(page)).days['2026-12-01'][0].children.filter(task => task.done).length, 4)
  await editMode(page, true)
  await click(page, 'add-task-Writing')
  assert.equal(await page.$eval(key('history-Writing'), el => el.title), '从历史选')
  for (const width of [320, 440, 740]) {
    assert.ok(await page.$eval(input, (el, width) => {
      el.closest('.op-view').style.width = width + 'px'
      const line = el.closest('.op-child-add')
      return line.scrollWidth <= line.clientWidth && el.clientWidth >= 70
    }, width))
  }
  await page.click(option)
  await settled(page)
  assert.equal((await rows(page))[0].children.at(-1).title, 'Revise conclusion')
})

test('an Other module can reuse a linked file promoted from a previous focus', async t => {
  const { page, vault } = await fixture(t, [module('Email', 30)])
  await page.evaluate(async path => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const state = plugin.store.state
    const yesterday = '2026-12-01'
    const prior = { ...state.tasks[0], day: yesterday,
      children: [{ id: 'linked', title: 'Chapter outline', done: true, path }] }
    await plugin.store.replace({ ...state, days: { ...state.days, [yesterday]: [prior] } })
  }, outline)
  await editMode(page, true)
  await click(page, 'add-task-Email')
  await page.locator('.op-recent-tasks [role=option]').click()
  await page.waitForSelector('.op-plan-task-link')
  await editMode(page, false)
  await openPlanner(page, vault, 'en', now)
  const [item] = (await rows(page))[0].children
  assert.equal(item.path, outline)
  assert.equal(item.done, false)
  assert.notEqual(item.id, 'linked')
})

test('history submission rejects a replacement file at the selected path', async t => {
  const { page } = await fixture(t, [module('Writing', 30)])
  await page.evaluate(async path => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const state = plugin.store.state
    const yesterday = '2026-12-01'
    const prior = { ...state.tasks[0], day: yesterday, children: [{ id: 'linked', title: 'Outline', done: true, path }] }
    await plugin.store.replace({ ...state, days: { ...state.days, [yesterday]: [prior] } })
  }, outline)
  await editMode(page, true)
  await click(page, 'add-task-Writing')
  await click(page, 'history-Writing')
  await click(page, 'more-history-Writing')
  await page.locator('.op-history-choice input').click()
  await page.evaluate(async path => {
    await app.vault.delete(app.vault.getFileByPath(path))
    await app.vault.create(path, 'replacement')
  }, outline)
  await page.locator('.op-task-history .mod-cta').click()
  await page.waitForSelector('.op-task-history [role=alert]:not(:empty)')
  assert.equal((await rows(page))[0].children.length, 0)
})

test('default tab imports only budgets, undoes, cancels and saves independently of the timer and today', async t => {
  const writing = module('Writing', 180, [child('Outline', true, 25, outline)])
  const { page, vault } = await fixture(t, [writing, module('Research', 240), module('Reading', 30)], [record('morning', writing, 32)])
  await page.setViewport({ width: 1280, height: 950 })
  const before = await read(page)
  const open = () => click(page, 'default-tab')
  const confirm = () => page.locator('.modal-content .mod-warning').click()
  const names = () => page.$$eval('.op-default-row', rows => rows.map(row => row.dataset.sortId))
  const importToday = async () => {
    await page.locator('.op-default-import').click()
    await confirm()
    await page.waitForSelector('.op-default-undo')
  }
  await open()
  assert.ok(await page.$('.op-plan-header .op-default-save:disabled'))
  await importToday()
  assert.deepEqual(await names(), ['Writing', 'Research', 'Reading'])
  await page.click('.op-default-undo')
  assert.deepEqual(await names(), [])
  assert.ok(await page.$('.op-default-save:disabled'))
  await importToday()
  await page.click('.op-default-add')
  assert.equal(await page.$eval('.op-default-save', el => el.disabled), true)
  await page.type('.op-default-name input', 'Reflection')
  const last = '.op-default-row:last-child input[type=range]'
  await page.$eval(last, el => { el.value = '30'; el.dispatchEvent(new Event('input')) })
  assert.equal(await page.$eval('.op-default-row:last-child input[type=number]', el => el.value), '30')
  assert.equal(await page.$eval('.op-default-summary strong', el => el.textContent), '8h')
  assert.equal(await page.$eval('.op-default-share', el => el.textContent), '38%')
  assert.deepEqual(await page.$$eval('.op-default-bar span', segments =>
    segments.map(segment => Number(getComputedStyle(segment).flexGrow))), [180, 240, 30, 30])
  assert.equal(await page.$eval('.op-default-bar span', el => getComputedStyle(el).backgroundColor),
    await page.$eval('.op-default-dot', el => getComputedStyle(el).backgroundColor))
  await page.focus(key('default-tab'))
  for (const width of [360, 1280]) {
    await page.setViewport({ width, height: 1250 })
    await settled(page)
    assert.equal(await page.$eval('.op-default-editor', el => el.scrollWidth <= el.clientWidth + 1), true)
    if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
      const target = await page.$(width === 360 ? '.op-default-editor' : '.op-columns')
      await target.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'default-plan-' + width + '.png') })
    }
  }
  await importToday()
  assert.equal((await names()).length, 3)
  await page.click('.op-default-undo')
  assert.equal(await page.$eval('.op-default-name input', el => el.value), 'Reflection')
  await page.focus(key('grip-Research'))
  await page.keyboard.press('ArrowUp')
  assert.deepEqual((await names()).slice(0, 2), ['Research', 'Writing'])
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].act({ type: 'start-break', id: 'draft-break' }))
  assert.equal(await page.$eval('.op-default-name input', el => el.value), 'Reflection')
  const timer = (await read(page)).timer
  assert.equal(timer.id, 'draft-break')
  await page.locator('.op-default-save').click()
  await page.waitForSelector('.op-default-editor', { hidden: true })
  const saved = await read(page)
  assert.deepEqual(saved.timer, timer)
  assert.deepEqual(saved.days, before.days)
  assert.deepEqual(saved.records, before.records)
  assert.deepEqual(saved.defaults[day].map(row => [row.folder, row.title, row.estimate]),
    [['Research', '', 240], ['Writing', '', 180], ['Reading', '', 30], [null, 'Reflection', 30]])
  assert.ok(saved.defaults[day].every(row => !row.note && !row.children && !row.completedAt))
  assert.ok(await page.$(key('default-tab') + '[aria-pressed=true]'))
  assert.equal(await page.$('.op-default-preview :is(input, .op-grip, .op-default-remove, .op-default-import, .op-default-add, .op-default-save)'), null)
  assert.deepEqual(await page.$$eval('.op-default-name strong', els => els.map(el => el.textContent)),
    ['Research', 'Writing', 'Reading', 'Reflection'])
  assert.deepEqual(await page.$$eval('.op-default-duration', els => els.map(el => el.textContent)), ['4h', '3h', '30m', '30m'])
  assert.equal(await page.$eval('.op-default-share', el => el.textContent), '50%')
  await page.setViewport({ width: 360, height: 950 })
  await settled(page)
  assert.ok(await page.$eval('.op-default-preview', el => el.scrollWidth <= el.clientWidth + 1))
  if (process.env.OPENPOMODORO_EVIDENCE_DIR)
    await (await page.$('.op-default-preview')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'preview-360.png') })
  await click(page, 'default-edit')
  assert.ok(await page.$('.op-default-save:disabled'))
  await page.focus(key('default-slider-Research'))
  await page.keyboard.press('ArrowRight')
  assert.ok(await page.$('.op-default-save:enabled'))
  await page.keyboard.press('ArrowLeft')
  assert.ok(await page.$('.op-default-save:disabled'))
  await page.locator('.op-default-remove').click()
  await page.locator('.op-default-cancel').click()
  await confirm()
  await page.waitForSelector('.op-default-preview')
  assert.equal(await page.$eval('.op-default-summary strong', el => el.textContent), '8h')
  await click(page, 'default-edit')
  await page.locator('.op-default-remove').click()
  await click(page, 'today-tab')
  await page.locator('.modal-content .modal-button-container button:first-child').click()
  assert.equal((await names()).length, 3)
  await click(page, 'today-tab')
  await confirm()
  await page.waitForSelector(key('today-tab') + '[aria-pressed=true]')
  await openPlanner(page, vault, 'en', now)
  await open()
  assert.deepEqual((await read(page)).defaults, saved.defaults)
  assert.ok(await page.$('.op-default-preview'))
  assert.equal((await names()).length, 4)
})

test('a missing module folder still accepts plain text from task history', async t => {
  const { page } = await fixture(t, [module('Missing', 30)])
  await page.evaluate(async () => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const state = plugin.store.state
    const yesterday = '2026-12-01'
    const prior = { ...state.tasks[0], day: yesterday,
      children: [{ id: 'prior', title: 'Outline', done: true, path: null }] }
    await plugin.store.replace({ ...state, days: { ...state.days, [yesterday]: [prior] } })
  })
  await editMode(page, true)
  await click(page, 'add-task-Missing')
  await page.locator('.op-recent-tasks [role=option]').click()
  await editMode(page, false)
  await page.waitForFunction(date => app.plugins.plugins['open-pomodoro'].store.state.days[date][0].children.length, {}, day)
  const [item] = (await rows(page))[0].children
  assert.equal(item.title, 'Outline')
  assert.equal(item.done, false)
})

test('adding a folder from the file menu reveals the new module under an unfinished filter', async t => {
  const { page } = await fixture(t, [module('Writing', 60, [child('Outline')])])
  await click(page, 'unfinished-only')
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].planNote(app.vault.getFolderByPath('Reading')))
  await settled(page)
  const added = (await rows(page)).find(row => row.folder === 'Reading')
  assert.ok(await page.$(key('expand-' + added.id)))
  assert.equal(await page.$eval(key('unfinished-only'), el => el.checked), false)
})

test('the add command reveals the new empty module under an unfinished filter', async t => {
  const { page } = await fixture(t, [module('Writing', 60, [child('Outline')])])
  await click(page, 'unfinished-only')
  await page.evaluate(() => app.commands.executeCommandById('open-pomodoro:add-task'))
  await page.locator('.prompt-input').fill('Reading')
  await page.keyboard.press('Enter')
  await page.locator('.op-path-use').click()
  await page.waitForSelector('.op-module-budget input[type=number]', { visible: true })
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-plan-picker', { hidden: true })
  await settled(page)
  const added = (await rows(page)).find(row => row.folder === 'Reading')
  assert.ok(await page.$(key('expand-' + added.id) + '[aria-expanded=true]:focus'))
  assert.equal(await page.$eval(key('unfinished-only'), el => el.checked), false)
})

test('the add command opens a visible picker even when the edit footer is offscreen', async t => {
  const modules = Array.from({ length: 36 }, (_, index) => ({ ...module('Email', 0), id: 'id-' + index, title: 'Topic ' + index }))
  const { page } = await fixture(t, modules)
  await editMode(page, true)
  await click(page, 'delete-id-0')
  assert.ok(await page.$eval(key('expand-id-1'), el => el === document.activeElement && el.getBoundingClientRect().bottom <= innerHeight))
  await click(page, 'edit-module-id-1')
  assert.ok(await page.$(key('now-main') + ':disabled'))
  await page.evaluate(() => app.commands.executeCommandById('open-pomodoro:add-task'))
  await page.waitForFunction(() => [...document.querySelectorAll('.notice')].some(el => el.textContent.includes('Save or cancel')))
  assert.equal(await page.$('.op-plan-picker'), null)
  await click(page, 'cancel-module-id-1')
  assert.ok(await page.$eval(key('plan-add'), el => el.getBoundingClientRect().top > innerHeight))
  await page.evaluate(() => app.commands.executeCommandById('open-pomodoro:add-task'))
  await page.waitForSelector('.op-plan-picker .prompt', { visible: true })
  assert.ok(await page.$eval('.op-plan-picker .prompt', el => {
    const rect = el.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom <= innerHeight
  }))
})

test('disabled module handles cannot reorder the plan during a row edit', async t => {
  const { page } = await fixture(t, [module('Email', 15), module('Writing', 30), module('Research', 45)])
  await editMode(page, true)
  await click(page, 'edit-module-Email')
  assert.ok(await page.$(key('grip-Writing') + ':disabled'))
  await drag(page, 'Writing', 'Research')
  await settled(page)
  assert.deepEqual(await order(page), ['Email', 'Writing', 'Research'])
  assert.ok(await page.$(key('module-name-Email')))
})

test('direct minutes preview, field navigation, invalid input and whole-plan cancel', async t => {
  const { page } = await fixture(t, [module('Writing', 60, [child('Outline')]), module('Email', 240)])
  const original = await read(page)
  const toggle = key('plan-edit')
  const writing = key('minutes-Writing'), email = key('minutes-Email')
  const focused = () => page.evaluate(() => document.activeElement.dataset.opFocus)
  assert.equal(await page.$eval(toggle, el => el.textContent), 'Edit plan')
  assert.equal(await page.$('.op-plan-minutes, .op-plan-status, .op-plan-cancel'), null)
  await editMode(page, true)
  assert.ok(await page.$(key('today-tab') + '[aria-pressed=true]'))
  assert.equal(await page.$eval(toggle + '.mod-cta', el => el.textContent), 'Save today’s plan')
  assert.ok(await page.$(key('default-tab') + '[aria-pressed=false]'))
  assert.equal(await page.$eval(key('edit-module-Writing'), el => el.disabled), true)
  await page.click(writing)
  await page.keyboard.type('90')
  await budget(page, '5h 30m')
  assert.match(await page.$eval('.op-plan-total', el => el.textContent), /5h → 5h 30m/)
  await page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.render())
  await page.keyboard.press('Escape')
  assert.equal(await page.$eval(writing, el => el.value), '60')
  await typeMinutes(page, 'Writing', 90)
  await page.keyboard.press('Tab')
  assert.equal(await focused(), 'add-task-Writing')
  await page.focus(writing)
  await page.keyboard.press('Enter')
  assert.equal(await focused(), 'minutes-Email')
  await page.keyboard.down('Shift')
  await page.keyboard.press('Enter')
  await page.keyboard.up('Shift')
  assert.equal(await focused(), 'minutes-Writing')
  await page.keyboard.press('Enter')
  assert.equal(await focused(), 'minutes-Email')
  await page.keyboard.type('1.5')
  await click(page, 'plan-edit')
  assert.equal(await focused(), 'minutes-Email')
  assert.ok(await page.$(email + '[aria-invalid=true]'))
  await page.keyboard.press('Escape')
  assert.equal(await page.$eval(email, el => el.value), '240')
  await click(page, 'edit-module-Email')
  await page.locator(key('module-name-Email')).fill('Inbox')
  await click(page, 'save-module-Email')
  await expand(page, 'Writing')
  await click(page, 'remove-Outline')
  assert.equal(await page.$(key('remove-Outline')), null)
  assert.deepEqual((await read(page)).days, original.days)
  await click(page, 'plan-cancel')
  await budget(page, '5h')
  assert.equal(await page.$(key('removal-undo') + ':enabled:not([inert] *)'), null)
  assert.ok(await page.$(key('done-Outline')))
  assert.deepEqual((await read(page)).days, original.days)
  assert.equal(await page.$('.op-plan-minutes, .op-plan-status'), null)
})

test('manual order survives reopening a finished module and note commands cannot bypass a plan draft', async t => {
  const { page } = await fixture(t, [module('Reading', 30), module('Email', 0)])
  await editMode(page, true)
  await click(page, 'add-task-Email')
  await page.keyboard.type('Reply')
  await page.keyboard.press('Enter')
  await settled(page)
  await page.keyboard.press('Escape')
  await page.focus(key('grip-Email'))
  await page.keyboard.press('ArrowUp')
  await settled(page)
  assert.deepEqual(await order(page), ['Email', 'Reading'])
  await page.evaluate(path => app.plugins.plugins['open-pomodoro'].planNote(app.vault.getFileByPath(path)), outline)
  assert.deepEqual((await read(page)).days[day].map(row => row.id), ['Reading', 'Email'])
  await editMode(page, false)
  assert.deepEqual((await read(page)).days[day].map(row => row.id), ['Email', 'Reading'])
})

test('a dirty plan blocks navigation first and cancel on a different day keeps unfinished task text', async t => {
  const { page } = await fixture(t, [module('Writing', 60)])
  const yesterday = '2026-12-01'
  await page.evaluate(async ({ day, yesterday }) => {
    const store = app.plugins.plugins['open-pomodoro'].store
    const state = structuredClone(store.state)
    state.days[yesterday] = [{ ...state.days[day][0], day: yesterday }]
    await store.replace(state)
  }, { day, yesterday })
  const show = date => page.evaluate(date => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(date), date)
  await typeMinutes(page, 'Writing', 80)
  assert.equal(await show(yesterday), false)
  assert.equal(await page.$eval(key('minutes-Writing'), el => el.value), '80')
  await click(page, 'add-task-Writing')
  await page.keyboard.type('Unfinished')
  await page.click('.op-plan-heading')
  await page.waitForSelector('.op-composer', { hidden: true })
  await editMode(page, false)
  assert.equal(await show(yesterday), true)
  await click(page, 'show-daily-plan')
  await editMode(page, true)
  await click(page, 'plan-cancel')
  assert.equal(await show(null), true)
  await editMode(page, true)
  await click(page, 'add-task-Writing')
  assert.equal(await page.$eval('.op-composer', el => el.textContent), 'Unfinished')
})

const syncFirstBudget = (page, estimate) => page.evaluate(async (day, estimate) => {
  const store = app.plugins.plugins['open-pomodoro'].store
  const state = structuredClone(store.state)
  state.days[day][0].estimate = estimate
  await store.replace(state)
}, day, estimate)

test('Escape after a pristine field sync keeps the externally saved budget', async t => {
  const { page } = await fixture(t, [module('Writing', 60)])
  await editMode(page, true)
  await page.focus(key('minutes-Writing'))
  await syncFirstBudget(page, 90)
  assert.equal(await page.$eval(key('minutes-Writing') + ':focus', el => el.value), '90')
  await page.keyboard.press('Escape')
  assert.equal(await page.$eval(key('minutes-Writing'), el => el.value), '90')
  await typeMinutes(page, 'Writing', 0)
  await syncFirstBudget(page, 120)
  assert.equal(await page.$eval(key('minutes-Writing') + ':focus', el => el.value), '0')
  await page.keyboard.press('Escape')
  assert.equal(await page.$eval(key('minutes-Writing'), el => el.value), '120')
  await setTarget(page, 'Writing', 75)
  assert.equal((await read(page)).days[day][0].estimate, 75)
})

test('replacing a different reference with the same path cannot approve a stale link', async t => {
  const { page } = await fixture(t, [module('Writing', 60)])
  await page.evaluate(() => app.vault.create('Writing/Appendix.md', '').then(() => {}))
  await editMode(page, true)
  await click(page, 'add-task-Writing')
  for (const query of ['[[Chapter 3', ' and [[Appendix']) {
    await page.keyboard.type(query)
    await page.waitForSelector('.op-recent-tasks [aria-selected=true]')
    await page.keyboard.press('Enter')
  }
  await page.locator('.op-plan-task-entry .mod-cta').click()
  await settled(page)
  const task = (await rows(page))[0].children[0]
  await page.evaluate(async path => {
    await app.vault.delete(app.vault.getFileByPath(path))
    await app.vault.create(path, 'new')
  }, outline)
  await click(page, 'edit-task-' + task.id)
  const replaceLink = async index => {
    await page.$$eval('.op-composer .op-atom', (atoms, index) => atoms[index].click(), index)
    await page.type('.op-inspection input[type=search]', outline)
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await settled(page)
  }
  await replaceLink(1)
  assert.ok(await page.$('.op-composer'))
  assert.equal((await rows(page))[0].children[0].title, task.title)
  await replaceLink(0)
  await page.waitForSelector('.op-composer', { hidden: true })
  await editMode(page, false)
  const saved = (await read(page)).days[day][0].children[0]
  assert.deepEqual(saved.content.filter(part => part.type === 'file').map(part => part.path), [outline, outline])
})

test('minute changes refresh pointer and keyboard sorting and undo preserves the underlying module order', async t => {
  const { page } = await fixture(t, [module('Writing', 30, [child('Outline')]), module('Reading', 60), module('Email', 0)])
  await editMode(page, true)
  assert.equal(await page.$(key('grip-Email')), null)
  await typeMinutes(page, 'Email', 45)
  assert.equal(await page.$eval(key('minutes-Email') + ':focus', el => el.value), '45')
  assert.ok(await page.$(key('grip-Email')))
  assert.equal(await page.$eval('[data-sort-id="Email"]', el => el.dataset.done), 'false')
  await drag(page, 'Email', 'Reading')
  assert.deepEqual(await order(page), ['Writing', 'Email', 'Reading'])
  await page.focus(key('grip-Email'))
  await page.keyboard.press('ArrowDown')
  await settled(page)
  assert.deepEqual(await order(page), ['Writing', 'Reading', 'Email'])
  await typeMinutes(page, 'Email', 0)
  assert.equal(await page.$(key('grip-Email')), null)
  assert.equal(await page.$eval('[data-sort-id="Email"]', el => el.dataset.done), 'true')
  await typeMinutes(page, 'Writing', 0)
  await expand(page, 'Writing')
  await click(page, 'remove-Outline')
  assert.equal((await order(page))[0], 'Reading')
  await click(page, 'removal-undo')
  assert.equal((await order(page))[0], 'Writing')
  await editMode(page, false)
  assert.deepEqual((await read(page)).days[day].map(row => row.id), ['Writing', 'Reading', 'Email'])
})

test('minute-field native undo survives group changes and removal undo preserves a concurrent rotation', async t => {
  const { page } = await fixture(t, [module('Writing', 60), module('Research', 60)])
  await typeMinutes(page, 'Writing', 0)
  assert.deepEqual(await order(page), ['Research', 'Writing'])
  // Dispatch the browser editing command for Cmd/Ctrl+Z, independent of the test host's key mapping.
  await page.keyboard.press('KeyZ', { text: '', commands: ['undo'] })
  assert.equal(await page.$eval(key('minutes-Writing') + ':focus', el => el.value), '60')
  assert.deepEqual(await order(page), ['Writing', 'Research'])
  await openModulePicker(page)
  await page.locator('.prompt-input').fill('Reading')
  await page.keyboard.press('Enter')
  await page.locator('.op-path-use').click()
  await page.locator('.op-module-budget input[type=number]').fill('30')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-plan-picker', { hidden: true })
  const added = (await order(page)).at(-1)
  await click(page, 'delete-' + added)
  // A timer rotation publishes existing row objects in a new order, leaving the undo receipt valid.
  await page.evaluate(async day => {
    const store = app.plugins.plugins['open-pomodoro'].store
    const state = store.state
    await store.reload(async () => ({ ...state, days: { ...state.days, [day]: state.days[day].slice().reverse() } }))
  }, day)
  assert.deepEqual(await order(page), ['Research', 'Writing'])
  await click(page, 'removal-undo')
  await editMode(page, false)
  assert.deepEqual((await read(page)).days[day].map(row => row.id), ['Research', 'Writing', added])
})

test('a finished module sharing a task ID leaves the task keyboard grip active', async t => {
  const writing = module('Writing', 60, [child('Reading'), child('Notes')])
  const { page } = await fixture(t, [writing, module('Reading', 0)])
  await expand(page, 'Writing')
  await editMode(page, true)
  await page.focus('.op-child-line[data-sort-id="Reading"] .op-grip')
  await page.keyboard.press('ArrowDown')
  await settled(page)
  assert.deepEqual(await childOrder(page), ['Notes', 'Reading'])
  assert.deepEqual(await order(page), ['Writing', 'Reading'])
})

test('a typed prefix matching the old budget keeps the pending sync deferred until blur', async t => {
  const { page } = await fixture(t, [module('Writing', 5)])
  await typeMinutes(page, 'Writing', 7)
  await syncFirstBudget(page, 8)
  await typeMinutes(page, 'Writing', 5)
  await syncFirstBudget(page, 9)
  await page.keyboard.type('0')
  assert.equal(await page.$eval(key('minutes-Writing') + ':focus', el => el.value), '50')
  await typeMinutes(page, 'Writing', 5)
  await page.keyboard.press('Enter')
  await page.waitForFunction(sel => document.querySelector(sel).value === '9', {}, key('minutes-Writing'))
})

test('consecutive arrow keys stay on a child sharing its module ID after redraw', async t => {
  const writing = module('Writing', 60, [child('Writing'), child('Notes'), child('End')])
  const { page } = await fixture(t, [writing, module('Reading', 30)])
  await expand(page, 'Writing')
  await editMode(page, true)
  await page.focus('.op-child-line[data-sort-id="Writing"] .op-grip')
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('ArrowDown')
    await settled(page)
  }
  assert.deepEqual(await childOrder(page), ['Notes', 'End', 'Writing'])
  assert.deepEqual(await order(page), ['Writing', 'Reading'])
})

test('a deferred sync selects all new digits on Enter and lets a held Cancel click land', async t => {
  const { page } = await fixture(t, [module('Writing', 5), module('Research', 5)])
  await typeMinutes(page, 'Writing', 7)
  await page.evaluate(async day => {
    const store = app.plugins.plugins['open-pomodoro'].store
    const state = structuredClone(store.state)
    state.days[day][1].estimate = 120
    await store.replace(state)
  }, day)
  await typeMinutes(page, 'Writing', 5)
  await page.keyboard.press('Enter')
  await page.keyboard.type('6')
  assert.equal(await page.$eval(key('minutes-Research') + ':focus', el => el.value), '6')
  await syncFirstBudget(page, 9)
  await typeMinutes(page, 'Research', 120)
  await page.click(key('plan-cancel'), { delay: 150 })
  await settled(page)
  assert.equal(await editing(page), false)
  assert.deepEqual((await rows(page)).map(row => row.estimate), [9, 120])
})

test('a pending sync follows an unrelated row removal and a minutes field focused on pointer down', async t => {
  const { page } = await fixture(t, [module('Writing', 5), module('Research', 30)])
  await typeMinutes(page, 'Writing', 7)
  await syncFirstBudget(page, 9)
  await typeMinutes(page, 'Writing', 5)
  await page.hover(key('minutes-Research'))
  await page.mouse.down()
  await page.keyboard.type('6')
  await page.mouse.up()
  await editMode(page, false)
  assert.deepEqual((await rows(page)).map(row => row.estimate), [9, 6])
  await typeMinutes(page, 'Writing', 7)
  await syncFirstBudget(page, 11)
  await typeMinutes(page, 'Writing', 9)
  await page.click(key('delete-Research'), { delay: 100 })
  await editMode(page, false)
  assert.deepEqual((await rows(page)).map(row => row.estimate), [11])
})

test('a minutes field removed during sync cannot redirect typing to the previous module', async t => {
  const { page } = await fixture(t, [module('Writing', 5), module('Research', 30)])
  await typeMinutes(page, 'Writing', 7)
  await page.evaluate(async day => {
    const store = app.plugins.plugins['open-pomodoro'].store
    const state = structuredClone(store.state)
    state.days[day].pop()
    await store.replace(state)
  }, day)
  await typeMinutes(page, 'Writing', 5)
  await page.hover(key('minutes-Research'))
  await page.mouse.down()
  await page.keyboard.type('6')
  await page.mouse.up()
  assert.equal(await page.$('.op-plan-minutes input:focus'), null)
  await editMode(page, false)
  assert.deepEqual((await rows(page)).map(row => row.estimate), [5])
})

test('plan actions stay coral in both themes while linked notes keep the vault accent', async t => {
  const { page } = await fixture(t, [module('Writing', 60, [child('Outline', false, 25, outline)])])
  await expand(page, 'Writing')
  await editMode(page, true)
  const style = (selector, property) => page.$eval(selector, (el, prop) => getComputedStyle(el)[prop], property)
  const add = '.op-plan-task-entry .mod-cta'
  const contrast = () => page.$eval(add, button => {
    // Resolve CSS color-mix() to sRGB before measuring the rendered button colors.
    const pixels = document.createElement('canvas').getContext('2d')
    const luminance = color => {
      pixels.fillStyle = color
      pixels.fillRect(0, 0, 1, 1)
      const [r, g, b] = Array.from(pixels.getImageData(0, 0, 1, 1).data, x => {
        const s = x / 255
        return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4
      })
      return .2126 * r + .7152 * g + .0722 * b
    }
    const css = getComputedStyle(button)
    const ink = luminance(css.color), fill = luminance(css.backgroundColor)
    return (Math.max(ink, fill) + .05) / (Math.min(ink, fill) + .05)
  })
  for (const [theme, coral] of [['light', 'rgb(180, 75, 45)'], ['dark', 'rgb(236, 132, 102)']]) {
    await page.evaluate(theme => {
      document.body.classList.remove('theme-light', 'theme-dark')
      document.body.classList.add('theme-' + theme)
      document.body.style.setProperty('--interactive-accent', '#008844')
      document.body.style.setProperty('--text-accent', '#008844')
    }, theme)
    await page.mouse.move(0, 0)
    await settled(page)
    assert.equal(await style('.op-plan-edit', 'backgroundColor'), coral)
    assert.equal(await style('.op-plan-regenerate', 'color'), coral)
    assert.equal(await style('.op-plan-task-link', 'color'), 'rgb(0, 136, 68)')
    const muted = await style('.op-plan-minutes', 'color')
    for (const action of ['.op-plan-add-task', '.op-add-lesson', '.op-edit-item', '.op-plan-delete', '.op-plan-remove'])
      assert.equal(await style(action, 'color'), muted, action)
    await page.focus(key('minutes-Writing'))
    assert.equal(await style('.op-plan-minutes', 'borderColor'), coral)
    await click(page, 'add-task-Writing')
    await page.keyboard.type('Draft')
    assert.equal(await style('.op-plan-task-entry', 'borderColor'), coral)
    assert.equal(await style(add, 'color'), coral)
    assert.notEqual(await style(add, 'backgroundColor'), coral)
    assert.ok(await contrast() >= 4.5, theme + ' Add')
    await page.hover(add)
    await settled(page)
    assert.ok(await page.$(add + ':enabled:hover'))
    assert.ok(await contrast() >= 4.5, theme + ' Add hover')
    await page.mouse.down()
    await settled(page)
    assert.ok(await page.$(add + ':active'))
    assert.ok(await contrast() >= 4.5, theme + ' Add pressed')
    await page.mouse.up()
    await click(page, 'plan-cancel')
    await click(page, 'default-tab')
    assert.equal(await style('.op-default-save', 'backgroundColor'), coral)
    await click(page, 'today-tab')
    await editMode(page, true)
  }
})

test('an empty plan can still be restored from defaults through Edit plan', async t => {
  const { page } = await fixture(t, [])
  await run(page, { type: 'save-default-plan', day, basis: '[]', rows: [module('Writing', 60)] })
  await page.waitForSelector(key('plan-edit'))
  assert.equal(await page.$(key('regenerate-plan')), null)
  assert.deepEqual(await order(page), [])
  await editMode(page, true)
  await click(page, 'regenerate-plan')
  await page.locator('.modal-content .mod-warning').click()
  await page.waitForSelector(key('expand-Writing'))
  assert.equal(await editing(page), false)
})

test('the two plan tabs share budget controls and regeneration requires confirmation and retains work', async t => {
  const base = 'Projects'
  const coding = { ...module('coding', 180, [child('Review', true), child('Practice')]), folder: base + '/coding' }
  const design = { ...module('system-design', 240), folder: base + '/system-design' }
  const extra = { ...module('reading', 25), folder: base + '/reading' }
  const { page, vault } = await fixture(t, [coding, design], [record('session', coding, 25)],
    [base, coding.folder, design.folder, extra.folder])
  await page.setViewport({ width: 1512, height: 960 })
  assert.equal(await page.$(key('regenerate-plan')), null)
  await editMode(page, true)
  assert.ok(await page.$(key('regenerate-plan') + ':disabled'))
  await click(page, 'plan-cancel')
  await run(page, { type: 'save-default-plan', day, basis: '[]', rows: [{ ...coding, id: 'template-code', children: [] }, design, extra] })
  await openPlanner(page, vault, 'zh', now)
  const before = await read(page)
  const shot = async (name, selector = '.op-tasks') => {
    if (!process.env.OPENPOMODORO_PLAN_DIR) return
    await page.mouse.move(0, 0)
    await (await page.$(selector)).screenshot({ path: join(process.env.OPENPOMODORO_PLAN_DIR, name + '.png') })
  }
  const checkFocus = async selector => {
    await page.focus(selector)
    assert.ok(await page.$eval(selector, input => {
      const inner = getComputedStyle(input), outer = getComputedStyle(input.parentElement)
      return inner.borderWidth === '0px' && inner.boxShadow === 'none' && inner.outlineStyle === 'none'
        && outer.borderWidth === '1px' && outer.borderColor === 'rgb(180, 75, 45)'
    }))
  }
  await shot('execute')
  await click(page, 'default-tab')
  assert.equal(await page.$eval('.op-default-name small', el => el.textContent), base)
  await page.$eval(key('default-tab'), el => el.blur())
  await shot('preview')
  await click(page, 'default-edit')
  await checkFocus(key('default-minutes-reading'))
  await shot('default')
  await click(page, 'today-tab')
  await editMode(page, true)
  await page.$eval(key('today-tab'), el => el.blur())
  await shot('today')
  await page.click('.op-default-add')
  await page.waitForSelector('.op-module-budget input[type=text]', { visible: true })
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-plan-picker', { hidden: true })
  await checkFocus(key('minutes-coding'))
  await page.focus(key('slider-coding'))
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.$eval(key('minutes-coding'), el => el.value), '181')
  assert.equal(await page.$eval('.op-default-summary strong', el => el.textContent), '7h 1m')
  await click(page, 'default-tab')
  assert.equal(await page.$eval(key('minutes-coding'), el => el.value), '181')
  await click(page, 'regenerate-plan')
  assert.equal(await page.$('.modal-content .mod-warning'), null)
  await page.type(key('plan-search'), 'reading')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('.op-plan-module').length === 3)
  await page.setViewport({ width: 360, height: 900 })
  await settled(page)
  assert.ok(await page.$eval('.op-tasks', el => el.scrollWidth <= el.clientWidth + 1))
  await shot('narrow')
  await page.setViewport({ width: 1512, height: 960 })
  await click(page, 'plan-cancel')
  assert.equal(await page.$(key('regenerate-plan')), null)
  await editMode(page, true)
  await click(page, 'regenerate-plan')
  await page.waitForSelector('.modal-content .mod-warning')
  await shot('confirm', '.modal')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.modal-content .mod-warning', { hidden: true })
  assert.deepEqual((await read(page)).days, before.days)
  await click(page, 'regenerate-plan')
  await page.locator('.modal-content .mod-warning').click()
  await page.waitForSelector(key('expand-reading'))
  assert.equal(await page.$(key('regenerate-plan')), null)
  const after = await read(page)
  assert.deepEqual(after.days[day].map(row => row.id), ['coding', design.id, 'reading'])
  assert.deepEqual(after.days[day][0].children, before.days[day][0].children)
  assert.deepEqual(after.records, before.records)
  assert.deepEqual(after.defaults, before.defaults)
})
