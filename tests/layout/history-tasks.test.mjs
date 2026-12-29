import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { emptyPlan } from '../../src/model.ts'
import { openHistoryTimeline, openPlanner, openTestVault } from './obsidian.mjs'

const day = '2026-03-19', next = '2026-03-20'
// Kiritimati is already on March 20 while a system clock in UTC still reads March 19.
const stamp = (time, date = day) => Date.parse(date + 'T' + time + ':00+14:00')
const child = (id, estimate, title = id) => ({ id, title, estimate, path: null, done: false })
const module = (children, id = 'Writing') => ({ id, folder: id, title: '', note: null, day, completedAt: null,
  children, estimate: children.reduce((sum, task) => sum + task.estimate, 0) })
const record = (id, start, end, task) => ({ id, kind: 'focus', type: null, planDay: day, taskId: 'Writing',
  folder: 'Writing', title: 'Writing', note: null, planned: null, start, end,
  ...(task && { tasks: [ { id: task.id, title: task.title } ] }) })
const key = id => '[data-op-focus="' + id + '"]'
const details = '.op-history-tasks'
const summary = details + ' summary'
const text = (page, selector) => page.$eval(selector, el => el.textContent)
const rows = page => page.$$eval(details + '[open] li', items => items.map(item => [...item.children].map(el => el.textContent)))
async function show(page, selected) {
  await page.locator(key('date')).click()
  await page.locator('.op-calendar [data-day="' + selected + '"]').click()
  await openHistoryTimeline(page)
}
async function fixture(t, modules, records, now = stamp('12:00', next), locked = false) {
  const { page, vault } = await openTestVault(t)
  page.setDefaultTimeout(7000)
  await page.emulateTimezone('UTC')
  const state = emptyPlan()
  Object.assign(state.settings, { timeZone: 'Pacific/Kiritimati' })
  state.days[day] = modules
  state.days[next] = [{ ...module([child('Today only', 60)], 'Reading'), day: next }]
  state.records = records
  if (locked) state.stops[day] = stamp('22:00')
  const path = join(vault, '.obsidian/plugins/open-pomodoro/data.json')
  await page.evaluate(async () => {
    for (const name of ['Writing', 'Reading']) await app.vault.createFolder(name)
  })
  await writeFile(path, JSON.stringify(state))
  await openPlanner(page, vault, 'en', now)
  return { page, vault, read: () => readFile(path, 'utf8') }
}
async function tick(page, time) {
  await page.evaluate(time => {
    window.plannerTestTime = time
    app.plugins.plugins['open-pomodoro'].tick()
  }, time)
}
async function mark(page, id, done) {
  await page.locator(key('done-' + id)).click()
  await page.waitForFunction((day, id, done) =>
    app.plugins.plugins['open-pomodoro'].store.state.days[day].find(row => row.id === 'Writing').children.find(c => c.id === id).done === done, {}, day, id, done)
}
async function openModule(page) {
  const expand = key('expand-Writing')
  if (await page.$eval(expand, el => el.ariaExpanded === 'false')) await page.locator(expand).click()
  // The buttons already have their final positions while the opening list still clips them.
  await page.waitForFunction(() => document.querySelector('.op-child-list')?.getAnimations().length === 0)
}

