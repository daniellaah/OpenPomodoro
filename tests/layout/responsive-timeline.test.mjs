import assert from 'node:assert/strict'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { emptyPlan, MINUTE } from '../../src/model.ts'
import { openPlanner, openTestVault } from './obsidian.mjs'

const today = '2026-03-10', history = '2026-03-09', locked = '2026-03-08'
const at = (day, time) => Date.parse(day + 'T' + time + ':00Z')
const title = 'Draft the opening section of the spring volunteer newsletter'
const note = 'Writing/Spring newsletter.md'
const key = name => '[data-op-focus="' + name + '"]'
const row = (day, id) => key('timeline-record-' + day + '-' + id)

async function fixture(t, { language = 'en', extraRecords = [] } = {}) {
  const { page, vault } = await openTestVault(t)
  const plan = emptyPlan()
  Object.assign(plan.settings, { timeZone: 'UTC', notifications: false, goalHours: 4 })
  plan.goalHoursByDay[history] = 4
  plan.stops[locked] = at(locked, '22:00')
  for (const day of [locked, history, today]) {
    const add = (id, kind, start, end, fields = {}) => plan.records.push({
      id: day + '-' + id, kind, planDay: day, start, end, type: null, planned: null, taskId: null, title: '', ...fields,
    })
    add('sleep', 'other', at(day, '23:10') - 1440 * MINUTE, at(day, '06:36'), { type: 'sleep' })
    add('writing', 'focus', at(day, '09:00'), at(day, '09:25'), { activityName: 'Writing', title, note, planned: 25 })
    add('break', 'break', at(day, '09:25'), at(day, '09:45'), { planned: 20 })
    if (day === locked) continue
    add('research', 'focus', at(day, '10:30'), at(day, '11:40'), { folder: 'Research', planned: 25 })
    add('meal', 'other', at(day, '12:00'), at(day, '12:50'), { type: 'meal' })
  }
  plan.records.push(...extraRecords)
  const timer = { id: 'running', kind: 'focus', planDay: today, folder: 'Writing', startedAt: at(today, '13:40'),
    planned: 25, title: 'Writing', taskId: null, note: null }
  await page.evaluate(async (note, timer) => {
    await app.vault.createFolder('Writing')
    await app.vault.create(note, '')
    app.saveLocalStorage('open-pomodoro:long-other-minutes', 30)
    app.saveLocalStorage('open-pomodoro:device-timer', { timer })
  }, note, timer)
  const file = join(vault, '.obsidian/plugins/open-pomodoro/data.json')
  const saved = JSON.stringify(plan, null, 2)
  await writeFile(file, saved)
  const mtime = (await stat(file, { bigint: true })).mtimeNs
  await page.setViewport({ width: 1280, height: 1000 })
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  await openPlanner(page, vault, language, at(today, '14:00'))
  const unchanged = async () => {
    assert.equal(await readFile(file, 'utf8'), saved)
    assert.equal((await stat(file, { bigint: true })).mtimeNs, mtime)
  }
  return { page, file, unchanged }
}

async function resize(page, width) {
  const measured = await page.$eval('.op-view', async (pane, width) => {
    pane.style.width = width + 'px'
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return pane.getBoundingClientRect().width
  }, width)
  assert.equal(measured, width)
}

function snapshot(page) {
  return page.evaluate(() => ({
    rows: [...document.querySelectorAll('.op-record')].map(el => ['.op-record-time', '.op-record-length, .op-running-marker']
      .map(s => el.querySelector(s).textContent)),
    totals: [...document.querySelectorAll('.op-focus-summary dd, .op-history-summary dd, .op-history-metrics > *, .op-timeline-details')].map(el => el.textContent),
    chart: [...document.querySelectorAll('.op-activity-segment[aria-label]')].map(el => el.ariaLabel),
  }))
}

test('passive timeline browsing preserves existing records, charts and daily figures', async t => {
  const { page, unchanged } = await fixture(t)
  for (const day of [today, history, locked]) {
    if (day !== today) await page.click(key('previous-day'))
    const before = await snapshot(page)
    assert.ok(before.chart.length && before.totals.length)
    assert.ok(before.rows.some(([time, duration]) => time === 'Previous day 23:10–06:36' && duration === '7h 26m'))
    for (const width of [360, 800, 360]) {
      await resize(page, width)
      assert.deepEqual(await snapshot(page), before)
    }
    await unchanged()
  }
})

