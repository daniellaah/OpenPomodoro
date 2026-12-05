import assert from 'node:assert/strict'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { emptyPlan, MINUTE, shiftDay } from '../../src/model.ts'
import { openPlanner, openTestVault } from './obsidian.mjs'

const march = n => '2026-03-' + String(n).padStart(2, '0')
const at = (day, time) => Date.parse(march(day) + 'T' + time + ':00Z')
const key = name => '[data-op-focus="' + name + '"]'
const cell = n => key('week-' + march(n))
const buttons = '.op-week-days button'
const fullDate = new Intl.DateTimeFormat('en', { dateStyle: 'full', timeZone: 'UTC' })
const shortDate = new Intl.DateTimeFormat('en', { month: 'numeric', day: 'numeric', timeZone: 'UTC' })
const back = key('week-back')
const forward = key('week-forward')
const text = (page, selector) => page.$eval(selector, el => el.textContent)

function samplePlan() {
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const record = (day, minutes, kind = 'focus', start = at(day, '09:00')) => ({
    id: 'session-' + day, kind, folder: kind === 'focus' ? 'Sample ' + day : null,
    start, end: start + minutes * MINUTE, planned: null, type: null, title: '', taskId: null,
  })
  state.records = [
    record(7, 15), record(8, 0.5), { ...record(9, 50, 'focus', at(9, '23:30')), planDay: march(9) },
    record(10, 75), record(11, 5, 'break'),
    { ...record(13, 25, 'focus', at(14, '00:05')), planDay: march(13) },
  ]
  state.days[march(12)] = [{ id: 'sketch', title: 'Sketch', folder: null, note: null,
    estimate: 30, completedAt: null, day: march(12) }]
  state.stops[march(20)] = at(21, '01:00')
  return state
}

async function fixture(t, state = samplePlan(), language = 'en') {
  const { page, vault } = await openTestVault(t)
  const file = join(vault, '.obsidian/plugins/open-pomodoro/data.json')
  await writeFile(file, JSON.stringify(state))
  await openPlanner(page, vault, language, at(20, '12:00'))
  const snapshot = async () => ({
    file: await readFile(file, 'utf8'),
    modified: (await stat(file)).mtimeMs,
    local: await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.includes('open-pomodoro')))),
  })
  return { page, snapshot }
}

async function pick(page, date, month) {
  await page.locator(key('date')).click()
  if (month) await page.locator('.op-calendar [aria-label="' + month + ' month"]').click()
  await page.locator('.op-calendar [data-day="' + date + '"]').click()
}

async function range(page, end, selected, latest = false) {
  const dates = Array.from({ length: 7 }, (_, i) => shiftDay(end, i - 6))
  assert.deepEqual(await page.$$eval(buttons, cells => cells.map(b => b.dataset.opFocus.slice(5))), dates)
  assert.deepEqual(await page.$$eval(buttons + '[aria-current="date"]', cells => cells.map(b => b.dataset.opFocus)), ['week-' + selected])
  assert.equal(await page.$eval(key('date'), b => b.getAttribute('aria-label')),
    'Choose a day. Showing ' + fullDate.format(Date.parse(selected)))
  assert.equal(await page.$eval(forward, b => b.disabled), latest)
  assert.equal(await page.$eval(back, b => b.disabled), false)
}

