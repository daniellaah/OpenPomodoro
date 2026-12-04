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
    totals: [...document.querySelectorAll('.op-today-summary :is(.op-summary-figure, .op-summary-meta), .op-history-summary dd, .op-history-metrics > *')].map(el => el.textContent),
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

// Wide rows read time, duration, icon, activity and the row's action from left to right. Compact rows put the icon and
// activity on top, the time and duration below, and keep the action at the end.
async function checkLayout(page, day, wide) {
  const result = await page.$eval('.op-records', list => {
    const bounds = el => el.getBoundingClientRect()
    const ink = el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return range.getBoundingClientRect()
    }
    const issues = []
    const check = (ok, message) => { if (!ok) issues.push(message) }
    const rows = [...list.querySelectorAll(':scope > .op-record')]
    const times = [], ends = []
    const layoutOf = row => ink(row.querySelector('.op-record-time')).top < bounds(row.querySelector('summary') ?? row.querySelector('.op-record-title')).bottom - 1
    const wide = layoutOf(rows.find(row => row.dataset.opFocus?.endsWith('-writing')))
    for (const row of rows) {
      const time = row.querySelector('.op-record-time')
      const title = row.querySelector('summary') ?? row.querySelector('.op-record-title')
      const length = row.querySelector('.op-record-length')
      const icon = row.querySelector(':scope > .op-record-icon')
      const action = row.querySelector(':scope > button, :scope > .op-gap-row-actions')
      const name = title.textContent
      times.push(bounds(time).left)
      ends.push(bounds(length).right)
      check(getComputedStyle(time).fontVariantNumeric.includes('tabular-nums'), name + ' time figures')
      for (const el of [time, title, length, icon, action, row.querySelector('.op-long-mark')].filter(Boolean)) {
        const box = bounds(el)
        check(box.left >= bounds(row).left - 1 && box.right <= bounds(row).right + 1, name + ' outside list')
      }
      check(Math.min(ink(title).right, bounds(title).right) <= (action ? bounds(action).left : bounds(row).right) + 1, name + ' activity/action')
      check(!action || bounds(length).right <= bounds(action).left + 1, name + ' duration/action')
      const apart = (a, b) => a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1
      check(wide ? ink(time).right <= bounds(length).left + 1 : apart(ink(time), bounds(length)), name + ' time/duration')
      check(bounds(icon).right <= bounds(title).left + 1, name + ' icon/activity')
      if (wide) check(bounds(length).right <= bounds(icon).left + 1, name + ' duration/icon')
      else {
        check(ink(time).top >= bounds(title).bottom - 1, name + ' compact order')
        // The activity starts right after the icon, so it gets the row's width rather than a squeezed column.
        check(bounds(title).left - bounds(icon).right <= 12, name + ' activity width')
      }
      // The time sits in a chip, so count its text lines rather than its box height.
      const lines = el => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), tops = new Set()
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const range = document.createRange()
          range.selectNodeContents(node)
          for (const rect of range.getClientRects()) if (rect.width > 1) tops.add(Math.round(rect.top))
        }
        return tops.size
      }
      // A range that starts or ends on another day ("Previous day 23:10–06:36") may wrap inside its chip; others stay on one line.
      const otherDay = /Previous day|Next day|前一日|次日|\d{4}-\d{2}-\d{2}/.test(time.textContent)
      check(lines(time) <= (otherDay ? 2 : 1), name + ' range wrapped')
    }
    if (wide) {
      check(Math.max(...ends) - Math.min(...ends) < 1, 'duration alignment: ' + ends)
      check(new Set(times).size === 1, 'time alignment: ' + times)
    }
    check(list.scrollWidth <= list.clientWidth + 1, 'horizontal scroll')
    // A caption with linked items stays on one line and ends in an ellipsis inside the activity cell.
    const writing = rows.find(row => row.dataset.opFocus?.endsWith('-writing'))
    const caption = writing.querySelector('.op-record-caption')
    const name = writing.querySelector('.op-activity-name')
    return { wide, issues, name: name.textContent, truncated: caption.scrollWidth > caption.clientWidth
      && getComputedStyle(caption).textOverflow === 'ellipsis' && bounds(caption).right <= bounds(writing.querySelector('summary')).right + 1 }
  })
  assert.equal(result.wide, wide, day)
  assert.deepEqual(result.issues, [], day)
  assert.equal(result.name, title)
  assert.ok(result.truncated, day + ' title truncates')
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
    // The linked items open inside the activity cell, before the row's edit button, at both widths.
    return { inActivity: body.left >= summary.left && body.right <= rect(row.querySelector(':scope > button')).left + 1 }
  })
  assert.ok(detail.inActivity, JSON.stringify(detail))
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
  // Merging stays on the row's icon buttons; the opened panel holds the labels, multiple selection and Other….
  assert.deepEqual(await page.$$eval(gap + ' .op-gap-row-actions button:not(:disabled)', buttons => buttons.map(el => el.dataset.opFocus)),
    ['merge-previous-' + start, 'merge-next-' + start, 'gap-actions-' + start])
  const controls = () => page.$$eval(gap + ' .op-gap-actions button:not(:disabled)', buttons => buttons.map(el => el.dataset.opFocus))
  const walk = async () => {
    await page.focus(trigger)
    const ids = await controls()
    assert.ok(['multiple-labels-', 'gap-'].every(prefix => ids.includes(prefix + start)), ids.join())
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
  // The panel folds up over the shared motion before focus returns to the toggle.
  await page.waitForFunction(trigger => { const el = document.querySelector(trigger)
    return el === document.activeElement && el.ariaExpanded === 'false' }, {}, trigger)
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
    for (const [width, wide] of [[800, true], [360, false], [480, false], [600, false], [700, true]]) {
      await resize(page, width)
      await checkLayout(page, day, wide)
      if (day === today && [360, 800].includes(width) && process.env.OPENPOMODORO_EVIDENCE_DIR) {
        await (await page.$('.op-record-grid')).screenshot({
          path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'timeline-' + width + '.png'),
        })
      }
    }
    // Find pane widths immediately either side of the planner's 600px container query.
    const inset = await page.$eval('.op-view', el => { const style = getComputedStyle(el)
      return el.getBoundingClientRect().width - (el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) })
    for (const extra of [0, 1]) {
      await resize(page, 600 + inset + extra)
      await checkLayout(page, day, Boolean(extra))
    }
    await disclosure(page, day, 360, 800)
    await disclosure(page, day, 800, 360)
    await gapActions(page, day)
    if (day === today) {
      assert.equal(await page.$eval('.op-running-marker', el => el.textContent), '20m')
      assert.equal(await page.$('.op-running-record button'), null)
      await page.evaluate(() => { window.plannerTestTime += 60000 })
      await page.waitForFunction(() => document.querySelector('.op-running-marker').textContent === '21m')
    } else {
      // Times are adjusted in the record editor (the drag-to-scrub time handles were removed with the chip layout).
      for (const [width, expected] of [[360, '10:31'], [800, '10:30']]) {
        await resize(page, width)
        await press(page, row(day, 'research') + ' > button')
        const start = '.op-record-form input[aria-label="Start time"]'
        await page.waitForSelector(start, { visible: true })
        await page.$eval(start, (field, value) => {
          field.value = value
          field.dispatchEvent(new Event('input', { bubbles: true }))
        }, day + 'T' + expected)
        await page.$eval('.op-record-form .mod-cta', button => button.click())
        await page.waitForFunction((id, stamp) => app.plugins.plugins['open-pomodoro'].store.state.records.find(r => r.id === id).start === stamp,
          {}, day + '-research', at(day, expected))
        await page.waitForFunction(() => !document.querySelector('.op-record-form'))
        const saved = JSON.parse(await readFile(file, 'utf8')).records.find(r => r.id === day + '-research')
        assert.equal(saved.start, at(day, expected))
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

test('an unbroken task title truncates beside a localized sub-minute duration', async t => {
  const word = 'SpringNewsletter'.repeat(8)
  const start = at(today, '13:10')
  const { page, unchanged } = await fixture(t, { language: 'zh', extraRecords: [{
    id: 'brief', planDay: today, kind: 'focus', start, end: start + 15000, type: null, planned: null,
    taskId: null, activityName: 'Writing', title: word, note,
  }] })
  for (const width of [800, 360]) {
    await resize(page, width)
    const values = await page.$eval(key('timeline-record-brief'), (row, wide) => {
      const name = row.querySelector('.op-activity-name'), duration = row.querySelector('.op-record-length')
      const caption = row.querySelector('.op-record-caption')
      const activity = row.querySelector('.op-record-title').getBoundingClientRect()
      // Durations line up in the wide grid; compact rows follow each time range with its duration.
      const aligned = !wide || [...row.closest('ol').querySelectorAll('.op-record-length')]
        .every(el => Math.abs(el.getBoundingClientRect().right - duration.getBoundingClientRect().right) <= 1)
      return { title: name.textContent, duration: duration.textContent, aligned,
        truncates: caption.scrollWidth > caption.clientWidth && caption.getBoundingClientRect().right <= activity.right + 1,
        fits: row.scrollWidth <= row.clientWidth + 1 }
    }, width === 800)
    assert.deepEqual(values, { title: word, duration: '不足 1 分钟', aligned: true, truncates: true, fits: true })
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