test('Writing history reconciles task and module focus, preserves the vault and exposes both keyboard actions', async t => {
  const outline = child('Outline', 30), draft = child('Draft', 45), proof = child('Proofread', 15)
  const { page, read } = await fixture(t, [module([outline, draft, proof])], [
    { ...record('outline', stamp('09:00'), stamp('09:15')), tasks: [{ id: 'removed', title: 'Removed' },
      { id: outline.id, title: outline.title }, { id: draft.id, title: draft.title }] },
  ], stamp('09:20'))
  await openModule(page)
  await mark(page, 'Outline', true)
  await tick(page, stamp('10:30'))
  await page.evaluate(async ({ draft, moduleOnly }) => {
    const plugin = app.plugins.plugins['open-pomodoro']
    for (const record of [draft, moduleOnly]) await plugin.run({ type: 'add-record', id: record.id, record })
  }, { draft: record('draft', stamp('10:00'), stamp('10:25'), draft), moduleOnly: record('other', stamp('10:25'), stamp('10:30')) })
  await tick(page, stamp('12:00', next))
  const original = await read()
  await show(page, day)
  assert.equal(await page.$('.op-tasks'), null)
  assert.equal(await text(page, '.op-history-modules tbody td'), '45 / 90m')
  assert.equal(await text(page, summary), 'Show 3 tasks (1 done)')
  assert.equal(await page.$eval(summary, el => el.ariaLabel), 'Writing · Show 3 tasks (1 done)')
  assert.equal(await page.$(details + '[open]'), null)
  await page.focus('.op-module-link')
  await page.keyboard.press('Tab')
  assert.ok(await page.evaluate(() => document.activeElement.matches('.op-history-tasks summary')))
  await page.keyboard.press('Enter')
  assert.deepEqual(await rows(page), [
    ['Draft', 'Unfinished'], ['Proofread', 'Unfinished'], ['Outline', 'Done · marked at 09:20'],
  ])
  assert.deepEqual(await page.$$eval(key('timeline-record-outline') + ' .op-record-expanded .op-record-plan-task',
    els => els.map(el => el.textContent)), ['Draft', 'Outline', 'Removed'])
  if (process.env.OPENPOMODORO_HISTORY_TASK_SCREENSHOT) {
    await (await page.$('.op-history-modules')).screenshot({ path: process.env.OPENPOMODORO_HISTORY_TASK_SCREENSHOT })
  }
  await page.keyboard.press('Space')
  assert.equal(await page.$(details + '[open]'), null)
  await page.keyboard.down('Shift')
  await page.keyboard.press('Tab')
  await page.keyboard.up('Shift')
  await page.keyboard.press('Enter')
  assert.match(await text(page, '.op-module-records'), /09:00–09:15/)
  await page.keyboard.press('Enter')
  assert.ok(await page.evaluate(() => document.activeElement.matches('.op-module-link')))
  assert.equal(await read(), original)
})

test('overlap and midnight use saved task IDs, including zero targets and removed tasks', async t => {
  const title = 'Draft the paper and check the revision notes for the introduction before submitting the manuscript'
  const active = child('active', 0, title), old = { ...child('old', 15, title), done: true }
  const { page } = await fixture(t, [module([active, old])], [
    record('before', stamp('23:40'), stamp('23:55')),
    record('overnight', stamp('23:50'), stamp('00:10', next), active),
  ])
  await show(page, day)
  await page.setViewport({ width: 1400, height: 1000 })
  await page.locator(summary).click()
  for (const [width, theme] of [[1024, 'theme-light'], [360, 'theme-dark']]) {
    await page.$eval('.op-view', (el, width, theme) => {
      el.style.width = width + 'px'
      document.body.classList.remove('theme-light', 'theme-dark')
      document.body.classList.add(theme)
    }, width, theme)
    assert.deepEqual(await rows(page), [[title, 'Unfinished'], [title, 'Done · time unavailable']])
    const layout = await page.$eval(details + ' li', row => {
      const pane = row.closest('.op-view').getBoundingClientRect()
      return { width: pane.width, fits: [...row.children].every(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const box = range.getBoundingClientRect()
        return box.width > 0 && box.left >= pane.left && box.right <= pane.right
      }), nameHeight: row.firstElementChild.offsetHeight }
    })
    assert.equal(layout.width, width)
    assert.ok(layout.fits)
    if (width === 360) assert.ok(layout.nameHeight > 32)
  }
  await page.locator(key('history-plan')).click()
  assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'history-plan')
  await openModule(page)
  async function remove(id) {
    await page.evaluate(() => document.querySelector('.op-tasks:not(.op-plan-editing) .op-plan-edit')?.click())
    await page.locator(key('remove-' + id)).click()
    await page.waitForSelector(key('remove-' + id), { hidden: true })
    await page.locator(key('plan-edit')).click()
    await page.waitForSelector('.op-plan-editing', { hidden: true })
  }
  await remove('active')
  await openHistoryTimeline(page)
  await page.locator(summary).click()
  assert.deepEqual(await rows(page), [[title, 'Done · time unavailable']])
  await page.locator(key('history-plan')).click()
  await openModule(page)
  await remove('old')
  await openHistoryTimeline(page)
  assert.equal(await page.$(details), null)
  assert.equal(await text(page, '.op-history-modules tbody td'), '30 / 15m')
  await page.locator('.op-module-link').click()
  assert.match(await text(page, '.op-module-records'), /23:50–Next day 00:1015m/)
})

