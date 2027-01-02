import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { emptyPlan } from '../../src/model.ts'
import { openPlanner, openTestVault } from './obsidian.mjs'

const day = '2026-12-27', next = '2026-12-28'
const at = date => Date.parse(date + 'T12:00Z')
const key = id => '[data-op-focus="' + id + '"]'
const state = page => page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state)
async function click(page, id) {
  await page.waitForSelector(key(id))
  await page.$eval(key(id), element => element.click())
  await page.waitForFunction(() => document.querySelector('.op-tasks')?.inert === false)
}
async function fixture(t, empty = false, language = 'en') {
  const { page, vault } = await openTestVault(t)
  page.setDefaultTimeout(6000)
  const plan = emptyPlan()
  Object.assign(plan.settings, { timeZone: 'UTC', carryDay: day })
  const folder = 'Machine Learning System Design'
  const title = 'Ch07 · Video Recommendation System.md'
  const path = folder + '/' + title
  const module = { id: 'study', title: '', folder, day, note: null, estimate: 120, completedAt: null }
  plan.defaults[day] = [module]
  plan.days[day] = [{ ...module, children: empty ? [] : [{ id: 'chapter', title, path, done: false }] }]
  await page.evaluate(async (folder, path) => {
    await app.vault.createFolder(folder)
    await app.vault.create(path, '')
  }, folder, path)
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(plan))
  await openPlanner(page, vault, language, at(day))
  await click(page, 'expand-study')
  await click(page, 'plan-edit')
  return { page, vault }
}

async function add(page, text) {
  await click(page, 'add-subtasks-chapter')
  await page.locator(key('paste-checklist-chapter')).click()
  await page.waitForSelector('.op-subtask-editor textarea', { visible: true })
  await page.focus('.op-subtask-editor textarea')
  await page.keyboard.sendCharacter(text)
  await page.click('.op-subtask-editor .mod-cta')
  await page.waitForSelector('.op-subtask-editor', { hidden: true })
  await page.waitForSelector('.op-subtask')
}

test('cancelling the first lesson returns focus to the plain task', async t => {
  const { page } = await fixture(t)
  await click(page, 'add-subtasks-chapter')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-composer', { hidden: true })
  assert.ok(await page.$(key('add-subtasks-chapter') + ':focus'))
})

test('subtasks stay open on an outside click or Tab, preserving the module, progress and new lesson draft', async t => {
  const { page } = await fixture(t)
  await add(page, 'First\nSecond')
  const toggle = key('subtasks-chapter')
  const stillOpen = async () => {
    assert.ok(await page.$('.op-subtasks'))
    assert.ok(await page.$(key('expand-study') + '[aria-expanded=true]'))
    assert.equal(await page.$eval(toggle, button => button.ariaExpanded), 'true')
    assert.equal(await page.$eval(toggle, button => button.textContent), '1/2')
  }
  await click(page, 'plan-edit')
  await page.click('.op-subtask input')
  await page.waitForFunction(() => document.querySelector('.op-subtask-progress').textContent === '1/2')
  await page.click('.op-subtask .op-rich-label')
  await click(page, 'plan-edit')
  await click(page, 'add-subtasks-chapter')
  await page.locator(key('paste-checklist-chapter')).click()
  await page.click('.op-subtask-editor button:not(.mod-cta)')
  await page.waitForSelector('.op-subtask-editor', { hidden: true })
  assert.ok(await page.$(toggle + '[aria-expanded=true]'))
  await page.focus('.op-subtask:last-child .op-plan-remove')
  await page.keyboard.press('Tab')
  const target = await page.evaluate(() => document.activeElement.dataset.opFocus)
  assert.equal(target, 'plan-add')
  await stillOpen()
  assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), target)

  await page.click(key('add-subtasks-chapter'))
  await page.keyboard.type('Third')
  await page.click('.op-plan-heading')
  await stillOpen()
  await page.click(key('add-subtasks-chapter'))
  assert.equal(await page.$eval('.op-composer', el => el.textContent), 'Third')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-composer', { hidden: true })
  await page.click('.op-plan-heading')
  await stillOpen()
  await page.click(toggle)
  await page.waitForSelector('.op-subtasks', { hidden: true })
  await page.click(toggle)
  assert.equal((await page.$$('.op-subtask')).length, 2)
  assert.ok(await page.$('.op-subtask input:checked'))
})

test('an expanded checklist follows the planner into a popout and folds only on request', async t => {
  const { page } = await fixture(t)
  await add(page, 'Lesson')
  const existing = new Set(page.browser().targets())
  const other = page.browser().waitForTarget(target => target.type() === 'page' && !existing.has(target))
  await page.evaluate(() => { app.workspace.moveLeafToPopout(app.workspace.getLeavesOfType('open-pomodoro-plan')[0]) })
  const popout = await (await other).page()
  popout.setDefaultTimeout(6000)
  await popout.bringToFront()
  await popout.waitForSelector('.op-subtask', { visible: true })
  await popout.click('.op-plan-heading')
  assert.ok(await popout.$('.op-subtasks'))
  await popout.click(key('subtasks-chapter'))
  await popout.waitForSelector('.op-subtasks', { hidden: true })
  assert.ok(await popout.$(key('subtasks-chapter') + '[aria-expanded=false]'))
})

test('a parent checkbox completes and reopens its whole checklist even when collapsed', async t => {
  const { page } = await fixture(t)
  await add(page, 'First\nSecond')
  await click(page, 'plan-edit')
  await click(page, 'subtasks-chapter')
  await click(page, 'done-chapter')
  assert.equal(await page.$eval('.op-subtask-progress', el => el.textContent), '2/2')
  assert.ok(await page.$(key('done-chapter') + ':checked'))
  await click(page, 'done-chapter')
  await click(page, 'subtasks-chapter')
  assert.equal(await page.$eval('.op-subtask-progress', el => el.textContent), '0/2')
  assert.equal(await page.$('.op-subtask input:checked'), null)
})

test('lesson progress survives restart, rolls forward once, and keeps the original daily plan', async t => {
  const { page, vault } = await fixture(t)
  await add(page, '- [x] Lesson 01 · Introduction\nLesson 02 · Problem definition\nLesson 03 · Feature engineering\nLesson 04 · Model evaluation')
  const rows = async () => (await tasks(page))[0].subtasks
  const [, two, three, four] = await rows()
  await click(page, 'plan-edit')
  await click(page, 'subtask-' + two.id)
  assert.equal(await page.$eval(key('done-chapter'), el => !el.disabled && el.indeterminate), true)
  assert.equal(await page.$eval('.op-subtask-progress', el => el.textContent), '2/4')
  await page.setViewport({ width: 1280, height: 920 })
  await page.mouse.move(10, 10)
  await page.evaluate(() => document.activeElement.blur())
  if (process.env.OP_SUBTASK_SCREENSHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_SUBTASK_SCREENSHOT })
  await click(page, 'subtasks-chapter')
  assert.equal(await page.$('.op-subtask'), null)
  await click(page, 'subtasks-chapter')
  await openPlanner(page, vault, 'zh', at(next))
  await click(page, 'expand-study')
  const task = (await state(page)).days[next][0].children[0]
  await click(page, 'subtasks-' + task.id)
  assert.equal(await page.$eval('.op-subtask-progress', el => el.textContent), '2/4')
  assert.deepEqual(await page.$$eval('.op-subtask .op-rich-label', els => els.map(el => el.textContent)), [three.title, four.title])
  await click(page, 'earlier-' + task.id)
  assert.equal((await page.$$('.op-subtask')).length, 4)
  await page.$eval('.op-view', el => { el.style.width = '260px' })
  assert.ok(await page.$$eval('.op-subtask:has(time)', (rows, day) => rows.length === 2 && rows.every(row => {
    const label = row.querySelector('.op-rich-label')
    return label.clientWidth > 0 && row.scrollWidth <= row.clientWidth && row.querySelector('time').title.includes(day)
  }), day))
  await click(page, 'earlier-' + task.id)
  await page.setViewport({ width: 530, height: 900 })
  await page.$eval('.op-view', el => { el.style.width = '360px' })
  assert.ok(await page.$eval('.op-task-viewport', el => el.scrollWidth <= el.clientWidth))
  if (process.env.OP_SUBTASK_NARROW) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_SUBTASK_NARROW })
  await click(page, 'subtask-' + three.id)
  await click(page, 'subtask-' + four.id)
  assert.ok(await page.$(key('done-' + task.id) + ':checked'))
  assert.equal((await rows()).filter(item => item.completed).length, 2)
  await page.click(key('previous-day'))
  await click(page, 'show-daily-plan')
  await click(page, 'expand-study')
  assert.equal(await page.$eval('.op-subtask-progress', el => el.textContent), '2/4')
  await click(page, 'subtasks-chapter')
  assert.equal((await page.$$('.op-subtask input:checked')).length, 2)
})

