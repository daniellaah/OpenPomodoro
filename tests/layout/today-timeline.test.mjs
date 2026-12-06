import assert from 'node:assert/strict'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { emptyPlan, MINUTE, totals } from '../../src/model.ts'
import { openPlanner, openTestVault } from './obsidian.mjs'

const day = '2026-11-20'
const at = time => Date.parse(day + 'T' + time + ':00Z')
const longModule = 'Reading for the quarterly planning review and annotated bibliography'
const task = 'Chapter 3 draft'
const timer = { id: 'writing-session', kind: 'focus', startedAt: at('13:40'), planDay: day,
  planned: 25, folder: 'Writing', title: task, taskId: null, note: null }
const key = name => '[data-op-focus="' + name + '"]'
const timerButton = '.op-now-actions button:first-child'

async function openFixture(t, overnight = false) {
  const { page, vault } = await openTestVault(t)
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  state.settings.notifications = false
  const focus = { kind: 'focus', planDay: day, planned: 25, taskId: null, folder: 'Writing', title: task, type: null }
  state.records = [
    { ...focus, id: 'first', start: at('09:00'), end: at('09:25') },
    { ...focus, id: 'second', start: at('10:00'), end: at('10:25') },
    { id: 'rest', kind: 'break', planDay: day, start: at('10:25'), end: at('10:40'), planned: 15, title: '', taskId: null, type: null },
    { ...focus, id: 'reading', folder: longModule, title: 'Annotate sources', start: at('13:00'), end: at('13:25') },
  ]
  const file = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const original = JSON.stringify(state, null, 2)
  await writeFile(file, original)
  const modified = (await stat(file, { bigint: true })).mtimeNs
  await page.evaluate(timer => {
    app.saveLocalStorage('open-pomodoro:device-timer', { timer })
    app.saveLocalStorage('open-pomodoro:long-other-minutes', 30)
  }, overnight ? { ...timer, startedAt: at('23:50') } : timer)
  await openPlanner(page, vault, 'en', overnight ? Date.parse('2026-11-21T00:10:00Z') : at('13:48'))
  const read = () => page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state)
  const advance = time => page.evaluate(time => {
    window.plannerTestTime = time
    app.plugins.plugins['open-pomodoro'].tick()
  }, at(time))
  const unchanged = async () => {
    assert.equal(await readFile(file, 'utf8'), original)
    assert.equal((await stat(file, { bigint: true })).mtimeNs, modified)
  }
  const press = async selector => { await page.focus(selector); await page.keyboard.press('Enter') }
  const focusTotal = async (minutes, count) => {
    const sum = totals((await read()).records)
    assert.deepEqual([sum.focus / MINUTE, sum.pomodoros], [minutes, count])
  }
  return { page, press, advance, read, unchanged, focusTotal }
}

async function checkRunning(page, time, caption, minutes, title = '') {
  const row = await page.$eval('.op-running-record', row => ({
    time: row.querySelector('.op-record-time').textContent,
    caption: row.querySelector('.op-record-caption').textContent,
    marker: row.querySelector('.op-running-marker').textContent,
    title: row.querySelector('.op-running-task')?.textContent ?? '',
    controls: row.querySelectorAll('button, a, summary, input, [tabindex], .op-scrub').length,
    last: row.nextElementSibling.matches('.op-add-record-slot'),
  }))
  assert.deepEqual(row, { time, caption, marker: minutes + 'm', title, controls: 0, last: true })
}

