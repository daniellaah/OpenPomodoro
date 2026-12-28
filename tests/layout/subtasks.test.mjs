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
async function menu(page, id, title) {
  await click(page, 'task-options-' + id)
  await page.waitForSelector('.menu-item')
  await page.waitForFunction(() => !document.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity))
  const entry = await page.evaluateHandle(title => [...document.querySelectorAll('.menu-item')].find(el => el.textContent === title), title)
  await entry.click()
  await page.waitForSelector('.menu-item', { hidden: true })
  await page.waitForFunction(() => !document.querySelector('.op-tasks').inert)
}
async function fixture(t) {
  const { page, vault } = await openTestVault(t)
  page.setDefaultTimeout(6000)
  const plan = emptyPlan()
  Object.assign(plan.settings, { timeZone: 'UTC', carryDay: day })
  const folder = 'Machine Learning System Design'
  const title = 'Ch07 · Video Recommendation System.md'
  const path = folder + '/' + title
  const module = { id: 'study', title: '', folder, day, note: null, estimate: 120, completedAt: null }
  plan.defaults[day] = [module]
  plan.days[day] = [{ ...module, children: [{ id: 'chapter', title, path, done: false }] }]
  await page.evaluate(async (folder, path) => {
    await app.vault.createFolder(folder)
    await app.vault.create(path, '')
  }, folder, path)
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(plan))
  await openPlanner(page, vault, 'en', at(day))
  await click(page, 'expand-study')
  return { page, vault }
}

async function add(page, text) {
  await menu(page, 'chapter', 'Add subtasks…')
  await page.waitForSelector('.op-subtask-editor textarea', { visible: true })
  await page.focus('.op-subtask-editor textarea')
  await page.keyboard.sendCharacter(text)
  await page.click('.op-subtask-editor .mod-cta')
  await page.waitForSelector('.op-subtask-editor', { hidden: true })
  await page.waitForSelector('.op-subtask')
}

test('lesson progress survives restart, rolls forward once, and keeps the original daily plan', async t => {
  const { page, vault } = await fixture(t)
  await add(page, '- [x] Lesson 01 · Introduction\nLesson 02 · Problem definition\nLesson 03 · Feature engineering\nLesson 04 · Model evaluation')
  const rows = async () => (await state(page)).days[day][0].children[0].subtasks
  const [, two, three, four] = await rows()
  await click(page, 'subtask-' + two.id)
  assert.equal(await page.$eval(key('done-chapter'), el => el.disabled && el.indeterminate), true)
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
  assert.deepEqual(await page.$$eval('.op-subtask label', els => els.map(el => el.textContent)), [three.title, four.title])
  await click(page, 'earlier-' + task.id)
  assert.equal((await page.$$('.op-subtask')).length, 4)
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

test('subtask edit, keyboard reorder, undo, completion and per-task carry preference', async t => {
  const { page, vault } = await fixture(t)
  await add(page, 'First\nSecond')
  const task = async () => (await state(page)).days[day][0].children[0]
  const [first, second] = (await task()).subtasks
  await page.focus(key('grip-' + second.id))
  await page.keyboard.press('ArrowUp')
  await page.waitForFunction(() => document.querySelector('.op-subtask label').textContent === 'Second')
  await click(page, 'edit-subtask-' + first.id)
  await page.locator('.op-subtask-editor input').fill('Renamed')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-subtask-editor', { hidden: true })
  assert.equal((await task()).subtasks[1].title, 'Renamed')
  await click(page, 'subtask-' + second.id)
  await click(page, 'remove-subtask-' + first.id)
  assert.equal((await task()).done, true)
  await click(page, 'removal-undo')
  assert.equal((await task()).done, false)
  assert.equal((await task()).subtasks[1].title, 'Renamed')
  await menu(page, 'chapter', 'Carry over if unfinished')
  await page.waitForFunction(day => app.plugins.plugins['open-pomodoro'].store.state.days[day][0].children[0].skipCarry, {}, day)
  await openPlanner(page, vault, 'en', at(next))
  assert.equal((await state(page)).days[next], undefined)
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
  assert.equal(await page.$('.op-task-options, .op-subtask button'), null)
  assert.equal((await state(page)).records.filter(record => record.kind === 'focus').length, 1)
})