async function checkLayout(page, day, wide) {
  const result = await page.$eval('.op-record-grid', grid => {
    const header = grid.querySelector('.op-record-header')
    const list = grid.querySelector('ol')
    const bounds = el => el.getBoundingClientRect()
    const ink = el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return range.getBoundingClientRect()
    }
    const wide = header.checkVisibility()
    const issues = []
    const check = (ok, message) => { if (!ok) issues.push(message) }
    const rows = [...list.querySelectorAll(':scope > .op-record')]
    const times = [], ends = []
    for (const row of rows) {
      const time = row.querySelector('.op-record-time')
      const title = row.querySelector('summary') ?? row.querySelector('.op-record-title')
      const length = row.querySelector('.op-record-length, .op-running-marker')
      const action = row.querySelector(':scope > button')
      const name = title.textContent
      times.push(bounds(time).left)
      ends.push(ink(length).right)
      check(getComputedStyle(time).fontVariantNumeric.includes('tabular-nums'), name + ' time figures')
      for (const el of [time, title, length, action, row.querySelector('.op-long-other-tag')].filter(Boolean)) {
        const text = ink(el)
        check(text.left >= bounds(row).left - 1 && text.right <= bounds(row).right + 1, name + ' outside list')
      }
      check(ink(title).right <= ink(length).left + 1, name + ' activity/duration')
      check(!action || ink(length).right <= bounds(action).left, name + ' duration/action')
      check(ink(time).right <= (wide ? bounds(title) : bounds(length)).left + 1, name + ' time width')
      check(wide || ink(time).top >= ink(title).bottom - 1, name + ' compact order')
      if (/^\d\d:\d\d–\d\d:\d\d$/.test(time.textContent)) check(ink(time).height < 20, name + ' range wrapped')
    }
    check(Math.max(...ends) - Math.min(...ends) < 1, 'duration alignment: ' + ends)
    check(new Set(times).size === 1, 'time alignment: ' + times)
    if (wide) {
      check(Math.abs(ink(header.firstElementChild).left - times[0]) < 1, 'time header')
      check(Math.abs(ink(header.lastElementChild).right - ends[0]) < 1, 'duration header')
    }
    check(list.scrollWidth <= list.clientWidth + 1, 'horizontal scroll')
    const name = rows.find(row => row.dataset.opFocus?.endsWith('-writing')).querySelector('.op-activity-name')
    const range = document.createRange()
    range.selectNodeContents(name)
    return { wide, issues, lines: range.getClientRects().length, name: name.textContent,
      headers: [...header.children].map(el => el.textContent) }
  })
  assert.equal(result.wide, wide, day)
  assert.deepEqual(result.headers, ['Time', 'Activity', 'Duration'])
  assert.deepEqual(result.issues, [], day)
  assert.equal(result.name, title)
  if (day !== locked || !wide) assert.ok(result.lines > 1, day + ' title wraps')
}

async function press(page, selector, keyName = 'Enter') {
  await page.focus(selector)
  await page.keyboard.press(keyName)
}

async function disclosure(page, day, from, to) {
  await resize(page, from)
  const focus = row(day, 'writing')
  const summary = focus + ' summary'
  await press(page, summary, 'Space')
  await resize(page, to)
  assert.ok(await page.$eval(summary, el => {
    const pane = el.closest('.op-view').getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return el === document.activeElement && el.parentElement.open && box.bottom >= pane.top && box.top <= pane.bottom
  }), 'the focused disclosure stays open and in view')
  const detail = await page.$eval(focus, row => {
    const rect = el => el.getBoundingClientRect()
    const body = rect(row.querySelector('.op-record-expanded'))
    const summary = rect(row.querySelector('summary'))
    const time = rect(row.querySelector('.op-record-time'))
    return { full: body.width >= rect(row).width - 20, under: body.top >= time.bottom,
      inActivity: body.left >= summary.left && body.right <= rect(row.querySelector('.op-record-length')).left }
  })
  if (to === 360) assert.ok(detail.full && detail.under, JSON.stringify(detail))
  else assert.ok(detail.inActivity, JSON.stringify(detail))
  await page.keyboard.press('Tab')
  assert.ok(await page.$eval(focus + ' a', el => el === document.activeElement))
  await page.keyboard.press('Tab')
  assert.ok(await page.$eval(focus + ' > button', el => el === document.activeElement))
  await press(page, summary)
  assert.equal(await page.$eval(focus + ' details', el => el.open), false)
}