test('subtask edit, keyboard reorder, undo, completion and global carry', async t => {
  const { page, vault } = await fixture(t)
  await add(page, 'First\nSecond')
  const task = async () => (await tasks(page))[0]
  const [first, second] = (await task()).subtasks
  await page.focus('.op-subtask[data-sort-id="' + second.id + '"] .op-grip')
  await page.keyboard.press('ArrowUp')
  await page.waitForFunction(() => document.querySelector('.op-subtask .op-rich-label').textContent === 'Second')
  await click(page, 'edit-subtask-' + first.id)
  await page.$eval('.op-composer', el => window.getSelection().selectAllChildren(el))
  await page.keyboard.type('Renamed')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-composer', { hidden: true })
  assert.equal((await task()).subtasks[1].title, 'Renamed')
  await click(page, 'plan-edit')
  await click(page, 'subtask-' + second.id)
  await click(page, 'plan-edit')
  await click(page, 'remove-subtask-' + first.id)
  assert.equal((await task()).done, true)
  await click(page, 'removal-undo')
  assert.equal((await task()).done, false)
  assert.equal((await task()).subtasks[1].title, 'Renamed')
  await openPlanner(page, vault, 'en', at(next))
  assert.deepEqual((await state(page)).days[next][0].children[0].subtasks.map(item => item.title), ['Second', 'Renamed'])
})

test('editing lessons leaves the focus timer intact and respects the day cutoff', async t => {
  const { page } = await fixture(t)
  await page.evaluate(async day => {
    const plugin = app.plugins.plugins['open-pomodoro']
    await plugin.run({ type: 'set-focus-hours', day, hours: { start: '08:00', end: '13:00' } })
    await plugin.run({ type: 'start-focus', id: 'timer', taskId: 'study', minutes: 25 })
  }, day)
  const before = (await state(page)).timer
  await add(page, 'Part A\nPart B')
  await click(page, 'plan-edit')
  await page.click('.op-subtask input')
  await page.waitForFunction(() => document.querySelector('.op-subtask-progress').textContent === '1/2')
  assert.deepEqual((await state(page)).timer, before)
  await page.evaluate(async () => {
    window.plannerTestTime += 3600000
    const plugin = app.plugins.plugins['open-pomodoro']
    await plugin.store.dispatch()
    plugin.tick()
  })
  await page.waitForSelector('.op-subtask input:disabled')
  assert.equal(await page.$('.op-add-lesson, .op-item-actions button'), null)
  assert.equal((await state(page)).records.filter(record => record.kind === 'focus').length, 1)
})

const folder = 'Machine Learning System Design'
const lesson = name => folder + '/' + name + '.md'
const tasks = page => page.evaluate(day => {
  const planner = app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.planList
  return planner.previewRows(app.plugins.plugins['open-pomodoro'].store.state, day)[0].children
}, day)
const waitSaved = page => page.waitForFunction(() => document.querySelector('.op-tasks')?.inert === false)
async function seedNotes(page) {
  await page.evaluate(async folder => {
    await app.vault.createFolder('Elsewhere')
    await app.vault.create('Elsewhere/Lesson 03.md', '')
    for (const name of ['Lesson 10', 'Lesson 03', 'Lesson 2']) await app.vault.create(folder + '/' + name + '.md', '')
    await app.vault.modify(app.vault.getFileByPath(folder + '/Ch07 · Video Recommendation System.md'), '[[Elsewhere/Lesson 03]]')
  }, folder)
  await page.waitForFunction(() => Object.values(app.metadataCache.resolvedLinks).some(links => links['Elsewhere/Lesson 03.md']))
}

test('Add task keeps suggestions aligned as the pane settles and the tooltip clear of the input', async t => {
  const { page } = await fixture(t, true, 'zh')
  await page.setViewport({ width: 1640, height: 1200 })
  await page.evaluate(async day => {
    const { store } = app.plugins.plugins['open-pomodoro']
    const { days } = store.state
    const prior = { ...days[day][0], day: '2026-12-25', children: [
      { id: 'past', title: 'Review chapter', path: null, done: true },
    ] }
    await store.replace({ ...store.state, days: { ...days, [prior.day]: [prior] } })
  }, day)
  const add = key('add-task-study')
  await page.hover('.op-module-line')
  // Transforms change the screen coordinates without notifying ResizeObserver.
  const moving = await page.addStyleTag({ content: `
    .op-tasks:has(.op-child-add) { transform-origin: left top; transform: translateY(80px) scaleX(.02); }
  ` })
  await page.click(add)
  const popup = '.op-suggestion-popup:popover-open'
  await page.waitForSelector(popup, { visible: true })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await moving.evaluate(el => el.remove())
  await page.waitForFunction(selector => {
    const box = document.querySelector(selector)?.getBoundingClientRect()
    const input = document.querySelector('.op-plan-task-entry').getBoundingClientRect()
    const end = document.querySelector('[data-op-focus="browse-study"]').getBoundingClientRect()
    return box && Math.abs(box.left - input.left) < 1 && Math.abs(box.right - end.right) < 1
      && Math.abs(box.top - input.bottom - 4) < 1
  }, {}, popup)
  assert.ok(await page.$('.op-composer:focus'))
  await page.hover('.op-module-line')
  await page.hover(add)
  await page.waitForFunction(selector => {
    const button = document.querySelector(selector)
    const tip = [...document.querySelectorAll('.tooltip')].find(el => el.textContent === button.ariaLabel)
    return tip && tip.getBoundingClientRect().bottom <= button.getBoundingClientRect().top
  }, {}, add)
  if (process.env.OP_SUGGESTIONS_DIR) await page.screenshot({ path: join(process.env.OP_SUGGESTIONS_DIR, 'task-add.png') })
  await page.click(popup + ' [role=option]')
  await waitSaved(page)
  assert.equal((await tasks(page))[0].title, 'Review chapter')
})

test('task suggestions float past the plan, flip on resize and keep the last result reachable', async t => {
  const { page } = await fixture(t, false, 'zh')
  const names = ['Problem formulation', 'Clarifying questions', 'Identifying the ML task type', 'Defining success metrics',
    'Designing the data pipeline', 'Feature engineering', 'Model selection', 'Offline evaluation', 'Online experiments',
    'Model monitoring', 'Serving predictions']
  await page.evaluate(async ({ day, folder, names }) => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const state = plugin.store.state
    const prior = { ...state.days[day][0], day: '2026-12-25', children: [] }
    const directory = folder + '/Interview preparation'
    await app.vault.createFolder(directory)
    for (const [i, name] of names.entries()) {
      const title = String(i + 1).padStart(2, '0') + ' · ' + name + '.md'
      const file = await app.vault.create(directory + '/' + title, '')
      prior.children.push({ id: 'past-' + i, title, path: file.path, done: true })
    }
    await plugin.store.replace({ ...state, days: { ...state.days, [prior.day]: [prior] } })
  }, { day, folder, names })
  await page.setViewport({ width: 1560, height: 1200 })
  await click(page, 'add-task-study')
  const popup = '.op-suggestion-popup:popover-open'
  const options = popup + ' [role=option]'
  await page.waitForSelector(popup, { visible: true })
  await page.$eval('.op-view', el => { el.scrollTop = 0 })
  await page.waitForFunction(selector => {
    const anchor = document.querySelector('.op-plan-task-entry').getBoundingClientRect()
    return document.querySelector(selector).getBoundingClientRect().top >= anchor.bottom
  }, {}, popup)
  assert.equal((await page.$$(options)).length, 10)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  if (process.env.OP_SUGGESTIONS_DIR) await page.screenshot({ path: join(process.env.OP_SUGGESTIONS_DIR, 'task-suggestions.png') })
  assert.ok(await page.$eval(popup, el => {
    const rect = el.getBoundingClientRect()
    const input = document.querySelector('.op-plan-task-entry').getBoundingClientRect()
    const last = el.querySelector('[role=option]:last-child').getBoundingClientRect()
    return rect.top >= input.bottom && rect.bottom < innerHeight && Math.abs(rect.left - input.left) < 1
      && last.top > el.closest('.op-tasks').getBoundingClientRect().bottom
      && !!document.elementFromPoint(last.left + 16, last.top + 12)?.closest('[role=option]:last-child')
  }))
  // The input sits higher now that progress is beside the plan. Leave less room below than above.
  const height = await page.$eval('.op-plan-task-entry', el => Math.ceil(el.getBoundingClientRect().bottom) + 80)
  await page.setViewport({ width: 1560, height })
  await page.waitForFunction(selector => {
    const rect = document.querySelector(selector)?.getBoundingClientRect()
    return rect?.top > 0 && rect.bottom <= document.querySelector('.op-plan-task-entry').getBoundingClientRect().top
  }, {}, popup)
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  assert.ok(await page.$eval(options + '[aria-selected=true]', el => {
    const box = el.getBoundingClientRect()
    return el.matches(':last-child') && el.parentElement.scrollTop > 0
      && document.elementFromPoint(box.left + 12, box.bottom - 6)?.closest('[role=option]') === el
  }))
  if (process.env.OP_SUGGESTIONS_DIR) await page.screenshot({ path: join(process.env.OP_SUGGESTIONS_DIR, 'task-suggestions-up.png') })
  await page.keyboard.press('Escape')
  assert.equal(await page.$(popup), null)
  assert.ok(await page.$('.op-composer:focus'))
  await page.setViewport({ width: 1560, height: 1200 })
  await page.click('.op-composer')
  await page.click(options + ':last-child')
  await waitSaved(page)
  assert.match((await tasks(page)).at(-1).title, /Model monitoring/)
})