test('history selection, paging and an overnight rollover preserve the range and saved vault', async t => {
  const { page, snapshot } = await fixture(t)
  const baseline = await snapshot()
  const click = selector => page.click(selector)
  const today = async () => {
    assert.ok(await page.$('.op-now'))
    assert.equal(await page.$('.op-history-week'), null)
    // "Today" is offered only while another day is shown.
    assert.equal(await page.$(key('today')), null)
  }
  await today()
  await pick(page, march(10))
  await range(page, march(10), march(10))
  await page.focus(key('add-record'))
  await page.keyboard.press('Enter')
  assert.ok(await page.$('.op-record-form'))
  // Let the form finish opening so the click is not aimed at a moving page.
  await page.$eval('.op-record-form', form => Promise.allSettled(form.getAnimations({ subtree: true }).map(animation => animation.finished)))
  await click(cell(7))
  await range(page, march(10), march(7))
  assert.equal(await page.$('.op-record-form'), null)
  assert.equal(await text(page, '.op-history-summary .op-summary-total'), '15m')
  assert.ok(await page.$(key('timeline-record-session-7')))
  assert.equal(await text(page, '.op-module-link'), 'Sample 7')
  await click(key('previous-day'))
  await range(page, march(10), march(6))
  await pick(page, '2026-02-20', 'Previous')
  await range(page, '2026-02-20', '2026-02-20')
  for (const end of ['2026-02-13', '2026-02-06', '2026-01-30']) {
    await click(back)
    await range(page, end, end)
    assert.deepEqual(await page.$$eval('.op-week-value', els => els.map(el => el.textContent)), Array(7).fill('—'))
  }
  await click(key('today'))
  await today()
  await pick(page, march(13))
  await pick(page, march(10))
  await range(page, march(13), march(10))
  await page.focus(forward)
  await page.keyboard.press('Enter')
  await range(page, march(19), march(16), true)
  assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'week-' + march(16))
  await page.focus(back)
  await page.keyboard.press('Space')
  await range(page, march(12), march(9))
  assert.equal(await text(page, '.op-history-summary .op-summary-total'), '50m')
  await click(key('today'))
  await today()
  await click(key('previous-day'))
  await range(page, march(19), march(19), true)
  await click(key('next-day'))
  await today()
  await click(key('previous-day'))
  const tick = time => page.evaluate(time => {
    window.plannerTestTime = time
    app.plugins.plugins['open-pomodoro'].tick()
  }, time)
  await tick(at(21, '00:59'))
  await range(page, march(19), march(19), true)
  await tick(at(21, '01:00'))
  await range(page, march(19), march(19))
  await click(forward)
  await range(page, march(20), march(20), true)
  assert.deepEqual(await snapshot(), baseline)
})

test('all seven daily reports match the readable, keyboard-operated 360px history strip', async t => {
  const { page, snapshot } = await fixture(t)
  const baseline = await snapshot()
  await pick(page, march(13))
  await page.$eval('.op-view', pane => { pane.style.width = '360px' })
  const values = ['15m', 'Under 1m', '50m', '1h 15m', '0m focus · Has activity', 'No records', '25m']
  assert.equal(await page.$('.op-history-week h2'), null)
  assert.equal(await page.$eval('.op-history-week', el => el.getAttribute('aria-label')), 'Seven-day focus')
  assert.equal(await text(page, '.op-week-total strong'), '2h 45m')
  assert.equal(await page.$eval('.op-week-total', el => el.title), '6 recorded days')
  const bars = await page.$$eval('.op-week-track', tracks => tracks.map(track => track.firstElementChild?.style.height ?? null))
  assert.equal(bars[3], '100%')
  assert.equal(bars[4], null)
  assert.equal(bars[5], null)
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {
      document.body.classList.remove('theme-light', 'theme-dark')
      document.body.classList.add('theme-' + theme)
    }, theme)
    await page.focus(key('later'))
    for (const control of ['week-back', 'week-forward']) {
      await page.keyboard.press('Tab')
      assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), control)
    }
    for (const [index, value] of values.entries()) {
      const day = index + 7
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await range(page, march(13), march(day))
      const current = cell(day)
      const layout = await page.$eval(current, button => {
        const pane = button.closest('.op-view')
        return {
          paneWidth: pane.getBoundingClientRect().width,
          fits: pane.scrollWidth <= pane.clientWidth && [...button.querySelectorAll('.op-week-value, .op-week-date, .op-week-weekday')].every(span => {
            const bounds = document.createRange()
            bounds.selectNodeContents(span)
            const text = bounds.getBoundingClientRect()
            const box = button.getBoundingClientRect()
            return span.checkVisibility() && text.width > 0 && text.left >= box.left && text.right <= box.right &&
              text.top >= box.top && text.bottom <= box.bottom
          }),
          selectedBorder: getComputedStyle(button).borderTopColor !== getComputedStyle(pane.querySelector('.op-week-days button:not([aria-current])')).borderTopColor,
          focused: button.matches(':focus-visible') && parseFloat(getComputedStyle(button).outlineWidth) > 0,
        }
      })
      assert.deepEqual(layout, { paneWidth: 360, fits: true, selectedBorder: true, focused: true })
      const full = fullDate.format(Date.parse(march(day)))
      assert.equal(await text(page, current + ' .op-week-date'), shortDate.format(Date.parse(march(day))))
      const accessible = await page.accessibility.snapshot({ root: await page.$(current) })
      assert.equal(accessible.name, full + ', ' + value)
      assert.equal(await text(page, current + ' .op-week-value'), ['15m', '<1m', '50m', '1h15m', '0m', '—', '25m'][index])
      if (day === 12) {
        assert.equal(await text(page, '.op-empty-history h2'), 'Saved plan')
        assert.equal(await text(page, '.op-empty-history li'), 'Sketch · Target 30m')
      } else {
        assert.equal(await text(page, '.op-history-summary .op-summary-total'), day === 11 ? '0m' : value.replace('1h 15m', '1h15m'))
        assert.ok(await page.$(key('timeline-record-session-' + day)))
        if (day !== 11) assert.equal(await text(page, '.op-module-link'), 'Sample ' + day)
      }
      if (process.env.OPENPOMODORO_EVIDENCE_DIR && theme === 'light' && day === 10) {
        await (await page.$('.op-history-week')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'history-week-360.png') })
      }
    }
  }
  assert.deepEqual(await snapshot(), baseline)
})

