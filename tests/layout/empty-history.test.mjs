import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { emptyPlan, MINUTE } from '../../src/model.ts'
import { openPlanner, openTestVault } from './obsidian.mjs'

const date = day => '2026-03-' + String(day).padStart(2, '0')
const at = (day, time) => Date.parse(date(day) + 'T' + time + 'Z')
const key = name => '[data-op-focus="' + name + '"]'
const jump = key('nearest-recorded-day')
const empty = '.op-empty-history'
const heading = empty + ' h2'
const text = (page, selector) => page.$eval(selector, el => el.textContent)

function record(day, kind = 'focus') {
  const sleep = kind === 'sleep'
  return { id: kind + '-' + day, kind: sleep ? 'other' : kind, type: sleep ? 'sleep' : kind === 'other' ? 'walk' : null,
    start: sleep ? at(day - 1, '23:00') : at(day, '09:00'), end: at(day, sleep ? '07:00' : '09:25'),
    planned: null, title: '', taskId: null }
}
function task(id, folder, estimate) {
  return { id, title: folder ? '' : id, folder, estimate, note: null, completedAt: null, day: date(12) }
}
async function show(page, day) {
  await page.locator(key('date')).click()
  await page.locator('.op-calendar [data-day="' + date(day) + '"]').click()
}
// The record form unfolds over 220 ms; a press on a part not yet shown lands outside it and closes it.
async function openRecordForm(page) {
  await page.locator(key('add-record')).click()
  await page.waitForSelector('.op-record-form')
  await page.$eval('.op-record-form', form => Promise.allSettled(form.getAnimations().map(animation => animation.finished)))
}
async function fixture(t, language = 'en') {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, language, at(20, '12:00'))
  const path = join(vault, '.obsidian/plugins/open-pomodoro/data.json')
  const read = () => readFile(path, 'utf8')
  async function seed(data) {
    const state = Object.assign(emptyPlan(), data)
    state.settings.timeZone = 'UTC'
    await page.evaluate(async state => {
      const plugin = app.plugins.plugins['open-pomodoro']
      await plugin.saveData(state)
      await plugin.store.replace(state)
    }, state)
    return read()
  }
  return { page, seed, read }
}

test('blank history jumps to the nearest completed plan day in the March 20 fixture', async t => {
  const { page, seed, read } = await fixture(t)
  for (const { records, selected = 10, target, days } of [
    { records: [record(19), record(8), record(15)], target: 8 },
    { records: [record(13), record(7)], target: 13 },
    ...['sleep', 'break', 'other'].map(kind => ({ records: [record(6), record(9, kind)], target: 9 })),
    { records: [record(6)], days: { [date(11)]: [task('Study', null, 30)] }, target: 6 },
    { records: [record(14), record(20)], selected: 18, target: 20 },
    // Stored ownership wins even when neither endpoint falls on the owning plan's date.
    { records: [{ ...record(14, 'other'), planDay: date(9) }, record(6)], target: 9 },
    { records: [], target: null },
    { records: [record(21), { ...record(9), planned: 25, end: at(9, '09:00') + MINUTE - 1 }], target: null },
  ]) {
    const original = await seed({ records, days: days ?? {} })
    await show(page, selected)
    assert.equal(await text(page, heading), 'No records')
    assert.equal(await page.$('.op-focus-curve, .op-history-modules, .op-history-summary'), null)
    if (target === null) {
      assert.equal(await page.$(jump), null)
    } else {
      await page.focus(jump)
      await page.keyboard.press('Enter')
      assert.match(await text(page, '.op-date-long'), new RegExp('March ' + target + ','))
      const arrived = records.find(row => row.planDay === date(target) || row.id.endsWith('-' + target))
      assert.ok(await page.$(key('timeline-record-' + arrived.id)))
      if (target === 20) assert.ok(await page.$('.op-now'))
      else assert.equal(await text(page, '.op-history-summary .op-summary-total'), arrived.kind === 'focus' ? '25m' : '0m')
    }
    assert.equal(await read(), original)
  }
})