test('inline reference search ranks names before history and only searches parent paths with a slash', async t => {
  const { page } = await fixture(t, false, 'zh')
  await page.setViewport({ width: 1640, height: 980 })
  const course = folder + '/educative-grokking-the-machine-learning-system-design-interview'
  const chapter = course + '/ch02'
  const notes = Array.from({ length: 10 }, (_, i) => chapter + '/' + i + '-lesson.md')
  const partial = lesson('Schedule')
  await page.evaluate(async ({ day, course, chapter, notes, partial }) => {
    await app.vault.createFolder(course)
    await app.vault.createFolder(chapter)
    for (const path of [...notes, partial]) await app.vault.create(path, '')
    const plugin = app.plugins.plugins['open-pomodoro']
    const state = plugin.store.state
    const yesterday = '2026-12-26'
    const prior = { ...state.days[day][0], day: yesterday, children: [...notes, partial, course].map((path, i) => ({
      id: 'prior-' + i, title: path.split('/').at(-1), path, done: true,
    })) }
    await plugin.store.replace({ ...state, days: { ...state.days, [yesterday]: [prior] } })
  }, { day, course, chapter, notes, partial })
  const options = '.op-recent-tasks [role=option]'
  const paths = () => page.$$eval(options + ' .op-history-task-title small', rows => rows.map(row => row.textContent))
  const selected = () => page.$eval(options + '[aria-selected=true] .op-history-task-title small', el => el.textContent)
  await click(page, 'add-task-study')
  await page.keyboard.type('[[edu')
  assert.deepEqual(await paths(), [course, partial])
  assert.deepEqual(await page.$$eval(options + ' .op-history-task-title > mark', els => els.map(el => el.textContent)), ['edu', 'edu'])
  assert.equal(await selected(), course)
  await page.keyboard.press('Escape')
  await page.keyboard.press('ArrowDown')
  assert.equal(await selected(), course)
  await page.keyboard.press('Escape')
  await page.keyboard.press('ArrowUp')
  assert.equal(await selected(), partial)
  await page.keyboard.press('ArrowDown')
  assert.equal(await selected(), course)
  if (process.env.OP_SEARCH_SHOT) await (await page.$('.op-child-add')).screenshot({ path: process.env.OP_SEARCH_SHOT })
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.op-atom', el => el.title), course)
  await page.keyboard.type(' [[ch02/')
  assert.deepEqual(await paths(), notes.slice(0, 8))
  assert.equal(await page.$eval(options + ' small mark', el => el.textContent), 'ch02/')
  await page.keyboard.type('9-lesson')
  assert.equal(await selected(), notes[9])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  await page.evaluate(async () => {
    await app.vault.createFolder('Elsewhere')
    await app.vault.create('Elsewhere/EDU.md', '')
  })
  await click(page, 'add-subtasks-chapter')
  await page.keyboard.type('Review [[EdU')
  assert.deepEqual(await paths(), ['Elsewhere/EDU.md', course, partial])
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.op-atom', el => el.title), course)
  await page.keyboard.type(' [[edu-no-such-match')
  assert.deepEqual(await paths(), [])
  assert.ok(await page.$('.op-recent-tasks .op-entry-empty'))
})

test('inline lesson links prioritize chapter references, preserve a custom title, and batch only remaining notes', async t => {
  const { page, vault } = await fixture(t)
  await seedNotes(page)
  await page.setViewport({ width: 1320, height: 950 })
  await click(page, 'add-subtasks-chapter')
  assert.ok(await page.$eval('.op-subtasks .op-composer', el => document.activeElement === el))
  await page.keyboard.type('Review [[03')
  const options = '.op-recent-tasks [role=option]'
  assert.deepEqual(await page.$$eval(options + ' .op-history-task-title small', els => els.map(el => el.textContent)),
    ['Elsewhere/Lesson 03.md', lesson('Lesson 03')])
  if (process.env.OP_SUGGEST_SCREENSHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_SUGGEST_SCREENSHOT })
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.op-atom', el => el.title), lesson('Lesson 03'))
  assert.equal((await tasks(page))[0].subtasks, undefined)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-subtask .op-plan-task-link')
  await waitSaved(page)
  const [first] = (await tasks(page))[0].subtasks
  assert.equal(first.title, 'Review Lesson 03')
  assert.equal(first.customTitle, true)
  assert.ok(await page.$eval('.op-subtasks .op-composer', el => document.activeElement === el))
  await page.keyboard.type('Unfinished lesson')
  await click(page, 'browse-sub-chapter')
  assert.equal((await page.$$('.op-entry-choices input:disabled')).length, 2)
  await page.locator('.op-dir-all').click()
  assert.equal((await page.$$('.op-entry-choices input:checked')).length, 2)
  if (process.env.OP_LINKS_SCREENSHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_LINKS_SCREENSHOT })
  await page.$eval('.op-view', el => { el.style.width = '340px' })
  assert.ok(await page.$eval('.op-task-viewport', el => el.scrollWidth <= el.clientWidth))
  await page.locator('.op-entry-actions .mod-cta').click()
  await waitSaved(page)
  assert.deepEqual((await tasks(page))[0].subtasks.map(item => item.title), ['Review Lesson 03', 'Lesson 2', 'Lesson 10'])
  assert.equal(await page.$('.op-child-add'), null)
  await click(page, 'add-subtasks-chapter')
  assert.equal(await page.$eval('.op-composer', el => el.textContent), 'Unfinished lesson')
  await page.keyboard.press('Escape')
  await click(page, 'plan-edit')
  await page.evaluate(async path => app.vault.rename(app.vault.getFileByPath(path), 'Elsewhere/Revised.md'), first.path)
  await page.waitForSelector('.op-subtask button[title="Elsewhere/Revised.md"]')
  await openPlanner(page, vault, 'zh', at(next))
  const chapter = (await state(page)).days[next][0].children[0]
  assert.deepEqual(chapter.subtasks[0], { ...first, title: 'Review Revised', path: 'Elsewhere/Revised.md',
    content: [{ type: 'text', text: 'Review ' }, { type: 'file', path: 'Elsewhere/Revised.md' }] })
  await click(page, 'expand-study')
  await click(page, 'subtasks-' + chapter.id)
  await click(page, 'plan-edit')
  await click(page, 'remove-subtask-' + first.id)
  await click(page, 'add-subtasks-' + chapter.id)
  await click(page, 'history-sub-' + chapter.id)
  await page.click('.op-entry-choices input:enabled')
  await page.locator('.op-entry-actions .mod-cta').click()
  await waitSaved(page)
  await click(page, 'plan-edit')
  const repeated = (await state(page)).days[next][0].children[0].subtasks.at(-1)
  assert.equal(await page.$('.op-child-add'), null)
  assert.equal(repeated.path, 'Elsewhere/Revised.md')
  assert.notEqual(repeated.id, first.id)
  assert.equal(repeated.completed, undefined)
  assert.equal(repeated.customTitle, true)
  await page.click(key('open-subtask-' + repeated.id))
  await page.waitForFunction(() => app.workspace.getActiveFile()?.path === 'Elsewhere/Revised.md')
})