test('the selected bar opens the saved plan and gap navigation opens its timeline without writing', async t => {
  const state = samplePlan(), day = march(10)
  const modules = ['写作', '阅读', '开发']
  state.days[day] = modules.map((folder, i) => ({
    id: folder, folder, day, title: '', completedAt: null, note: null, estimate: i === 0 ? 60 : 30,
    children: [{ id: 'child-' + i, title: ['修改初稿', '阅读第三章', '检查回归用例'][i], path: null, done: false }],
  }))
  state.stops[day] = at(10, '18:00')
  const previous = state.records.find(row => row.id === 'session-9')
  previous.end = previous.start + 75 * MINUTE
  state.records = state.records.filter(row => row.id !== 'session-10')
  for (const [i, module] of [0, 0, 1, 2].entries()) {
    const start = at(10, '09:00') + i * 30 * MINUTE
    state.records.push({ id: 'focus-' + i, kind: 'focus', folder: modules[module], taskId: modules[module], planDay: day,
      type: 'pomodoro', title: '', planned: 25, start, end: start + 25 * MINUTE })
  }
  const { page, snapshot } = await fixture(t, state, 'zh')
  const before = await snapshot()
  await pick(page, day)
  assert.equal(await page.$eval(key('history-plan'), b => b.ariaPressed), 'true')
  assert.equal(await text(page, '.op-summary-total'), '1h40m')
  assert.equal(await text(page, '.op-summary-goal'), '/ 2h')
  assert.equal(await text(page, '.op-remaining'), '距计划 20m')
  assert.equal(await text(page, '.op-pace-week .op-ahead'), '25m')
  assert.equal((await page.$$('.op-tomato-row .op-tomato')).length, 4)
  assert.equal(await page.$(key('plan-add')), null)
  assert.equal(await page.$('.op-timeline'), null)
  if (process.env.OPENPOMODORO_HISTORY_TRENDS_SCREENSHOT) {
    await page.setViewport({ width: 1280, height: 1100 })
    await page.$eval('.op-view', el => { el.style.width = '1024px'; el.scrollTop = 0 })
    await page.mouse.move(1, 1)
    await (await page.$('.op-page')).screenshot({ path: process.env.OPENPOMODORO_HISTORY_TRENDS_SCREENSHOT })
  }
  await page.click(key('expand-写作'))
  assert.equal(await page.$eval(key('done-child-0'), b => b.disabled), true)
  await page.$eval('.op-tasks', el => Promise.allSettled(el.getAnimations({ subtree: true }).map(a => a.finished)))
  await page.click(key('history-stats'))
  await page.click('[data-history-day] summary')
  await page.$eval('[data-history-day][open]', el => Promise.allSettled(el.getAnimations({ subtree: true }).map(a => a.finished)))
  await page.click('[data-history-day] button')
  assert.equal(await page.$eval(key('history-timeline'), b => b.ariaPressed), 'true')
  assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'timeline-gap-' + at(10, '09:25'))
  assert.equal(await page.$(key('add-record')), null)
  await page.click(cell(9))
  assert.equal(await text(page, '.op-summary-total'), '1h15m')
  assert.equal(await page.$('.op-summary-goal'), null)
  assert.ok(await page.$(key('add-record')))
  assert.deepEqual(await snapshot(), before)
})