test('history shows only saved modules and allows backfill only while the selected plan is open', async t => {
  const { page, seed, read } = await fixture(t)
  const modules = [task('writing', 'Projects/Writing', 90), task('Sketching', null, 45)]
  const defaults = { [date(1)]: [task('Default study', null, 120)] }
  const goalHoursByDay = { [date(12)]: 6 }
  for (const data of [
    { days: { [date(12)]: [] }, defaults, goalHoursByDay },
    { goalHoursByDay },
    { defaults },
    { days: { [date(12)]: [{ ...task('unused', null, null), title: '' }] } },
  ]) {
    const original = await seed(data)
    await show(page, 12)
    assert.equal(await text(page, heading), 'No records')
    assert.doesNotMatch(await text(page, empty), /Daily goal|Default study|Saved plan/)
    assert.equal(await page.$('.op-focus-curve, .op-history-modules'), null)
    assert.ok(await page.$(key('add-record')))
    assert.equal(await read(), original)
  }

  const original = await seed({ defaults, days: { [date(12)]: modules, [date(13)]: [task('Drawing', null, null)] },
    goalHoursByDay, records: [record(8)], stops: { [date(10)]: at(10, '18:00'), [date(13)]: at(13, '20:00') } })
  await show(page, 10)
  assert.equal(await text(page, heading), 'No records')
  assert.equal(await page.$(key('add-record') + ', ' + key('sleep-' + date(10))), null)
  assert.ok(await page.$(jump))
  assert.ok(await page.$eval(heading, el => el.getBoundingClientRect().bottom <= el.closest('.op-view').getBoundingClientRect().bottom))
  await show(page, 13)
  assert.equal(await text(page, heading), 'Saved plan')
  assert.equal(await text(page, empty + ' li'), 'Drawing')
  assert.doesNotMatch(await text(page, empty), /Daily goal/)
  assert.equal(await page.$(key('add-record') + ', ' + key('sleep-' + date(13))), null)

  await show(page, 12)
  assert.equal(await text(page, heading), 'Saved plan')
  assert.match(await text(page, empty), /No records yet\./)
  assert.deepEqual(await page.$$eval(empty + ' li', rows => rows.map(row => row.textContent)), ['Writing · Target 1h 30m', 'Sketching · Target 45m'])
  assert.match(await text(page, empty), /Plan total 2h 15m/)
  assert.equal(await page.$('.op-focus-curve, .op-history-modules'), null)
  assert.equal(await read(), original)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$('.op-page')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'history-saved-plan.png') })
  }
  for (const day of [12, 11]) {
    await show(page, day)
    await page.locator(key('add-record')).click()
    assert.match(await page.$eval('input[aria-label="Start time"]', el => el.value), new RegExp(date(day)))
    await page.keyboard.press('Escape')
    await page.waitForSelector('.op-record-form', { hidden: true })
    assert.equal(await read(), original)
  }
  await openRecordForm(page)
  await page.click('.op-record-kinds label:has(input[value="break"])')
  await page.click('.op-record-form .mod-cta')
  await page.waitForSelector('.op-record[data-kind="break"]')
  assert.equal(await page.$(empty), null)
  assert.equal(await text(page, '.op-history-summary .op-summary-total'), '0m')
  const saved = JSON.parse(await read())
  assert.equal(saved.records.at(-1).planDay, date(11))
})