test('a zero-record saved plan keeps mark times across reopen and reload, using the planner calendar', async t => {
  const { page, vault, read } = await fixture(t, [module([child('Same-day', 10), child('Later', 5)]),
    module([], 'Reading')], [], stamp('23:45'))
  await openModule(page)
  await mark(page, 'Later', true)
  await mark(page, 'Later', false)
  assert.equal(JSON.parse(await read()).days[day][0].children.find(task => task.id === 'Later').completedAt, undefined)
  await tick(page, stamp('23:50'))
  await mark(page, 'Same-day', true)
  const now = stamp('00:40', next)
  await tick(page, now)
  assert.equal(await page.evaluate(() => new Date(Date.now()).getDate()), 19)
  await show(page, day)
  await page.locator(key('show-daily-plan')).click()
  await openModule(page)
  await mark(page, 'Later', true)
  await openPlanner(page, vault, 'en', now)
  // Today's planned total sits in the summary card beside the focus total.
  const budget = await text(page, '.op-summary-goal')
  const original = await read()
  await show(page, day)
  assert.equal(await text(page, '.op-empty-history h2'), 'Saved plan')
  assert.equal((await page.$$(details)).length, 1)
  assert.equal(await page.$('.op-tasks'), null)
  await page.locator(summary).click()
  assert.deepEqual(await rows(page), [
    ['Same-day', 'Done · marked at 23:50'], ['Later', 'Done · marked at Next day 00:40'],
  ])
  await page.locator(key('today')).click()
  assert.equal(await text(page, '.op-summary-goal'), budget)
  assert.equal(await read(), original)
})

test('locked history opens a read-only plan and a recorded date without a plan offers no tasks', async t => {
  const legacy = { ...child('Legacy', 5), done: true }, reached = child('Reached', 5)
  const earlier = '2026-03-18'
  const orphan = { ...record('unplanned', stamp('09:00', earlier), stamp('09:25', earlier)), planDay: earlier }
  const { page, read } = await fixture(t, [module([reached, legacy]), module([], 'Reading')], [
    record('reached', stamp('09:00'), stamp('09:05'), reached), orphan,
  ], stamp('12:00', next), true)
  const original = await read()
  await show(page, day)
  assert.equal(await page.$('.op-tasks'), null)
  await page.locator(summary).click()
  assert.deepEqual(await rows(page), [['Reached', 'Unfinished'], ['Legacy', 'Done · time unavailable']])
  await page.locator(key('history-plan')).click()
  await openModule(page)
  assert.equal(await page.$eval(key('done-Legacy'), el => el.disabled), true)
  assert.equal(await page.$(key('plan-add')), null)
  await show(page, earlier)
  assert.match(await text(page, '.op-history-modules'), /No plan was saved/)
  assert.equal(await page.$(details), null)
  await show(page, day)
  assert.equal(await page.$('.op-tasks, .op-history-tasks[open]'), null)
  assert.equal(await read(), original)
})

test('a dirty history edit can be saved before switching to plan and tasks', async t => {
  const task = child('Review', 30)
  const { page, read } = await fixture(t, [module([task])], [record('draft', stamp('11:00'), stamp('11:15'), task)])
  await show(page, day)
  await page.locator(key('record-draft')).click()
  await page.locator('.op-record-form .op-task-comment-input').fill('Retain this note')
  await page.locator(key('history-plan')).click()
  await page.locator('.op-leave-record .mod-cta').click()
  await page.waitForSelector(key('history-plan') + '[aria-pressed=true]')
  assert.equal(JSON.parse(await read()).records[0].comment, 'Retain this note')
  await page.locator(key('today')).click()
  await page.waitForSelector('.op-now')
})