async function gapActions(page, day) {
  const start = at(day, '09:45')
  const gap = key('timeline-gap-' + start)
  const trigger = key('gap-actions-' + start)
  await resize(page, 360)
  await press(page, trigger)
  await resize(page, 800)
  await resize(page, 360)
  assert.ok(await page.$eval(trigger, el => el === document.activeElement && el.ariaExpanded === 'true'))
  const controls = () => page.$$eval(gap + ' .op-gap-actions button:not(:disabled)', buttons => buttons.map(el => el.dataset.opFocus))
  const walk = async () => {
    await page.focus(trigger)
    const ids = await controls()
    assert.ok(['multiple-labels-', 'merge-previous-', 'merge-next-', 'gap-'].every(prefix => ids.includes(prefix + start)))
    for (const id of ids) {
      await page.keyboard.press('Tab')
      const fits = await page.$eval(key(id), el => {
        const box = el.getBoundingClientRect(), row = el.closest('li').getBoundingClientRect()
        const panel = el.closest('.op-gap-actions').getBoundingClientRect()
        return el === document.activeElement && box.width > 0 && box.left >= panel.left && box.right <= panel.right + 1
          && panel.width >= row.width - 16 && panel.top >= el.closest('li').querySelector('.op-record-time').getBoundingClientRect().bottom
      })
      assert.ok(fits, id)
    }
  }
  await walk()
  await page.keyboard.press('Escape')
  assert.ok(await page.$eval(trigger, el => el === document.activeElement && el.ariaExpanded === 'false'))
  await page.keyboard.press('Enter')
  await press(page, key('multiple-labels-' + start))
  await press(page, key('label-meal-' + start))
  await walk()
  await press(page, key('apply-labels-' + start))
  await page.waitForSelector(gap, { hidden: true })
  const saved = await page.evaluate(start => app.plugins.plugins['open-pomodoro'].store.state.records.filter(r => r.start === start), start)
  assert.deepEqual(saved.map(r => [r.end, r.type]), [[at(day, '10:30'), 'meal']])
}

test('Today and editable History reflow in place and preserve keyboard and drag actions', async t => {
  const { page, file } = await fixture(t)
  for (const day of [today, history]) {
    if (day === history) await page.click(key('previous-day'))
    for (const [width, wide] of [[800, true], [360, false], [480, false], [600, true]]) {
      await resize(page, width)
      await checkLayout(page, day, wide)
      if (day === today && [360, 800].includes(width) && process.env.OPENPOMODORO_EVIDENCE_DIR) {
        await (await page.$('.op-record-grid')).screenshot({
          path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'timeline-' + width + '.png'),
        })
      }
    }
    // Find planner widths immediately either side of the list's container query.
    const inset = await page.$eval('.op-record-list', el => el.closest('.op-view').getBoundingClientRect().width - el.clientWidth)
    for (const extra of [0, 1]) {
      await resize(page, 480 + inset + extra)
      await checkLayout(page, day, Boolean(extra))
    }
    await disclosure(page, day, 360, 800)
    await disclosure(page, day, 800, 360)
    await gapActions(page, day)
    if (day === today) {
      assert.equal(await page.$eval('.op-running-marker', el => el.textContent), 'Running · 20 min')
      assert.equal(await page.$('.op-running-record button'), null)
      await page.evaluate(() => { window.plannerTestTime += 60000 })
      await page.waitForFunction(() => document.querySelector('.op-running-marker').textContent === 'Running · 21 min')
    } else {
      for (const width of [360, 800]) {
        await resize(page, width)
        for (const [delta, expected] of [[6, '10:31'], [-6, '10:30']]) {
          const edge = await page.$(row(day, 'research') + ' .op-scrub')
          await edge.scrollIntoView()
          const box = await edge.boundingBox()
          const x = box.x + box.width / 2, y = box.y + box.height / 2
          await page.mouse.move(x, y)
          await page.mouse.down()
          await page.mouse.move(x, y + delta)
          await page.mouse.up()
          await page.waitForFunction((id, stamp) => app.plugins.plugins['open-pomodoro'].store.state.records.find(r => r.id === id).start === stamp,
            {}, day + '-research', at(day, expected))
          const saved = JSON.parse(await readFile(file, 'utf8')).records.find(r => r.id === day + '-research')
          assert.equal(saved.start, at(day, expected))
        }
      }
    }
  }
})

test('locked history keeps aligned rows and keyboard links at both pane widths', async t => {
  const { page, unchanged } = await fixture(t)
  await page.click(key('previous-day'))
  await page.click(key('previous-day'))
  for (const width of [800, 360]) {
    await resize(page, width)
    await checkLayout(page, locked, width === 800)
    assert.equal(await page.$('.op-records .op-scrub, .op-records button'), null)
    const summary = row(locked, 'writing') + ' summary'
    await press(page, summary)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, note)
    await page.evaluate(async () => {
      const leaf = app.workspace.activeLeaf
      await app.workspace.revealLeaf(app.workspace.getLeavesOfType('open-pomodoro-plan')[0])
      leaf.detach()
    })
    if (await page.$eval(summary, el => el.parentElement.open)) await press(page, summary)
    await unchanged()
  }
})