test('task input links across folders, allows unlinking and keeps custom names on rename', async t => {
  const { page } = await fixture(t)
  await seedNotes(page)
  await page.setViewport({ width: 1320, height: 950 })
  await click(page, 'add-task-study')
  await page.keyboard.type('Read [[Elsewhere/')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-atom .op-unlink')
  await page.click('.op-atom .op-unlink')
  assert.equal(await page.$('.op-atom .op-unlink'), null)
  await page.focus('.op-plan-task-entry .op-composer')
  await page.$eval('.op-plan-task-entry .op-composer', el => window.getSelection().selectAllChildren(el))
  await page.keyboard.type('Read [[Elsewhere/')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await waitSaved(page)
  const task = (await tasks(page))[1]
  assert.equal(task.title, 'Read Lesson 03')
  assert.equal(task.path, 'Elsewhere/Lesson 03.md')
  await click(page, 'plan-edit')
  await page.evaluate(async path => app.vault.rename(app.vault.getFileByPath(path), 'Elsewhere/Revised.md'), task.path)
  await page.waitForSelector('.op-plan-task-link[title="Elsewhere/Revised.md"]')
  assert.equal((await tasks(page))[1].title, 'Read Revised')
  await click(page, 'plan-edit')
  await click(page, 'add-task-study')
  await click(page, 'browse-study')
  await page.locator('.op-dir-all').click()
  await page.locator('.op-entry-actions .mod-cta').click()
  await waitSaved(page)
  assert.deepEqual((await tasks(page)).slice(2).map(item => item.title), ['Lesson 2.md', 'Lesson 03.md', 'Lesson 10.md'])
})

test('replacing a bound lesson while its save is queued leaves the draft and plan intact', async t => {
  const { page } = await fixture(t)
  await seedNotes(page)
  await click(page, 'add-subtasks-chapter')
  await page.keyboard.type('[[Lesson 2')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-atom .op-unlink')
  await page.click('.op-plan-task-entry .mod-cta')
  await waitSaved(page)
  await page.evaluate(async path => {
    const store = app.plugins.plugins['open-pomodoro'].store
    let release
    const wait = new Promise(resolve => { release = resolve })
    const blocked = store.reload(async () => { await wait; return store.state })
    try {
      document.querySelector('.op-plan-edit').click()
      await app.vault.delete(app.vault.getFileByPath(path))
      await app.vault.create(path, 'replacement')
    } finally {
      release()
      await blocked
    }
  }, lesson('Lesson 2'))
  await waitSaved(page)
  assert.equal((await state(page)).days[day][0].children[0].subtasks, undefined)
  const lessonRow = (await tasks(page))[0].subtasks[0]
  assert.equal(lessonRow.title, 'Lesson 2')
  assert.ok(await page.$('.op-plan-editing'))
  // Explicitly choosing the replacement should let the same draft save.
  await click(page, 'edit-subtask-' + lessonRow.id)
  await page.click('.op-composer .op-atom')
  await page.type('.op-inspection input[type=search]', lesson('Lesson 2'))
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-composer', { hidden: true })
  await click(page, 'plan-edit')
  assert.equal((await state(page)).days[day][0].children[0].subtasks[0].path, lesson('Lesson 2'))
})

test('mixed references stay inline through editing, folder reveal, rename and rollover', async t => {
  const { page, vault } = await fixture(t)
  await page.setViewport({ width: 1360, height: 940 })
  await seedNotes(page)
  await page.evaluate(async () => {
    await app.vault.createFolder('Courses')
    await app.vault.createFolder('Courses/educative mlsd')
    await app.vault.createFolder('Courses/educative mlsd/ch01')
  })
  await click(page, 'add-task-study')
  const insert = async text => {
    await page.keyboard.type(text)
    await page.waitForSelector('.op-recent-tasks [aria-selected=true]')
    await page.keyboard.press('Enter')
  }
  await insert('Review [[educative')
  await insert(' and [[Lesson 2')
  await page.keyboard.type(' today')
  assert.equal(await page.$eval('.op-composer', el => el.textContent), 'Review educative mlsd and Lesson 2 today')
  await page.keyboard.press('Enter')
  await waitSaved(page)
  const task = (await tasks(page))[1]
  assert.equal(task.path, null)
  assert.deepEqual(task.content.map(part => part.type), ['text', 'folder', 'text', 'file', 'text'])
  await page.click(key('open-' + task.id))
  await page.waitForSelector('.nav-folder-title[data-path="Courses/educative mlsd"]', { visible: true })
  assert.equal((await tasks(page))[1].done, false)
  await page.waitForSelector('.nav-folder-title[data-path="Courses/educative mlsd/ch01"]', { visible: true })
  await page.evaluate(() => app.workspace.leftSplit.collapse())
  await click(page, 'edit-task-' + task.id)
  await page.focus('.op-composer')
  await page.keyboard.type('!')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-composer', { hidden: true })
  assert.equal((await tasks(page))[1].title, task.title + '!')
  await click(page, 'add-subtasks-' + task.id)
  await insert('Read [[Lesson 2')
  await insert(' together with [[Lesson 10')
  if (process.env.OP_RICH_SHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_RICH_SHOT })
  await page.keyboard.press('Enter')
  await waitSaved(page)
  await click(page, 'plan-edit')
  await page.evaluate(async path => app.vault.rename(app.vault.getFileByPath(path), 'Elsewhere/Overview.md'), lesson('Lesson 2'))
  await page.waitForSelector('.op-subtask button[title="Elsewhere/Overview.md"]')
  await openPlanner(page, vault, 'en', at(next))
  const carried = (await state(page)).days[next][0].children.find(item => item.carry.origin === task.id)
  assert.equal(carried.title, 'Review educative mlsd and Overview today!')
  assert.equal(carried.subtasks[0].title, 'Read Overview together with Lesson 10')
})

test('editing a task never overwrites a newer synced sentence', async t => {
  const { page } = await fixture(t)
  await click(page, 'edit-task-chapter')
  await page.focus('.op-composer')
  await page.keyboard.type(' local draft')
  await page.evaluate(async day => {
    const store = app.plugins.plugins['open-pomodoro'].store
    const copy = JSON.parse(JSON.stringify(store.state))
    Object.assign(copy.days[day][0].children[0], { title: 'From another window', path: null })
    await store.replace(copy)
  }, day)
  await page.$eval('.op-plan-task-entry .mod-cta', el => el.click())
  await waitSaved(page)
  assert.equal((await tasks(page))[0].title, 'From another window')
  assert.match(await page.$eval('.op-composer', el => el.textContent), /local draft/)
})

async function course(page) {
  await page.evaluate(async () => {
    for (const folder of ['Courses', 'Courses/educative mlsd', 'Archive', 'Archive/ch01'])
      await app.vault.createFolder(folder)
    for (const chapter of ['ch10', 'ch02', 'ch01', 'ch07']) await app.vault.createFolder('Courses/educative mlsd/' + chapter)
    await app.vault.create('Courses/educative mlsd/Outline.md', '')
    await app.vault.create('Courses/educative mlsd/ch07/01-problem-framing.md', '')
    await app.vault.create('Courses/educative mlsd/ch07/02-data-strategy.md', '')
    await app.vault.create('Archive/Review.md', '')
  })
  await click(page, 'add-task-study')
  await page.keyboard.type('Study [[educative')
  await page.keyboard.press('Enter')
  await page.keyboard.type(' and [[Archive')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await waitSaved(page)
  const task = (await tasks(page))[1]
  await click(page, 'add-subtasks-' + task.id)
  return task
}

test('parent folders open inline with source tabs, natural ordering, drill-down and scoped batch selection', async t => {
  const { page } = await fixture(t)
  await page.setViewport({ width: 1380, height: 940 })
  const task = await course(page)
  const boxes = '.op-directory-row input'
  const paths = () => page.$$eval(boxes, boxes => boxes.map(box => box.dataset.path))
  assert.equal((await page.$$('.op-folder-sources button')).length, 3)
  assert.equal((await paths()).length, 7)
  await page.locator('.op-folder-sources button:nth-child(2)').click()
  await page.locator('.op-dir-filters button:nth-child(2)').click()
  assert.deepEqual((await paths()).map(path => path.split('/').at(-1)), ['ch01', 'ch02', 'ch07', 'ch10'])
  await page.locator('.op-dir-all').click()
  if (process.env.OP_SOURCE_SHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_SOURCE_SHOT })
  await page.locator('.op-directory-row:nth-child(3) .op-dir-open').click()
  await page.locator('.op-dir-filters button:nth-child(3)').click()
  assert.equal((await paths()).length, 2)
  await page.locator(boxes).click()
  await page.locator('.op-folder-back').click()
  assert.equal(await page.$eval('.op-entry-actions .mod-cta', el => el.textContent), 'Add 5 subtasks')
  await page.$eval('.op-view', el => { el.style.width = '340px' })
  assert.ok(await page.$eval('.op-task-viewport', el => el.scrollWidth <= el.clientWidth))
  await page.$eval('.op-entry-actions .mod-cta', el => el.click())
  await waitSaved(page)
  const added = (await tasks(page))[1].subtasks
  assert.deepEqual(added.map(item => item.title), ['ch01', 'ch02', 'ch07', 'ch10', '01-problem-framing'])
  assert.equal((await tasks(page))[1].id, task.id)
  assert.equal(await page.$('.op-child-add'), null)
  assert.equal((await page.$$('.op-subtask')).length, 5)
  await click(page, 'add-subtasks-' + task.id)
  assert.equal((await page.$$(boxes + ':disabled')).length, 4)
  assert.ok(await page.$(boxes + '[data-path="Archive/ch01"]:enabled'))
  await page.focus('.op-composer')
  await page.keyboard.type('Review [[ch07')
  assert.equal(await page.$eval('.op-recent-tasks [aria-selected=true] small', el => el.textContent), 'Courses/educative mlsd/ch07')
})