test('missing sleep stays read-only or can be saved from both empty and recorded history', async t => {
  const { page, seed, read } = await fixture(t, 'zh')
  const stops = { [date(10)]: at(10, '18:00'), [date(11)]: at(11, '18:00') }
  const original = await seed({ records: [record(11, 'break'), record(13, 'break')], stops })
  // The toolbar no longer labels a past day as open or closed; the backfill controls themselves show which it is.
  for (const [day, panel] of [[10, empty], [11, '.op-timeline']]) {
    await show(page, day)
    assert.match(await page.$eval(panel, el => el.innerText), /未记录睡眠/)
    assert.doesNotMatch(await page.$eval(panel, el => el.innerText), /填写睡眠|待填写/)
    assert.equal(await page.$(key('sleep-' + date(day)) + ', .op-log-sleep, ' + key('add-record')), null)
    assert.equal(await read(), original)
  }
  for (const [day, panel] of [[12, empty], [13, '.op-timeline']]) {
    await show(page, day)
    const log = panel + ' ' + key('sleep-' + date(day))
    assert.equal(await text(page, log), '填写睡眠')
    await page.focus(log)
    await page.keyboard.press('Enter')
    assert.equal(await page.$eval('.op-sleep-times input[readonly]', el => el.value), date(day))
    await page.$eval('#op-sleep-start', input => { input.value = '23:00' })
    await page.$eval('#op-sleep-end', input => { input.value = '07:00' })
    await page.locator('.modal .mod-cta').click()
    await page.waitForSelector('.op-record[data-activity="sleep"]')
    const saved = JSON.parse(await read())
    const sleep = saved.records.find(row => row.type === 'sleep' && row.planDay === date(day))
    assert.ok(sleep)
    assert.deepEqual([sleep.start, sleep.end], [at(day - 1, '23:00'), at(day, '07:00')])
    assert.deepEqual(saved.stops, stops)
  }
})

test('the active plan day bounds history destinations through an overnight cutoff', async t => {
  const { page, seed, read } = await fixture(t)
  const early = { ...record(21, 'other'), planDay: date(21), start: at(21, '00:00'), end: at(21, '00:25') }
  const original = await seed({ records: [record(14), early], stops: { [date(20)]: at(21, '01:00') } })
  const tick = time => page.evaluate(time => {
    window.plannerTestTime = time
    app.plugins.plugins['open-pomodoro'].tick()
  }, at(21, time))
  await tick('00:59')
  await show(page, 18)
  await page.locator(jump).click()
  assert.ok(await page.$(key('timeline-record-focus-14')))
  await tick('01:00')
  await show(page, 18)
  await page.locator(jump).click()
  assert.ok(await page.$('.op-now'))
  assert.ok(await page.$(key('timeline-record-other-21')))
  assert.equal(await read(), original)
})

test('a saved plan remains visible without backfill when a time zone change moves it into the future', async t => {
  const { page, vault } = await openTestVault(t)
  const state = emptyPlan()
  state.days[date(20)] = [{ ...task('Sketching', null, 45), day: date(20) }]
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(state))
  await openPlanner(page, vault, 'en', at(20, '10:30'))
  const changeZone = timeZone => page.evaluate(timeZone =>
    app.plugins.plugins['open-pomodoro'].run({ type: 'settings', value: { timeZone } }), timeZone)
  const backfill = () => page.$$eval(key('add-record') + ', ' + key('sleep-' + date(20)), buttons =>
    buttons.map(button => button.textContent))

  await changeZone('Pacific/Kiritimati')
  assert.match(await text(page, '.op-date-long'), /March 21,/)
  await show(page, 20)
  await page.locator(key('show-daily-plan')).click()
  assert.equal(await text(page, heading), 'No records')
  assert.deepEqual(await backfill(), ['Add record', 'Log sleep'])

  await changeZone('Pacific/Pago_Pago')
  assert.match(await text(page, '.op-date-long'), /March 20,/)
  assert.equal(await text(page, heading), 'Saved plan')
  assert.equal(await text(page, empty + ' li'), 'Sketching · Target 45m')
  assert.deepEqual(await backfill(), [])
  await page.locator(key('today')).click()
  assert.match(await text(page, '.op-date-long'), /March 19,/)
})
