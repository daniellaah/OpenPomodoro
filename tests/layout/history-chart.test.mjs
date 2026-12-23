import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { emptyPlan, MINUTE } from '../../src/model.ts'
import { openHistoryTimeline, openPlanner, openTestVault } from './obsidian.mjs'

const date = day => '2026-11-' + day
const at = (day, time) => Date.parse(date(day) + 'T' + time + ':00Z')
const noon = at(25, '12:00')
const key = name => '[data-op-focus="' + name + '"]'
const chart = '.op-focus-curve'
const select = (page, mode) => page.click(key('range-' + mode))
async function show(page, day) {
  if (day === null) {
    await page.locator(key('today')).click()
    return
  }
  await page.locator(key('date')).click()
  await page.locator('.op-calendar [data-day="' + date(day) + '"]').click()
  await openHistoryTimeline(page)
}
const mode = page => page.evaluate(() => document.querySelector('.op-chart-range [aria-pressed="true"]')?.textContent ?? null)
const ticks = page => page.$$eval('.op-curve-grid + text', labels => labels.map(el => el.textContent))

// Legacy records have no planDay. Both vaults are fictional, in UTC, with no focus hours.
function record(id, kind, day, start, end, endDay = day) {
  return { id, kind: kind === 'sleep' ? 'other' : kind, type: kind === 'sleep' ? 'sleep' : null,
    start: at(day, start), end: at(endDay, end), planned: null, title: id, taskId: null }
}
async function openFixture(t, records, planMinutes = {}, stops = {}) {
  const desktop = await openTestVault(t)
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  Object.assign(state, { records, stops })
  for (const [day, estimate] of Object.entries(planMinutes)) {
    state.days[day] = [{ day, estimate, id: 'reading', folder: null, title: 'Reading', note: null, completedAt: null }]
  }
  await writeFile(join(desktop.vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(state))
  await openPlanner(desktop.page, desktop.vault, 'en', noon)
  return desktop
}

async function assertRange(page, start, end, minutes, shades = []) {
  await page.$eval(chart, svg => svg.focus())
  for (const [key, label] of [['Home', start], ['End', end]]) {
    await page.keyboard.press(key)
    assert.equal(await page.$eval('.op-tip-time', el => el.textContent), label)
  }
  const geometry = await page.$eval(chart, svg => {
    const grid = svg.querySelector('.op-curve-grid')
    const minutes = Number(svg.getAttribute('aria-valuemax'))
    const toMinute = px => Math.round((px - grid.x1.baseVal.value) / (grid.x2.baseVal.value - grid.x1.baseVal.value) * minutes)
    return { minutes, shades: [...svg.querySelectorAll('.op-sleep-shade')].map(el =>
      [toMinute(el.x.baseVal.value), toMinute(el.x.baseVal.value + el.width.baseVal.value)]) }
  })
  assert.deepEqual(geometry, { minutes, shades })
}

async function assertNavigation(page, id, range, duration) {
  const strip = key('strip-record-' + id), row = key('timeline-record-' + id)
  const label = await page.$eval(strip, rect => rect.getAttribute('aria-label'))
  assert.ok(label.includes(range) && label.endsWith(duration), label)
  for (const method of ['pointer', 'keyboard']) {
    // Keep the segment clear of the desktop status bar, which floats over the bottom right of the window.
    if (method === 'pointer') {
      await page.$eval(strip, rect => rect.scrollIntoView({ block: 'center' }))
      await page.click(strip)
    }
    else {
      await page.$eval(strip, rect => rect.focus())
      await page.keyboard.press('Enter')
    }
    assert.ok(await page.$eval(row, row => {
      const bounds = row.getBoundingClientRect(), pane = row.closest('.op-view').getBoundingClientRect()
      return document.activeElement === row && row.classList.contains('op-record-preview') &&
        bounds.bottom <= pane.bottom + 1 && bounds.top >= pane.top - 1
    }), id + ' ' + method)
  }
}

// The first locked row follows the strip in the tab order, even when its sleep is off-chart.
async function tabToSleep(page, id) {
  await page.$$eval('.op-activity-segment', segments => segments.at(-1).focus())
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'timeline-record-' + id)
}