test('directory selection rejects replaced objects and never subscribes a plan to new files', async t => {
  const { page } = await fixture(t)
  await page.setViewport({ width: 1380, height: 940 })
  await course(page)
  await page.locator('.op-directory-row input[data-path="Archive/Review.md"]').click()
  await page.evaluate(async () => {
    await app.vault.delete(app.vault.getFileByPath('Archive/Review.md'))
    await app.vault.create('Archive/Review.md', 'replacement')
  })
  await page.$eval('.op-entry-actions .mod-cta', el => el.click())
  await waitSaved(page)
  assert.equal((await tasks(page))[1].subtasks, undefined)
  await page.$eval('.op-dir-clear', el => el.click())
  await page.$eval('.op-directory-row input[data-path="Archive/ch01"]', el => el.click())
  await page.$eval('.op-entry-actions .mod-cta', el => el.click())
  await waitSaved(page)
  await page.evaluate(() => app.vault.create('Archive/extra.md', '').then(() => undefined))
  assert.deepEqual((await tasks(page))[1].subtasks.map(item => item.path), ['Archive/ch01'])
})

test('a parent source edit clears hidden selections and navigation from the former directory', async t => {
  const { page } = await fixture(t)
  await page.setViewport({ width: 1380, height: 940 })
  const task = await course(page)
  await page.locator('.op-folder-sources button:nth-child(2)').click()
  await page.locator('.op-directory-row input').click()
  await page.click('.op-plan-heading')
  await page.waitForSelector('.op-composer', { hidden: true })
  await click(page, 'plan-edit')
  await click(page, 'plan-edit')
  await page.evaluate(async day => {
    const store = app.plugins.plugins['open-pomodoro'].store
    const copy = JSON.parse(JSON.stringify(store.state))
    const chapter = copy.days[day][0].children[1]
    Object.assign(chapter, { title: 'Archive', path: 'Archive', content: [{ type: 'folder', path: 'Archive' }] })
    await store.replace(copy)
  }, day)
  await click(page, 'add-subtasks-' + task.id)
  assert.equal(await page.$eval('.op-entry-location', el => el.textContent), 'Archive')
  assert.ok(await page.$('.op-entry-actions .mod-cta:disabled'))
  assert.equal((await page.$$('.op-directory-row input:checked')).length, 0)
})

test('batch format preview, vault-local recent formats and note renames work together', async t => {
  const { page, vault } = await fixture(t)
  await page.setViewport({ width: 1380, height: 1050 })
  await seedNotes(page)
  await click(page, 'add-subtasks-chapter')
  await click(page, 'browse-sub-chapter')
  await page.click('.op-dir-all')
  await page.click('.op-format summary')
  await page.type('.op-format-sentence input:first-child', '完成 ')
  await page.type('.op-format-sentence input:last-child', ' 学习和初步的笔记')
  const title = '完成 Lesson 2 学习和初步的笔记'
  assert.equal(await page.$eval('.op-format-preview > div', el => el.textContent), title)
  if (process.env.OP_FORMAT_SHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_FORMAT_SHOT })
  await page.click('.op-entry-actions .mod-cta')
  await waitSaved(page)
  const rows = (await tasks(page))[0].subtasks
  assert.equal(rows.length, 3)
  assert.equal(rows[0].title, title)
  assert.equal(rows[0].content[1].path, lesson('Lesson 2'))
  await click(page, 'plan-edit')
  await page.evaluate(async path => app.vault.rename(app.vault.getFileByPath(path), 'New.md'), rows[0].path)
  await page.waitForSelector('.op-subtask button[title="New.md"]')
  await openPlanner(page, vault, 'zh', at(day))
  await click(page, 'plan-edit')
  assert.equal((await tasks(page))[0].subtasks[0].title, '完成 New 学习和初步的笔记')
  await click(page, 'add-task-study')
  await click(page, 'browse-study')
  await page.click('.op-format summary')
  await page.select('.op-format select', '1')
  assert.equal(await page.$eval('.op-format-sentence input:last-child', el => el.value), ' 学习和初步的笔记')
  await page.click('.op-format summary')
  await page.click('.op-dir-all')
  await page.click('.op-entry-actions .mod-cta')
  await waitSaved(page)
  assert.equal((await tasks(page))[1].title, 'Lesson 03.md')
})

test('rename a reference alias, then repair a deleted file without changing the other links', async t => {
  const { page } = await fixture(t)
  await page.setViewport({ width: 1380, height: 960 })
  await seedNotes(page)
  await click(page, 'add-task-study')
  await page.keyboard.type('Read [[Lesson 2|Intro]]')
  await page.keyboard.press('Enter')
  await page.keyboard.type(' and [[Lesson 10')
  await page.keyboard.press('Enter')
  await page.click('.op-atom:first-of-type')
  await page.$eval('.op-inspection input[type=text]', el => el.select())
  await page.keyboard.type('Overview')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await waitSaved(page)
  const original = (await tasks(page))[1]
  assert.equal(original.title, 'Read Overview and Lesson 10')
  await page.evaluate(async path => app.vault.delete(app.vault.getFileByPath(path)), lesson('Lesson 2'))
  await page.waitForSelector('.op-plan-task-link.is-missing')
  await page.click('.op-plan-task-link.is-missing')
  await page.type('.op-inspection input[type=search]', 'Elsewhere/Lesson 03')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await waitSaved(page)
  const updated = (await tasks(page))[1]
  assert.equal(updated.id, original.id)
  assert.equal(updated.content[1].path, 'Elsewhere/Lesson 03.md')
  assert.equal(updated.content[1].alias, 'Overview')
  assert.deepEqual(updated.content[3], original.content[3])
  assert.equal(updated.done, false)
})

test('Backspace removes the keyboard-focused reference independently of the old caret', async t => {
  const { page } = await fixture(t)
  await seedNotes(page)
  await click(page, 'add-task-study')
  await page.keyboard.type('[[Lesson 2')
  await page.keyboard.press('Enter')
  await page.keyboard.type(' plus [[Lesson 10')
  await page.keyboard.press('Enter')
  await page.focus('.op-atom')
  await page.keyboard.press('Backspace')
  assert.deepEqual(await page.$$eval('.op-atom', els => els.map(el => el.title)), [lesson('Lesson 10')])
})

test('Add closes the editor and leaves a visual gap before a folder without changing the title', async t => {
  const { page } = await fixture(t, true, 'zh')
  await click(page, 'add-task-study')
  await page.keyboard.type('完成[[Machine Learning')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-composer .op-atom')
  await page.click('.op-plan-task-entry .mod-cta')
  await waitSaved(page)
  const [task] = await tasks(page)
  assert.equal(task.title, '完成Machine Learning System Design')
  const gap = await page.$eval('.op-rich-label .op-plan-task-link', link => {
    const text = document.createRange()
    text.selectNodeContents(link.previousSibling)
    return link.querySelector('svg').getBoundingClientRect().left - text.getBoundingClientRect().right
  })
  assert.ok(gap >= 4, `Gap before folder was ${gap}px`)
  assert.equal(await page.$('.op-child-add'), null)

  await click(page, 'add-subtasks-' + task.id)
  await page.keyboard.type('第一章')
  await page.click('.op-plan-task-entry .mod-cta')
  await waitSaved(page)
  assert.equal(await page.$('.op-child-add'), null)
  assert.equal(await page.$eval('.op-subtask .op-rich-label', el => el.textContent), '第一章')
})