test('Today shows quiet gaps and a live focus row without writing the vault', async t => {
  const { page, press, advance, unchanged, focusTotal } = await openFixture(t)
  const toggle = key('gap-actions-' + at('10:40'))
  // Each gap ends with three icon buttons: merge into the record above, merge into the one below, and fill.
  const gaps = await page.$$eval('.op-record-gap', rows => rows.map(row =>
    [...['.op-record-time', '.op-record-title', '.op-record-length'].map(s => row.querySelector(s).textContent),
      row.querySelector('.op-gap-add').getAttribute('aria-label')]))
  assert.deepEqual(gaps, [
    ['09:25–10:00', 'Unrecorded', '35m', 'Fill gap · 09:25–10:00'], ['10:40–13:00', 'Unrecorded', '2h 20m', 'Fill gap · 10:40–13:00'],
    ['13:25–13:40', 'Unrecorded', '15m', 'Fill gap · 13:25–13:40'],
  ])
  assert.equal(await page.$$eval('.op-gap-row-actions button', buttons => buttons.length), 9)
  assert.deepEqual(await page.$$eval('.op-gap-break', buttons => buttons.map(button => button.dataset.opFocus)),
    ['log-break-' + at('09:25'), 'log-break-' + at('13:25')])
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {
      document.body.classList.remove('theme-light', 'theme-dark')
      document.body.classList.add('theme-' + theme)
    }, theme)
    if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
      const width = theme === 'light' ? 1024 : 360
      await page.setViewport({ width: 1280, height: 1000 })
      await page.$eval('.op-view', (pane, width) => { pane.style.width = width + 'px' }, width)
      await page.focus(key('date'))
      await page.mouse.move(0, 0)
      await (await page.$('.op-records')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'today-timeline-' + theme + '.png') })
    }
    await page.$eval('.op-view', pane => { pane.style.width = '360px' })
    const layout = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.op-record')]
      const [saved, gap] = rows
      const reading = rows.find(row => row.dataset.opFocus === 'timeline-record-reading')
      const caption = reading.querySelector('.op-activity-name')
      const range = document.createRange()
      range.selectNodeContents(caption)
      const title = reading.querySelector('.op-record-title').getBoundingClientRect()
      return {
        width: reading.closest('.op-view').getBoundingClientRect().width,
        aligned: new Set(rows.map(row => row.querySelector('.op-record-time').getBoundingClientRect().left)).size === 1,
        tabular: rows.every(row => getComputedStyle(row.querySelector('.op-record-time')).fontVariantNumeric.includes('tabular-nums')),
        wraps: range.getClientRects().length > 1,
        // Narrow rows put the icon and title on top and the time and duration below, with the edit button at the end;
        // the title takes the row's width after the icon instead of a squeezed grid column.
        fits: title.bottom <= reading.querySelector('.op-record-time').getBoundingClientRect().top
          && title.left - reading.querySelector('.op-record-icon').getBoundingClientRect().right <= 12
          && title.right <= reading.querySelector('button').getBoundingClientRect().left
          && reading.querySelector('.op-record-length').getBoundingClientRect().right <= reading.querySelector('button').getBoundingClientRect().left,
        hierarchy: parseFloat(getComputedStyle(caption).fontSize) > parseFloat(getComputedStyle(reading.querySelector('.op-record-length')).fontSize),
        // Gaps share the records' single top rule; they stay quiet through a muted title and an untinted icon.
        quiet: getComputedStyle(gap.querySelector('.op-record-title')).color !== getComputedStyle(saved.querySelector('.op-record-title')).color
          && getComputedStyle(gap.querySelector('.op-record-icon')).backgroundColor === 'rgba(0, 0, 0, 0)',
        // The running row is marked by its live length in the duration chip.
        running: rows.at(-1).matches('.op-running-record') && !!rows.at(-1).querySelector('.op-record-length.op-running-marker'),
      }
    })
    assert.deepEqual(layout, { width: 360, aligned: true, tabular: true, wraps: true, fits: true, hierarchy: true, quiet: true, running: true })
    await press(toggle)
    await page.keyboard.press('Tab')
    assert.ok(await page.evaluate(() => document.activeElement.matches('.op-gap-labels button')))
    const focus = await page.evaluate(() => [...document.querySelectorAll('.op-record :is(button, summary):not(:disabled)')].every(control => {
      control.focus()
      return document.activeElement === control && ['solid', 'auto'].includes(getComputedStyle(control).outlineStyle)
    }))
    assert.equal(focus, true)
    await page.focus(key('label-meal-' + at('10:40')))
    await page.keyboard.press('Escape')
    // The labels fold up over the shared motion before the row redraws and focus returns to the toggle.
    await page.waitForFunction(toggle => { const el = document.querySelector(toggle)
      return el === document.activeElement && el.getAttribute('aria-expanded') === 'false' }, {}, toggle)
  }
  await checkRunning(page, '13:40–now', 'Focus · Writing', 8, task)
  await focusTotal(75, 3)
  await advance('13:49')
  await checkRunning(page, '13:40–now', 'Focus · Writing', 9, task)
  await focusTotal(75, 3)
  await unchanged()
})