async function assertCumulative(page, from, stamp, minutes) {
  // Inspect an exact time with the chart's own five-minute keyboard steps.
  // Keep hover from moving the cursor as focusing the chart scrolls it into view.
  await page.mouse.move(0, 0)
  await page.$eval(chart, svg => svg.focus())
  await page.keyboard.press('Home')
  for (let n = from; n < stamp; n += 5 * MINUTE) await page.keyboard.press('ArrowRight')
  assert.equal(await page.$eval('.op-tip-time', el => el.textContent.slice(-5)), new Date(stamp).toISOString().slice(11, 16))
  const value = minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm'
  assert.equal(await page.$eval('.op-tip-focus strong', el => el.textContent), value)
}

async function figures(page) {
  return page.evaluate(() => {
    const text = selector => document.querySelector(selector)?.textContent
    return { history: text('.op-history-summary .op-summary-total'),
      durations: [...document.querySelectorAll('.op-record[data-kind="focus"] .op-record-length')].map(el => el.textContent),
      chart: document.querySelector('.op-focus-curve').getAttribute('aria-label'),
      goal: text('.op-goal-label'), height: document.querySelector('.op-curve-goal').y1.baseVal.value,
      details: text('.op-timeline-details'), rows: text('.op-records'),
      ticks: [...document.querySelectorAll('.op-curve-grid + text')].map(el => el.textContent) }
  })
}

async function narrow(page) {
  const issues = await page.evaluate(async () => {
    const pane = document.querySelector('.op-view')
    const saved = pane.style.width
    pane.style.width = '360px'
    const resize = () => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.onResize()
    await document.fonts.ready
    resize()
    const svg = pane.querySelector('.op-focus-curve')
    const bounds = svg.getBoundingClientRect()
    const issues = []
    if (Math.abs(pane.getBoundingClientRect().width - 360) > 1 || pane.scrollWidth > pane.clientWidth + 1) issues.push('pane width or overflow')
    const labels = [...svg.querySelectorAll('text'), ...pane.querySelectorAll('.op-timeline-controls button')]
    for (const [i, el] of labels.entries()) {
      const b = el.getBoundingClientRect()
      const parent = svg.contains(el) ? bounds : pane.getBoundingClientRect()
      if (b.left < parent.left - 1 || b.right > parent.right + 1 || (svg.contains(el) && (b.top < parent.top - 1 || b.bottom > parent.bottom + 1))) issues.push(el.textContent + ' clipped')
      for (const other of labels.slice(i + 1)) {
        const c = other.getBoundingClientRect()
        if (b.left < c.right && c.left < b.right && b.top < c.bottom && c.top < b.bottom) issues.push(el.textContent + ' overlaps ' + other.textContent)
      }
    }
    pane.style.width = saved
    resize()
    return issues
  })
  assert.deepEqual(issues, [])
}