test('Chinese course workflow adds chapter folders and formatted Markdown lessons at both levels', async t => {
  const { page, vault } = await fixture(t, true)
  const root = 'educative mlsd'
  const name = 'ch07-case-study-video-recommendation-system'
  const lessons = ['01-video-recommendation-problem-framing-and-requirements', '02-video-recommendation-data-strategy-and-feature-engineering']
  await page.setViewport({ width: 1600, height: 1080 })
  await page.evaluate(async (root, name, lessons) => {
    await app.vault.createFolder(root)
    for (const chapter of ['ch01', 'ch02', 'ch03', name]) await app.vault.createFolder(root + '/' + chapter)
    for (const note of lessons) await app.vault.create(root + '/' + name + '/' + note + '.md', '')
  }, root, name, lessons)
  await openPlanner(page, vault, 'zh', at(day))
  await click(page, 'plan-edit')
  const create = async (prefix, query, suffix) => {
    await click(page, 'add-task-study')
    await page.keyboard.type(prefix + '[[' + query)
    await page.keyboard.press('Enter')
    await page.keyboard.type(suffix)
    await page.keyboard.press('Enter')
    await waitSaved(page)
    const entry = (await tasks(page)).at(-1)
    await click(page, 'add-subtasks-' + entry.id)
    return entry
  }
  const parent = await create('初步过一遍 ', 'educative mlsd', ' 课程的主要内容')
  assert.equal(parent.title, '初步过一遍 educative mlsd 课程的主要内容')
  for (const child of ['ch01', 'ch02', 'ch03']) await page.click('.op-directory-row input[data-path="' + root + '/' + child + '"]')
  await page.click('.op-entry-actions .mod-cta')
  await waitSaved(page)
  assert.deepEqual((await tasks(page))[0].subtasks.map(x => x.title), ['ch01', 'ch02', 'ch03'])
  const chapter = await create('完成 ', name, ' 的初步学习')
  assert.equal(chapter.title, '完成 ' + name + ' 的初步学习')
  await page.click('.op-dir-all')
  await page.click('.op-format summary')
  await page.select('.op-format select', '1')
  const titles = lessons.map(lesson => '完成 ' + lesson + ' 学习和初步的笔记')
  assert.deepEqual(await page.$$eval('.op-format-preview > div', els => els.map(el => el.textContent)), titles)
  if (process.env.OP_COURSE_SHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_COURSE_SHOT })
  await page.click('.op-entry-actions .mod-cta')
  await waitSaved(page)
  const items = (await tasks(page))[1].subtasks
  assert.deepEqual(items.map(item => item.title), titles)
  assert.deepEqual(items.map(item => item.path), lessons.map(lesson => root + '/' + name + '/' + lesson + '.md'))
  assert.equal(await page.$('.op-child-add'), null)
  if (process.env.OP_SUBTASKS_ADDED_SHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_SUBTASKS_ADDED_SHOT })
  await page.click('.op-plan-heading')
  await page.waitForSelector('.op-composer', { hidden: true })
  const second = key('subtasks-' + chapter.id)
  await page.click(second)
  assert.ok(await page.$(second + '[aria-expanded=false]'))
  await page.hover(second)
  const top = await page.$eval(second, el => el.getBoundingClientRect().top)
  await page.mouse.down()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await page.$eval(second, el => el.getBoundingClientRect().top), top)
  await page.mouse.up()
  assert.ok(await page.$(key('subtasks-' + parent.id) + '[aria-expanded=true]'))
  assert.ok(await page.$(second + '[aria-expanded=true]'))
  assert.equal((await page.$$('.op-subtasks')).length, 2)
  await click(page, 'plan-edit')
  await click(page, 'subtask-' + items[0].id)
  await page.$eval('.op-subtask:last-child', el => el.scrollIntoView({ block: 'nearest' }))
  await page.mouse.move(10, 10)
  if (process.env.OP_RESULT_SHOT) await (await page.$('.op-tasks')).screenshot({ path: process.env.OP_RESULT_SHOT })
  await page.$eval('.op-view', el => { el.style.width = '340px' })
  assert.ok(await page.$eval('.op-task-viewport', el => el.scrollWidth <= el.clientWidth))
})

test('repairing a missing legacy filename adopts the replacement name without inventing an alias', async t => {
  const { page } = await fixture(t)
  await page.setViewport({ width: 1360, height: 940 })
  const [old] = await tasks(page)
  await page.evaluate(async path => {
    await app.vault.create('New chapter.md', '')
    await app.vault.delete(app.vault.getFileByPath(path))
  }, old.path)
  await page.waitForSelector('.op-plan-task-link.is-missing')
  await page.click('.op-plan-task-link.is-missing')
  assert.equal(await page.$eval('.op-inspection input[type=text]', el => el.value), '')
  await page.type('.op-inspection input[type=search]', 'New chapter')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await waitSaved(page)
  const [updated] = await tasks(page)
  assert.equal(updated.title, 'New chapter')
  assert.equal(updated.customTitle, undefined)
  assert.deepEqual(updated.content, [{ type: 'file', path: 'New chapter.md' }])
})

test('a fluid planner gives extra width to the checklist and keeps linked titles on one line', async t => {
  const { page, vault } = await openTestVault(t)
  page.setDefaultTimeout(6000)
  await page.setViewport({ width: 2000, height: 1120 })
  const course = 'educative-grokking-the-machine-learning-system-design-interview'
  const chapter = 'ch01-the-interview-framework-and-communication'
  const path = course + '/' + chapter
  const note = path + '/01-video-recommendation-problem-framing-and-requirements.md'
  await page.evaluate(async (course, path, note) => {
    await app.vault.createFolder(course)
    await app.vault.createFolder(path)
    await app.vault.create(note, '')
  }, course, path, note)
  const plan = emptyPlan()
  Object.assign(plan.settings, { timeZone: 'UTC', carryDay: day })
  const lessons = [
    { id: 'chapter', title: '完成 ' + chapter + ' 的学习、笔记以及自检问题', path, customTitle: true,
      content: [{ type: 'text', text: '完成 ' }, { type: 'folder', path }, { type: 'text', text: ' 的学习、笔记以及自检问题' }] },
    { id: 'notes', title: '复习 ' + chapter + ' 并整理 需求笔记', completed: { day, at: at(day) },
      content: [{ type: 'text', text: '复习 ' }, { type: 'folder', path }, { type: 'text', text: ' 并整理 ' }, { type: 'file', path: note, alias: '需求笔记' }] },
  ]
  const children = [
    { id: 'course', title: '课程 · ' + course, path: course, done: false, subtasks: lessons, customTitle: true,
      content: [{ type: 'folder', path: course, alias: '课程 · ' + course }] },
    { id: 'plain', title: '整理学习笔记和复习清单', path: null, done: false },
    { id: 'done', title: '已完成的课程', path: null, done: true, completedAt: at(day),
      carry: { first: '2026-12-26', from: '2026-12-26', origin: 'intro' }, subtasks: [lessons[1]] },
  ]
  plan.days[day] = [{ id: 'study', title: 'machine-learning-system-design', day, folder: null, note: null, estimate: 240, completedAt: null, children }]
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(plan))
  await openPlanner(page, vault, 'zh', at(day))
  await click(page, 'expand-study')
  await click(page, 'subtasks-course')
  await page.evaluate(() => document.activeElement.blur())
  await page.mouse.move(0, 0)
  assert.equal(await page.$('.op-child-list [aria-haspopup=menu], .op-child-list .lucide-ellipsis'), null)
  const buttons = selector => page.$$eval(selector + ' .op-item-actions button', nodes =>
    nodes.map(node => node.ariaLabel.split(' · ')[0]))
  assert.deepEqual(await buttons('.op-task-branch[data-sort-id=course] > .op-child-line'),
    ['专注此项'])
  assert.deepEqual(await buttons('.op-subtask[data-sort-id=chapter]'), ['专注此项'])
  const capture = async name => {
    if (process.env.OP_ROW_SHOTS)
      await (await page.$('.op-tasks')).screenshot({ path: join(process.env.OP_ROW_SHOTS, name + '.png') })
  }
  await page.$eval('.op-view', pane => { pane.style.width = '1320px' })
  assert.equal(await page.$('.op-task-done .op-item-start, .op-subtask:has(:checked) .op-item-start'), null)
  await capture('plan-execute')
  await click(page, 'plan-edit')
  await page.evaluate(() => document.activeElement.blur())
  await capture('plan-edit')
  assert.deepEqual(await buttons('.op-task-branch[data-sort-id=course] > .op-child-line'),
    ['添加子任务', '编辑任务', '移除任务'])
  assert.deepEqual(await buttons('.op-subtask[data-sort-id=chapter]'), ['在下方添加同级子任务', '编辑子任务', '移除子任务'])
  const measure = async width => {
    const result = await page.$eval('.op-view', async (pane, width) => {
      // Account for Obsidian's pane padding and scrollbar outside the query container.
      pane.style.width = width + 'px'
      pane.style.width = width * 2 - pane.querySelector('.op-page').getBoundingClientRect().width + 'px'
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const box = selector => pane.querySelector(selector).getBoundingClientRect()
      const tasks = box('.op-tasks'), timer = box('.op-now')
      const labels = [...pane.querySelectorAll('.op-rich-label')].map(label => {
        const main = label.parentElement
        const row = main.parentElement
        const actions = row.querySelector('.op-item-actions')
        const controls = main.querySelector('.op-subtask-controls')
        const gap = (controls ?? actions).getBoundingClientRect().left - label.getBoundingClientRect().right
        const mid = node => node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2
        return {
          width: label.clientWidth, overflow: label.scrollWidth > label.clientWidth, tooltip: label.title === label.textContent,
          single: label.clientHeight <= Math.ceil(parseFloat(getComputedStyle(label).lineHeight)),
          close: !controls?.offsetWidth || (gap >= 0 && gap <= 8),
          visible: [...row.querySelectorAll('button.clickable-icon')].every(button => button.offsetWidth > 0 && getComputedStyle(button).opacity !== '0'),
          aligned: [...main.children].every(el => !el.offsetWidth || Math.abs(mid(el) - mid(label)) <= 1),
          fits: row.scrollWidth <= row.clientWidth + 1,
        }
      })
      return { labels, tasks: tasks.width, timer: timer.width, stacked: timer.bottom <= tasks.top,
        page: box('.op-page').width, fits: pane.scrollWidth <= pane.clientWidth + 1 }
    }, width)
    if (process.env.OP_FLUID_SHOTS) {
      await (await page.$(width > 1000 ? '.op-columns' : '.op-tasks')).screenshot({ path: join(process.env.OP_FLUID_SHOTS, 'plan-' + width + '.png') })
    }
    return result
  }
  const sizes = [1240, 1900, 1001, 800, 360, 550, 480, 380, 300, 260]
  const layouts = []
  for (const width of sizes) layouts.push(await measure(width))
  for (const [i, layout] of layouts.entries()) {
    const info = sizes[i] + 'px ' + JSON.stringify(layout)
    assert.equal(layout.stacked, sizes[i] <= 1000, info)
    assert.ok(layout.fits && layout.labels.length === 5, info)
    assert.ok(layout.labels.every(label => label.width > 0 && label.tooltip && label.single && label.aligned && label.fits && label.close && label.visible), info)
  }
  assert.equal(layouts[1].tasks - layouts[0].tasks, 660)
  assert.equal(layouts[1].page, 1900)
  assert.equal(layouts[1].timer, 426)
  assert.ok(layouts[1].labels.every(label => !label.overflow))
  assert.ok(layouts[4].labels[1].overflow)
  assert.ok(await page.$eval(key('open-course'), link => {
    const label = link.parentElement
    label.scrollLeft = label.scrollWidth
    return label.scrollLeft > 0 && link.getBoundingClientRect().right <= label.getBoundingClientRect().right + 1
  }))
  await page.focus(key('open-subtask-notes'))
  await page.keyboard.press('Tab')
  assert.ok(await page.$eval(key('open-subtask-notes-1'), link => {
    const box = link.getBoundingClientRect(), label = link.parentElement.getBoundingClientRect()
    return document.activeElement === link && box.right <= label.right + 1 && box.left >= label.left - 1
  }))
  await page.keyboard.press('Enter')
  await page.waitForFunction(note => app.workspace.getActiveFile()?.path === note, {}, note)
  assert.deepEqual((await tasks(page)), children)
})