test('an unbroken task title wraps beside a localized sub-minute duration', async t => {
  const word = 'SpringNewsletter'.repeat(8)
  const start = at(today, '13:10')
  const { page, unchanged } = await fixture(t, { language: 'zh', extraRecords: [{
    id: 'brief', planDay: today, kind: 'focus', start, end: start + 15000, type: null, planned: null,
    taskId: null, activityName: 'Writing', title: word, note,
  }] })
  for (const width of [800, 360]) {
    await resize(page, width)
    const values = await page.$eval(key('timeline-record-brief'), row => {
      const range = document.createRange()
      const name = row.querySelector('.op-activity-name'), duration = row.querySelector('.op-record-length')
      range.selectNodeContents(name)
      const activity = row.querySelector('.op-record-title').getBoundingClientRect()
      const aligned = [...row.closest('ol').querySelectorAll('.op-record-length, .op-running-marker')]
        .every(el => Math.abs(el.getBoundingClientRect().right - duration.getBoundingClientRect().right) <= 1)
      return { title: name.textContent, duration: duration.textContent, aligned,
        wraps: range.getClientRects().length > 1 && range.getBoundingClientRect().right <= activity.right + 1,
        fits: row.scrollWidth <= row.clientWidth + 1 }
    })
    assert.deepEqual(values, { title: word, duration: '不足 1 分钟', aligned: true, wraps: true, fits: true })
  }
  await unchanged()
})

async function scrollToOffset(page, selector, offset) {
  await page.$eval(selector, async (el, offset) => {
    const pane = el.closest('.op-view')
    pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - offset
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  }, offset)
}

test('deeply scrolled timelines keep the visible record at its viewport offset across reflow', async t => {
  const extraRecords = [today, history].flatMap(day => Array.from({ length: 52 }, (_, i) => {
    const start = at(day, '07:00') + i * 2 * MINUTE
    return { id: day + '-entry-' + (i + 1), planDay: day, kind: 'focus', start, end: start + 2 * MINUTE,
      type: null, planned: null, taskId: null, activityName: 'Writing', title, note }
  }))
  const { page, unchanged } = await fixture(t, { extraRecords })
  for (const day of [today, history]) {
    if (day === history) await page.click(key('previous-day'))
    await resize(page, 800)
    const entry = row(day, 'entry-26')
    for (const expanded of [false, true]) {
      if (expanded) await press(page, entry + ' summary')
      // First scroll without keyboard focus in the list, then with the disclosure focused further down.
      const offset = expanded ? 120 : -4
      await scrollToOffset(page, entry, offset)
      for (const width of [360, 800]) {
        await resize(page, width)
        const state = await page.$eval(entry, el => ({
          offset: el.getBoundingClientRect().top - el.closest('.op-view').getBoundingClientRect().top,
          focused: el.querySelector('summary') === document.activeElement,
          open: el.querySelector('details').open,
        }))
        assert.ok(Math.abs(state.offset - offset) <= 1, day + ' at ' + width + ' px: ' + JSON.stringify(state))
        assert.equal(state.open, expanded)
        assert.equal(state.focused, expanded)
      }
    }
    await press(page, entry + ' > button')
    const form = '.op-record-form'
    const start = form + ' input[aria-label="Start time"]'
    await page.waitForSelector(start, { visible: true })
    await page.focus(start)
    const original = await page.$eval(start, el => el.value)
    await scrollToOffset(page, form, 0)
    const editorPosition = () => page.$eval(form, el => {
      const pane = el.closest('.op-view').getBoundingClientRect()
      const input = el.querySelector('input[aria-label="Start time"]')
      const box = input.getBoundingClientRect()
      return { offset: el.getBoundingClientRect().top - pane.top, focused: input === document.activeElement,
        visible: box.top >= pane.top && box.bottom <= pane.bottom, value: input.value }
    })
    const before = await editorPosition()
    assert.ok(Math.abs(before.offset) <= 1 && before.focused && before.visible, JSON.stringify(before))
    for (const width of [360, 800]) {
      await resize(page, width)
      const after = await editorPosition()
      assert.ok(Math.abs(after.offset - before.offset) <= 1 && after.focused && after.visible,
        day + ' editor at ' + width + ' px: ' + JSON.stringify(after))
      assert.equal(after.value, original)
    }
    await page.keyboard.press('Escape')
    await unchanged()
  }
})