async function checksums(vault) {
  const hashes = {}
  async function visit(dir) {
    for (const entry of await readdir(join(vault, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await visit(path)
      else hashes[path] = createHash('sha256').update(await readFile(join(vault, path))).digest('hex')
    }
  }
  await visit('')
  assert.ok(hashes['.obsidian/plugins/open-pomodoro/data.json'])
  return hashes
}

test('Today fits the best seven days above the goal after a ten-day gap', async t => {
  const bestDays = Array.from({ length: 7 }, (_, i) => record('focus-' + i, 'focus', String(8 + i).padStart(2, '0'), '08:00', '17:12'))
  const { page } = await openFixture(t, [...bestDays, record('today', 'focus', 25, '09:00', '10:00')], { [date(25)]: 480 })
  assert.deepEqual(await ticks(page), ['0h', '2h', '4h', '6h', '8h', '10h'])
  assert.equal(await page.$eval('.op-best-label', el => el.textContent), 'Best 7 of 30 avg 9h 12m')
  assert.equal(await page.$eval('.op-goal-label', el => el.textContent), 'Goal 8h')
  const goalY = await page.$eval('.op-curve-goal', line => line.y1.baseVal.value)
  const gridY = await page.$$eval('.op-curve-grid', lines => lines.map(line => line.y1.baseVal.value))
  assert.equal(goalY, gridY[4])
  if (process.env.OPENPOMODORO_HOUR_GRID_SCREENSHOT) {
    await (await page.$('.op-curve-frame')).screenshot({ path: process.env.OPENPOMODORO_HOUR_GRID_SCREENSHOT })
  }
  await page.$eval(chart, svg => svg.focus())
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.$eval('.op-tip-time', el => el.textContent), '12:00')
  assert.equal(await page.$eval('.op-tip-best strong', el => el.textContent), '4h')
  assert.equal(await page.$eval('.op-tip-recent strong', el => el.textContent), '0m')
  assert.equal(await page.$$eval('.op-curve-best', lines => lines.length), 1)
})

test('past chart ranges preserve legacy days, cumulative values, navigation and vault files', async t => {
  const desktop = await openFixture(t, [
    record('sleep-A', 'sleep', 19, '23:00', '07:00', 20), record('first-A', 'focus', 20, '09:00', '09:25'),
    record('break-A', 'break', 20, '09:25', '09:30'), record('second-A', 'focus', 20, '09:30', '09:55'),
    record('last-A', 'focus', 20, '13:30', '14:25'), record('sleep-D', 'sleep', 20, '23:40', '07:10', 21),
    record('short-D', 'focus', 21, '15:00', '15:05'), record('sleep-B', 'sleep', 21, '23:30', '07:00', 22),
    record('first-B', 'focus', 22, '10:00', '10:25'), record('late-B', 'focus', 22, '23:50', '00:15', 23),
    record('sleep-E', 'sleep', 23, '00:30', '07:30'), record('edge-F', 'focus', 24, '00:05', '00:10'),
    record('today', 'focus', 25, '09:00', '09:25'),
  ], { [date(20)]: 120, [date(22)]: 60 }, { [date(22)]: at(23, '01:00') })
  let page = desktop.page
  await show(page, 20)
  assert.equal(await mode(page), 'Recorded period')
  // The recorded period includes the night's sleep, so it opens at the start of that sleep.
  await assertRange(page, 'Previous day 23:00', '14:40', 940, [[0, 480]])
  assert.ok(await page.$(key('timeline-record-sleep-A')))
  // The night's sleep is now inside the recorded period, so both its markers are drawn.
  assert.equal((await page.$$('.op-mark-wake, .op-mark-sleep')).length, 2)
  await assertNavigation(page, 'break-A', '09:25–09:30', '5m')
  const a = await figures(page)
  assert.deepEqual([a.history, a.goal, a.durations], ['1h45m', 'Goal 2h', ['25m', '25m', '55m']])
  assert.match(a.chart, /Cumulative focus 105 minutes/)
  await assertCumulative(page, at(19, '23:00'), at(20, '09:30'), 25)
  await assertCumulative(page, at(19, '23:00'), at(20, '14:00'), 80)
  await narrow(page)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await page.focus(key('range-recorded'))
    await page.$eval('.op-timeline', el => el.scrollIntoView({ block: 'start' }))
    const clip = await page.evaluate(() => {
      const panel = document.querySelector('.op-timeline').getBoundingClientRect()
      const chart = document.querySelector('.op-curve-frame').getBoundingClientRect()
      return { x: panel.x, y: panel.y, width: panel.width, height: chart.bottom - panel.top + 8 }
    })
    await page.screenshot({ clip, path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'history-chart-range.png') })
  }
  await select(page, 'full')
  await assertRange(page, 'Previous day 23:00', 'Next day 00:00', 1500, [[0, 480], [1480, 1500]])
  assert.deepEqual(await figures(page), a)
  await assertCumulative(page, at(19, '23:00'), at(20, '09:30'), 25)
  await assertCumulative(page, at(19, '23:00'), at(20, '14:00'), 80)
  await narrow(page)
  await show(page, 22)
  assert.equal(await mode(page), 'Full day')
  // The timeline heading no longer repeats the cutoff; the full-day range below still ends at it.
  await assertRange(page, 'Previous day 23:30', 'Next day 01:00', 1530, [[0, 450], [1500, 1530]])
  await tabToSleep(page, 'sleep-B')
  const b = await figures(page)
  assert.deepEqual([b.history, b.goal, b.durations], ['50m', 'Goal 1h', ['25m', '25m']])
  assert.match(b.chart, /Cumulative focus 50 minutes/)
  await assertCumulative(page, at(21, '23:30'), at(23, '00:00'), 35)
  await assertNavigation(page, 'late-B', '23:50–Next day 00:15', '25m')
  await select(page, 'recorded')
  await assertRange(page, 'Previous day 23:30', 'Next day 00:30', 1500, [[0, 450]])
  await tabToSleep(page, 'sleep-B')
  assert.deepEqual(await figures(page), b)
  await assertCumulative(page, at(21, '23:30'), at(23, '00:00'), 35)
  await assertNavigation(page, 'late-B', '23:50–Next day 00:15', '25m')
  await show(page, 21)
  await assertRange(page, 'Previous day 23:40', '15:20', 940, [[0, 450]])
  await assertNavigation(page, 'short-D', '15:00–15:05', '5m')
  await show(page, 23)
  // A day with only sleep now has a recorded period: the sleep itself.
  assert.equal(await mode(page), 'Recorded period')
  assert.equal(await page.$(key('timeline-record-late-B')), null)
  await assertRange(page, '00:30', '07:45', 435, [[0, 420]])
  await select(page, 'full')
  await assertRange(page, '00:30', 'Next day 00:00', 1410, [[0, 420]])
  await select(page, 'recorded')
  await show(page, 24)
  await assertRange(page, '00:00', '01:00', 60)
  await assertNavigation(page, 'edge-F', '00:05–00:10', '5m')
  await select(page, 'full')
  await assertRange(page, '00:00', 'Next day 00:00', 1440)
  await show(page, 20)
  const before = await checksums(desktop.vault)
  for (const day of [20, 22]) {
    await show(page, day)
    for (const range of ['recorded', 'full', 'recorded', 'full']) await select(page, range)
  }
  assert.deepEqual(await checksums(desktop.vault), before)
  await show(page, null)
  assert.equal(await mode(page), null)
  assert.deepEqual(await ticks(page), ['0h', '1h'])
  assert.equal(await page.$eval(chart, svg => svg.getAttribute('aria-valuenow')), '720')
  assert.ok(await page.$('.op-mark-now'))
  await assertRange(page, '00:00', 'Next day 00:00', 1440)
  await show(page, 20)
  assert.equal(await mode(page), 'Full day')
  await page.evaluate(() => app.workspace.detachLeavesOfType('open-pomodoro-plan'))
  await page.waitForFunction(() => !app.workspace.getLeavesOfType('open-pomodoro-plan').length)
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].open())
  await page.waitForSelector('.op-view .op-now')
  await show(page, 20)
  assert.equal(await mode(page), 'Recorded period')
  await select(page, 'full')
  page = await desktop.restart()
  await openPlanner(page, desktop.vault, 'en', noon)
  await show(page, 20)
  assert.equal(await mode(page), 'Recorded period')
})