test('blur restores an existing lesson draft while explicit discard resets it', async t => {
  const { page } = await fixture(t)
  await add(page, 'Lesson one')
  const edit = async () => {
    await click(page, 'edit-subtask-' + await page.$eval('.op-subtask', el => el.dataset.sortId))
    await page.waitForSelector('.op-composer', { visible: true })
  }
  await edit()
  await page.keyboard.type(' draft')
  const text = () => page.$eval('.op-composer', el => el.textContent)
  const changed = await text()
  assert.match(changed, /draft/)
  await page.click('.op-plan-heading')
  await page.waitForSelector('.op-composer', { hidden: true })
  assert.ok(await page.$(key('subtasks-chapter') + '[aria-expanded=true]'))
  await edit()
  assert.equal(await text(), changed)
  await page.locator('.op-draft-restored button').click()
  assert.equal(await text(), 'Lesson one')
  assert.equal(await page.$('.op-draft-restored'), null)
})

test('narrow lessons keep distinguishing words, keyboard titles and direct actions', async t => {
  const { page } = await fixture(t)
  await add(page, 'ch07-video-recommendation-problem-framing\nch07-video-recommendation-feature-engineering')
  const label = '.op-subtask .op-rich-label'
  for (const width of [360, 260]) {
    await page.$eval('.op-view', (el, width) => { el.style.width = width + 'px' }, width)
    const words = await page.$$eval(label, labels => labels.map(el => getComputedStyle(el, '::before').content))
    assert.match(words[0], /ch07.*problem/)
    assert.match(words[1], /ch07.*feature/)
    assert.ok(await page.$$eval('.op-subtask', rows => rows.every(el => el.scrollWidth <= el.clientWidth + 1)))
    if (width === 360 && process.env.OP_REVIEW_DIR)
      await (await page.$('.op-tasks')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'compact-lessons.png') })
  }
  await click(page, 'plan-edit')
  await page.focus('.op-subtask input')
  await page.keyboard.press('Tab')
  await page.keyboard.down('Shift')
  await page.keyboard.press('Tab')
  await page.keyboard.up('Shift')
  await page.waitForSelector('.op-full-title')
  assert.match(await page.$eval('.op-full-title', el => el.textContent), /problem-framing/)
  await click(page, 'plan-edit')
  await page.locator('.op-subtask .op-edit-item').click()
  await page.waitForSelector('.op-composer', { visible: true })
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-subtask .op-edit-item:focus')
})

test('a carried task starts from its normal play button without a separate shortcut', async t => {
  const { page, vault } = await fixture(t)
  await click(page, 'plan-edit')
  await page.evaluate(async day => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const module = plugin.store.state.days[day][0]
    const { id, title, path } = module.children[0]
    const end = window.plannerTestTime
    await plugin.run({ type: 'add-record', id: 'focus', record: { id: 'focus', kind: 'focus', type: null, planDay: day,
      taskId: module.id, folder: module.folder, title: module.folder, start: end - 17 * 60000, end, planned: null,
      tasks: [{ id, title, path, comment: 'Review examples' }] } })
  }, day)
  await openPlanner(page, vault, 'en', at(next))
  await click(page, 'expand-study')
  assert.equal(await page.$('.op-resume-task, .op-task-branch'), null)
  assert.doesNotMatch(await page.$eval('.op-child-list', el => el.textContent), /Review examples/)
  await page.locator('.op-child-line .op-item-start').click()
  await page.waitForSelector('[data-face="focus"]')
  await page.waitForSelector('.op-child-line.op-in-focus')
  assert.equal(await page.$('.op-resume-task, .op-child-line .op-item-actions button'), null)
})

test('a carried chapter keeps progress and starts the chosen lesson without suggesting the previous one', async t => {
  const { page, vault } = await fixture(t)
  await add(page, '01 Requirements\n02 Data\n03 Evaluation')
  await click(page, 'plan-edit')
  await page.click('.op-subtask input')
  await page.waitForFunction(() => document.querySelector('.op-subtask-progress').textContent === '1/3')
  await page.evaluate(async day => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const module = plugin.store.state.days[day][0], chapter = module.children[0]
    const parent = { id: chapter.id, title: chapter.title, path: chapter.path }
    const end = window.plannerTestTime
    await plugin.run({ type: 'add-record', id: 'review', record: { id: 'review', kind: 'focus', type: null, planDay: day, taskId: module.id, folder: module.folder,
      title: module.folder, start: end - 17 * 60000, end, planned: null, comment: 'General',
      tasks: [{ ...chapter.subtasks[2], parent, comment: 'Compare recall at K' }] } })
  }, day)
  const before = await state(page)
  await openPlanner(page, vault, 'en', at(next))
  await click(page, 'expand-study')
  await page.mouse.move(10, 10)
  assert.equal(await page.$('.op-resume-task'), null)
  assert.doesNotMatch(await page.$eval('.op-task-branch', el => el.textContent), /03 Evaluation|Compare recall at K/)
  assert.equal(await page.$eval('.op-subtask-progress', el => el.textContent), '1/3')
  await page.$eval('.op-view', el => { el.style.width = '360px' })
  assert.ok(await page.$eval('.op-task-viewport', el => el.scrollWidth <= el.clientWidth))
  await page.waitForFunction(() => !document.querySelector('.op-tasks').getAnimations({ subtree: true })
    .some(anim => anim.playState === 'running' && anim.effect.getTiming().iterations !== Infinity))
  if (process.env.OP_REVIEW_DIR)
    await (await page.$('.op-tasks')).screenshot({ path: join(process.env.OP_REVIEW_DIR, 'carried-task.png') })
  await page.click('.op-subtask-progress')
  await page.focus('.op-subtask .op-item-start')
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-face="focus"]')
  const result = await state(page)
  assert.equal(await page.$('.op-resume-task'), null)
  assert.equal(result.timer.tasks[0].id, before.days[day][0].children[0].subtasks[1].id)
  assert.equal(result.timer.tasks[0].parent.id, result.days[next][0].children[0].id)
  assert.deepEqual(result.days[day], before.days[day])
  assert.deepEqual(result.records, before.records)
})