for (const action of ['Meal', 'multiple labels', 'merge previous', 'merge next', 'log', 'short Meal']) {
  test('Today gap action · ' + action, async t => {
    const { page, press, read, focusTotal } = await openFixture(t)
    const time = action === 'Meal' ? '10:40' : action === 'short Meal' ? '13:25' : '09:25'
    const start = at(time)
    const before = (await read()).records
    await press(key('gap-actions-' + start))
    if (action === 'multiple labels') {
      for (const type of ['wash-up', 'meal']) {
        await page.focus(key('label-' + type + '-' + start))
        await page.keyboard.press('Space')
      }
      await press(key('apply-labels-' + start))
    } else if (action.startsWith('merge')) {
      await press(key(action.replace(' ', '-') + '-' + start))
    } else if (action === 'log') {
      await press(key('gap-' + start))
      await press('.op-record-form .mod-cta')
    } else {
      await press(key('label-meal-' + start))
      await press(key('apply-labels-' + start))
    }
    await page.waitForSelector(key('timeline-gap-' + start), { hidden: true })
    const state = await read()
    assert.deepEqual(state.timer, timer)
    if (action.startsWith('merge')) {
      const expected = structuredClone(before)
      const previous = action === 'merge previous'
      if (previous) expected[0].end = at('10:00')
      else expected[1].start = start
      expected[previous ? 0 : 1].note = null
      assert.deepEqual(state.records, expected)
      await focusTotal(110, 3)
    } else {
      assert.deepEqual(state.records.slice(0, -1), before)
      const record = state.records.at(-1)
      const end = action === 'Meal' ? '13:00' : action === 'short Meal' ? '13:40' : '10:00'
      assert.deepEqual([record.start, record.end, record.kind], [start, at(end), 'other'])
      if (action.includes('Meal')) assert.equal(record.type, 'meal')
      if (action === 'multiple labels') assert.deepEqual([record.type, ...record.additionalTypes], ['wash-up', 'meal'])
      // A long block is marked by an alert icon beside its time range.
      const tag = await page.$(key('timeline-record-' + record.id) + ' .op-long-mark')
      if (action === 'Meal') assert.equal(await tag.evaluate(el => el.getAttribute('aria-label')), 'Long block')
      if (action === 'short Meal') assert.equal(tag, null)
      await focusTotal(75, 3)
    }
  })
}