test('history separates top-level and daily lesson totals and opens the exact locked record with its task notes', async t => {
  const parent = { id: 'chapter', title: 'Ch07 · Recommendations' }
  const lessons = [{ id: 'a', title: '01 Requirements', path: 'Writing/01 Requirements.md' },
    { id: 'b', title: '02 Data strategy' }, { id: 'c', title: '03 Features' }]
  const prior = '2026-03-18'
  const chapter = { ...child(parent.id, 60, parent.title), carry: { first: prior, from: prior, origin: 'course' }, subtasks: [
    { ...lessons[0], completed: { day: prior, at: stamp('09:15', prior) } },
    { ...lessons[1], completed: { day, at: stamp('09:15') } }, lessons[2],
  ] }
  const session = { ...record('review', stamp('09:00'), stamp('09:17')), comment: 'Check assumptions',
    tasks: [{ ...lessons[1], parent, comment: 'Review samples' }, { ...lessons[0], parent },
      { id: 'removed', title: 'Archived exercise' }] }
  const { page, read } = await fixture(t, [module([chapter, child('Quiz', 30)])], [session], stamp('12:00', next), true)
  await page.evaluate(() => app.vault.create('Writing/01 Requirements.md', '').then(() => {}))
  await show(page, day)
  const before = await read()
  const progress = 'Subtasks 2/3 total · 1 completed on ' + day
  assert.equal(await text(page, summary), 'Top-level tasks 0/2 · ' + progress)
  await page.locator(summary).click()
  assert.deepEqual((await rows(page))[0], [parent.title, 'Unfinished · ' + progress])
  await page.locator('.op-module-link').click()
  const list = '.op-module-records'
  await page.waitForSelector(list)
  assert.deepEqual(await page.$$eval(list + ' .op-review-title', rows => rows.map(el => el.innerText)),
    [parent.title, lessons[0].title, lessons[1].title, 'Archived exercise'])
  assert.equal(await text(page, list + ' .op-review-comment'), 'Review samples')
  assert.match(await text(page, list + ' .op-review-note'), /Check assumptions/)
  assert.equal(await page.$eval(list + ' .op-review-link', el => el.title), lessons[0].path)
  if (process.env.OP_REVIEW_DIR)
    await (await page.$('.modal:has(.op-module-records)')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'history-review.png') })
  await page.locator(list + ' .op-review-open').click()
  const body = key('timeline-record-review') + ' details[open]'
  await page.waitForSelector(body + ' summary:focus')
  assert.equal(await page.$(key('record-review')), null)
  await page.locator(body + ' .op-file-link').click()
  await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, lessons[0].path)
  assert.equal(await read(), before)
})

test('a module-only history entry focuses its original row even without a disclosure', async t => {
  const { page } = await fixture(t, [module([child('Draft', 30)])], [record('plain', stamp('09:00'), stamp('09:17'))])
  await show(page, day)
  await page.locator('.op-module-link').click()
  await page.locator('.op-review-open').click()
  await page.waitForSelector(key('timeline-record-plain') + ':focus')
})

test('a history task reference dismisses the dialog and opens the saved note', async t => {
  const path = 'Writing/Summary.md'
  const session = { ...record('linked', stamp('10:00'), stamp('10:18')),
    tasks: [{ id: 'archived', title: 'Read summary', path, customTitle: true, content: [
      { type: 'text', text: 'Read ' }, { type: 'file', path, alias: 'summary' },
    ] }] }
  const { page } = await fixture(t, [module([child('Draft', 30)])], [session])
  await page.evaluate(path => app.vault.create(path, '').then(() => {}), path)
  await show(page, day)
  await page.locator('.op-module-link').click()
  await page.locator('.op-module-records .op-review-link').click()
  await page.waitForSelector('.op-module-records', { hidden: true })
  await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, path)
})

test('undo restores the last historical module with its checklist and keeps records intact', async t => {
  const task = child('Draft', 15)
  const { page, read } = await fixture(t, [module([task])], [record('draft', stamp('09:00'), stamp('09:15'), task)])
  await show(page, day)
  await page.locator(key('history-plan')).click()
  const before = JSON.parse(await read())
  await page.locator(key('plan-edit')).click()
  await page.locator(key('delete-Writing')).click()
  await page.waitForSelector('.op-plan-empty')
  await page.locator(key('removal-undo')).click()
  await page.waitForSelector(key('expand-Writing'))
  const after = JSON.parse(await read())
  assert.deepEqual(after.days[day], before.days[day])
  assert.deepEqual(after.records, before.records)
})