test('the plus on a subtask inserts a sibling and editing only replaces the selected row', async t => {
  const { page } = await fixture(t)
  await add(page, 'First\nLast')
  const rows = async () => (await tasks(page))[0].subtasks
  const [first, last] = await rows()
  await page.click(key('add-after-' + first.id))
  await page.waitForSelector('.op-composer:focus')
  await page.keyboard.type('Middle')
  // A redraw before committing the plan must not reset the insertion point.
  await page.keyboard.press('Enter')
  await page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.render())
  await waitSaved(page)
  await page.waitForSelector('.op-composer:focus')
  await page.keyboard.type('Next')
  await page.click('.op-plan-task-entry .mod-cta')
  await waitSaved(page)
  const result = await rows()
  assert.deepEqual(result.map(row => row.title), ['First', 'Middle', 'Next', 'Last'])
  assert.deepEqual([result[0], result[3]], [first, last])
  await click(page, 'edit-subtask-' + result[1].id)
  assert.equal((await page.$$('.op-composer')).length, 1)
  assert.equal(await page.$('.op-plan-remove:enabled, .op-add-lesson:enabled, .op-plan-edit:enabled'), null)
  assert.deepEqual(await page.$$eval('.op-subtask .op-rich-label', els => els.map(el => el.textContent)), ['First', 'Next', 'Last'])
  await page.keyboard.press('Escape')
  await click(page, 'plan-edit')
  assert.equal(await page.$('.op-edit-item, .op-plan-remove, .op-add-lesson, .op-grip'), null)
  assert.deepEqual(await rows(), result)
})

test('continued sibling entry stays visible and a draft can resume after its last insertion is removed', async t => {
  const { page } = await fixture(t)
  await add(page, Array.from({ length: 30 }, (_, i) => 'Lesson ' + i).join('\n'))
  const rows = async () => (await tasks(page))[0].subtasks
  const anchor = (await rows()).at(-2).id
  await click(page, 'add-after-' + anchor)
  await page.keyboard.type('New one')
  await page.keyboard.press('Enter')
  await waitSaved(page)
  await page.waitForFunction(() => {
    const field = document.querySelector('.op-composer:focus')
    if (!field) return false
    const box = field.getBoundingClientRect(), viewport = field.closest('.op-task-viewport').getBoundingClientRect()
    return box.top >= viewport.top && box.bottom <= viewport.bottom
  })
  const inserted = (await rows()).at(-2)
  assert.equal(inserted.title, 'New one')
  await page.keyboard.type('Unfinished')
  await page.click('.op-plan-heading')
  await page.waitForSelector('.op-composer', { hidden: true })
  assert.ok(await page.$(key('subtasks-chapter') + '[aria-expanded=true]'))
  await click(page, 'remove-subtask-' + inserted.id)
  await click(page, 'add-after-' + anchor)
  assert.equal(await page.$eval('.op-composer', el => el.textContent), 'Unfinished')
  await page.click('.op-plan-task-entry .mod-cta')
  await waitSaved(page)
  assert.deepEqual((await rows()).slice(-3).map(row => row.title), ['Lesson 28', 'Unfinished', 'Lesson 29'])
})

test('heading links in tasks and subtasks use the selected note, preserve aliases and jump to the section', async t => {
  const { page } = await fixture(t, true, 'zh')
  await page.setViewport({ width: 1340, height: 940 })
  const path = lesson('README')
  await page.evaluate(async path => {
    await app.vault.create('README.md', '# Other project')
    await app.vault.create(path, '# 项目概览\n## 面试准备\n' + '正文\n'.repeat(90)
      + '### 行为面试\n#### 回答技巧\n##### 练习题\n###### 参考答案\n```\n# Code\n```\n' + '正文\n'.repeat(90))
  }, path)
  await page.waitForFunction(path => app.metadataCache.getCache(path)?.headings?.length === 6, {}, path)
  await click(page, 'add-task-study')
  const options = '.op-recent-tasks [role=option]'
  await page.keyboard.type('[[README')
  await page.waitForSelector(options)
  const paths = await page.$$eval(options + ' bdi', els => els.map(el => el.textContent))
  assert.ok(paths.includes('README.md') && paths.includes(path))
  for (let i = 0; i < paths.indexOf(path); i++) await page.keyboard.press('ArrowDown')
  await page.keyboard.type('#')
  assert.deepEqual(await page.$$eval(options + ' > small', els => els.map(el => el.textContent)), ['H1', 'H2', 'H3', 'H4', 'H5', 'H6'])
  if (process.env.OP_HEADING_SHOT) {
    const clip = await page.evaluate(() => {
      const a = document.querySelector('.op-plan-task-entry').getBoundingClientRect()
      const b = document.querySelector('.op-suggestion-popup').getBoundingClientRect()
      return { x: b.x - 8, y: Math.min(a.top, b.top) - 8, width: b.width + 16, height: Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top) + 16 }
    })
    await page.screenshot({ path: process.env.OP_HEADING_SHOT, clip })
  }
  await page.keyboard.sendCharacter('Code')
  assert.ok(await page.$('.op-recent-tasks .op-entry-empty'))
  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace')
  await page.keyboard.sendCharacter('行为')
  assert.equal((await page.$$(options)).length, 1)
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.op-atom', el => el.textContent), 'README#行为面试')
  await page.click('.op-plan-task-entry .mod-cta')
  await waitSaved(page)
  const [task] = await tasks(page)
  assert.equal(task.path, path)
  assert.equal(task.content[0].heading, '行为面试')
  await click(page, 'add-subtasks-' + task.id)
  await page.keyboard.sendCharacter('[[#练习题|答案]]')
  await page.click(options)
  await page.click('.op-atom')
  await page.type('.op-inspection input[type=search]', '#参考')
  await page.keyboard.press('Enter')
  await page.click('.op-atom')
  await page.type('.op-inspection input[type=text]', '汇总')
  await page.click('.op-inspection .mod-cta')
  await page.click('.op-plan-task-entry .mod-cta')
  await waitSaved(page)
  await click(page, 'plan-edit')
  const saved = (await state(page)).days[day][0].children[0]
  assert.deepEqual(saved.subtasks[0].content, [{ type: 'file', path, heading: '参考答案', alias: '答案汇总' }])
  await page.click(key('open-' + task.id))
  await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, path)
  await page.waitForFunction(() => app.workspace.activeLeaf.view.editor?.getCursor().line === 92)
})

test('heading links in tasks respect the highlighted duplicate filename and reuse an open note', async t => {
  const { page } = await fixture(t, true)
  await page.evaluate(async path => {
    const text = '# One\n## Summary\n# Two\n## Summary\n'
    await app.vault.create(path, text + '# Local')
    await app.vault.create('README.md', text)
  }, lesson('README'))
  await page.waitForFunction(path => app.metadataCache.getCache('README.md')?.headings?.length === 4
    && app.metadataCache.getCache(path)?.headings?.length === 5, {}, lesson('README'))
  await click(page, 'add-task-study')
  const options = '.op-recent-tasks [role=option]'
  await page.keyboard.type('[[README')
  const [, selected] = await page.$$eval(options + ' bdi', els => els.map(el => el.textContent))
  await page.keyboard.press('ArrowDown')
  await page.keyboard.type('#summary')
  assert.equal((await page.$$(options)).length, 2)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.keyboard.type(' and [[##Local')
  await page.keyboard.press('Enter')
  await page.click('.op-plan-task-entry .mod-cta')
  await waitSaved(page)
  const [task] = await tasks(page)
  assert.deepEqual(task.content[0], { type: 'file', path: selected, heading: 'Two#Summary' })
  assert.deepEqual(task.content[2], { type: 'file', path: lesson('README'), heading: 'Local' })
  await click(page, 'plan-edit')
  await page.evaluate(async path => {
    await app.workspace.getLeaf('tab').openFile(app.vault.getFileByPath(path))
    await app.workspace.revealLeaf(app.workspace.getLeavesOfType('open-pomodoro-plan')[0])
  }, selected)
  await page.click(key('open-' + task.id))
  await page.waitForFunction(() => app.workspace.activeLeaf.view.editor?.getCursor().line === 3)
  assert.equal(await page.evaluate(path => app.workspace.getLeavesOfType('markdown').filter(leaf => leaf.view.file?.path === path).length, selected), 1)
})