test('history chart fits a narrow pane and preserves either choice across a 45-minute day', async t => {
  const { page } = await openFixture(t, [
    record('sleep-G', 'sleep', 23, '23:15', '23:40'), record('break-G', 'break', 23, '23:50', '23:55'),
    record('first-C', 'focus', 24, '10:00', '10:25'), record('break-C1', 'break', 24, '10:25', '10:30'),
    record('second-C', 'focus', 24, '10:30', '10:55'), record('break-C2', 'break', 24, '10:55', '11:00'),
    record('last-C', 'focus', 24, '11:00', '11:25'),
  ])
  await show(page, 24)
  for (const [choice, label] of [['recorded', 'Recorded period'], ['full', 'Full day']]) {
    await select(page, choice)
    assert.deepEqual(await ticks(page), ['0h', '1h', '2h'])
    if (choice === 'recorded') {
      const times = await page.$$eval(chart + ' text[y="258"]', els => els.map(el => el.textContent))
      assert.deepEqual(times.sort(), ['09:45', '10:00', '10:30', '11:00', '11:30', '11:40'])
    }
    await narrow(page)
    await show(page, 23)
    assert.equal(await mode(page), null)
    await assertRange(page, '23:15', 'Next day 00:00', 45, [[0, 25]])
    await assertNavigation(page, 'break-G', '23:50–23:55', '5m')
    await show(page, 24)
    assert.equal(await mode(page), label)
  }
})