test('A running focus shows a linked task even when it has the module’s name', async t => {
  const { page, vault } = await openTestVault(t)
  const plan = emptyPlan()
  plan.settings.timeZone = 'UTC'
  plan.settings.moduleFolders = ['Writing']
  plan.days[day] = plan.tasks = [{ id: 'writing', folder: 'Writing', title: '', note: null, estimate: 25, completedAt: null, day }]
  await page.evaluate(async () => {
    await app.vault.createFolder('Writing')
    await app.vault.create('Writing/Writing.md', '')
  })
  await writeFile(join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json'), JSON.stringify(plan))
  await openPlanner(page, vault, 'en', at('13:40'))
  await page.locator(key('now-main')).click()
  await page.waitForSelector('.op-running-record')
  await checkRunning(page, '13:40–now', 'Focus · Writing', 0)
  await page.locator(key('now-other')).click()
  await page.locator('.modal .mod-warning').click()
  await page.waitForSelector('.op-running-record', { hidden: true })
  // Tasks are now linked when a round ends; a timer that already carries the module-named note still names it.
  await page.evaluate(timer => app.saveLocalStorage('open-pomodoro:device-timer', { timer }), {
    id: 'linked', kind: 'focus', startedAt: at('13:40'), planDay: day, planned: 25, folder: 'Writing', title: 'Writing',
    taskId: 'writing', note: 'Writing/Writing.md',
  })
  await openPlanner(page, vault, 'en', at('13:40'))
  await page.waitForSelector('.op-running-record')
  await checkRunning(page, '13:40–now', 'Focus · Writing', 0, 'Writing')
})

test('Discard removes the running focus and its trailing gap', async t => {
  const { page, press, focusTotal, read } = await openFixture(t)
  // Before 15 minutes the main button waits to record and Discard sits beside it.
  assert.deepEqual(await page.$$eval('.op-now-actions button', els => els.map(el => el.textContent)), ['Record after 15m', 'Discard'])
  assert.equal(await page.$eval(key('now-main'), el => el.disabled), true)
  await press(key('now-other'))
  await press('.modal .mod-warning')
  await page.waitForSelector('.op-running-record', { hidden: true })
  assert.equal(await page.$eval('.op-add-record-slot', el => el.previousElementSibling.dataset.opFocus), 'timeline-record-reading')
  assert.equal(await page.$(key('timeline-gap-' + at('13:25'))), null)
  assert.equal((await read()).records.length, 4)
  await focusTotal(75, 3)
})

for (const endBreak of [true, false]) {
  test('Saving focus replaces its row and then ' + (endBreak ? 'saves' : 'cancels') + ' the separate break', async t => {
    const { page, press, read, advance, focusTotal } = await openFixture(t)
    await advance('13:55')
    assert.equal(await page.$eval(timerButton, el => el.textContent), 'Record 15m & rest')
    await press(timerButton)
    const row = key('timeline-record-' + timer.id)
    await page.waitForSelector(row)
    const state = await read()
    const saved = state.records.at(-1)
    assert.deepEqual([state.records.length, saved.id, saved.start, saved.end], [5, timer.id, timer.startedAt, at('13:55')])
    assert.equal(await page.$eval(row + ' .op-record-caption', el => el.textContent), 'Focus · Writing')
    assert.equal(await page.$eval(row, el => el.previousElementSibling.querySelector('.op-record-time').textContent), '13:25–13:40')
    assert.ok(await page.$(row + ' + .op-running-record'))
    await press(row + ' summary')
    assert.equal(await page.$eval(row + ' details[open] li', el => el.innerText), task)
    await checkRunning(page, '13:55–now', 'Break', 0)
    const breakId = state.timer.id
    assert.notEqual(breakId, timer.id)
    await focusTotal(90, 4)
    if (endBreak) await advance('14:00')
    assert.equal(await page.$eval(timerButton, el => el.textContent), endBreak ? 'End break · 5m elapsed' : 'Cancel break')
    await press(timerButton)
    await page.waitForSelector('.op-running-record', { hidden: true })
    const final = await read()
    assert.equal(final.timer, null)
    if (endBreak) {
      assert.deepEqual(final.records.slice(0, -1), state.records)
      const record = final.records.at(-1)
      assert.deepEqual([record.id, record.kind, record.start, record.end], [breakId, 'break', at('13:55'), at('14:00')])
      assert.ok(await page.$(key('timeline-record-' + breakId) + ' + .op-add-record-slot'))
    } else assert.deepEqual(final.records, state.records)
    await focusTotal(90, 4)
  })
}

test('A previous plan still bounds its gaps after midnight and keeps its historical rows', async t => {
  const { page, unchanged } = await openFixture(t, true)
  assert.equal(await page.$('.op-running-record'), null)
  await page.click(key('previous-day'))
  assert.equal(await page.$('.op-running-record, .op-today-records'), null)
  const gap = key('timeline-gap-' + at('13:25'))
  assert.equal(await page.$eval(gap + ' .op-record-time', el => el.textContent), '13:25–23:50')
  assert.equal(await page.$eval(gap + ' .op-record-title', el => el.textContent), 'Unrecorded')
  assert.equal(await page.$eval(gap + ' .op-gap-add', el => el.getAttribute('aria-label')), 'Fill gap · 13:25–23:50')
  await unchanged()
})
