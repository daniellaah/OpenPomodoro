import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { activePlanDay, dayDeadline, emptyPlan, MINUTE, moduleStats, planBasis, readPlan, recordsOn, shiftDay, totals, wallClock } from '../../src/model.ts'
import { openHistoryTimeline, openPlanner, openTestVault } from './obsidian.mjs'

const day = '2026-11-28'
const now = Date.parse(day + 'T15:00:00Z')
const widths = [1512, 1024, 768, 640, 480, 360]
const cases = [
  { name: 'ready', badge: ['Ready', '准备'] },
  { name: 'focus', action: ['Record 20m & rest', '记录 20m 并休息'], badge: ['Focusing', '专注中'] },
  { name: 'focus overtime', action: ['Record 62m & rest', '记录 62m 并休息'], badge: ['Overtime', '超时'] },
  { name: 'break', action: ['End break', '结束休息'], badge: ['On break', '休息中'] },
  { name: 'break overtime', action: ['End break · 7m elapsed', '结束休息 · 已休 7m'], badge: ['Overtime', '超时'] },
  { name: 'past deadline', badge: ['Closed', '已截止'] },
  { name: 'limited', badge: ['Ready', '准备'] },
  { name: 'near deadline', badge: ['Ready', '准备'] },
  // With every target met the next step is more plan: the main button adds a module.
  { name: 'targets met', action: ['Add module', '添加模块'], badge: ['Ready', '准备'] },
]

function fixture(name) {
  const state = emptyPlan()
  state.settings = { ...state.settings, moduleFolders: ['Coding', 'Reading', 'Writing'], timeZone: 'UTC', notifications: false }
  state.tasks = ['Coding', 'Reading', 'Writing'].map(folder => ({
    id: folder, folder, day, note: null, completedAt: null, estimate: 60,
    title: 'A long task title with enough words to wrap in a narrow split pane',
  }))
  state.days[day] = state.tasks
  const finished = name === 'targets met' ? state.tasks : state.tasks.slice(0, 1)
  state.records = finished.map((task, i) => ({
    id: 'record-' + i, kind: 'focus', type: null, title: task.title, planned: 60, taskId: task.id,
    start: now - (190 + i * 61) * MINUTE, end: now - (130 + i * 61) * MINUTE,
  }))
  if (name === 'empty') {
    state.settings.moduleFolders = []
    state.days[day] = state.tasks = []
  } else if (name === 'waiting') {
    state.focusHoursChanges = [{ from: day, hours: { start: '16:00', end: '22:00' }, timeZone: 'UTC' }]
  } else if (name === 'focus' || name === 'focus overtime') {
    state.timer = { id: 'focus', kind: 'focus', taskId: null, title: 'Unplanned focus', planned: 60,
      startedAt: now - (name === 'focus' ? 20 : 62) * MINUTE }
  } else if (name === 'break' || name === 'break overtime') {
    state.timer = { id: 'break', kind: 'break', planned: 5, startedAt: now - (name === 'break' ? 2 : 7) * MINUTE }
  } else if (name === 'limited') {
    state.stops[day] = now + 40 * MINUTE
  } else if (name === 'past deadline' || name === 'near deadline') {
    state.stops[day] = now + (name === 'near deadline' ? 20 : -1) * MINUTE
  }
  return state
}

// Runs in the actual Obsidian renderer, after the store has notified the view.
async function measure(state) {
  for (const path of state.settings.moduleFolders) {
    if (!window.app.vault.getFolderByPath(path)) await window.app.vault.createFolder(path)
  }
  await window.app.plugins.plugins['open-pomodoro'].store.replace(state)
  const view = document.querySelector('.op-view')
  view.scrollTop = 0
  await document.fonts.ready
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const bounds = {}
  for (const selector of ['.op-toolbar', '.op-now', '.op-now-header', '.op-dial', '.op-now-actions',
    '.op-tasks', '.op-plan-header', '.op-timeline', '.op-focus-curve', '.op-records', '.op-status']) {
    const element = selector === '.op-status' ? document.querySelector(selector) : view.querySelector(selector)
    // A closed day, and a day before its focus hours open, have nothing to press, so the card has no action row.
    if (!element && selector === '.op-now-actions' && view.querySelector('.op-now:is([data-face="closed"], [data-face="waiting"])')) continue
    if (!element) throw new Error('Missing ' + selector)
    const { x, y, width, height } = element.getBoundingClientRect()
    bounds[selector] = { x, y, width }
    // Adding a record can grow the list and timeline. Their top edges should stay anchored.
    if (selector !== '.op-timeline' && selector !== '.op-records') bounds[selector].height = height
  }
  const actions = view.querySelector('.op-now-actions')
  const buttons = [...actions?.querySelectorAll('button') ?? []].filter(button => !button.hidden)
  const actionBoxes = buttons.map(button => button.getBoundingClientRect())
  return {
    sameRow: actionBoxes.every(box => Math.abs(box.top - actionBoxes[0].top) <= 1),
    bounds, viewport: window.innerWidth, badge: view.querySelector('.op-phase').textContent,
    sleeping: !!view.querySelector('[data-face="closed"] .op-expression'),
    hasTimer: !!view.querySelector('.op-dial [role="timer"]'),
    cardText: view.querySelector('.op-now').textContent,
    cardLabel: view.querySelector('.op-now').getAttribute('aria-label'),
    closedHeading: view.querySelector('.op-now-title').textContent,
    actions: buttons.map(button => button.textContent), firstAction: buttons[0]?.textContent, firstDisabled: buttons[0]?.disabled, overtimeOptions: !!actions?.querySelector('[aria-haspopup="menu"]'),
    overflowing: buttons.filter(button => button.scrollWidth > button.clientWidth + 1 || button.scrollHeight > button.clientHeight + 1).map(button => button.innerText),
  }
}

async function focusWindow(target, other) {
  // When Obsidian runs in the background, native window activation can leave
  // both documents focused. Transfer focus between the two test web views too.
  const setFocus = focused => {
    const remote = require('electron').remote ?? require('@electron/remote')
    const win = remote.getCurrentWindow()
    if (!focused) return win.blurWebView()
    win.focus()
    win.focusOnWebView()
  }
  if (other) await other.evaluate(setFocus, false)
  await target.bringToFront()
  await target.evaluate(setFocus, true)
  await target.waitForFunction(() => document.hasFocus())
  if (other) await other.waitForFunction(() => !document.hasFocus())
}

// A gap's "log time" control: "Other…" in the unfolded labels, or the + button itself when there are no labels.
const GAP_ADD = '.op-record-gap [data-op-focus^="gap-"]:not([data-op-focus^="gap-actions-"])'

async function openGapActions(page, start) {
  // The + button unfolds suggested labels when there are any; without labels it is the log button and stays shut.
  const selector = start === undefined
    ? '.op-record-gap .op-gap-add'
    : '[data-op-focus="gap-actions-' + start + '"], [data-op-focus="gap-' + start + '"].op-gap-add'
  const entry = await page.waitForSelector(selector)
  await entry.evaluate(button => {
    button.scrollIntoView({ block: 'center', behavior: 'instant' })
    if (button.dataset.opFocus.startsWith('gap-actions-') && button.getAttribute('aria-expanded') === 'false') button.click()
  })
  // The labels unfold over a short motion; wait for it so pointer clicks land where the buttons end up.
  await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(resolve))
    await Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

// A newly inserted editor can still be resizing and scrolling its controls into view.
// Panels open and close over a short motion; wait for every running one before clicking by position.
async function motionSettled(page) {
  await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(resolve))
    await Promise.allSettled(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity)
      .map(animation => animation.finished))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

async function waitForEditor(page) {
  const editor = await page.waitForSelector('.op-record-form')
  await editor.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}

for (const [index, language] of ['en', 'zh'].entries()) {
  test('Daily Plan keeps its layout across timer states · ' + language, async t => {
    const { page, vault } = await openTestVault(t)
    await openPlanner(page, vault, language, now)
    for (const width of widths) {
      await t.test(language + ' at ' + width + 'px', async () => {
        await page.setViewport({ width, height: 900 })
        // Obsidian can still be resizing the workspace pane after the viewport change.
        // Wait here, before comparing phases, so a moving host sidebar cannot skew the baseline.
        await page.waitForFunction(() => {
          const pane = document.querySelector('.op-view').getBoundingClientRect()
          const key = [innerWidth, pane.x, pane.width].join('/')
          if (window.layoutSample?.key !== key) window.layoutSample = { key, since: performance.now() }
          return performance.now() - window.layoutSample.since >= 150
        }, { polling: 'raf' })
        let baseline
        for (const { name, badge, action } of cases) {
          const result = await page.evaluate(measure, fixture(name))
          // A break also offers the next Pomodoro first when one is planned; the named action is one of the buttons.
          if (action) assert.ok(result.actions.includes(action[index]), name + ' action: ' + result.actions.join(' | '))
          assert.equal(result.viewport, width)
          assert.equal(result.cardLabel, ['Pomodoro timer', '番茄钟'][index])
          assert.equal(result.badge, badge[index], name + ' phase')
          assert.equal(result.sleeping, name === 'past deadline', name + ' sleeping tomato')
          assert.equal(result.hasTimer, name !== 'past deadline', name + ' timer')
          if (name === 'past deadline') assert.equal(result.cardText, result.closedHeading + result.badge)
          assert.equal(result.overtimeOptions, name === 'focus overtime', name + ' recording options')
          if (name === 'near deadline') assert.equal(result.firstAction, ['Break', '休息'][index])
          if (name === 'ready') assert.equal(result.firstDisabled, false)
          if (name === 'targets met') assert.equal(result.firstDisabled, false)
          assert.ok(result.sameRow, name + ' action buttons split across rows')
          assert.deepEqual(result.overflowing, [], name + ' action text overflow')
          baseline ??= result.bounds
          for (const [selector, rect] of Object.entries(result.bounds)) {
            if (!baseline[selector]) continue
            assert.ok(rect.width > 0 && (rect.height ?? 1) > 0, name + ' hidden ' + selector)
            for (const [axis, actual] of Object.entries(rect)) {
              const expected = baseline[selector][axis]
              assert.ok(Math.abs(actual - expected) <= 1, name + ' ' + selector + '.' + axis + ' changed from ' + expected + ' to ' + actual)
            }
          }
        }
      })
    }
  })
}

test('paired timer actions share space equally until a label needs more room', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  await page.evaluate(measure, fixture('ready'))
  const { natural, wide, narrow } = await page.$eval('.op-now-actions', row => {
    const buttons = [...row.children]
    const widths = () => buttons.map(button => button.getBoundingClientRect().width)
    for (const button of buttons) button.style.cssText = 'flex: none; width: max-content; max-inline-size: none'
    const natural = widths()
    for (const button of buttons) button.removeAttribute('style')
    const gap = parseFloat(getComputedStyle(row).columnGap)
    row.style.width = Math.ceil(2 * Math.max(...natural) + gap + 8) + 'px'
    const wide = widths()
    // Both labels still fit on one line, but the longer one cannot fit in half the row.
    row.style.width = Math.ceil(natural[0] + natural[1] + gap + 2) + 'px'
    return { natural, wide, narrow: widths() }
  })
  assert.ok(Math.abs(wide[0] - wide[1]) <= 1, 'ordinary actions should be equal when both labels fit')
  assert.ok(narrow[0] > narrow[1] + 1, 'the longer Start label should get the extra space')
  assert.ok(narrow.every((width, index) => width >= natural[index] - 1), 'neither label needs to wrap')
})

test('stacking the timer card preserves its wide layout in every timer state', async t => {
  const { page, vault } = await openTestVault(t)
  await page.setViewport({ width: 1512, height: 900 })
  const dataFile = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const saved = JSON.stringify(fixture('ready'))
  await writeFile(dataFile, saved)
  await openPlanner(page, vault, 'en', now)
  for (const [stateName, face] of [
    ['empty', 'empty'], ['ready', 'ready'], ['focus', 'focus'], ['break', 'break'],
    ['focus overtime', 'overtime'], ['waiting', 'waiting'], ['past deadline', 'closed'],
  ]) {
    await page.evaluate(measure, fixture(stateName))
    let wide
    for (const width of [1240, 1001, 1000, 601, 600, 441, 440, 360, 300, 260]) {
      const layout = await page.$eval('.op-view', async (view, width) => {
        // Size the planner's query container, accounting for host padding and scrollbar space.
        view.style.width = width + 'px'
        const box = selector => view.querySelector(selector).getBoundingClientRect()
        view.style.width = width + (width - box('.op-page').width) + 'px'
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const card = box('.op-now'), plan = box('.op-tasks'), header = box('.op-now-header'), pill = box('.op-phase')
        // Closed and waiting cards have no action row; the dial is then the last part of the card.
        const title = box('.op-now-title'), dial = box('.op-dial')
        const actions = view.querySelector('.op-now-actions') ? box('.op-now-actions') : { top: dial.bottom }
        return {
          pane: box('.op-page').width, face: view.querySelector('.op-now').dataset.face,
          stacked: card.bottom <= plan.top,
          aligned: Math.abs(card.top - plan.top) <= 1 && Math.abs(card.bottom - plan.bottom) <= 1,
          headerFits: title.top >= header.top && title.bottom <= header.bottom && title.right <= pill.left &&
            pill.top >= header.top && pill.bottom <= header.bottom && pill.right <= header.right,
          fullWidthDivider: header.left === card.left + 1 && header.right === card.right - 1 &&
            getComputedStyle(view.querySelector('.op-now-header')).borderBottomWidth === '1px',
          dividerOffset: header.bottom - box('.op-plan-header').bottom,
          verticalOffset: (dial.top + dial.bottom - header.bottom - actions.top) / 2,
          ordered: header.bottom <= dial.top && dial.bottom <= actions.top,
          offset: (dial.left + dial.right - card.left - card.right) / 2,
          height: card.height, dial: dial.width, room: box('.op-clock').width,
          adjustmentsReachable: [...view.querySelectorAll('.op-duration')].every(button => {
            const r = button.getBoundingClientRect()
            return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
          }),
          buttons: view.querySelectorAll('.op-now-actions button').length,
        }
      }, width)
      const context = stateName + ' at ' + width + 'px: ' + JSON.stringify(layout)
      assert.equal(layout.pane, width, context)
      assert.equal(layout.face, face, context)
      assert.equal(layout.buttons === 0, face === 'closed' || face === 'waiting', context)
      assert.equal(layout.stacked, width <= 1000, context)
      assert.ok(layout.fullWidthDivider && Math.abs(layout.verticalOffset) <= 1, context)
      if (!layout.stacked) assert.ok(layout.aligned && Math.abs(layout.dividerOffset) <= 1, context)
      assert.ok(layout.headerFits && layout.ordered && Math.abs(layout.offset) <= 1, context)
      assert.ok(layout.adjustmentsReachable, context)
      wide ??= layout
      if (layout.stacked) {
        assert.equal(layout.dial, Math.min(wide.dial, layout.room), context)
        // The compact card has four pixels less vertical padding at each edge.
        assert.ok(layout.height >= wide.height - (wide.dial - layout.dial) - 8, context)
      }
    }
    assert.equal(await readFile(dataFile, 'utf8'), saved, stateName + ' resize changed saved data')
  }
})

test('expanding a tall plan keeps both card edges aligned and the timer start button in reach', async t => {
  const { page, vault } = await openTestVault(t)
  await page.setViewport({ width: 1512, height: 900 })
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  const writing = state.days[day].find(row => row.folder === 'Writing')
  writing.children = Array.from({ length: 30 }, (_, i) => ({
    id: 'chapter-' + i, title: 'Chapter ' + (i + 1), path: null, done: i >= 22,
  }))
  await page.evaluate(measure, state)
  const bounds = () => page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect()
    const plan = rect('.op-tasks'), timer = rect('.op-now')
    const start = rect('[data-op-focus="now-main"]'), pane = rect('.op-view')
    return { height: timer.height, startInView: start.top >= pane.top && start.bottom <= pane.bottom,
      aligned: plan.right <= timer.left && Math.abs(plan.top - timer.top) <= 1 && Math.abs(plan.bottom - timer.bottom) <= 1 }
  })
  const before = await bounds()
  assert.ok(before.aligned)
  await page.locator('[data-op-focus="expand-Writing"]').click()
  await page.waitForSelector('.op-child-line')
  // The task list unfolds over a short motion; measure once it has settled.
  await page.$eval('.op-child-list', async list => {
    await Promise.allSettled(list.getAnimations().map(animation => animation.finished))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  const after = await bounds()
  assert.ok(after.aligned)
  assert.ok(before.startInView && after.startInView, JSON.stringify({ before, after }))
  assert.equal(await page.$$eval('.op-child-line[data-done="true"]', els => els.length), 8)
  const add = '[data-op-focus="add-task-Writing"]'
  const checkAdd = async () => {
    await page.hover('[data-sort-id="Writing"] .op-module-line .op-task-title')
    const placement = await page.$eval(add, button => {
      const box = button.getBoundingClientRect()
      return [button.closest('.op-module-line')?.parentElement.dataset.sortId, getComputedStyle(button).opacity,
        button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))]
    })
    assert.deepEqual(placement, ['Writing', '1', true])
  }
  await checkAdd()
  const geometry = () => page.evaluate(() => ['.op-module-line', '.op-plan-footer', '.op-now',
    '[data-op-focus="now-main"]'].map(selector => document.querySelector(selector).getBoundingClientRect().top))
  const original = await geometry()
  const offset = await page.$eval('.op-task-viewport', el => { el.scrollTop = el.scrollHeight; return el.scrollTop })
  assert.ok(offset > 0)
  await checkAdd()
  assert.deepEqual(await geometry(), original)
  if (process.env.OPENPOMODORO_TASK_VIEWPORT_SCREENSHOT) {
    await (await page.$('.op-columns')).screenshot({ path: process.env.OPENPOMODORO_TASK_VIEWPORT_SCREENSHOT })
  }
  await page.$eval('[data-op-focus="done-chapter-21"]', box => box.click())
  await page.waitForFunction(() => !document.querySelector('.op-tasks').inert
    && document.querySelectorAll('.op-child-line[data-done="true"]').length === 9
    && document.querySelector('.op-task-viewport > :last-child').dataset.sortId === 'chapter-21')
  assert.equal(await page.$eval('.op-task-viewport', el => el.scrollTop), offset)
  await checkAdd()
  assert.deepEqual(await geometry(), original)
  assert.ok((await bounds()).aligned)
  await page.focus('[data-op-focus="done-chapter-0"]')
  await page.keyboard.press('Space')
  await page.waitForSelector('.op-task-viewport > :last-child [data-op-focus="done-chapter-0"]:checked:focus')
  assert.ok(await page.$eval('.op-task-viewport', list => {
    const box = list.querySelector(':focus').getBoundingClientRect()
    const viewport = list.getBoundingClientRect()
    return box.top >= viewport.top && box.bottom <= viewport.bottom
  }))
})

test('timer pills share one dot and respect both reduced-motion settings', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  // The pill names the phase only; every face maps to one of six phases, each drawn as a dot of the same size.
  const phases = {
    ready: 'ready', focus: 'focus', overtime: 'overtime', break: 'break', 'break-overtime': 'overtime',
    empty: 'ready', limited: 'ready', near: 'ready', done: 'ready', waiting: 'waiting', closed: 'closed',
  }
  const animations = { focus: 'op-lamp-breathe', overtime: 'op-double-pulse', break: 'op-wave', 'break-overtime': 'op-wave' }
  const pillCases = [...cases,
    { name: 'empty', badge: ['Ready', '准备'] },
    { name: 'waiting', badge: ['Not started', '未开始'] },
  ]
  const motion = value => page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value }])
  const readMotion = () => page.$eval('.op-phase-icon', el => getComputedStyle(el, '::after').animationName)
  for (const { name, badge } of pillCases) {
    const result = await page.evaluate(measure, fixture(name))
    assert.equal(result.badge, badge[0], name)
    const face = await page.$eval('.op-now', el => el.dataset.face)
    const geometry = await page.$eval('.op-phase', pill => {
      const dot = pill.querySelector('.op-phase-icon.op-phase-dot[aria-hidden="true"]')
      const box = dot.getBoundingClientRect(), badge = pill.getBoundingClientRect()
      return [pill.dataset.phase, pill.querySelectorAll('svg').length, box.width, box.height, badge.height,
        box.top - badge.top, getComputedStyle(pill).borderTopWidth]
    })
    assert.deepEqual(geometry, [phases[face], 0, 8, 8, 26, 9, '1px'], face)
    await page.evaluate(() => document.body.classList.remove('mod-reduce-motion'))
    await motion('no-preference')
    assert.equal(await readMotion(), animations[face] ?? 'none', face)
    await motion('reduce')
    assert.equal(await readMotion(), 'none', face)
    await page.evaluate(() => document.body.classList.add('mod-reduce-motion'))
    await motion('no-preference')
    assert.equal(await readMotion(), 'none', face)
  }
})

for (const language of ['en', 'zh']) {
  test('wake intervals and the activity strip fit the timeline · ' + language, async t => {
    const { page, vault } = await openTestVault(t)
    await openPlanner(page, vault, language, now)
    const start = time => Date.parse(day + 'T' + time + ':00Z')
    const state = fixture('ready')
    const record = (type, from, to) => ({
      ...state.records[0], id: type, kind: type === 'focus' || type === 'break' ? type : 'other',
      type, title: '', planned: null, start: start(from), end: start(to),
    })
    state.records = [
      record('sleep', '00:21', '07:17'), record('wash-up', '07:17', '07:40'),
      record('meal', '07:47', '08:47'), record('poop', '08:47', '08:52'), record('commute', '08:52', '09:30'),
      record('focus', '09:44', '10:09'), record('break', '10:09', '10:14'), record('nap', '13:00', '13:30'),
    ]
    await page.evaluate(measure, state)
    const zh = language === 'zh'
    const times = zh ? ['入睡 00:21', '起床 07:17', '首个专注 09:44'] : ['Asleep 00:21', 'Wake 07:17', 'First focus 09:44']
    const durations = ['6h 56m', '2h 27m']
    for (const viewport of widths) {
      await page.setViewport({ width: viewport, height: 900 })
      // Exercise the exact threshold as well as the full pane and narrow phone layouts.
      const sample = await page.evaluate(async viewport => {
        const chart = document.querySelector('.op-focus-curve'), frame = chart.parentElement
        frame.style.maxWidth = viewport === 1024 ? '720px' : ''
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.onResize()
        const bounds = chart.getBoundingClientRect()
        const labels = [...chart.querySelectorAll('text')].map(el => ({ text: el.textContent, box: el.getBoundingClientRect() }))
        const issues = []
        for (const [i, { text, box }] of labels.entries()) {
          if (box.left < bounds.left - 1 || box.right > bounds.right + 1 || box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1) issues.push(text + ' clipped')
          for (const other of labels.slice(i + 1)) {
            if (box.left < other.box.right && other.box.left < box.right && box.top < other.box.bottom && other.box.top < box.bottom) issues.push(text + ' overlaps ' + other.text)
          }
        }
        const section = chart.closest('.op-timeline')
        const wakeX = chart.querySelector('.op-mark-wake').getBoundingClientRect().left
        const sleepBand = section.querySelector('.op-activity-segment[data-activity="sleep"]').getBoundingClientRect()
        // Strip segments end a 1.5px hairline short of the next one, so they read as separate blocks.
        if (Math.abs(sleepBand.right - wakeX) > 2) issues.push('sleep band ends away from the wake marker')
        return { width: bounds.width, labels: labels.map(label => label.text), issues,
          marks: chart.querySelectorAll('.op-mark-sleep, .op-mark-wake, .op-mark-first').length, arrows: chart.querySelectorAll('.op-span-arrow').length,
          overflow: section.scrollWidth - section.clientWidth, summaryText: document.querySelector('.op-today-summary').innerText,
          summary: chart.getAttribute('aria-label'), count: section.querySelectorAll('.op-activity-segment[tabindex="0"]').length }
      }, viewport)
      assert.deepEqual(sample.issues, [], language + ' ' + viewport)
      assert.ok(sample.overflow <= 1, language + ' ' + viewport + ' overflow ' + sample.overflow)
      assert.equal(sample.marks, 3)
      assert.equal(sample.arrows, 2)
      assert.ok(sample.count > state.records.length) // Includes recorded gaps.
      if (viewport === 1024) assert.equal(sample.width, 720)
      // Span labels use the same duration wording as the record rows.
      if (sample.width >= 720) for (const label of [...times, ...durations]) assert.ok(sample.labels.includes(label), label + ' in ' + sample.labels.join(' | '))
      assert.ok(!sample.summaryText.includes('00:21–07:17'))
      assert.ok(!sample.summaryText.includes('07:17–09:44'))
      assert.ok(!sample.summaryText.includes(durations[0]))
      for (const value of ['07:17', '09:44', ...durations]) assert.ok(sample.summary.includes(value), value)
    }
    const meal = '.op-activity-segment[data-activity="meal"]'
    await page.$eval(meal, rect => rect.previousElementSibling.focus({ preventScroll: true }))
    await page.keyboard.press('Tab')
    assert.equal(await page.$eval(meal, rect => document.activeElement === rect), true)
    assert.match(await page.$eval('.op-curve-tooltip', el => el.innerText), /07:47–08:47/)
    assert.match(await page.$eval(meal, el => el.getAttribute('aria-label')), zh ? /吃饭.*1h/ : /meal.*1h/i)
    assert.equal(await page.$eval(meal, el => getComputedStyle(el).getPropertyValue('--op-record-color') === getComputedStyle(document.querySelector('.op-record-preview')).getPropertyValue('--op-record-color')), true)
    await page.keyboard.press('Enter')
    assert.equal(await page.evaluate(() => document.activeElement.matches('.op-record[data-activity="meal"]')), true)
    for (const theme of ['theme-dark', 'theme-light']) {
      const paint = await page.evaluate(theme => {
        document.body.classList.remove('theme-dark', 'theme-light')
        document.body.classList.add(theme)
        const shade = document.querySelector('.op-sleep-shade'), nap = document.querySelector('.op-nap-shade')
        const grid = document.querySelector('.op-curve-grid'), line = document.querySelector('.op-curve-line')
        return { opacity: Number(getComputedStyle(shade).opacity), nap: Number(getComputedStyle(nap).opacity),
          behind: [grid, line].every(el => !!(shade.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)),
          line: getComputedStyle(line).stroke, grid: getComputedStyle(grid).stroke }
      }, theme)
      assert.ok(paint.behind && paint.nap > 0 && paint.nap < paint.opacity && paint.opacity < 0.2)
      assert.notEqual(paint.line, paint.grid)
    }
  })
}

// Issue #59 uses only fictional records, including the prior evening's sleep.
function readabilityFixture() {
  const state = fixture('ready')
  const at = (date, time) => Date.parse(date + 'T' + time + ':00Z')
  const previous = '2026-11-27'
  const record = (id, kind, type, start, end) => ({
    id, kind, type, start, end, title: 'Fictional ' + id, planned: null, taskId: null,
  })
  state.settings.bestAlignment = 'wake'
  state.records = [
    record('sleep', 'other', 'sleep', at(previous, '23:00'), at(day, '06:30')),
    record('first', 'focus', null, at(day, '08:00'), at(day, '08:25')),
    record('second', 'focus', null, at(day, '09:00'), at(day, '09:35')),
    record('best-sleep', 'other', 'sleep', at(previous, '00:00'), at(previous, '05:30')),
    record('best-focus', 'focus', null, at(previous, '08:00'), at(previous, '11:00')),
  ]
  return readPlan(state)
}

// Both persisted records and their interpreted timeline must survive reloading/upgrading.
function timelineSnapshot() {
  const state = app.plugins.plugins['open-pomodoro'].store.state
  const chart = document.querySelector('.op-focus-curve')
  return {
    records: state.records,
    focus: (document.querySelector('.op-actual-total') ?? document.querySelector('.op-summary-total')).textContent,
    ranges: [...document.querySelectorAll('.op-record')].map(row => ({
      time: row.querySelector('.op-record-time').textContent,
      kind: row.dataset.kind ?? 'gap',
    })),
    markers: [...chart.querySelectorAll('.op-time-mark, .op-span-arrow')].map(el => el.outerHTML),
    today: chart.querySelector('.op-curve-line').getAttribute('d'),
    best: chart.querySelector('.op-curve-best').getAttribute('d'),
    summary: chart.getAttribute('aria-label'),
  }
}

for (const language of ['en', 'zh']) {
  test('timeline prioritizes focus, compares by clock and preserves the saved fixture · ' + language, async t => {
    const { page, vault } = await openTestVault(t)
    await page.setViewport({ width: 1024, height: 1300 })
    const pluginDir = join(vault, '.obsidian', 'plugins', 'open-pomodoro')
    // A fixed plot width isolates data geometry from changes to the card padding during upgrade runs.
    await page.addStyleTag({ content: '.op-curve-frame { max-width: 720px }' })
    const reopen = async assets => {
      await page.evaluate(() => app.plugins.disablePlugin('open-pomodoro'))
      if (assets) for (const file of ['main.js', 'styles.css', 'manifest.json']) await copyFile(join(assets, file), join(pluginDir, file))
      await openPlanner(page, vault, language, now)
    }
    // Wait for the host to finish sizing both the initial tab and the reopened one before comparing SVG coordinates.
    const settlePlot = async () => {
      await page.evaluate(() => { delete window.readabilityPane })
      await page.waitForFunction(() => {
        const width = document.querySelector('.op-focus-curve').getBoundingClientRect().width
        if (window.readabilityPane?.width !== width) window.readabilityPane = { width, since: performance.now() }
        return performance.now() - window.readabilityPane.since >= 150
      }, { polling: 'raf' })
      await page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.onResize())
    }
    const screenshot = async name => {
      if (!process.env.OPENPOMODORO_EVIDENCE_DIR || language !== 'en') return
      await mkdir(process.env.OPENPOMODORO_EVIDENCE_DIR, { recursive: true })
      const timeline = await page.$('.op-timeline')
      await timeline.evaluate(el => el.scrollIntoView({ block: 'start' }))
      await timeline.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, name + '.png') })
    }
    await openPlanner(page, vault, language, now)
    if (process.env.OPENPOMODORO_BASELINE_ASSETS) await reopen(process.env.OPENPOMODORO_BASELINE_ASSETS)
    const state = readabilityFixture()
    await page.evaluate(measure, state)
    await page.evaluate(state => app.plugins.plugins['open-pomodoro'].saveData(state), state)
    const stored = await readFile(join(pluginDir, 'data.json'), 'utf8')
    await settlePlot()
    const baseline = await page.evaluate(timelineSnapshot)
    if (process.env.OPENPOMODORO_BASELINE_ASSETS) await screenshot('timeline-readability-before')
    await reopen(process.env.OPENPOMODORO_BASELINE_ASSETS ? join(process.cwd(), 'dist') : undefined)
    await settlePlot()
    assert.deepEqual(await page.evaluate(timelineSnapshot), baseline)
    assert.equal(await readFile(join(pluginDir, 'data.json'), 'utf8'), stored, 'opening the fixture must not migrate or rewrite it')
    const zh = language === 'zh'
    assert.equal(baseline.focus, '1h')
    assert.deepEqual(baseline.ranges.map(row => row.time), ['Previous day 23:00–06:30', '06:30–08:00', '08:00–08:25', '08:25–09:00', '09:00–09:35'].map(time => zh ? time.replace('Previous day', '前一日') : time))
    // The summary card leads with today's plan progress; the timeline heading carries no stats disclosure or alignment switch.
    const summary = await page.evaluate(() => ({
      eyebrow: document.querySelector('.op-summary-eyebrow').textContent,
      focusSize: parseFloat(getComputedStyle(document.querySelector('.op-summary-total')).fontSize),
      labelSize: parseFloat(getComputedStyle(document.querySelector('.op-summary-eyebrow')).fontSize),
      removed: ['.op-timeline-disclosure', '.op-timeline-details', '.op-alignment', '.op-legend'].filter(selector => document.querySelector(selector)),
    }))
    assert.deepEqual(summary.removed, [])
    assert.equal(summary.eyebrow, zh ? '今日计划进度' : 'Today’s plan progress')
    assert.ok(summary.focusSize > summary.labelSize)
    const sleep = '.op-record[data-activity="sleep"] .op-record-time'
    assert.match(await page.$eval(sleep, el => el.textContent), /23:00–06:30/)
    await screenshot('timeline-readability-after')
    // The comparison lines up clock time even though this older fixture saved wake alignment, and the setting is kept.
    const firstX = path => Number(path.replace(/^M/, '').split(' L')[0].split(',')[0])
    assert.equal(Number(baseline.best.split(' L')[1].split(',')[0]), firstX(baseline.today), 'both fictional focus series start at 08:00 by clock')
    assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.settings.bestAlignment), 'wake')
    if (process.env.OPENPOMODORO_EVIDENCE_DIR && language === 'en') await writeFile(join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'timeline-fixture-baseline.json'), JSON.stringify(baseline, null, 2) + '\n')

    // Exercise the existing controls on 08:25–09:00; restore the same fixture between actions.
    const gapStart = state.records[1].end
    const action = side => '[data-op-focus="merge-' + side + '-' + gapStart + '"]'
    for (const [side, id, boundary, expected] of [
      ['previous', 'first', 'end', state.records[2].start],
      ['next', 'second', 'start', state.records[1].end],
    ]) {
      await page.evaluate(measure, state)
      await openGapActions(page, gapStart)
      await page.click(action(side))
      await page.waitForFunction(id => document.activeElement.dataset.opFocus === 'record-' + id, {}, id)
      const row = await page.$('[data-op-focus="timeline-record-' + id + '"]')
      assert.doesNotMatch(await row.$eval('.op-record-title', el => el.textContent), /Merged|已并入/)
      assert.equal(await row.$eval('.op-sr-only[role="status"]', el => el.textContent), zh ? '已并入' : 'Merged')
      assert.equal(await page.evaluate(({ id, boundary }) => app.plugins.plugins['open-pomodoro'].store.state.records.find(record => record.id === id)[boundary], { id, boundary }), expected)
      if (process.env.OPENPOMODORO_EVIDENCE_DIR && zh && side === 'previous') {
        await mkdir(process.env.OPENPOMODORO_EVIDENCE_DIR, { recursive: true })
        await row.$eval('summary', el => el.click())
        await row.evaluate(el => Promise.allSettled(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
        await (await page.$('.op-records')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'timeline-after-merge.png') })
      }
    }
    await page.evaluate(measure, state)
    await openGapActions(page, gapStart)
    await page.click('[data-op-focus="gap-' + gapStart + '"]')
    await waitForEditor(page)
    assert.equal(await page.$eval('.op-form-time input', el => el.value), '35')
    await page.click('.op-record-form .mod-cta')
    await page.waitForSelector('.op-record-form', { hidden: true })
    const added = await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.records.at(-1))
    assert.deepEqual([added.start, added.end], [gapStart, state.records[2].start])
    assert.equal(added.kind, 'other')
  })
}

function historyMetrics() {
  const summary = document.querySelector('.op-history-summary')
  const total = summary.querySelector('.op-summary-total').textContent
  const count = summary.querySelector('.op-tomato-row')?.getAttribute('aria-label')
  const budget = summary.querySelector('.op-summary-goal')?.textContent
  return [total, count, budget].filter(Boolean)
}

test('Timeline shows whole-minute progress and historical goals without writing on view', async t => {
  const { page, vault } = await openTestVault(t)
  const path = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const clock = Date.parse(day + 'T20:10:00Z')
  const state = readabilityFixture()
  const prior = shiftDay(day, -1)
  state.settings.goalHours = 7
  state.goalHoursByDay = { [prior]: 6 } // An obsolete goal must not supply a missing plan.
  state.records = state.records.filter(r => r.id !== 'second')
  const todayFocus = state.records.find(r => r.id === 'first')
  todayFocus.start = state.records[0].end + 45 * MINUTE
  todayFocus.end = todayFocus.start + 290.5 * MINUTE
  const best = state.records.find(r => r.id === 'best-focus')
  best.start = Date.parse(prior + 'T16:00:00Z')
  best.end = best.start + 300 * MINUTE
  state.settings.bestAlignment = 'clock'
  state.focusHoursChanges = [{ from: day, hours: { start: '07:00', end: '21:00' }, timeZone: 'UTC' }]
  const bytes = JSON.stringify(state, null, 2)
  await writeFile(path, bytes)
  const modified = async () => (await stat(path, { bigint: true })).mtimeNs
  const before = await modified()
  await openPlanner(page, vault, 'zh', clock)
  // Today's summary: focus, the planned total, one tomato per Pomodoro and the 7-day pace.
  const values = () => page.$$eval('.op-today-summary', panels => panels.map(panel => [
    panel.querySelector('.op-summary-total').textContent, panel.querySelector('.op-summary-goal')?.textContent ?? null,
    panel.querySelectorAll('.op-summary-tomatoes .op-tomato').length,
    panel.querySelector('.op-average-tip > span')?.textContent ?? null,
  ]).flat())
  const show = day => page.evaluate(day => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(day), day)
  // No module folder exists yet, so nothing is planned: no planned total and nothing left to do.
  assert.deepEqual(await values(), ['4h50m', null, 1, null])
  assert.equal(await page.$('.op-today-summary :is(.op-pace-week, .op-goal-ring)'), null)
  // Today carries no cutoff chip; only a locked past day says when it ended.
  assert.equal(await page.$('.op-cutoff'), null)
  // Only one of the best seven days has focus. The other six count as zero.
  assert.deepEqual(await page.$$eval('.op-end-label', els => els.map(el => el.textContent)), ['近 30 天最佳 7 日均值 42m'])
  assert.ok(await page.$('.op-arrow-focus'))
  assert.ok((await page.$$eval('.op-duration-label', els => els.map(el => el.textContent))).includes('45m'))

  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {
      document.body.classList.remove('theme-light', 'theme-dark')
      document.body.classList.add('theme-' + theme)
    }, theme)
    for (const width of [1024, 360]) {
      await page.setViewport({ width, height: 900 })
      const layout = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.onResize()
        const panel = document.querySelector('.op-timeline')
        const box = selector => panel.querySelector(selector).getBoundingClientRect()
        const chart = box('.op-focus-curve')
        const labels = [...panel.querySelectorAll('.op-focus-curve text')].map(el => el.getBoundingClientRect())
        return {
          clipped: labels.some(b => b.left < chart.left - 1 || b.right > chart.right + 1),
          overlap: labels.some((b, i) => labels.slice(i + 1).some(c => c.left < b.right && b.left < c.right && c.top < b.bottom && b.top < c.bottom)),
          overflow: panel.scrollWidth - panel.clientWidth,
          plotGap: chart.top - box('.op-timeline-heading').bottom,
          markers: panel.querySelectorAll('.op-mark-label').length,
        }
      })
      assert.deepEqual([layout.clipped, layout.overlap], [false, false], theme + ' at ' + width)
      // At 360px the plot is about 230px wide: a marker label that cannot fit in either row is left out.
      assert.ok(layout.overflow <= 1 && layout.plotGap >= 0 && layout.plotGap <= 20 && layout.markers >= (width === 360 ? 3 : 4), theme + ' at ' + width + ' ' + JSON.stringify(layout))
      if (process.env.OPENPOMODORO_EVIDENCE_DIR && (theme === 'light' && width === 1024 || theme === 'dark' && width === 360)) {
        await mkdir(process.env.OPENPOMODORO_EVIDENCE_DIR, { recursive: true })
        await page.$eval('.op-timeline', el => el.scrollIntoView({ block: 'start' }))
        const clip = await page.evaluate(() => {
          const panel = document.querySelector('.op-timeline').getBoundingClientRect()
          const frame = document.querySelector('.op-curve-frame').getBoundingClientRect()
          return { x: panel.x + scrollX, y: panel.y + scrollY, width: panel.width, height: frame.bottom - panel.top + 8 }
        })
        await page.screenshot({ clip, path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'timeline-summary-' + theme + '.png') })
      }
    }
  }

  await show(prior)
  assert.deepEqual(await page.evaluate(historyMetrics), ['5h', '1 个番茄'])
  assert.deepEqual(await values(), [])
  assert.equal(await page.$('.op-cutoff'), null)
  await show(null)
  assert.equal(await readFile(path, 'utf8'), bytes)
  assert.equal(await modified(), before)

  await page.evaluate(measure, state)
  // The newly visible modules have targets, but the unassigned session credits none of them.
  assert.deepEqual(await values(), ['0m', '/ 3h', 1, '截至 20:10，今天多 4h 14m'])
  assert.equal(await page.$eval('.op-actual-total', el => el.textContent), '4h50m')
  assert.equal(await page.$eval('.op-goal-ring', ring => ring.textContent), '0%')
  assert.equal(await page.$eval('.op-goal-progress', bar => bar.getAttribute('aria-valuenow')), '0')
  assert.ok(await page.$('.op-actual-focus .op-goal-average svg'))
  assert.equal(await page.$eval('.op-goal-fill', el => getComputedStyle(el).background),
    await page.$eval('.op-module-line .op-target-track > span', el => getComputedStyle(el).background))
  assert.equal(await page.$eval('.op-goal-label', el => el.textContent), '目标 3h')
  await show(prior)
  assert.deepEqual(await page.evaluate(historyMetrics), ['5h', '1 个番茄'])
  assert.deepEqual(await page.$$eval('.op-focus-curve :is(.op-curve-goal, .op-goal-label, .op-best-label)', els => els.map(el => el.outerHTML)), [])
  await show(null)
  // A 43-minute plan ends beside the 7-day average of 300 / 7 minutes.
  state.days[day] = [{ ...state.tasks[0], estimate: 43 }]
  await page.setViewport({ width: 1024, height: 900 })
  await page.evaluate(measure, state)
  assert.ok(await page.$eval('.op-goal-label', goal => {
    const best = document.querySelector('.op-best-label').getBoundingClientRect()
    const box = goal.getBoundingClientRect()
    return box.bottom <= best.top || best.bottom <= box.top
  }), 'labels stay separate when the plan is close to the average total')
  await page.$eval('.op-focus-curve', chart => chart.scrollIntoView({ block: 'center', behavior: 'instant' }))
  for (const selector of ['.op-curve-best', '.op-curve-goal']) {
    const visibleInFill = await page.$eval(selector, line => {
      const fill = line.ownerSVGElement.querySelector('.op-curve-fill')
      const matrix = line.getScreenCTM()
      const length = line.getTotalLength()
      for (let offset = 0; offset < length; offset++) {
        const point = line.getPointAtLength(offset)
        if (!fill.isPointInFill(point)) continue
        const screen = point.matrixTransform(matrix)
        if (document.elementFromPoint(screen.x, screen.y) === line) return true
      }
      return false
    })
    assert.ok(visibleInFill, selector + ' must be visible within the focus fill')
  }
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$('.op-focus-curve')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'timeline-dashed-lines.png') })
  }
  await page.evaluate(measure, JSON.parse(bytes))
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].act({ type: 'set-best-alignment', value: 'wake' }))
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.settings.bestAlignment === 'wake')
  const saved = JSON.parse(await readFile(path, 'utf8'))
  const expected = JSON.parse(bytes)
  expected.settings.bestAlignment = 'wake'
  assert.deepEqual(saved, expected)
})

test('history module records reconcile with the saved plan in wide and narrow panes', async t => {
  const { page, vault } = await openTestVault(t)
  const state = emptyPlan()
  const saved = '2026-11-27', edge = '2026-11-26', missing = '2026-11-25'
  const task = (folder, estimate, date) => ({ id: 'task-' + folder, folder, estimate, day: date, title: '', note: null, completedAt: null })
  const record = (date, time, minutes, folder, title) => {
    const start = Date.parse(date + 'T' + time + 'Z')
    return { id: date + time, planDay: date, start, end: start + minutes * MINUTE,
      taskId: 'task-' + folder, kind: 'focus', title, type: null, planned: null, folder }
  }
  state.settings = { ...state.settings, timeZone: 'UTC', moduleFolders: ['写作', '阅读'], notifications: false }
  state.days[saved] = [task('写作', 90, saved), task('阅读', 45, saved)]
  state.days[edge] = [task('阅读', 30, edge)]
  state.tasks = state.days[day] = [task('写作', 15, day)]
  state.defaults[missing] = [task('例程', 40, missing)]
  state.records = [
    record(saved, '09:00', 25, '写作', '初稿'), record(saved, '10:00', 25, '写作', '修订'),
    record(saved, '11:00', 25, '阅读', '读书'), record(missing, '08:00', 15, '旧模块', '笔记'),
    record(edge, '08:00', 10.5, '散记', '摘录'), record(edge, '08:10', 5, '散记', '批注'),
  ]
  // A legacy record gets its folder from this day's saved task.
  delete state.records[0].folder
  const file = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const bytes = JSON.stringify(state)
  await writeFile(file, bytes)
  await openPlanner(page, vault, 'zh', now)
  const show = async date => {
    await page.locator('[data-op-focus="date"]').click()
    await page.locator('.op-calendar [data-day="' + date + '"]').click()
  }
  const rows = () => page.$$eval('.op-history-modules :is(tbody, tfoot) tr', els =>
    els.map(el => [...el.children].map(cell => cell.innerText)))
  const expected = [
    ['写作', '50 / 90m', '−40m', '2 个番茄'],
    ['阅读', '25 / 45m', '−20m', '1 个番茄'],
    ['模块计划合计', '75 / 135m', '−60m', '3 个番茄'],
  ]
  await show(saved)
  await openHistoryTimeline(page)
  const trigger = '.op-history-modules tbody tr:first-child button'
  const details = () => page.$$eval('.op-module-records li', items => items.map(li => [...li.children].map(el => el.innerText)))
  await page.setViewport({ width: 1400, height: 1000 })
  for (const width of [1024, 360]) {
    await page.$eval('.op-view', (view, width) => { view.style.width = width + 'px' }, width)
    assert.deepEqual(await rows(), expected)
    assert.ok((await page.evaluate(historyMetrics)).includes('/ 2h15m'))
    assert.ok(await page.$eval('.op-history-modules', section => {
      const bounds = section.getBoundingClientRect()
      return [...section.querySelectorAll(':is(tbody, tfoot) :is(th, td)')].every(cell => {
        const range = document.createRange()
        range.selectNodeContents(cell)
        const text = range.getBoundingClientRect()
        return cell.checkVisibility() && text.width > 0 && text.left >= bounds.left && text.right <= bounds.right
      })
    }))
    if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
      const panel = await page.$('.op-history-modules')
      await panel.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'history-modules-' + width + '.png') })
    }
    await page.focus(trigger)
    await page.keyboard.press('Enter')
    assert.deepEqual(await details(), [['09:00–09:25', '25m', '初稿'], ['10:00–10:25', '25m', '修订']])
    assert.equal(await page.evaluate(() => document.activeElement.textContent), '返回模块')
    if (width === 1024 && process.env.OPENPOMODORO_EVIDENCE_DIR) {
      const modal = await page.$('.modal:has(.op-module-records)')
      await modal.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'history-module-records.png') })
    }
    await page.keyboard.press(width === 1024 ? 'Escape' : 'Space')
    await page.waitForFunction(selector => document.activeElement.matches(selector), {}, trigger)
  }
  await show(edge)
  await openHistoryTimeline(page)
  assert.deepEqual(await rows(), [
    ['阅读', '0 / 30m', '暂无专注记录', '0 个番茄'],
    ['散记', '15m', '计划外', '2 个番茄'],
    ['模块计划合计', '0 / 30m', '−30m', '0 个番茄'],
  ])
  await page.locator('.op-history-modules tbody button').click()
  assert.deepEqual(await details(), [['08:00:00–08:10:30', '10m 30 秒', '摘录'], ['08:10–08:15', '4m 30 秒', '批注', '已扣除重叠用时']])
  await page.keyboard.press('Escape')
  await show(missing)
  assert.deepEqual(await rows(), [['旧模块', '15m', '未保存计划', '1 个番茄'], ['合计', '15m', '未保存计划', '1 个番茄']])
  assert.equal(await readFile(file, 'utf8'), bytes)

  await page.locator('[data-op-focus="today"]').click()
  const edit = { type: 'save-plan', day, basis: planBasis(state, day), rows: [task('新模块', 180, day)], asDefault: true }
  await page.evaluate(async edit => {
    const plugin = app.plugins.plugins['open-pomodoro']
    await app.vault.createFolder('新模块')
    await plugin.run({ type: 'settings', value: { moduleFolders: ['新模块'] } })
    await plugin.run(edit)
  }, edit)
  await openPlanner(page, vault, 'zh', now)
  await show(saved)
  await openHistoryTimeline(page)
  assert.deepEqual(await rows(), expected)
  await page.locator(trigger).click()
  assert.deepEqual(await details(), [['09:00–09:25', '25m', '初稿'], ['10:00–10:25', '25m', '修订']])
})

test("Today's summary follows the running focus, saved records and editable estimates", async t => {
  const { page, vault } = await openTestVault(t)
  const today = '2026-12-03', prior = shiftDay(today, -1)
  const at = (date, time) => Date.parse(date + 'T' + time + ':00Z')
  const state = emptyPlan()
  state.settings = { ...state.settings, timeZone: 'UTC', moduleFolders: ['Writing', 'Reading'],
    focusMinutes: 25, notifications: false }
  state.focusHoursChanges = [{ from: today, hours: { start: '08:00', end: '22:30' }, timeZone: 'UTC' }]
  state.tasks = state.settings.moduleFolders.map(folder => ({
    id: folder, folder, title: '', note: null, estimate: 60, day: today, completedAt: null,
  }))
  state.days[today] = state.tasks
  state.days[prior] = state.tasks.map(task => ({ ...task, day: prior }))
  const record = (date, time, folder, minutes) => ({
    id: date + time, kind: 'focus', type: null, planDay: date, taskId: folder, folder, title: '',
    planned: minutes, start: at(date, time), end: at(date, time) + minutes * MINUTE,
  })
  state.records = [record(prior, '10:00', 'Writing', 68), record(prior, '18:00', 'Reading', 60),
    ...['09:00', '10:00', '11:00'].map(time => record(today, time, 'Writing', 21)), record(today, '12:00', 'Reading', 17)]
  await page.evaluate(async folders => {
    for (const folder of folders) await app.vault.createFolder(folder)
  }, state.settings.moduleFolders)
  const file = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const bytes = JSON.stringify(state, null, 2)
  await writeFile(file, bytes)
  await openPlanner(page, vault, 'en', at(today, '16:20'))
  const tick = time => page.evaluate(stamp => {
    window.plannerTestTime = stamp
    app.plugins.plugins['open-pomodoro'].tick()
  }, at(today, time))
  const click = key => page.locator('[data-op-focus="' + key + '"]').click()
  // The summary: focus so far, the planned total, one tomato per Pomodoro and the 7-day pace.
  const snapshot = () => page.$eval('.op-today-summary', panel => ({
    values: [panel.querySelector('.op-actual-total').textContent, panel.querySelector('.op-summary-goal').textContent,
      panel.querySelectorAll('.op-summary-tomatoes .op-tomato').length,
      panel.querySelector('.op-average-tip > span')?.textContent ?? null],
    credited: panel.querySelector('.op-summary-total').textContent,
    left: panel.querySelector('.op-plan-remaining-time').textContent,
    bar: parseFloat(panel.querySelector('.op-goal-fill').style.width),
    ring: panel.querySelector('.op-goal-ring').textContent,
  }))
  const check = async (values, minutes) => {
    const credited = minutes >= 60 ? '1h' + (minutes % 60) + 'm' : minutes + 'm'
    const view = await snapshot()
    assert.ok(Math.abs(view.bar - minutes / 120 * 100) < 0.001)
    assert.deepEqual(view, { values, credited, left: (120 - minutes) + 'm left', bar: view.bar,
      ring: Math.round(minutes / 120 * 100) + '%' })
  }
  const baseline = ['1h20m', '/ 2h', 4, 'By 16:20 · 1h 10m ahead']
  await check(baseline, 77)
  assert.ok(await page.$('.op-toolbar + .op-today-summary + .op-columns'))
  assert.equal(await page.$('.op-timeline .op-today-summary, .op-tasks :is(.op-plan-total, .op-plan-budget, .op-plan-remaining, .op-plan-warning)'), null)
  const rows = await page.$$eval('.op-module-line', rows => rows.map(row => [
    row.querySelector('.op-task-title').innerText, row.querySelector('.op-plan-amount').textContent.trim(),
    row.querySelector('.op-target-track > span').style.width,
  ]))
  assert.deepEqual(rows.sort(), [['Reading', '17 / 60m43m left', '28.3333%'], ['Writing', '63 / 60m3m over', '100%']])
  const summaryFill = await page.$eval('.op-goal-fill', el => getComputedStyle(el).background)
  const moduleFills = await page.$$eval('.op-module-line .op-target-track > span', els => els.map(el => getComputedStyle(el).background))
  assert.deepEqual(moduleFills, [summaryFill, summaryFill])
  // The marker reveals both values on hover or keyboard focus.
  const named = await page.$eval('.op-summary-total', total => document.getElementById(total.getAttribute('aria-labelledby'))?.textContent)
  assert.equal(named, 'Today’s plan progress')
  const marker = '.op-goal-average', tip = '.op-average-tip'
  assert.equal(await page.$eval(tip, el => el.checkVisibility({ visibilityProperty: true })), false)
  await page.hover(marker)
  await page.waitForSelector(tip, { visible: true })
  assert.equal(await page.$eval(tip + ' strong', el => el.textContent), '7-day average · 9m')
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) await (await page.$('.op-today-summary')).screenshot({
    path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'today-summary-hover.png'),
  })
  await page.hover('.op-summary-eyebrow')
  await page.waitForSelector(tip, { hidden: true })
  await page.hover(marker)
  await page.keyboard.press('Escape')
  await page.waitForSelector(tip, { hidden: true })
  await page.hover('.op-summary-eyebrow')
  await page.focus(marker)
  await page.keyboard.press('Tab')
  await page.keyboard.down('Shift')
  await page.keyboard.press('Tab')
  await page.keyboard.up('Shift')
  await page.waitForSelector(tip, { visible: true })
  await page.keyboard.press('Escape')
  await page.waitForSelector(tip, { hidden: true })
  await page.keyboard.press('Tab')
  await page.setViewport({ width: 1400, height: 900 })
  const checkWidth = async (width, capture = false) => {
    const layout = await page.$eval('.op-view', async (pane, width) => {
      pane.style.width = width + 'px'
      pane.scrollTop = 0
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const panel = pane.querySelector('.op-today-summary')
      const box = panel.getBoundingClientRect()
      const viewport = pane.getBoundingClientRect()
      const ring = panel.querySelector('.op-goal-ring').getBoundingClientRect()
      const title = panel.querySelector('.op-summary-eyebrow').getBoundingClientRect()
      const track = panel.querySelector('.op-goal-progress').getBoundingClientRect()
      const fontSize = selector => {
        const el = panel.querySelector(selector)
        return parseFloat(getComputedStyle(el).fontSize) * (el.getScreenCTM?.().a ?? 1)
      }
      return {
        sizes: ['.op-goal-ring text', '.op-goal-percent-sign', '.op-summary-total', '.op-summary-goal'].map(fontSize),
        aligned: ring.right < title.left && Math.abs(ring.width - ring.height) < 1 &&
          Math.abs(ring.top - title.top) <= 1 && track.top >= title.bottom && track.bottom <= panel.querySelector('.op-actual-focus').getBoundingClientRect().top,
        width: viewport.width, visible: box.top >= viewport.top && box.bottom <= viewport.bottom,
        fullSizeUnits: [...panel.querySelectorAll('.op-summary-figure small')].every(unit =>
          getComputedStyle(unit).fontSize === getComputedStyle(unit.parentElement).fontSize),
        fits: [...panel.querySelectorAll('.op-summary-eyebrow, .op-summary-figure, .op-summary-figure small')].every(el => {
          const span = document.createRange()
          span.selectNodeContents(el)
          const text = span.getBoundingClientRect()
          return el.checkVisibility() && text.width > 0 && text.left >= box.left && text.right <= box.right &&
            el.scrollWidth <= el.clientWidth + 1
        }),
      }
    }, width)
    assert.deepEqual(layout, { sizes: [26, 23, 23, 23], aligned: true, width, visible: true, fullSizeUnits: true, fits: true })
    if (capture && process.env.OPENPOMODORO_EVIDENCE_DIR) {
      const clip = await page.evaluate(() => {
        const top = document.querySelector('.op-toolbar').getBoundingClientRect()
        const bottom = document.querySelector('.op-today-summary').getBoundingClientRect().bottom
        return { x: top.left, y: top.top, width: top.width, height: bottom - top.top }
      })
      await page.screenshot({ clip, path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'today-summary-' + width + '.png') })
    }
  }
  for (const width of [1024, 360]) await checkWidth(width, true)
  await page.$eval('.op-view', pane => pane.style.removeProperty('width'))
  // Edit mode turns planned minutes into fields; Escape restores a typed value without saving it.
  await click('plan-edit')
  await page.waitForSelector('[data-op-focus="minutes-Reading"]')
  await page.locator('[data-op-focus="minutes-Reading"]').fill('90')
  await page.keyboard.press('Escape')
  assert.equal(await page.$eval('[data-op-focus="minutes-Reading"]', input => input.value), '60')
  await check(baseline, 77)
  await click('plan-edit')
  await page.waitForSelector('[data-op-focus="minutes-Reading"]', { hidden: true })
  await click('previous-day')
  assert.deepEqual(await page.evaluate(historyMetrics), ['2h8m', '2 Pomodoros', '/ 2h'])
  await openHistoryTimeline(page)
  assert.deepEqual(await page.$$eval('.op-history-modules tfoot :is(th, td)', els => els.map(el => el.innerText)),
    ['Module plan total', '128 / 120m', '+8m', '2 pomodoros'])
  assert.equal(await page.$('.op-today-summary'), null)
  await click('today')
  assert.equal(await readFile(file, 'utf8'), bytes)

  const start = async () => {
    await click('now-main')
    await page.waitForSelector('.op-now[data-face="focus"]')
    await tick('16:30')
    await check(['1h30m', '/ 2h', 4, 'By 16:30 · 1h 20m ahead'], 87)
  }
  await start()
  await click('now-other')
  await page.locator('.modal .mod-warning').click()
  await page.waitForSelector('.op-now[data-face="ready"]')
  await check([...baseline.slice(0, -1), 'By 16:30 · 1h 10m ahead'], 77)
  await tick('16:20')
  await start()
  await tick('16:45')
  await check(['1h45m', '/ 2h', 4, 'By 16:45 · 1h 35m ahead'], 102)
  await click('now-main')
  await page.waitForSelector('.op-now[data-face="break"]')
  await check(['1h45m', '/ 2h', 5, 'By 16:45 · 1h 35m ahead'], 102)
  await tick('16:47')
  await check(['1h45m', '/ 2h', 5, 'By 16:47 · 1h 35m ahead'], 102)
  await tick('22:31')
  await page.waitForSelector('.op-now[data-face="closed"]')
  await check(['1h45m', '/ 2h', 5, 'By 22:31 · 1h 26m ahead'], 102)

  state.records = state.records.filter(record => record.planDay === prior)
  await page.evaluate(measure, state)
  assert.ok(await page.$('.op-page > .op-timeline:last-child'), 'today ends at the timeline even when yesterday has focus records')
  state.focusHoursChanges = []
  // A week with focus later in the day has a valid zero average at this earlier clock time.
  await tick('09:00')
  state.records = [record(prior, '10:00', 'Writing', 25), record(today, '08:00', 'Writing', 10)]
  await page.evaluate(measure, state)
  await page.hover(marker)
  await page.waitForSelector(tip, { visible: true })
  assert.equal(await page.$eval(tip + ' strong', el => el.textContent), '7-day average · 0m')
  assert.equal(await page.$eval(tip + ' span', el => el.textContent), 'By 09:00 · 10m ahead')
  state.records = []
  await page.evaluate(measure, state)
  // With no reference, the plan remains and the marker stays hidden.
  assert.equal(await page.$(marker), null)
  assert.deepEqual(await snapshot(), { values: ['0m', '/ 2h', 0, null], bar: 0, ring: '0%', credited: '0m', left: '2h left' })

  // A crowded tomato row stays within the narrow summary.
  state.days[today] = state.tasks.map(task => ({ ...task, estimate: 240 }))
  state.records = Array.from({ length: 8 }, (_, hour) => record(today, String(hour).padStart(2, '0') + ':00', 'Writing', 25))
  await page.evaluate(measure, state)
  assert.equal(await page.$$eval('.op-summary-tomatoes img', els => els.length), 8)
  for (const width of [480, 360]) await checkWidth(width)

  state.days[today] = [{ ...state.tasks[0], estimate: 2 }]
  const partial = record(today, '08:00', 'Writing', 1)
  state.records = [{ ...partial, end: partial.start + 1.5 * MINUTE }]
  await page.evaluate(measure, state)
  assert.equal(await page.$eval('.op-goal-ring', ring => ring.textContent), '75%')
  assert.equal(await page.$eval('.op-goal-progress', bar => bar.getAttribute('aria-valuetext')), '75%')

  // The longest percentage must fit inside the painted ring, including in the smaller desktop dial.
  state.records = [{ ...partial, end: partial.start + 2 * MINUTE }]
  await page.evaluate(measure, state)
  for (const width of [1024, 360]) {
    await checkWidth(width)
    const fits = await page.$eval('.op-goal-ring', ring => {
      const label = ring.querySelector('text')
      return label.textContent === '100%' && label.getBoundingClientRect().width < ring.clientWidth * .8
    })
    assert.ok(fits, '100% fits inside the ring at ' + width + 'px')
  }
})

test('Past days summarize their saved goals independently of live progress', async t => {
  const { page, vault } = await openTestVault(t)
  const today = '2026-11-20'
  const at = (date, time) => Date.parse(date + 'T' + time + ':00Z')
  const state = emptyPlan()
  state.settings = { ...state.settings, timeZone: 'UTC', notifications: false }
  state.tasks = [{ id: 'reading', day: today, title: 'Reading', folder: null, note: null, estimate: 60, completedAt: null }]
  state.days[today] = state.tasks
  const record = (date, time, minutes, kind = 'focus', type = null) => {
    const start = at(date, time)
    return { id: date + time, planDay: date, start, end: start + minutes * MINUTE, kind, type,
      planned: kind === 'other' ? null : minutes, title: '', taskId: null }
  }
  const below = '2026-11-17', exact = '2026-11-18', over = '2026-11-19', missing = '2026-11-16'
  for (const date of [below, exact, over]) state.days[date] = [{ ...state.tasks[0], day: date, estimate: 120 }]
  state.records = [record(missing, '09:00', 35),
    record(below, '09:00', 25), record(below, '09:25', 5, 'break'), record(below, '09:40', 25),
    record(below, '10:05', 10, 'other', 'walk'), record(below, '10:15', 25),
    record(exact, '09:00', 120), record(over, '09:00', 135),
    record(over, '00:00', 360, 'other', 'sleep'), record(today, '00:00', 420, 'other', 'sleep')]
  const file = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const bytes = JSON.stringify(state, null, 2)
  await writeFile(file, bytes)
  await openPlanner(page, vault, 'en', at(today, '10:00'))
  const show = async date => {
    await page.locator('[data-op-focus="date"]').click()
    await page.locator('.op-calendar [data-day="' + date + '"]').click()
    await openHistoryTimeline(page)
  }
  const history = async date => {
    await show(date)
    return { metrics: await page.evaluate(historyMetrics), ...await page.evaluate(() => ({
      result: document.querySelector('.op-history-summary .op-remaining')?.innerText ?? null,
      goal: document.querySelector('.op-goal-label')?.textContent ?? null,
      line: document.querySelector('.op-curve-goal')?.getAttribute('y1') ?? null,
    })) }
  }
  const snapshots = []
  for (const [date, focus, count, result] of [
    [below, '1h 15m', 3, 'Below plan by 45m'], [exact, '2h', 1, 'Plan met'],
    [over, '2h 15m', 1, 'Over plan by 15m'], [missing, '35m', 1, null],
  ]) {
    const snapshot = await history(date)
    snapshots.push([date, snapshot])
    const known = [focus.replace(' ', ''), count === 1 ? '1 Pomodoro' : '3 Pomodoros']
    assert.deepEqual(snapshot.metrics, date === missing ? known : [...known, '/ 2h'])
    assert.equal(snapshot.result, result)
    assert.equal(snapshot.goal, date === missing ? null : 'Goal 2h')
    assert.equal(snapshot.line === null, date === missing)
    assert.equal(await page.$('.op-timeline .op-focus-summary'), null)
    if (result) {
      const root = await page.$('.op-history-summary')
      const tree = await page.accessibility.snapshot({ root, interestingOnly: false })
      assert.ok(JSON.stringify(tree).includes('"name":"' + result + '"'), result + ' in the accessibility tree')
    }
  }
  await show(below)
  await page.setViewport({ width: 1400, height: 1000 })
  for (const width of [1024, 360]) {
    await page.$eval('.op-view', (pane, width) => { pane.style.width = width + 'px'; pane.scrollTop = 0 }, width)
    const layout = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.onResize()
      const pane = document.querySelector('.op-view').getBoundingClientRect()
      const summary = document.querySelector('.op-history-summary')
      const above = document.createRange()
      above.setStartBefore(summary)
      above.setEndBefore(document.querySelector('.op-focus-curve'))
      const bounds = summary.getBoundingClientRect()
      return {
        width: pane.width, totals: above.toString().split('1h15m').length - 1,
        timelineNext: summary.nextElementSibling.nextElementSibling.matches('.op-timeline'),
        readable: [...summary.querySelector('.op-summary-figure').children].every(el => {
          const range = document.createRange()
          range.selectNodeContents(el)
          const text = range.getBoundingClientRect()
          return el.checkVisibility() && text.width > 0 && text.left >= bounds.left && text.right <= bounds.right &&
            text.left >= pane.left && text.right <= pane.right && el.scrollWidth <= el.clientWidth + 1
        }),
      }
    })
    assert.deepEqual(layout, { width, totals: 1, timelineNext: true, readable: true })
    if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
      const clip = await page.evaluate(() => {
        const top = document.querySelector('.op-toolbar').getBoundingClientRect()
        const bottom = document.querySelector('.op-curve-frame').getBoundingClientRect().bottom
        return { x: top.left, y: top.top, width: top.width, height: bottom - top.top }
      })
      await page.screenshot({ clip, path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'history-summary-' + width + '.png') })
    }
    // The seven-day comparison now precedes the selected day's summary in the tab order.
    await page.focus('.op-week-days button:last-child')
    await page.keyboard.press('Tab')
    assert.ok(await page.evaluate(() => document.activeElement.matches('[data-history-day] summary')))
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement.textContent), '09:30–09:40')
    await page.keyboard.press('Enter')
    assert.equal(await page.evaluate(() => document.activeElement.closest('.op-record-gap')?.querySelector('.op-record-time').textContent), '09:30–09:40')
    await page.focus('[data-history-day] summary')
    await page.keyboard.press('Space')
  }
  assert.equal(await readFile(file, 'utf8'), bytes)
  await page.locator('[data-op-focus="today"]').click()
  const edit = { type: 'save-plan', day: today, basis: planBasis(state, today), rows: [{ ...state.tasks[0], estimate: 90 }] }
  assert.ok(await page.evaluate(action => app.plugins.plugins['open-pomodoro'].act(action), edit))
  for (const [date, snapshot] of snapshots) assert.deepEqual(await history(date), snapshot)
  await page.locator('[data-op-focus="today"]').click()
  const tick = time => page.evaluate(stamp => {
    window.plannerTestTime = stamp
    app.plugins.plugins['open-pomodoro'].tick()
  }, at(today, time))
  await page.locator('[data-op-focus="now-main"]').click()
  const live = '[data-op-focus^="strip-timer-"][data-kind="focus"]'
  await page.waitForSelector(live)
  await tick('10:10')
  assert.match(await page.$eval(live, el => el.getAttribute('aria-label')), /10:00–10:10/)
  await tick('10:25')
  await page.locator('[data-op-focus="now-main"]').click()
  await page.waitForFunction(() => document.querySelector('.op-summary-total')?.textContent === '25m')
  assert.equal(await page.$eval('.op-goal-progress', el => el.getAttribute('aria-valuemax')), '90')
  // The 7-day average at 10:25 is 265 minutes over 7 days by clock time. A saved wake alignment (the 19th woke an hour
  // earlier) no longer changes it.
  for (const [mode, pace] of [['wake', '12m'], ['clock', '12m']]) {
    await page.evaluate(value => app.plugins.plugins['open-pomodoro'].act({ type: 'set-best-alignment', value }), mode)
    await page.waitForFunction(value => app.plugins.plugins['open-pomodoro'].store.state.settings.bestAlignment === value, {}, mode)
    await page.waitForFunction(pace => document.querySelector('.op-average-tip > span')?.textContent === 'By 10:25 · ' + pace + ' behind', {}, pace)
  }
})

test('same-day and overnight legacy cutoffs close today and lock the day', async t => {
  const { page, vault } = await openTestVault(t)
  const prior = shiftDay(day, -1)
  const sameDay = shiftDay(day, 1)
  const stamp = (day, time) => Date.parse(day + 'T' + time + ':00Z')
  const { focusHoursChanges, ...legacy } = readabilityFixture()
  legacy.version = 7
  legacy.stops = { [prior]: stamp(day, '01:00'), [sameDay]: stamp(sameDay, '22:30') }
  const path = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const bytes = JSON.stringify(legacy)
  await writeFile(path, bytes)
  await openPlanner(page, vault, 'zh', stamp(day, '00:30'))
  const upgraded = await readFile(path, 'utf8')
  assert.deepEqual(JSON.parse(upgraded), readPlan(legacy))
  const tick = stamp => page.evaluate(stamp => {
    window.plannerTestTime = stamp
    app.plugins.plugins['open-pomodoro'].tick()
  }, stamp)
  // Today carries no cutoff chip: the timer card closes at the cutoff, and only a locked day names when it ended.
  const face = () => page.$eval('.op-now', el => el.dataset.face)
  assert.equal(await page.$('.op-cutoff'), null)
  assert.notEqual(await face(), 'closed')
  // At 00:30 the overnight cutoff has not passed, so the earlier plan is still today's and takes new records.
  assert.ok(await page.$('.op-timeline .op-add-record'))
  await tick(stamp(day, '01:01'))
  await page.click('[data-op-focus="previous-day"]')
  // Past 01:00 that day is locked and takes no new records; a day with records shows no cutoff chip either.
  await page.waitForSelector('.op-history-summary')
  assert.equal(await page.$('.op-timeline .op-add-record'), null)
  assert.equal(await page.$('.op-cutoff'), null)
  await page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(null))
  assert.equal(await page.$('.op-cutoff'), null)
  await tick(stamp(sameDay, '20:00'))
  assert.notEqual(await face(), 'closed')
  await tick(stamp(sameDay, '22:31'))
  await page.waitForFunction(() => document.querySelector('.op-now')?.dataset.face === 'closed')
  assert.equal(await page.$('.op-cutoff'), null)
  assert.equal(await readFile(path, 'utf8'), upgraded)
  await tick(stamp(day, '15:00'))
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].act({ type: 'set-best-alignment', value: 'clock' }))
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.settings.bestAlignment === 'clock')
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { ...JSON.parse(upgraded), settings: { ...JSON.parse(upgraded).settings, bestAlignment: 'clock' } })
})

test('a saved wake alignment no longer moves the average curve, cursor or pace', async t => {
  const desktop = await openTestVault(t)
  const { vault } = desktop
  let page = desktop.page
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  const yesterday = '2026-11-27'
  const at = (date, time) => Date.parse(date + 'T' + time + ':00Z')
  const sleep = (date, wake) => ({ ...state.records[0], kind: 'other', type: 'sleep', id: date, planned: null, start: at(date, '00:00'), end: at(date, wake) })
  const currentSleep = sleep(day, '07:00'), priorSleep = sleep(yesterday, '06:00')
  state.records = [currentSleep, priorSleep, { ...state.records[0], start: at(yesterday, '14:00'), end: at(yesterday, '15:00') }]
  await page.evaluate(measure, state)
  await page.evaluate(state => app.plugins.plugins['open-pomodoro'].saveData(state), state)
  // The timeline has no alignment switch; the setting can still be stored by older versions.
  const align = value => page.evaluate(value => app.plugins.plugins['open-pomodoro'].act({ type: 'set-best-alignment', value }), value)
  const sample = async () => {
    await page.$eval('.op-focus-curve', svg => svg.focus({ preventScroll: true }))
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowRight')
    return page.evaluate(() => ({
      startMinute: (() => {
        const grid = document.querySelector('.op-curve-grid')
        const start = Number(document.querySelector('.op-curve-best').getAttribute('d').split(' L')[1].split(',')[0])
        return Math.round(1440 * (start - grid.x1.baseVal.value) / (grid.x2.baseVal.value - grid.x1.baseVal.value))
      })(),
      best: document.querySelector('.op-tip-best strong').textContent,
      delta: document.querySelector('.op-tip-delta').textContent, pace: document.querySelector('.op-average-tip > span').textContent,
    }))
  }
  // By clock, yesterday's 14:00–15:00 hour is all done by 15:00: 60 minutes over 7 days is 8 minutes.
  const clock = await sample()
  assert.equal(clock.best, '8m')
  assert.equal(clock.delta, '8m behind the best 7-day average')
  assert.equal(clock.pace, 'By 15:00 · 8m behind')
  // A saved wake alignment from an older version is kept but no longer shifts the average, even after a restart.
  await align('wake')
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.settings.bestAlignment === 'wake')
  page = await desktop.restart()
  await openPlanner(page, vault, 'en', now)
  assert.equal(clock.startMinute, 14 * 60)
  assert.deepEqual(await sample(), clock)
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.settings.bestAlignment), 'wake')
})

test('the interval advances until the first timer starts, with a combined marker at wake time', async t => {
  const { page, vault } = await openTestVault(t)
  const at = time => Date.parse(day + 'T' + time + ':00Z')
  await openPlanner(page, vault, 'zh', at('08:30'))
  const state = fixture('ready')
  state.records = [{ ...state.records[0], kind: 'other', type: 'sleep', id: 'sleep', planned: null, start: at('00:21'), end: at('07:17') }]
  await page.evaluate(measure, state)
  // The wake-to-first-focus interval is spoken in the chart's label and drawn as a span with its length.
  const legend = () => page.$eval('.op-focus-curve', svg => svg.getAttribute('aria-label'))
  const spans = () => page.$$eval('.op-duration-label', els => els.map(el => el.textContent))
  assert.match(await legend(), /已 1h 13m · 进行中（07:17–08:30）/)
  assert.deepEqual(await spans(), ['6h 56m', '1h 13m'])
  await page.evaluate(stamp => {
    window.plannerTestTime = stamp
    app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.paintTimer(stamp)
  }, at('08:31'))
  assert.match(await legend(), /已 1h 14m · 进行中（07:17–08:31）/)
  assert.deepEqual(await spans(), ['6h 56m', '1h 14m'])
  state.timer = { kind: 'focus', id: 'live', planned: 25, taskId: null, title: '', startedAt: at('08:31') }
  await page.evaluate(measure, state)
  assert.match(await legend(), /首个专注 08:31，间隔 1h 14m/)
  assert.deepEqual(await spans(), ['6h 56m', '1h 14m'])
  assert.ok(await page.$('.op-mark-first'))
  state.timer.startedAt = at('07:17')
  await page.evaluate(measure, state)
  assert.match(await legend(), /首个专注 07:17，间隔 0m/)
  assert.deepEqual(await spans(), ['6h 56m'])
  assert.equal(await page.$('.op-mark-first, .op-arrow-focus'), null)
  const live = '.op-activity-segment[data-kind="focus"]'
  const width = await page.$eval(live, el => el.width.baseVal.value)
  await page.evaluate(stamp => {
    window.plannerTestTime = stamp
    app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.paintTimer(stamp)
  }, at('08:32'))
  assert.ok(await page.$eval(live, el => el.width.baseVal.value) > width)
})

test('the strip and curve keep an owned focus record after a time zone change', async t => {
  const { page, vault } = await openTestVault(t)
  const date = '2026-12-01', stamp = Date.parse(date + 'T18:00Z')
  await openPlanner(page, vault, 'en', stamp)
  const state = fixture('ready')
  state.records = [{ ...state.records[0], planDay: date, start: Date.parse(date + 'T02:00Z'), end: Date.parse(date + 'T04:00Z') }]
  await page.evaluate(measure, state)
  for (const [zone, range] of [['UTC', '02:00–04:00'], ['America/Los_Angeles', 'Previous day 18:00–Previous day 20:00']]) {
    await page.evaluate(zone => app.plugins.plugins['open-pomodoro'].run({ type: 'settings', value: { timeZone: zone } }), zone)
    assert.equal(await page.$eval('.op-record[data-kind="focus"] .op-record-time', el => el.textContent), range)
    const segment = await page.$('.op-activity-segment[data-kind="focus"]')
    assert.ok(segment, 'the recorded interval should also be visible in ' + zone)
    assert.ok(await segment.evaluate(el => el.width.baseVal.value > 0 && el.getAttribute('aria-label').includes(el.closest('.op-timeline').querySelector('.op-record[data-kind="focus"] .op-record-time').textContent)))
    const rise = await page.$eval('.op-curve-line', path => {
      const points = path.getAttribute('d').slice(1).split(' L').map(p => p.split(',').map(Number))
      return points[0][1] > points[1][1] && points[0][0] < points[1][0]
    })
    assert.equal(rise, true)
  }
})

test('the running strip follows its owning day beyond midnight', async t => {
  const { page, vault } = await openTestVault(t)
  const date = '2026-12-01', stamp = Date.parse('2026-12-02T00:05Z')
  await openPlanner(page, vault, 'en', stamp)
  const state = fixture('focus')
  state.records = [{ ...state.records[0], kind: 'other', type: 'sleep', planned: null,
    start: Date.parse(date + 'T00:00Z'), end: Date.parse(date + 'T07:00Z') }]
  state.timer = { ...state.timer, planDay: date, startedAt: Date.parse(date + 'T23:55Z'), planned: 25 }
  await page.evaluate(measure, state)
  assert.equal(await page.$eval('.op-summary-total', el => el.textContent), '0m', 'yesterday owns the open focus')
  await page.evaluate(date => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(date), date)
  const selector = '.op-activity-segment[data-kind="focus"]'
  assert.ok(await page.$('.op-mark-first'), 'the open focus is the first focus of yesterday')
  assert.ok(await page.$(selector), 'the timer belongs to yesterday’s strip')
  for (const minute of [5, 6]) {
    await page.evaluate(time => {
      window.plannerTestTime = time
      app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.paintTimer(time)
    }, stamp + (minute - 5) * MINUTE)
    const segment = await page.$eval(selector, el => ({ label: el.getAttribute('aria-label'), width: el.width.baseVal.value }))
    assert.ok(segment.label.includes('23:55–Next day 00:0' + minute) && segment.width > 0)
    assert.ok(await page.$eval('.op-focus-curve', (svg, minute) => Number(svg.getAttribute('aria-valuemax')) >= 1440 + minute, minute))
    assert.equal(await page.$('.op-mark-now'), null)
  }
  await page.$eval(selector, el => el.focus())
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'running-timer-' + state.timer.id)
})

test('keyboard focus stays on the same activity when a timer enters overtime', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('focus')
  state.records = [{ ...state.records[0], id: 'meal', kind: 'other', type: 'meal', planned: null }]
  state.timer.startedAt = now - 24 * MINUTE
  state.timer.planned = 25
  await page.evaluate(measure, state)
  const meal = '.op-activity-segment[data-activity="meal"]'
  await focusWindow(page)
  await page.$eval(meal, el => el.focus({ preventScroll: true }))
  assert.ok(await page.$eval(meal, el => el === document.activeElement))
  await page.evaluate(time => { window.plannerTestTime = time; app.plugins.plugins['open-pomodoro'].tick() }, now + 2 * MINUTE)
  await page.waitForFunction(() => document.querySelector('.op-phase')?.textContent === 'Overtime')
  assert.ok(await page.$eval(meal, el => el === document.activeElement), 'overtime redraw lost the focused meal')
  await page.keyboard.press('Tab')
  assert.ok(await page.evaluate(() => document.activeElement.matches('.op-activity-segment')))
  await page.keyboard.down('Shift')
  await page.keyboard.press('Tab')
  await page.keyboard.up('Shift')
  await page.keyboard.press('Enter')
  assert.ok(await page.evaluate(() => document.activeElement.matches('.op-record[data-activity="meal"]')))
})

test('the missing sleep slot opens the selected day until its plan is locked', async t => {
  const { page, vault } = await openTestVault(t)
  const date = '2026-12-01'
  const stamp = Date.parse(date + 'T19:00:00Z')
  await openPlanner(page, vault, 'zh', stamp)
  const state = emptyPlan()
  state.settings = { ...state.settings, timeZone: 'UTC' }
  // A day with activity still has a timeline and its missing-sleep legend after it locks.
  state.records = [{ id: 'break', kind: 'break', type: null, start: stamp - 5 * MINUTE, end: stamp,
    planned: null, title: '', taskId: null }]
  state.stops[date] = stamp + 60 * MINUTE
  await page.evaluate(measure, state)
  // Missing sleep sits at the top of the record list; on an open day it is a button that logs it.
  const slot = '.op-records .op-sleep-slot'
  await page.focus(slot + ' [data-op-focus="sleep-' + date + '"]')
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.op-sleep-times input[readonly]', el => el.value), date)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-sleep-times', { hidden: true })
  await page.evaluate(({ date, stamp }) => {
    window.plannerTestTime = stamp + 24 * 60 * 60000
    app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(date)
  }, { date, stamp })
  await openHistoryTimeline(page)
  // Once the day is locked the slot is plain text.
  assert.equal(await page.$(slot + ' :is(button, a, [tabindex])'), null)
  assert.match(await page.$eval(slot, el => el.textContent), /未记录睡眠/)
  assert.match(await page.$eval('.op-focus-curve', el => el.getAttribute('aria-label')), /未记录睡眠，当天计划已锁定/)
  await page.click(slot)
  assert.equal(await page.$('.op-sleep-times'), null)
})

test('the focus button shows whole elapsed minutes in the saved record before and after the bell', async t => {
  const { page, vault } = await openTestVault(t)
  const at = clock => Date.parse(day + 'T' + clock + 'Z')
  await openPlanner(page, vault, 'en', at('09:15:29.999'))
  const state = fixture('focus')
  state.records = []
  state.timer.startedAt = at('09:00:30')
  state.timer.planned = 25
  // Before 15 minutes the main button waits to record and the round can only be discarded.
  const initial = await page.evaluate(measure, state)
  assert.deepEqual(initial.actions, ['Record after 15m', 'Discard'])
  assert.equal(initial.firstDisabled, true)
  const labelAt = clock => page.evaluate(time => {
    window.plannerTestTime = time
    app.plugins.plugins['open-pomodoro'].tick()
    return document.querySelector('.op-now-actions button').textContent
  }, at(clock))
  async function finishAndCheckRecord(finish) {
    const label = await labelAt(finish)
    await page.click('.op-now-actions button')
    const duration = await page.waitForSelector('[data-op-focus="timeline-record-focus"] .op-record-length')
    const record = await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.records.find(r => r.id === 'focus'))
    assert.deepEqual([record.start, record.end], [state.timer.startedAt, at(finish)])
    const minutes = Math.floor((record.end - record.start) / MINUTE)
    assert.equal(label, `Record ${minutes}m & rest`)
    // Both finishes cross one more wall-clock minute than the number of whole minutes elapsed.
    assert.equal(await duration.evaluate(el => el.textContent), (minutes + 1) + 'm')
  }
  assert.equal(await labelAt('09:15:30'), 'Record 15m & rest')
  await finishAndCheckRecord('09:16:10')

  await page.evaluate(measure, state)
  assert.equal(await labelAt('09:25:30'), 'Record 25m & rest')
  assert.equal(await labelAt('09:26:29.999'), 'Record 25m & rest')
  assert.equal(await labelAt('09:26:30'), 'Record 26m & rest')
  await finishAndCheckRecord('09:27:10')
})

test('overtime commands keep the full focus and the menu can record just the planned time', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  // The desktop-native menu lives outside the renderer that Puppeteer can inspect.
  await page.evaluate(() => app.vault.setConfig('nativeMenus', false))
  const state = fixture('focus overtime')
  for (const choice of ['stop-focus', 'start-break', 'planned']) {
    await page.evaluate(measure, state)
    if (choice === 'planned') {
      await page.click('.op-record-options')
      const item = await page.waitForSelector('.menu .menu-item:not(.is-label)')
      assert.equal((await item.evaluate(el => el.textContent)).trim(), 'Record only 60m & rest')
      await item.click()
    } else {
      await page.evaluate(id => app.commands.executeCommandById('open-pomodoro:' + id), choice)
    }
    await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.timer?.kind === 'break')
    const result = await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state)
    const record = result.records.find(row => row.id === state.timer.id)
    assert.equal(record.end - record.start, (choice === 'planned' ? 60 : 62) * MINUTE, choice)
    assert.equal(result.timer.startedAt, now)
    assert.equal(result.timer.planned, state.settings.shortBreak)
  }
})

async function laterMenuAction(page, id, label) {
  await page.click('[data-op-focus="later-menu-' + id + '"]')
  const action = await page.waitForSelector('.menu-item ::-p-text(' + label + ')')
  await action.click()
}

test('timeline edits and Later deletions keep the scrolled pane in place', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  await page.setViewport({ width: 1024, height: 900 })
  const state = fixture('ready')
  const start = now - 400 * MINUTE
  state.records = Array.from({ length: 50 }, (_, i) => ({
    ...state.records[0], id: 'row-' + i, start: start + i * 8 * MINUTE, end: start + (i + 1) * 8 * MINUTE,
    kind: 'other', type: 'meal', planned: null, taskId: null, title: '',
  }))
  state.later = Array.from({ length: 60 }, (_, i) => ({ id: String(i), text: 'Later ' + i, state: 'open' }))
  await page.evaluate(measure, state)
  const form = '.op-record-form'
  const view = '.op-view'
  const scroll = (selector = view) => page.$eval(selector, el => el.scrollTop)
  const maxScroll = selector => page.$eval(selector, el => el.scrollHeight - el.clientHeight)
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const center = selector => page.$eval(selector, el => el.scrollIntoView({ block: 'center' }))
  const active = () => page.evaluate(() => document.activeElement.dataset.opFocus)
  const unchanged = async (before, selector = view) => {
    await settle()
    const expected = Math.min(before, await maxScroll(selector))
    assert.ok(Math.abs(await scroll(selector) - expected) <= 1, selector + ' should stay at ' + expected + ', got ' + await scroll(selector))
  }
  for (const [id, action] of [[30, 'cancel'], [30, 'save'], [30, 'delete'], [49, 'delete']]) {
    const key = 'record-row-' + id
    const edit = '[data-op-focus="' + key + '"]'
    await center(edit)
    const beforeOpen = await scroll()
    await page.click(edit)
    await waitForEditor(page)
    if (id === 30) await unchanged(beforeOpen)
    const memo = form + ' textarea'
    await page.type(memo, 'draft')
    const beforeRefresh = await scroll()
    await page.evaluate(() => window.app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.render())
    await unchanged(beforeRefresh)
    assert.equal(await page.$eval(memo, el => el === document.activeElement && el.value.endsWith('draft')), true)
    const button = form + (action === 'delete' ? ' .op-form-remove' : action === 'save' ? ' .mod-cta' : ' .modal-button-container button:nth-last-child(2)')
    await center(button)
    const beforeClose = await scroll()
    assert.ok(beforeClose > 500)
    await page.click(button)
    if (action === 'delete') {
      await page.waitForSelector('.modal .mod-warning')
      await unchanged(beforeClose)
      if (id === 30) {
        await page.click('.modal .modal-button-container button:first-child')
        await page.waitForSelector('.modal .mod-warning', { hidden: true })
        await unchanged(beforeClose)
        assert.ok(await page.$(form))
        assert.equal(await page.$eval(button, el => el === document.activeElement), true)
        await page.click(button)
      }
      await page.click('.modal .mod-warning')
    }
    await page.waitForSelector(form, { hidden: true })
    await unchanged(beforeClose)
    if (action === 'delete') {
      assert.equal(await page.$(edit), null)
      assert.equal(await active(), id === 49 ? 'record-row-48' : 'gap-actions-' + (start + id * 8 * MINUTE))
    } else assert.equal(await active(), key)
  }
  const anchor = '[data-op-focus="record-row-35"]'
  await page.$eval(anchor, el => el.closest('li').scrollIntoView({ block: 'start' }))
  const rowTop = () => page.$eval(anchor, el => el.getBoundingClientRect().top)
  const y = await rowTop()
  await page.evaluate(async () => {
    const { store } = window.app.plugins.plugins['open-pomodoro']
    const records = store.state.records.filter(row => !['row-6', 'row-7', 'row-8'].includes(row.id))
    await store.replace({ ...store.state, records })
  })
  await settle()
  assert.ok(Math.abs(await rowTop() - y) <= 1, 'updates above the viewport should keep the visible record in place')
  await page.click('.op-later-toggle')
  const panel = '.op-later-body'
  const last = panel + ' li:last-child [aria-haspopup]'
  await center(last)
  const bottom = await scroll(panel)
  await laterMenuAction(page, '59', 'Delete')
  await page.waitForSelector('[data-op-focus="later-undo"]')
  await unchanged(bottom, panel)
  await page.click('[data-op-focus="later-undo"]')
  await page.waitForFunction(() => document.querySelectorAll('.op-later-list li').length === 60)
  const remove = panel + ' li:nth-child(40) [aria-haspopup]'
  await center(remove)
  const beforeDelete = await scroll(panel)
  assert.ok(beforeDelete > 0)
  await laterMenuAction(page, '39', 'Delete')
  await page.waitForFunction(() => document.querySelectorAll('.op-later-list li').length === 59)
  await unchanged(beforeDelete, panel)
  assert.equal(await active(), 'later-menu-40')
})

test('Later keeps quick entry below the checklist in wide and narrow panes', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  state.later = ['dp 学习', 'backtracking 学习'].map((text, i) => ({ id: String(i), text, state: 'open' }))
  await page.evaluate(measure, state)
  await page.click('.op-later-toggle')
  await motionSettled(page)
  for (const width of [1512, 360]) {
    await page.setViewport({ width, height: 949 })
    const layout = await page.$eval('.op-later', panel => {
      const header = panel.querySelector('.op-later-header')
      const list = panel.querySelector('ul')
      const form = panel.querySelector('form')
      return {
        count: header.querySelector('.op-count').textContent,
        actions: [...list.children].map(row => row.querySelectorAll('button').length),
        fits: panel.scrollWidth <= panel.clientWidth && panel.getBoundingClientRect().right <= window.innerWidth,
        ordered: header.getBoundingClientRect().bottom <= list.getBoundingClientRect().top
          && list.getBoundingClientRect().bottom <= form.getBoundingClientRect().top,
      }
    })
    assert.deepEqual(layout, { count: '2', actions: [2, 2], fits: true, ordered: true })
    if (width === 1512 && process.env.OPENPOMODORO_LATER_POPOVER_SCREENSHOT)
      await (await page.$('.op-later')).screenshot({ path: process.env.OPENPOMODORO_LATER_POPOVER_SCREENSHOT })
  }
  await page.type('[data-op-focus="later-add"]', '明天复习')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.op-later-header .op-count')?.textContent === '3')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-later', { hidden: true })
  assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'later')
})

test('open Later notes can be edited in place after an upgrade', async t => {
  const { page, vault } = await openTestVault(t)
  const pluginDir = join(vault, '.obsidian', 'plugins', 'open-pomodoro')
  const state = fixture('ready')
  state.settings.goalHours = 6
  state.goalHoursByDay = { [day]: 6 }
  const long = [
    'Plan the book club discussion for Saturday. Bring the paperback, the notes from last month,',
    'and a few questions about the ending. Ask the group which chapter they want to revisit,',
    'leave time for everyone to recommend a book, and write down the title we choose',
    'so the library can set aside enough copies for our next meeting.',
  ].join(' ')
  assert.ok(long.length > 300)
  state.later = [
    { id: 'first', text: 'Buy mlik', state: 'open' },
    { id: 'neighbor', text: 'Call dentist', state: 'open' },
    { id: 'archived', text: 'Finished chapter 2', state: 'done' },
    { id: 'long', text: long, state: 'open' },
  ]
  const toggle = '.op-later-toggle'
  const input = '.op-later-editor textarea'
  const key = id => '[data-op-focus="' + id + '"]'
  const rows = () => page.$$eval('.op-later-list li > span', spans => spans.map(span => span.textContent))
  const stored = async () => JSON.parse(await readFile(join(pluginDir, 'data.json'), 'utf8'))
  const checkRows = async expected => {
    await motionSettled(page)
    assert.deepEqual(await rows(), expected.filter(row => row.state === 'open').map(row => row.text))
    assert.deepEqual((await stored()).later, expected)
  }
  const edit = async (id, from, to) => {
    await laterMenuAction(page, id, 'Edit')
    await motionSettled(page)
    assert.equal(await page.$eval(input, el => el.value), from)
    await page.keyboard.type(to)
  }

  // The upgrade run launches the previous build via OPENPOMODORO_ASSET_DIR.
  await openPlanner(page, vault, 'en', now)
  await page.evaluate(measure, state)
  await page.evaluate(async state => {
    const plugin = app.plugins.plugins['open-pomodoro']
    await plugin.saveData(state)
    await plugin.run({ type: 'start-break', id: 'existing-break' })
  }, state)
  await page.click(toggle)
  await checkRows(state.later)
  // Starting a device-local break can leave the legacy file untouched until the first shared edit.
  const before = readPlan(await stored())
  await page.evaluate(() => app.plugins.disablePlugin('open-pomodoro'))
  for (const file of ['main.js', 'styles.css', 'manifest.json']) await copyFile(join('dist', file), join(pluginDir, file))
  await openPlanner(page, vault, 'en', now)
  await page.click(toggle)
  await checkRows(state.later)
  await edit('first', 'Buy mlik', 'Buy milk')
  if (process.env.OPENPOMODORO_LATER_SCREENSHOT) {
    await (await page.$('.op-later')).screenshot({ path: process.env.OPENPOMODORO_LATER_SCREENSHOT })
  }
  await page.click(key('later-save-first'))
  await page.waitForSelector(input, { hidden: true })
  const expected = state.later.map(row => row.id === 'first' ? { ...row, text: 'Buy milk' } : row)
  await checkRows(expected)
  await edit('first', 'Buy milk', 'Buy oat milk')
  await page.click('.op-later-editor ::-p-aria(Cancel)')
  await checkRows(expected)

  await edit('first', 'Buy milk', 'Unsaved draft')
  const ime = await page.createCDPSession()
  await ime.send('Input.imeSetComposition', { text: '字', selectionStart: 1, selectionEnd: 1 })
  await page.$eval(input, el => el.addEventListener('keydown', event => {
    el.dataset.composingEscape = String(event.key === 'Escape' && event.isTrusted && event.isComposing)
  }, { once: true }))
  await page.keyboard.press('Escape')
  assert.equal(await page.$eval(toggle, el => el.getAttribute('aria-expanded')), 'true')
  assert.equal(await page.$eval(input, el => el.dataset.composingEscape), 'true')
  // End any remaining preedit, then check the text typed before composition began.
  await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  assert.equal(await page.$eval(input, el => el.value), 'Unsaved draft')
  await page.keyboard.press('Escape')
  await motionSettled(page)
  assert.equal(await page.$(input), null)
  await checkRows(expected)
  await ime.detach()
  await page.evaluate(() => app.workspace.detachLeavesOfType('open-pomodoro-plan'))
  await page.waitForSelector('.op-view', { hidden: true })
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].open())
  await page.click(toggle)
  await checkRows(expected)
  await openPlanner(page, vault, 'en', now)
  await page.click(toggle)
  await checkRows(expected)

  await laterMenuAction(page, 'long', 'Edit')
  await motionSettled(page)
  assert.equal(await page.$eval(input, el => el.value), long)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.type(' Revised.')
  await page.click(key('later-save-long'))
  await page.waitForSelector(input, { hidden: true })
  expected[3] = { ...expected[3], text: long + ' Revised.' }
  await checkRows(expected)

  await edit('first', 'Buy milk', 'Stale draft')
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].run({
    type: 'edit-park', id: 'first', expected: 'Buy milk', text: 'Newer wording',
  }))
  await motionSettled(page)
  assert.equal(await page.$eval(input, el => el.value), 'Stale draft', 'a redraw keeps the open draft')
  await page.click(key('later-save-first'))
  await page.waitForFunction(() => [...document.querySelectorAll('.notice')].some(el => el.textContent.includes('This note has changed.')))
  await page.focus(input)
  await page.keyboard.press('Escape')
  expected[0] = { ...expected[0], text: 'Newer wording' }
  await checkRows(expected)

  await edit('first', 'Newer wording', 'Another stale draft')
  // Queue a close immediately before the editor's save to exercise the race at dispatch.
  await page.evaluate(async () => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const closed = plugin.run({ type: 'park-state', id: 'first', expected: 'open', value: 'done' })
    document.querySelector('[data-op-focus="later-save-first"]').click()
    await closed
    await plugin.store.dispatch()
  })
  expected[0] = { ...expected[0], state: 'done' }
  await checkRows(expected)
  assert.deepEqual(await stored(), { ...before, later: expected })
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.timer.id), 'existing-break')
})

test('delayed Later writes preserve the selected text and window, or hand off keyboard focus', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  state.later = ['A', 'B'].map(id => ({ id, text: id, state: 'open' }))
  await page.evaluate(measure, state)
  const key = id => '[data-op-focus="' + id + '"]'
  const input = key('later-add')
  const active = target => target.evaluate(() => document.activeElement.dataset.opFocus)
  async function startWrite(target, id) {
    await page.evaluate(() => {
      const plugin = app.plugins.plugins['open-pomodoro']
      const save = plugin.saveData.bind(plugin)
      plugin.saveData = async data => {
        plugin.saveData = save
        await new Promise(resolve => { window.resumeLaterSave = resolve })
        await save(data)
      }
    })
    await target.focus(key(id))
    await target.keyboard.press('Enter')
    await page.waitForFunction(() => typeof window.resumeLaterSave === 'function')
  }
  async function finishWrite(id, expected) {
    await page.evaluate(() => { window.resumeLaterSave(); delete window.resumeLaterSave })
    await page.waitForFunction((id, expected) =>
      app.plugins.plugins['open-pomodoro'].store.state.later.find(note => note.id === id)?.state === expected, {}, id, expected)
  }

  await page.click(key('later'))
  await startWrite(page, 'later-done-A')
  await page.click(input)
  await page.keyboard.type('save some text')
  await page.$eval(input, el => el.setSelectionRange(5, 9, 'backward'))
  await finishWrite('A', 'done')
  assert.equal(await active(page), 'later-add')
  assert.deepEqual(await page.$eval(input, el => [el.value, el.selectionStart, el.selectionEnd, el.selectionDirection]),
    ['save some text', 5, 9, 'backward'])
  await page.keyboard.type('this')
  assert.equal(await page.$eval(input, el => el.value), 'save this text')

  await startWrite(page, 'later-undo')
  await finishWrite('A', 'open')
  assert.equal(await active(page), 'later-done-A')
  await startWrite(page, 'later-done-A')
  await finishWrite('A', 'done')
  assert.equal(await active(page), 'later-done-B')
  await startWrite(page, 'later-done-B')
  await finishWrite('B', 'done')
  assert.equal(await active(page), 'later-undo')

  const existing = new Set(page.browser().targets())
  const newWindow = page.browser().waitForTarget(target => target.type() === 'page' && !existing.has(target))
  await page.evaluate(() => app.workspace.getLeaf('window').setViewState({ type: 'open-pomodoro-plan', active: true }))
  const popout = await (await newWindow).page()
  await popout.waitForSelector(key('later'))
  await popout.click(key('later'))
  // Both planners redraw for each write. Only the user's chosen window should receive the next key.
  for (const [source, destination, action, expected] of [
    [page, popout, 'later-undo', 'open'],
    [popout, page, 'later-done-B', 'done'],
  ]) {
    await focusWindow(source, destination)
    await startWrite(source, action)
    await source.click(input)
    await source.keyboard.press('End')
    await source.keyboard.type('word')
    const draft = await source.$eval(input, el => {
      el.setSelectionRange(el.value.length - 4, el.value.length, 'backward')
      return el.value
    })
    await focusWindow(destination, source)
    await destination.click(input)
    await destination.keyboard.type('12')
    await destination.keyboard.press('ArrowLeft')
    const before = await destination.$eval(input, el => [el.value, el.selectionStart])
    assert.equal(await source.evaluate(() => document.hasFocus()), false)
    assert.equal(await active(source), 'later-add')
    await finishWrite('B', expected)
    assert.equal(await source.evaluate(() => document.hasFocus()), false)
    assert.equal(await destination.evaluate(() => document.hasFocus()), true)
    assert.equal(await active(destination), 'later-add')
    await destination.keyboard.type('x')
    assert.equal(await destination.$eval(input, el => el.value), before[0].slice(0, before[1]) + 'x' + before[0].slice(before[1]))

    // Another redraw can occur while the old input is already gone. Return without clicking it.
    await page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan').forEach(leaf => leaf.view.render()))
    await focusWindow(source, destination)
    await source.keyboard.type('back')
    assert.equal(await source.$eval(input, el => el.value), draft.slice(0, -4) + 'back')
  }
})

test('pending plan, Later and time zone changes survive redraw, failure and retry', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  state.later = [{ id: 'note', text: 'Remember', state: 'open' }]
  await page.evaluate(measure, state)
  await page.evaluate(() => {
    // 1.9.10 opens Community plugins settings after granting trust in a new vault.
    if (app.setting.activeTab?.containerEl.isConnected) app.setting.close()
    window.uiCalls = []
    window.uiRejections = []
    window.addEventListener('unhandledrejection', event => window.uiRejections.push(String(event.reason)))
    const plugin = app.plugins.plugins['open-pomodoro']
    const act = plugin.act.bind(plugin)
    plugin.act = action => {
      window.uiCalls.push(action)
      const gate = new Promise(resolve => { window.finishUiWrite = resolve })
      window.uiWriteSettled = gate.then(result => {
        if (result === 'throw') throw new Error('Unexpected UI write failure')
        return result === 'save' && act(action)
      })
      return window.uiWriteSettled
    }
  })
  const calls = () => page.evaluate(() => window.uiCalls.length)
  const finish = async result => {
    await page.evaluate(async result => {
      window.finishUiWrite(result)
      await Promise.allSettled([window.uiWriteSettled])
    }, result)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  const redraw = () => page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.render())
  const key = id => '[data-op-focus="' + id + '"]'
  // Dispatch directly, including on newly rendered controls, to exercise the action guards.
  const press = id => page.$eval(key(id), el => el.click())
  const activate = async id => { await page.focus(key(id)); await page.keyboard.press('Enter') }
  const focused = () => page.evaluate(() => document.activeElement.dataset.opFocus)
  // Planned minutes are edited in the plan's edit mode; Enter commits the typed value.
  await activate('plan-edit')
  await page.waitForSelector(key('minutes-Reading'))
  await page.focus(key('minutes-Reading'))
  await page.$eval(key('minutes-Reading'), el => el.select())
  await page.keyboard.type('90')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.uiCalls.length > 0)
  await redraw()
  assert.equal(await calls(), 1)
  await finish('reject')
  // The inline minutes field shows the saved value again after a failed write; retrying means typing it again.
  assert.equal(await page.$eval(key('minutes-Reading'), el => [el.value, el.disabled].join()), '60,false')
  await page.focus(key('minutes-Reading'))
  await page.$eval(key('minutes-Reading'), el => el.select())
  await page.keyboard.type('90')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.uiCalls.length > 1)
  await press('later')
  await page.type(key('later-add'), 'keep typing')
  await redraw()
  await finish('save')
  await page.waitForSelector(key('minutes-Reading'))
  // A finished write must not pull focus back from the field the user moved to.
  assert.equal(await focused(), 'later-add')
  assert.equal(await page.$eval(key('later-add'), el => el.value), 'keep typing')
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.days['2026-11-28'].find(row => row.id === 'Reading').estimate), 90)

  // This regression also runs against released plugin assets with an inline Delete button.
  const inlineDelete = await page.$(key('later-dropped-note'))
  const deleteFocus = inlineDelete ? 'later-dropped-note' : 'later-menu-note'
  const remove = () => inlineDelete ? activate(deleteFocus) : laterMenuAction(page, 'note', 'Delete')
  await activate('later-done-note')
  await redraw()
  await remove()
  assert.equal(await calls(), 3)
  await finish('throw')
  const notices = await page.evaluate(() => Array.from(activeWindow.document.querySelectorAll('.notice'), el => el.textContent))
  assert.equal(notices.filter(text => text.includes('Unexpected UI write failure')).length, 1)
  await remove()
  await remove()
  assert.equal(await calls(), 4)
  await page.type(key('later-add'), ' after deleting')
  await finish('save')
  assert.equal(await focused(), 'later-add')
  await page.waitForSelector(key('later-undo'))
  await press('later-undo')
  await redraw()
  await press('later-undo')
  assert.equal(await calls(), 5)
  await finish('reject')
  await activate('later-undo')
  await finish('save')
  assert.equal(await focused(), deleteFocus)

  await activate('later-done-note')
  await finish('save')
  assert.equal(await focused(), 'later-undo')
  await activate('later-undo')
  await page.type(key('later-add'), ' after undoing')
  await redraw()
  await finish('save')
  assert.equal(await focused(), 'later-add')
  assert.equal(await page.$eval(key('later-add'), el => el.value), 'keep typing after deleting after undoing')

  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
  const settings = await moduleSettingsWindow(page)
  const zone = '.op-settings input[placeholder="' + await settings.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone) + '"]'
  const change = () => settings.$eval(zone, input => {
    input.value = 'Asia/Shanghai'
    input.dispatchEvent(new Event('change'))
  })
  await change()
  await page.evaluate(() => {
    const tab = app.setting.activeTab
    if (typeof tab.update === 'function') tab.update()
    else tab.display()
  })
  await settings.waitForSelector(zone)
  await change()
  assert.equal(await calls(), 9)
  assert.equal(await settings.$eval(zone, input => input.readOnly), true)
  await finish('throw')
  assert.deepEqual(await settings.$eval(zone, input => [input.value, input.readOnly]), ['UTC', false])
  await change()
  await finish('save')
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.settings.timeZone), 'Asia/Shanghai')
  assert.deepEqual(await page.evaluate(() => window.uiRejections), [])
})

test('the sleeping tomato stays still and its Zs drift unless motion is reduced', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  await page.evaluate(measure, fixture('past deadline'))
  const motion = value => page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value }])
  const animations = () => page.$eval('.op-dial', dial => dial.getAnimations({ subtree: true })
    .map(animation => [animation.animationName, animation.effect.getTiming().delay]))
  await motion('no-preference')
  await page.evaluate(() => document.body.classList.remove('mod-reduce-motion'))
  assert.deepEqual(await animations(), [
    ['op-sleep-drift', 0], ['op-sleep-drift', -1600], ['op-sleep-drift', -3200],
  ])
  await motion('reduce')
  assert.deepEqual(await animations(), [])
  await page.evaluate(() => document.body.classList.add('mod-reduce-motion'))
  await motion('no-preference')
  assert.deepEqual(await animations(), [])
})

test('minute range labels and manual handoffs ignore accidental timers', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  const at = time => Date.parse(day + 'T' + time + 'Z')
  const record = { kind: 'break', title: '', type: null, taskId: null, planned: 5 }
  state.records = [
    { ...record, id: 'session', start: at('09:12:43.125'), end: at('10:01:18.500') },
    { ...record, id: 'brief', start: at('12:59:57.000'), end: at('13:00:04.125') },
    { ...record, id: 'later', start: at('13:30:12.000'), end: at('13:35:12.000') },
    { ...record, id: 'final', start: at('13:38:00.000'), end: at('13:45:00.000') },
  ]
  await page.evaluate(measure, state)
  const duration = id => page.$eval('[data-op-focus="record-' + id + '"]', button => button.closest('li').querySelector('.op-record-length').textContent)
  assert.equal(await duration('session'), '49m')
  assert.equal(await page.$('[data-op-focus="record-brief"]'), null)
  await page.click('[data-op-focus="record-session"]')
  assert.equal(await page.$eval('.op-form-time input', field => field.value), '49')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-record-form', { hidden: true })
  await openGapActions(page)
  await page.$eval(GAP_ADD, button => button.click())
  await waitForEditor(page)
  await page.click('.op-record-form .mod-cta')
  await page.waitForFunction(() => !document.querySelector('.op-record-form'))
  const saved = await page.evaluate(() => window.app.plugins.plugins['open-pomodoro'].store.state.records.find(r => r.kind === 'other'))
  assert.deepEqual([saved.start, saved.end], [state.records[0].end, state.records[2].start])
})

test('Add record continues from the exact last end once a full minute is free', async t => {
  const { page, vault } = await openTestVault(t)
  const at = clock => Date.parse(day + 'T' + clock + 'Z')
  const opened = at('19:37:45')
  await openPlanner(page, vault, 'en', opened)
  const state = fixture('ready')
  const setClock = stamp => page.evaluate(time => { window.plannerTestTime = time }, stamp)
  const form = '.op-record-form'
  const message = () => page.$eval(form + ' input[aria-label="End time"]', el =>
    el.closest('.setting-item').querySelector('[role="alert"]').textContent)
  for (const ended of [at('19:37:00'), at('19:37:45')]) {
    await setClock(opened)
    state.records = [{ ...state.records[0], start: at('18:31:00'), end: ended }]
    await page.evaluate(measure, state)
    await page.click('.op-add-record')
    await waitForEditor(page)
    assert.deepEqual(await page.$$eval(form + ' input[type="datetime-local"]', fields => fields.map(el => el.value)),
      [day + 'T19:37', day + 'T19:37'])
    assert.match(await message(), /at least 1m of free time/)
    await page.click(form + ' label:has(input[value="break"])')
    await setClock(ended + MINUTE - 1)
    await page.click('.op-end-with-now button')
    await page.click(form + ' .mod-cta')
    assert.match(await message(), /at least 1m of free time/)
    await setClock(ended + MINUTE)
    if (ended === opened) {
      await page.keyboard.press('Escape')
      await page.waitForSelector(form, { hidden: true })
      await page.click('.op-add-record')
      await waitForEditor(page)
      await page.click(form + ' label:has(input[value="break"])')
    } else {
      await page.click('.op-end-with-now button')
    }
    assert.equal(await message(), '')
    assert.equal(await page.$eval('.op-form-time input', el => el.value), '1')
    await page.click(form + ' .mod-cta')
    await page.waitForSelector(form, { hidden: true })
    const records = await page.evaluate(() => window.app.plugins.plugins['open-pomodoro'].store.state.records)
    assert.equal(records.length, 2)
    assert.deepEqual([records[1].start, records[1].end], [ended, ended + MINUTE])
  }
})

test('timeline ends at the last confirmed boundary while idle, focusing and resting', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  const ranges = () => page.$$eval('.op-record-time', els => els.map(el => el.textContent))
  const saved = '11:50–12:50'
  await page.evaluate(measure, state)
  assert.deepEqual(await ranges(), [saved])
  await page.evaluate(stamp => {
    window.plannerTestTime = stamp
    window.app.plugins.plugins['open-pomodoro'].tick()
  }, now + 30 * MINUTE)
  assert.deepEqual(await ranges(), [saved])
  for (const kind of ['focus', 'break']) {
    state.timer = { id: kind, kind, startedAt: now - 2 * MINUTE, planned: 25, title: '', taskId: null }
    await page.evaluate(measure, state)
    assert.deepEqual(await ranges(), [saved, '12:50–14:58', '14:58–now'])
    await openGapActions(page)
    assert.equal(await page.$('.op-record-gap button[aria-label^="Merge into next"]:disabled') !== null, true)
  }
  state.records.push({ ...state.records[0], id: 'rest', kind: 'break', taskId: null, title: '', start: now - 2 * MINUTE, end: now })
  state.timer = null
  await page.evaluate(measure, state)
  assert.deepEqual(await ranges(), [saved, '12:50–14:58', '14:58–15:00'])
})

test('the visually hidden timer status exposes its overtime announcement', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('focus')
  state.timer.title = 'Example task'
  state.timer.startedAt = now - 24 * MINUTE
  state.timer.planned = 25
  await page.evaluate(measure, state)
  const status = '.op-status .op-sr-only[role="status"]'
  assert.equal(await page.$eval(status, el => el.textContent), 'Example task')
  await page.evaluate(time => {
    window.plannerTestTime = time
    app.plugins.plugins['open-pomodoro'].tick()
  }, now + 2 * MINUTE)
  await page.waitForFunction(() => document.querySelector('.op-phase')?.textContent === 'Overtime')
  assert.deepEqual(await page.$eval(status, el => {
    const style = getComputedStyle(el)
    return [style.position, style.clip, style.overflow]
  }), ['absolute', 'rect(0px, 0px, 0px, 0px)', 'hidden'])

  const session = await page.createCDPSession()
  try {
    const { root } = await session.send('DOM.getDocument')
    const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: status })
    const { nodes } = await session.send('Accessibility.getPartialAXTree', { nodeId })
    const region = nodes.find(node => !node.ignored && node.role.value === 'status')
    assert.ok(region, 'the live region must be present in the accessibility tree')
    const spoken = nodes.find(node => region.childIds.includes(node.nodeId) && !node.ignored && node.role.value === 'StaticText')
    assert.equal(spoken?.name.value, 'Example task · overtime')
  } finally { await session.detach() }
})

test('scoped menu and record styles preserve host, keyboard and accessibility behavior', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  await page.setViewport({ width: 1200, height: 900 })
  const state = fixture('ready')
  state.records = Array.from({ length: 40 }, (_, i) => ({
    ...state.records[0], id: 'linked-' + i, start: now - (240 - 4 * i) * MINUTE, end: now - (236 - 4 * i) * MINUTE,
    links: [{ url: 'https://example.org/notes' }],
  }))
  await page.evaluate(measure, state)

  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {
      document.body.classList.remove('theme-dark', 'theme-light')
      document.body.classList.add('theme-' + theme)
    }, theme)
    await page.click('[data-op-focus="record-linked-0"]')
    await waitForEditor(page)
    await page.click('.op-record-form button[aria-haspopup="menu"]')
    const item = await page.waitForSelector('.menu-item.mod-checked .op-focus-menu-option')
    const styles = await item.evaluate(option => {
      const item = option.closest('.menu-item')
      const menu = item.closest('.menu')
      const copy = menu.cloneNode(true)
      copy.querySelectorAll('[data-section]').forEach(el => el.setAttribute('data-section', 'another-plugin'))
      document.body.append(copy)
      try {
        return {
          accent: getComputedStyle(item).getPropertyValue('--op-accent').trim(),
          menuRadius: getComputedStyle(menu).borderRadius,
          externalAccent: getComputedStyle(copy.querySelector('.menu-item')).getPropertyValue('--op-accent').trim(),
          externalWidth: getComputedStyle(copy).minWidth,
          menuWidth: getComputedStyle(menu).minWidth,
        }
      } finally { copy.remove() }
    })
    assert.equal(styles.accent, theme === 'light' ? '#c4343a' : '#fda4af')
    assert.equal(styles.menuRadius, '10px')
    assert.equal(styles.externalAccent, '')
    assert.notEqual(styles.menuWidth, styles.externalWidth)
    // Desktop displays the menu before its next timer installs the keyboard scope.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)))
    await page.keyboard.press('ArrowDown')
    await page.waitForSelector('.menu-item.selected .op-focus-menu-option')
    await page.keyboard.press('Escape')
    await page.waitForSelector('.op-focus-menu-option', { hidden: true })
    await page.$eval('.op-record-form input', input => input.focus())
    await page.keyboard.press('Escape')
    await page.waitForSelector('.op-record-form', { hidden: true })
  }

  await page.click('[data-op-focus="plan-add"]')
  const backdrop = await page.waitForSelector('.op-anchored .modal-bg')
  assert.equal(await backdrop.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
  await backdrop.click({ offset: { x: 5, y: 50 } })
  await page.waitForSelector('.op-plan-picker', { hidden: true })

  const summary = '.op-record-disclosure > summary'
  await page.focus(summary)
  await page.keyboard.press('Enter')
  const link = await page.waitForSelector('.op-record-open .op-file-link', { visible: true })
  // Linked files follow the host's internal-link decoration (Obsidian's --link-decoration-thickness, auto by default).
  assert.deepEqual(await link.evaluate(el => {
    const style = getComputedStyle(el)
    const host = getComputedStyle(el).getPropertyValue('--link-decoration-thickness').trim() || 'auto'
    return [style.textDecorationLine, style.textDecorationThickness === host]
  }), ['underline', true])
  // The redesigned record list has no column header row at any width.
  assert.equal(await page.$('.op-record-header'), null)
  await page.setViewport({ width: 360, height: 900 })

  const session = await page.createCDPSession()
  const { root } = await session.send('DOM.getDocument')
  const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.op-view .op-sr-only[role=status]' })
  const { nodes } = await session.send('Accessibility.getPartialAXTree', { nodeId })
  assert.ok(nodes.some(node => !node.ignored && node.role?.value === 'status'))
  await session.detach()

  // Opening the form is setup here; the long list can still be scrolling after the viewport change.
  await page.$eval('.op-add-record', button => button.click())
  await waitForEditor(page)
  await page.focus('.op-record-kinds input:checked')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.$eval('.op-record-kinds input:checked', input =>
    getComputedStyle(input.nextElementSibling).outlineStyle), 'solid')
  for (const kind of ['break', 'other', 'focus']) {
    await page.click('.op-record-kinds input[value="' + kind + '"]')
    assert.equal(await page.$eval('.op-record-kinds input:checked', input => input.value), kind)
    const visibleHidden = await page.$$eval('.op-record-form [hidden]', fields =>
      fields.filter(el => el.getClientRects().length > 0).map(el => el.outerHTML.slice(0, 100)))
    assert.deepEqual(visibleHidden, [], kind + ' hidden fields')
  }

  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
  const settings = await moduleSettingsWindow(page)
  await settings.setViewport({ width: 700, height: 700 })
  const zone = await settings.waitForSelector('.op-zone-setting')
  assert.ok(await zone.evaluate(row => {
    const message = row.querySelector('.op-field-message')
    if (message.getClientRects().length) return false
    const input = row.querySelector('input')
    input.value = 'Unknown/Zone'
    input.dispatchEvent(new Event('change'))
    const errorBox = message.getBoundingClientRect()
    return message.textContent.length > 0 && errorBox.width > 0 && errorBox.top >= input.getBoundingClientRect().bottom - 1
  }), 'the zone error occupies a new line when visible')
})

test('timeline durations stay on one line in the duration column and wash-up fills the selected gap', async t => {
  const { page, vault } = await openTestVault(t)
  for (const language of ['en', 'zh']) {
    await openPlanner(page, vault, language, now)
    const state = fixture('focus')
    const stamp = clock => Date.parse(day + 'T' + clock + ':00Z')
    const base = { kind: 'other', type: null, title: '', taskId: null, planned: null }
    state.records = [
      { ...base, id: 'sleep', type: 'sleep', start: stamp('23:11') - 86400000, end: stamp('08:40') },
      { ...base, id: 'focus', kind: 'focus', title: 'Coding', start: stamp('11:20'), end: stamp('12:48') },
      { ...base, id: 'short', kind: 'break', start: stamp('12:48'), end: stamp('12:54') },
    ]
    state.timer.id = 'live'
    await page.evaluate(measure, state)
    for (const width of [1512, 390, 360]) {
      await page.setViewport({ width, height: 900 })
      const pills = await page.$$eval('.op-record-length', elements => elements.map(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const box = el.getBoundingClientRect()
        const text = range.getBoundingClientRect()
        return { lines: range.getClientRects().length, text: el.textContent, box: [box.left, box.right, box.top, box.bottom].map(Math.round), inner: [text.left, text.right, text.top, text.bottom].map(n => Math.round(n * 10) / 10),
          fits: text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom }
      }))
      assert.ok(pills.length >= 5)
      for (const pill of pills) {
        assert.equal(pill.lines, 1)
        assert.ok(pill.fits, language + ' duration overflow at ' + width + ' ' + JSON.stringify(pills))
      }
    }
    await openGapActions(page)
    await page.$eval(GAP_ADD, button => button.click())
    await page.waitForSelector('.op-record-form .setting-item')
    for (const width of [1512, 360]) {
      await page.setViewport({ width, height: 900 })
      for (const group of ['.op-record-times', '.op-record-details']) {
        const rows = await page.$$eval(group + ' > .setting-item:not([hidden])', fields =>
          fields.map(field => Math.round(field.getBoundingClientRect().top)))
        assert.equal(rows.length, 3)
        assert.equal(new Set(rows).size, width === 1512 && group === '.op-record-times' ? 1 : rows.length)
      }
    }
    const editTime = (selector, value) => page.$eval(selector, (field, value) => {
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
    const duration = '.op-form-time input'
    await editTime(duration, '0')
    assert.equal(await page.$eval(duration, el => el.getAttribute('aria-invalid')), 'true')
    await editTime(duration, '15')
    if (language === 'zh') {
      const start = '.op-form input[aria-label="开始时间"]'
      const end = '.op-form input[aria-label="结束时间"]'
      await editTime(end, day + 'T09:15')
      assert.equal(await page.$eval(start, el => el.value), day + 'T08:40')
      assert.equal(await page.$eval(duration, el => el.value), '35')
      await editTime(start, day + 'T09:00')
      assert.equal(await page.$eval(end, el => el.value), day + 'T09:15')
      assert.equal(await page.$eval(duration, el => el.value), '15')
    }
    await page.select('.op-form select:has(option[value="wash-up"])', 'wash-up')
    await page.type('.op-form textarea.op-form-wide', 'AM')
    if (language === 'zh') {
      await page.evaluate(async () => { await window.app.vault.create('Notes.md', '') })
      const addLink = page.locator('.op-add-record-link')
      await addLink.click()
      await page.locator('.op-path-result[data-path="Notes.md"]').click()
      await page.waitForSelector('.op-path-picker', { hidden: true })
      await page.waitForSelector('.op-record-link-chip [title="Notes.md"]')
      await addLink.click()
      await page.locator('.op-path-picker .prompt-input').fill('https://example.org/notes')
      await page.locator('.op-path-actions button').click()
      assert.equal(await page.$$eval('.op-record-link-chip', els => els.length), 2)
    }
    await waitForEditor(page)
    await page.click('.op-form .mod-cta')
    await page.waitForFunction(() => !document.querySelector('.op-records .op-form'))
    const saved = await page.evaluate(() => window.app.plugins.plugins['open-pomodoro'].store.state.records.filter(r => r.type === 'wash-up'))
    assert.deepEqual(saved.map(r => [r.kind, r.start, r.end]), [['other', stamp(language === 'zh' ? '09:00' : '08:40'), stamp(language === 'zh' ? '09:15' : '08:55')]])
    assert.equal(saved[0].title, 'AM')
    if (language === 'zh') {
      assert.deepEqual(saved[0].links, [{ path: 'Notes.md' }, { url: 'https://example.org/notes' }])
      assert.equal(await page.$eval('.op-linked-items a[target="_blank"]', el => el.href), 'https://example.org/notes')
    }
    assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'record-' + saved[0].id)
    assert.equal(await page.$('.op-record [role="status"]'), null)
    const remaining = await page.$$eval('.op-record-gap .op-record-time', els => els.map(el => el.textContent))
    assert.ok(remaining.includes(language === 'zh' ? '09:15–11:20' : '08:55–11:20'))
    if (language === 'zh') assert.ok(remaining.includes('08:40–09:00'))
  }
})

test('timeline selects real vault targets, saves remarks and renders historical activities', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  await page.evaluate(async () => {
    const vault = window.app.vault
    await vault.createFolder('Projects')
    await vault.createFolder('Projects/Child')
    await vault.createFolder('Projects-Archive')
    await vault.create('Projects/Child/Outline.md', '')
    await vault.create('Projects/Second.md', '')
  })
  const state = fixture('ready')
  state.settings.moduleFolders.push('Projects', 'Projects-Archive')
  const project = { ...state.tasks[0], id: 'outline', folder: 'Projects', title: 'Outline', note: 'Projects/Child/Outline.md' }
  state.tasks.push(project)
  state.records = [{ ...state.records[0], kind: 'other', type: 'retired-activity', title: '旧备注', planned: null, taskId: null }]
  await page.evaluate(measure, state)
  const rowText = () => page.$$eval('.op-record-title', els => els.map(el => el.textContent))
  assert.deepEqual(await rowText(), ['其他 · retired-activity · 旧备注'])
  assert.ok(await page.$('.op-sleep-slot button[aria-label="填写睡眠"]'))
  await page.click('.op-add-record')
  const form = '.op-timeline .op-form'
  const chooseKind = async kind => {
    await waitForEditor(page)
    await page.click(form + ' .op-record-kinds label:has(input[value="' + kind + '"])')
  }
  await chooseKind('focus')
  const save = form + ' .mod-cta'
  await page.$eval(save, button => button.click())
  assert.equal(await page.$eval(form + ' button[aria-label^="活动类型 ·"]', el => el.getAttribute('aria-invalid')), 'true')
  await page.click(form + ' button[aria-label^="活动类型 ·"]')
  await page.waitForSelector('.op-focus-menu-option')
  const modules = await page.$$eval('.op-focus-menu-option', els => els.map(el => el.textContent))
  assert.ok(modules.includes('Projects'))
  assert.ok(!modules.some(label => label.includes('Projects-Archive')))
  await page.$$eval('.menu-item', items => items.find(el => el.textContent === 'Projects').click())
  const taskNotes = form + ' .op-task-comment-input'
  await page.type(taskNotes, '第一稿')
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  const disclosure = '.op-record-disclosure:has(li)'
  const summary = disclosure + ' summary'
  const taskNames = () => page.$$eval(disclosure + ' li', els => els.map(el => el.firstElementChild.textContent))
  const shownNotes = () => page.$$eval(disclosure + ' .op-record-comment', els => els.map(el => el.textContent))
  assert.equal(await page.$eval(summary, el => el.ariaLabel), '专注 · Projects · 1 个任务')
  assert.equal(await page.$eval(disclosure, el => el.open), false)
  assert.equal(await page.$eval(summary + ' .op-record-link-count', el => el.innerText), '1')
  // Disclosures open and close over a short motion; read their state once it has settled.
  const isOpen = async () => { await motionSettled(page); return page.$eval(disclosure, el => el.open) }
  const recordRow = '.op-record:has(.op-record-disclosure)'
  await page.$eval(recordRow, el => el.scrollIntoView({ block: 'center' }))
  const titleBox = await (await page.$(recordRow + ' .op-record-title')).boundingBox()
  await page.mouse.click(titleBox.x + titleBox.width - 4, titleBox.y + 5)
  assert.equal(await isOpen(), true)
  await page.click(recordRow + ' .op-record-length')
  assert.equal(await isOpen(), false)
  // Record edges can no longer be dragged; a click on the time range toggles the row like the rest of it.
  assert.equal(await page.$(recordRow + ' .op-scrub'), null)
  await page.click(recordRow + ' .op-record-time')
  assert.equal(await isOpen(), true)
  await page.click(summary)
  assert.equal(await isOpen(), false)
  await page.focus(summary)
  await page.keyboard.press('Enter')
  assert.equal(await page.$(disclosure + ' .op-path-context'), null)
  assert.equal(await page.$(disclosure + ' .op-record-comment svg'), null)
  assert.equal(await page.$eval(disclosure + ' a.op-file-link', el => new URL(el.href).searchParams.get('file')), 'Projects/Child/Outline.md')
  assert.deepEqual(await taskNames(), ['Outline.md'])
  assert.deepEqual(await shownNotes(), ['第一稿'])
  const edit = () => page.$eval(disclosure, el => el.closest('.op-record').querySelector('button.clickable-icon').click())
  await edit()
  assert.equal(await isOpen(), true)
  assert.equal(await page.$(form + ' .op-add-linked-task'), null)
  await page.evaluate(async () => {
    const plugin = window.app.plugins.plugins['open-pomodoro']
    const state = await plugin.loadData()
    for (const day of Object.keys(state.days)) state.days[day] = state.days[day].filter(row => row.id !== 'outline')
    await plugin.store.replace(state)
  })
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.deepEqual(await taskNames(), ['Outline.md'])
  assert.deepEqual(await shownNotes(), ['第一稿'])
  await edit()
  await chooseKind('break')
  assert.deepEqual(await page.$$eval(form + ' .setting-item[hidden] .setting-item-name', els => els.map(el => el.textContent)), ['本轮任务 · 1', '本轮备注'])
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.ok((await rowText()).includes('休息'))
  assert.equal(await page.$(disclosure), null)
  assert.equal(await page.$$eval('.op-record-icon', els => els.every(el => el.querySelector('svg'))), true)
})

test('the end time stays fully readable after selecting NOW in narrow and wide panes', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  await page.evaluate(measure, fixture('ready'))
  // A vault theme can enlarge the native picker independently of the form's rem-based columns.
  await page.addStyleTag({ content: '@media (min-width: 800px) { .op-record-times input[type="datetime-local"] { font-size: 17px; } }' })
  for (const trigger of ['.op-add-record', '[data-op-focus="record-record-0"]']) {
    await page.$eval(trigger, button => button.click())
    await waitForEditor(page)
    await page.click('.op-end-with-now button')
    for (const width of [820, 360, 1512]) {
      await page.setViewport({ width, height: 900 })
      const layout = await page.$eval('.op-end-with-now', async controls => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const input = controls.querySelector('input')
        // Ask Chromium for the width of the same native date/time editor without column constraints.
        const probe = input.cloneNode()
        probe.style.cssText = 'position: fixed; visibility: hidden; width: max-content; max-width: none;'
        controls.append(probe)
        const fullWidth = probe.getBoundingClientRect().width
        probe.remove()
        const end = input.getBoundingClientRect()
        const button = controls.querySelector('button').getBoundingClientRect()
        const form = controls.closest('.op-record-form').getBoundingClientRect()
        return {
          fullWidth, width: end.width, value: input.value,
          fits: Math.min(end.left, button.left) >= form.left && Math.max(end.right, button.right) <= form.right,
          adjacent: Math.abs(button.top - end.top) <= 1 && button.left >= end.right && button.left - end.right <= 12,
        }
      })
      assert.equal(layout.value, day + 'T15:00')
      assert.ok(layout.width >= layout.fullWidth - 1, `end time at ${width}px needs ${layout.fullWidth}px, has ${layout.width}px`)
      assert.ok(layout.fits, 'time controls overflow the form at ' + width)
      if (width >= 820) assert.ok(layout.adjacent, 'NOW should sit beside the fully visible end time at ' + width)
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector('.op-record-form', { hidden: true })
  }
})

test('historical named focus stays readable and manual entries use the timer module menu', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  state.tasks.push({ ...state.tasks[0], id: 'outline', folder: null, title: '整理提纲' })
  state.records = [{ ...state.records[0], activityName: '旧分类', folder: null, note: null, taskId: null, title: '旧任务' }]
  await page.evaluate(measure, state)
  assert.match(await page.$eval('.op-record-title', el => el.textContent), /旧分类/)
  await page.click('.op-add-record')
  await waitForEditor(page)
  const clickedAt = now + 7 * MINUTE
  await page.evaluate(value => { window.plannerTestTime = value }, clickedAt)
  await page.click('.op-end-with-now button')
  assert.equal(await page.$eval('.op-end-with-now input', el => el.value), day + 'T15:07')
  assert.equal(await page.$eval('.op-form-time input', el => el.value), '137')
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.records.length), 1)
  await page.click('.op-record-form label:has(input[value="focus"])')
  await page.click('.op-record-form button[aria-label^="活动类型 ·"]')
  await page.waitForSelector('.op-focus-menu-option')
  const options = await page.$$eval('.op-focus-menu-option', els => els.map(el => el.textContent))
  assert.deepEqual(options, state.tasks.map(task => task.folder || task.title))
  await page.$$eval('.menu-item', items => items.find(el => el.textContent === '整理提纲').click())
  assert.equal(await page.$('.op-record-form input[aria-label="具体任务"]'), null)
  await waitForEditor(page)
  await page.click('.op-record-form .mod-cta')
  await page.waitForSelector('.op-record-form', { hidden: true })
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.records.find(record =>
    record.kind === 'focus' && record.folder === null && record.title === '整理提纲')?.end), clickedAt)
})

test('curve and timeline rows preview each other and navigate only on activation', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('focus')
  const at = time => Date.parse(day + 'T' + time + ':00Z')
  const record = (id, kind, title, start, end, type = null) => ({
    id, kind, title, type, start, end, taskId: null, planned: null,
  })
  state.records = [
    record('sleep', 'other', '', at('23:30') - 86400000, at('08:15'), 'sleep'),
    record('notes', 'focus', '整理访谈笔记', at('09:00'), at('09:45')),
    record('rest', 'break', '', at('09:45'), at('09:58')),
    record('outline', 'focus', '提纲', at('10:01'), at('10:30')),
  ]
  await page.setViewport({ width: 900, height: 600 })
  await page.evaluate(measure, state)
  const chart = '.op-focus-curve'
  const readout = () => page.$eval('.op-curve-tooltip:not([hidden])', el => el.innerText)
  const activeRow = () => page.$eval('.op-record-preview .op-record-title', el => el.textContent)
  const scroll = () => page.$eval('.op-view', el => el.scrollTop)
  await page.$eval(chart, svg => svg.scrollIntoView({ block: 'center' }))
  const position = await scroll()
  // Convert planner minutes into a pointer coordinate using the rendered grid endpoints.
  const point = async clock => page.$eval(chart, (svg, minutes) => {
    const grid = svg.querySelector('.op-curve-grid')
    const p = new DOMPoint(grid.x1.baseVal.value + minutes / Number(svg.getAttribute('aria-valuemax')) * (grid.x2.baseVal.value - grid.x1.baseVal.value), 90)
    const local = p.matrixTransform(svg.getScreenCTM())
    return { x: local.x, y: local.y }
  }, (at(clock) - state.records[0].start) / MINUTE + 0.5)
  const hover = async time => { const p = await point(time); await page.mouse.move(p.x, p.y) }
  await hover('06:00')
  assert.equal(await activeRow(), '其他 · 睡眠')
  assert.equal(await page.$eval('.op-record-preview .op-activity-name', el => el.textContent), '睡眠')
  assert.equal(await page.$eval('.op-curve-interval', el => el.getAttribute('x')), '36')
  await hover('08:58')
  assert.equal(await activeRow(), '未记录')
  await hover('09:20')
  assert.match(await activeRow(), /整理访谈笔记/)
  assert.match(await readout(), /整理访谈笔记/)
  assert.equal(await scroll(), position)
  await hover('14:55')
  assert.equal(await page.$('.op-record-preview'), null)
  assert.match(await readout(), /1h 14m/)
  await hover('16:00')
  assert.match(await readout(), /尚未开始/)
  assert.equal(await page.$('.op-record-preview'), null)
  await hover('09:59')
  assert.match(await readout(), /休息/)
  assert.equal(await activeRow(), '休息')
  assert.equal(await scroll(), position)
  await page.$eval(chart, svg => svg.focus({ preventScroll: true }))
  await page.keyboard.press('Enter')
  assert.equal(await activeRow(), '休息')
  assert.equal(await page.evaluate(() => document.activeElement.querySelector('.op-record-time').textContent), '09:45–10:01')
  assert.equal(await page.$('[data-op-focus="short-gaps"]'), null)
  assert.ok(await scroll() > position)
  assert.equal(await page.$('[data-op-focus="gap-' + at('09:58') + '"]'), null)
  const focusEdit = '[data-op-focus="record-notes"]'
  await page.$eval(focusEdit, button => button.focus({ preventScroll: true }))
  assert.match(await readout(), /09:00–09:45.*整理访谈笔记/s)
  assert.equal(await page.$eval('.op-curve-interval', el => el.getAttribute('visibility')), 'visible')

  await page.$eval(chart, svg => svg.scrollIntoView({ block: 'center' }))
  const p = await point('10:15')
  await page.mouse.click(p.x, p.y)
  assert.match(await activeRow(), /提纲/)
  assert.equal(await page.evaluate(() => document.activeElement.matches('.op-record-preview')), true)
  assert.equal(await page.$('.op-timeline .op-form'), null)
})


test('gap entries require saving, absorb eligible remainders and support adjacent row merges', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  const stamp = clock => Date.parse(day + 'T' + clock + ':00Z')
  state.records = [
    { ...state.records[0], folder: 'Coding', start: stamp('09:00'), end: stamp('09:45') },
    { ...state.records[0], id: 'rest', start: stamp('10:30'), end: stamp('10:35'), planned: null, kind: 'break', taskId: null, title: '' },
  ]
  const read = () => page.evaluate(() => window.app.plugins.plugins['open-pomodoro'].store.state.records)
  const gap = GAP_ADD
  const open = async () => { await openGapActions(page); await page.click(gap); await waitForEditor(page) }
  const closed = () => page.waitForFunction(() => !document.querySelector('.op-record-form'))
  await page.setViewport({ width: 390, height: 900 })
  for (const side of ['previous', 'next']) {
    await page.evaluate(measure, state)
    const before = await read()
    const selector = '[data-op-focus="merge-' + side + '-' + stamp('09:45') + '"]'
    await openGapActions(page)
    const buttons = await page.$$eval('[data-op-focus="timeline-gap-' + stamp('09:45') + '"] .op-gap-row-actions button',
      els => els.map(el => ({ x: el.getBoundingClientRect().x, y: el.getBoundingClientRect().y, disabled: el.disabled })))
    assert.equal(buttons.length, 2)
    assert.ok(buttons.every(b => !b.disabled && Math.abs(b.y - buttons[0].y) <= 2))
    assert.ok(buttons[0].x < buttons[1].x)
    await page.focus(selector)
    await page.keyboard.press('Enter')
    const index = side === 'previous' ? 0 : 1
    await page.waitForFunction(id => document.activeElement.dataset.opFocus === 'record-' + id, {}, before[index].id)
    const records = await read()
    assert.equal(records.length, 2)
    assert.deepEqual(records[index], { ...before[index], note: null, ...(side === 'previous' ? { end: stamp('10:30') } : { start: stamp('09:45') }) })
    assert.deepEqual(records[1 - index], before[1 - index])
    assert.equal(await page.$('.op-record-form'), null)
    assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'record-' + records[index].id)
  }
  assert.equal(await page.$('[data-op-focus="gap-' + stamp('10:35') + '"]'), null)
  await page.setViewport({ width: 1024, height: 900 })
  await page.evaluate(measure, state)
  const beforeEdit = await read()
  await open()
  assert.deepEqual(await read(), beforeEdit)
  await page.select('.op-record-form select:has(option[value="meal"])', 'meal')
  await page.keyboard.press('Escape')
  await closed()
  assert.deepEqual(await read(), beforeEdit)
  await open()
  const duration = '.op-form-time input'
  await page.$eval(duration, field => {
    field.value = '46'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.click('.op-form .mod-cta')
  assert.equal((await read()).length, 2)
  assert.match(await page.$eval('.op-field-message:not(:empty)', el => el.textContent), /与下一条记录重叠|所选空档/)
  await page.$eval(duration, field => {
    field.value = '42'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.click('.op-form .mod-cta')
  await closed()
  const saved = (await read()).find(record => record.kind === 'other')
  assert.equal(saved.end, stamp('10:27'))
  const entry = '[data-op-focus="timeline-record-' + saved.id + '"]'
  assert.equal(await page.$eval(entry + ' .op-record-time', el => el.textContent), '09:45–10:30')
  assert.equal(await page.$('.op-record-gap'), null)
})

test('the timeline and locked history show unassigned gaps and preserve recorded boundaries', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const stamp = time => Date.parse(day + 'T' + time + 'Z')
  const state = fixture('ready')
  const focus = state.records[0]
  state.records = [
    { ...focus, id: 'first', start: stamp('09:00'), end: stamp('09:25') },
    { ...focus, id: 'rest', kind: 'break', taskId: null, start: stamp('09:27'), end: stamp('10:00') },
    { ...focus, id: 'next', start: stamp('10:00'), end: stamp('10:25') },
    { ...focus, id: 'later', start: stamp('10:28'), end: stamp('11:00:12.111') },
    { ...focus, id: 'last', start: stamp('11:00:12.222'), end: stamp('11:30') },
  ]
  await page.evaluate(measure, state)
  const ranges = () => page.$$eval('.op-record-gap .op-record-time', els => els.map(el => el.textContent))
  const expected = ['10:25–10:28', '11:00:12.111–11:00:12.222']
  assert.deepEqual(await ranges(), expected)
  assert.equal(await page.$eval('[data-op-focus="timeline-record-rest"] .op-record-time', el => el.textContent), '09:25–10:00')
  await page.click('[data-op-focus="record-rest"]')
  await waitForEditor(page)
  assert.equal(await page.$eval('input[aria-label="开始时间"]', el => el.value), day + 'T09:27')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-record-form', { hidden: true })

  const tiny = '[data-op-focus="gap-' + state.records[3].end + '"]'
  await openGapActions(page, state.records[3].end)
  await page.click(tiny)
  await waitForEditor(page)
  assert.equal(await page.$eval('.op-form-time input', el => el.value), '<1')
  await page.click('.op-form .mod-cta')
  await page.waitForSelector('.op-record-form', { hidden: true })
  assert.deepEqual(await ranges(), expected.slice(0, 1))
  const saved = await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.records.at(-1))
  assert.deepEqual([saved.start, saved.end], [state.records[3].end, state.records[4].start])
  await page.click('[data-op-focus="record-' + saved.id + '"]')
  await waitForEditor(page)
  assert.equal(await page.$eval('.op-form-time input', el => el.value), '<1')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-record-form', { hidden: true })

  state.stops[day] = now
  await page.evaluate(measure, state)
  await page.evaluate(({ day, now }) => {
    window.plannerTestTime = now + 86400000
    app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(day)
  }, { day, now })
  await openHistoryTimeline(page)
  assert.deepEqual(await ranges(), expected)
  assert.equal(await page.$('.op-gap-row-actions, .op-add-record'), null)
  assert.equal(await page.$eval('[data-history-day] summary', el => el.textContent), '3m · 2 段')
  assert.deepEqual(await page.$$eval('[data-history-day] button', els => els.map(el => el.textContent)), expected)
})

test('a sub-minute partial focus fill preserves its bounds until an endpoint moves', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  const stamp = time => Date.parse(day + 'T' + time + 'Z')
  const start = stamp('10:03'), end = stamp('10:03:15.111')
  state.records = [
    { ...state.records[0], id: 'before', start: stamp('09:35'), end: stamp('10:00') },
    { ...state.records[0], id: 'after', start: end, end: stamp('10:28') },
  ]
  await page.evaluate(measure, state)
  await openGapActions(page)
  await page.click(GAP_ADD)
  await waitForEditor(page)
  await page.$eval('input[aria-label="Start time"]', (field, value) => {
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }, day + 'T10:03')
  await page.click('.op-record-kinds label:has(input[value="focus"])')
  await page.click('.op-record-form button[aria-label^="Activity type ·"]')
  await page.waitForSelector('.op-focus-menu-option')
  await page.$$eval('.menu-item', items => items.find(el => el.textContent === 'Coding').click())
  await page.click('.op-record-form .mod-cta')
  await page.waitForSelector('.op-record-form', { hidden: true })

  // Drag-scrubbing record edges was removed with the timeline redesign; the record form is the only way to move an edge.
  const id = await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.records.at(-1).id)
  const row = '[data-op-focus="timeline-record-' + id + '"]'
  const bounds = () => page.evaluate(async id => {
    const { store } = app.plugins.plugins['open-pomodoro']
    await store.dispatch()
    const record = store.state.records.find(record => record.id === id)
    return [record.start, record.end]
  }, id)
  const save = async startValue => {
    await page.$eval('[data-op-focus="record-' + id + '"]', button => { button.scrollIntoView({ block: 'center' }); button.click() })
    await waitForEditor(page)
    if (startValue) await page.$eval('input[aria-label="Start time"]', (field, value) => {
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }, startValue)
    await page.click('.op-record-form .mod-cta')
    await page.waitForSelector('.op-record-form', { hidden: true })
    return bounds()
  }
  assert.equal(await page.$(row + ' .op-scrub'), null)
  assert.deepEqual(await bounds(), [start, end])
  assert.equal(await page.$eval(row + ' .op-record-time', el => el.textContent), '10:03:00–10:03:15.111')
  // Saving the form with unchanged endpoints keeps the sub-minute bounds.
  assert.deepEqual(await save(), [start, end])
  assert.equal(await page.$eval(row + ' .op-record-time', el => el.textContent), '10:03:00–10:03:15.111')
  assert.deepEqual(await save(day + 'T10:02'), [stamp('10:02'), end])
  assert.equal(await page.$eval('.op-record-gap .op-record-time', el => el.textContent), '10:00–10:02')
})

test('curve tooltip compares the selected minute and stays inside a narrow chart', async t => {
  const { page, vault } = await openTestVault(t)
  const stamp = Date.parse(day + 'T15:37:00Z')
  await openPlanner(page, vault, 'zh', stamp)
  const state = fixture('ready')
  const start = Date.parse('2026-11-27T12:56:00Z')
  const earlier = Date.parse('2026-11-10T09:00:00Z')
  state.records = [{ ...state.records[0], start, end: start + 360 * MINUTE },
    { ...state.records[0], id: 'earlier', start: earlier, end: earlier + 280 * MINUTE }]
  await page.evaluate(measure, state)
  const curve = '.op-focus-curve'
  const tip = '.op-curve-tooltip'
  await page.$eval(curve, svg => svg.focus({ preventScroll: true }))
  const value = selector => page.$eval(tip + ' ' + selector, el => el.innerText)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowRight')
  assert.equal(await value('.op-tip-time'), '15:37')
  assert.equal(await value('.op-tip-focus strong'), '0m')
  // By 15:37 the best seven include 280 older minutes as well as yesterday's 161 minutes.
  assert.equal(await value('.op-tip-best span'), '近 30 天最佳 7 日均值')
  assert.equal(await value('.op-tip-best strong'), '1h 3m')
  assert.equal(await value('.op-tip-recent span'), '近 7 天均值')
  assert.equal(await value('.op-tip-recent strong'), '23m')
  assert.equal(await value('.op-tip-delta'), '落后最佳 7 日均值 1h 3m')
  assert.match(await page.$eval(curve, el => el.getAttribute('aria-valuetext')), /近 30 天最佳 7 日均值 1h 3m · 近 7 天均值 23m/)
  const marks = await page.$$eval('.op-curve-guide, .op-curve-best-point, .op-curve-cursor', els =>
    els.filter(el => el.getAttribute('visibility') === 'visible').map(el => el.getAttribute('cx') ?? el.getAttribute('x1')))
  assert.equal(marks.length, 3)
  assert.equal(new Set(marks).size, 1)

  await page.setViewport({ width: 360, height: 800 })
  for (const key of ['Home', 'End']) {
    await page.keyboard.press(key)
    assert.equal(await page.$eval(tip, el => {
      const box = el.getBoundingClientRect(), frame = el.parentElement.getBoundingClientRect()
      return !el.hidden && box.left >= frame.left && box.right <= frame.right && box.bottom <= frame.bottom
    }), true, await page.$eval(tip, el => JSON.stringify([el.hidden,el.getBoundingClientRect(),el.parentElement.getBoundingClientRect(),document.activeElement.tagName])))
  }
  assert.equal(await value('.op-tip-focus strong'), '—')
  assert.equal(await page.$eval('.op-tip-delta', el => el.hidden), true)
  await page.keyboard.press('Escape')
  assert.equal(await page.$eval(tip, el => el.hidden), true)
  state.records = []
  await page.evaluate(measure, state)
  await page.$eval(curve, svg => svg.focus({ preventScroll: true }))
  await page.keyboard.press('ArrowLeft')
  assert.equal(await page.$eval('.op-tip-best', el => el.hidden), true)
  assert.equal(await page.$eval('.op-tip-recent', el => el.hidden), true)
  assert.equal(await value('.op-tip-focus strong'), '0m')
})

test('planner controls and focus follow the view into a popout window', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  const prior = state.records[0]
  state.records.push({ ...prior, id: 'prior-focus', start: prior.start - 24 * 60 * MINUTE, end: prior.end - 24 * 60 * MINUTE })
  await page.evaluate(measure, state)

  const edit = '[data-op-focus="record-record-0"]'
  async function checkControls(target) {
    await target.bringToFront()
    await target.hover('.op-goal-average')
    await target.waitForSelector('.op-average-tip', { visible: true })
    await target.keyboard.press('Escape')
    await target.waitForSelector('.op-average-tip', { hidden: true })
    const clock = '.op-clock-reading'
    const before = await target.$eval(clock, el => el.textContent)
    await target.click('.op-longer')
    await target.waitForFunction(before => document.querySelector('.op-clock-reading')?.textContent !== before, {}, before)
    assert.equal(await target.$$eval(clock, rows => rows.length === 1 && rows[0].ownerDocument === document), true)

    await target.click(edit)
    await waitForEditor(target)
    await target.$eval('.op-record-form button[aria-label^="Activity type"]', button => button.click())
    await target.waitForSelector('.op-focus-menu-option')
    assert.deepEqual(await target.$$eval('.op-focus-menu-option', rows => rows.map(row => row.textContent)),
      ['Coding', 'Reading', 'Writing'])
    await target.$eval('.menu-item.mod-checked', item => item.click())
    await target.waitForSelector('.op-focus-menu-option', { hidden: true })
    assert.equal(await target.$eval('.op-record-form', form =>
      form.closest('li').previousElementSibling.contains(form.ownerDocument.querySelector('[data-op-focus="record-record-0"]'))), true)

    await target.$eval('.op-add-task-file', button => button.click())
    await target.waitForSelector('.op-path-nav')
    // A focus record in a folder module links task files from that folder only, so there is no web-address action.
    assert.ok(await target.$('.op-path-nav + .op-path-limit + .prompt-results'))
    assert.equal(await target.$('.op-path-actions'), null)
    await target.keyboard.press('Escape')
    await target.waitForSelector('.op-path-nav', { hidden: true })
    await target.$eval('.op-record-form input', input => input.focus())
    await target.keyboard.press('Escape')
    await target.waitForFunction(edit => document.activeElement === document.querySelector(edit), {}, edit)
  }

  await checkControls(page)
  const existing = new Set(page.browser().targets())
  const otherWindow = page.browser().waitForTarget(target => target.type() === 'page' && !existing.has(target))
  await page.evaluate(() => { app.workspace.moveLeafToPopout(app.workspace.getLeavesOfType('open-pomodoro-plan')[0]) })
  const popout = await (await otherWindow).page()
  await popout.waitForSelector('.op-view .op-now')
  await checkControls(popout)

  // A sync replaces the record while its form is still open.
  await popout.click(edit)
  await waitForEditor(popout)
  state.records[0].id = 'replacement'
  await page.evaluate(state => app.plugins.plugins['open-pomodoro'].store.replace(state), state)
  const replacement = '[data-op-focus="record-replacement"]'
  assert.equal(await popout.$eval('.op-record-form', (form, selector) =>
    !!form.closest('li').previousElementSibling?.querySelector(selector), replacement), true)
  await popout.$eval('.op-record-form input', input => input.focus())
  await popout.keyboard.press('Escape')
  await popout.waitForFunction(selector => document.activeElement === document.querySelector(selector), {}, replacement)
})

// Open a new focus record for the Coding module and its folder-scoped task file picker.
async function openCodingTaskFiles(page, module = 'Coding') {
  await page.$eval('.op-add-record', button => { button.scrollIntoView({ block: 'center' }); button.click() })
  await waitForEditor(page)
  await page.click('.op-record-form .op-record-kinds label:has(input[value="focus"])')
  await page.$eval('.op-record-form button[aria-label^="Activity type"], .op-record-form button[aria-label^="活动类型"]', button => button.click())
  await page.waitForSelector('.op-focus-menu-option')
  await page.$$eval('.menu-item', (items, module) => items.find(el => el.textContent === module).click(), module)
  await page.waitForSelector('.op-focus-menu-option', { hidden: true })
  await page.$eval('.op-add-task-file', button => button.click())
}

test('Coding task picker browses direct folders and finds nested problems by number or name', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const root = 'Job-Search/Coding'
  const problems = root + '/Problems'
  const leetcode = problems + '/LeetCode'
  const file = leetcode + '/LeetCode_0112_Path_Sum.md'
  await page.evaluate(async ({ root, problems, leetcode, file }) => {
    const vault = window.app.vault
    for (const folder of ['Job-Search', root, root + '/Patterns', problems, leetcode, 'Attachments', 'Attachments/Coding']) {
      await vault.createFolder(folder)
    }
    await vault.create('Attachments/Coding/LeetCode_0112_Path_Sum.md', '')
    await vault.create(file, '')
    await vault.create(leetcode + '/LeetCode_1112_Similar.md', '')
    for (let i = 0; i < 110; i++) await vault.create(root + '/Patterns/Pattern ' + i + '.md', '')
  }, { root, problems, leetcode, file })
  const state = fixture('ready')
  state.tasks[0].estimate = 250
  state.settings.moduleFolders[0] = root
  state.tasks[0].folder = root
  state.tasks[0].title = ''
  state.tasks = [...state.tasks, { ...state.tasks[0], id: 'old-coding', day: null, folder: 'Attachments/Coding' }]
  await page.evaluate(measure, state)
  assert.equal(await page.$eval('.op-plan-module[data-sort-id="Coding"] .op-task-title', el => el.textContent), 'Coding')
  // The timer card no longer links a task before Start; the same folder picker now opens from a focus record's task files.
  await openCodingTaskFiles(page)
  const row = path => '.op-path-result[data-path="' + path + '"]'
  const paths = () => page.$$eval('.op-path-result', els => els.map(el => el.dataset.path))
  await page.waitForSelector(row(problems))
  assert.equal(await page.$eval('.op-path-trail', el => el.textContent), 'Coding')
  assert.deepEqual(await paths(), [root + '/Patterns', problems])
  await page.click(row(problems))
  await page.waitForSelector(row(leetcode))
  assert.deepEqual(await paths(), [leetcode])
  await page.keyboard.press('Enter')
  await page.waitForSelector(row(file))
  await page.click('.op-path-trail button')
  await page.waitForSelector(row(problems))
  await page.type('.prompt-input', 'Path Sum')
  await page.waitForSelector(row(file))
  assert.deepEqual(await paths(), [file])
  assert.equal(await page.$eval(row(file) + ' .op-path-context', el => el.textContent), 'Problems / LeetCode')
  await page.$eval('.prompt-input', el => { el.value = '112'; el.dispatchEvent(new Event('input', { bubbles: true })) })
  await page.waitForFunction(() => document.querySelectorAll('.op-path-result').length === 2)
  assert.equal((await paths())[0], file)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-path-picker', { hidden: true })
  assert.deepEqual(await page.$$eval('.op-record-form .op-task-entry .op-session-title', els => els.map(el => el.title)), [file])
  assert.equal(await page.$eval('.op-record-form .op-task-entry .op-session-title', el => el.textContent), 'LeetCode_0112_Path_Sum')
  await page.click('.op-record-form .mod-cta')
  await page.waitForSelector('.op-record-form', { hidden: true })
  const selected = await page.evaluate(day => {
    const { records, days } = app.plugins.plugins['open-pomodoro'].store.state
    const record = records.at(-1)
    return [record.tasks.map(task => task.path), days[day].find(row => row.id === 'Coding').note]
  }, day)
  assert.deepEqual(selected, [[file], null])
})

test('task link searches show a narrowing hint only above 100 file or folder matches', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  state.tasks[0].estimate = 250
  await page.evaluate(measure, state)
  // Task links are chosen in a focus record's task file picker, which searches the module folder.
  const chips = () => page.$$eval('.op-record-form .op-task-entry .op-session-title', els => els.map(el => el.title))
  for (const [kind, prefix, extension] of [['file', 'Note', '.md'], ['folder', 'Shelf', '']]) {
    const paths = Array.from({ length: 101 }, (_, i) =>
      `Coding/${prefix}-${i < 100 ? 'A' : 'B'}-${i < 10 ? 'X' : 'Y'}-${String(i + 1).padStart(3, '0')}${extension}`)
    await page.evaluate(async ({ kind, paths }) => {
      for (const path of paths) {
        if (kind === 'folder') await app.vault.createFolder(path)
        else await app.vault.create(path, '')
      }
    }, { kind, paths })
    if (await page.$('.op-record-form')) await page.$eval('.op-add-task-file', button => button.click())
    else await openCodingTaskFiles(page)
    const search = async (query, expected, truncated = false) => {
      await page.locator('.op-path-picker input').fill(query)
      await page.waitForFunction((last, count) => {
        const rows = document.querySelectorAll('.op-path-result')
        return rows.length === count && (rows[count - 1]?.dataset.path ?? null) === last
      }, {}, expected.at(-1) ?? null, expected.length)
      assert.deepEqual(await page.$$eval('.op-path-result', rows => rows.map(row => row.dataset.path)), expected)
      await page.waitForSelector(truncated ? '.op-path-limit:not(:empty)' : '.op-path-limit:empty')
      assert.equal(await page.$eval('.op-path-limit', el => el.innerText),
        truncated ? 'Showing the first 100 matches. Narrow your search to see more.' : '')
    }
    await search(prefix, paths.slice(0, 100), true)
    if (kind === 'file' && process.env.OPENPOMODORO_EVIDENCE_DIR) {
      const picker = await page.$('.op-path-picker .prompt')
      await picker.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'task-link-search-limit.png') })
    }
    await search(prefix + '-A', paths.slice(0, 100))
    await search(prefix + '-A-X', paths.slice(0, 10))
    await search('zzzz', [])
    assert.equal(await page.$eval('.op-path-picker .prompt-results', el => el.textContent), 'No matching folders or files.')
    await search(prefix, paths.slice(0, 100), true)
    await page.keyboard.press('Enter')
    if (kind === 'folder') {
      await page.waitForSelector('.op-path-use', { visible: true })
      assert.equal(await page.$eval('.op-path-limit', el => el.textContent), '')
      await page.click('.op-path-use')
    }
    await page.waitForSelector('.op-path-picker', { hidden: true })
    assert.ok((await chips()).includes(paths[0]))
  }
})

for (const lang of ['en', 'zh']) {
  // The timer card's "Link task" button and its carried-over task were removed: tasks are chosen when the round ends.
  test('the timer card starts without a carried-over task at 360px · ' + lang, async t => {
    const { page, vault } = await openTestVault(t)
    await page.setViewport({ width: 360, height: 900 })
    await openPlanner(page, vault, lang, now)
    const state = fixture('ready')
    state.tasks[0].estimate = 250
    const path = 'Coding/LeetCode_0056_Merge_Intervals.md'
    await page.evaluate(async path => {
      await app.vault.createFolder('Coding')
      await app.vault.create(path, '')
    }, path)
    Object.assign(state.records[0], { planDay: day, folder: 'Coding', note: path })
    await page.evaluate(measure, state)
    assert.equal(await page.$('.op-now :is([data-op-focus="now-task"], .op-task-detail, .op-path-picker)'), null)
    assert.ok(await page.$eval('.op-now', card => {
      const box = card.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && card.scrollWidth <= card.clientWidth + 1
    }), 'the timer card fits at 360px')
    await page.click('.op-now-actions .op-solid')
    await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.timer?.kind === 'focus')
    assert.deepEqual(await page.evaluate(() => {
      const { timer } = app.plugins.plugins['open-pomodoro'].store.state
      return [timer.taskId, timer.note]
    }), ['Coding', null])
  })
}

// Carrying today's latest task over to the next focus, and the picker's recent-task groups, were removed with the
// timer card's "Link task" button. A folder module now starts unlinked, and deleting its folder still drops it.
test('a folder module starts unlinked after earlier linked focus and leaves the plan with its folder', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const root = 'Coding'
  const a = root + '/Problems/A.md', old = root + '/Old.md'
  await page.evaluate(async files => {
    const vault = window.app.vault
    for (const folder of ['Coding', 'Coding/Problems']) await vault.createFolder(folder)
    for (const file of files) await vault.create(file, '')
  }, [a, old])
  const focus = (id, note, start, planDay = day) => ({
    id, planDay, kind: 'focus', type: null, title: '', taskId: 'Coding', folder: root, note, planned: 25, start, end: start + 25 * MINUTE,
  })
  const state = fixture('ready')
  state.tasks[0].estimate = 250
  state.records.push(focus('a1', a, now - 100 * MINUTE), focus('a2', a, now - 60 * MINUTE),
    focus('old', old, now - 26 * 60 * MINUTE, '2026-11-27'))
  await page.evaluate(measure, state)
  assert.equal(await page.$('[data-op-focus="now-task"]'), null)
  await page.click('.op-now-actions .op-solid')
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.timer?.kind === 'focus')
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.timer.note), null)

  // Giving that focus up leaves no record.
  const records = state.records.length
  await page.click('.op-now-actions [data-op-focus="now-other"]')
  await page.waitForSelector('.modal .mod-warning')
  await page.click('.modal .mod-warning')
  await page.waitForFunction(() => !app.plugins.plugins['open-pomodoro'].store.state.timer)
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.records.length), records)

  // Deleting a module folder itself drops it from the plan once the folder has left the vault.
  assert.ok(await page.$('.op-plan-module[data-sort-id="Reading"]'))
  await page.evaluate(async () => { await app.vault.delete(app.vault.getFolderByPath('Reading'), true) })
  await page.waitForSelector('.op-plan-module[data-sort-id="Reading"]', { hidden: true })
})

test('Start takes the first runnable module including named Other modules', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  const other = { ...state.tasks[0], id: 'other-1', folder: null, title: '整理简历' }
  state.days[day] = state.tasks = [state.tasks[0], other, ...state.tasks.slice(1)]
  await page.evaluate(measure, state)
  assert.match(await page.$eval('.op-now-title', el => el.textContent), /整理简历/)
  await page.click('.op-now-actions .op-solid')
  await page.waitForFunction(() => document.querySelector('.op-phase')?.textContent === '专注中')
  const timer = await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.timer)
  assert.deepEqual([timer.taskId, timer.title], ['other-1', '整理简历'])
})

test('overnight deadline keeps a single plan visible, then locks its records and opens the next sleep slot', async t => {
  const { page, vault } = await openTestVault(t)
  const next = '2026-11-29'
  const cutoff = Date.parse(next + 'T02:00:00Z')
  await openPlanner(page, vault, 'zh', cutoff - MINUTE)
  const state = fixture('ready')
  state.stops[day] = cutoff
  const row = state.records[0]
  state.records = [
    { ...row, id: 'sleep', kind: 'other', type: 'sleep', taskId: null, planned: null,
      start: Date.parse('2026-11-27T23:11:00Z'), end: Date.parse(day + 'T08:40:00Z') },
    { ...row, id: 'overnight', start: Date.parse(day + 'T23:55:00Z'), end: Date.parse(next + 'T00:20:00Z') },
  ]
  await page.evaluate(measure, state)
  const ranges = () => page.$$eval('.op-record:not(.op-record-gap) .op-record-time', els => els.map(e => e.textContent))
  assert.deepEqual(await ranges(), ['前一日 23:11–08:40', '23:55–次日 00:20'])
  assert.ok(await page.$('[data-op-focus="record-overnight"]'))
  await page.evaluate(cutoff => { window.plannerTestTime = cutoff; window.app.plugins.plugins['open-pomodoro'].tick() }, cutoff)
  assert.deepEqual(await ranges(), [])
  assert.ok(await page.$('[data-op-focus="sleep-2026-11-29"]'))
  await page.evaluate(day => window.app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(day), day)
  await openHistoryTimeline(page)
  assert.deepEqual(await ranges(), ['前一日 23:11–08:40', '23:55–次日 00:20'])
  assert.equal(await page.$('.op-add-record, .op-gap-row-actions, .op-scrub, [data-op-focus="record-overnight"]'), null)
})

test('a saved overnight plan accepts the last edit and exposes its read-only history at the cutoff', async t => {
  const { page, vault } = await openTestVault(t)
  const next = shiftDay(day, 1)
  const previous = shiftDay(day, -1)
  const cutoff = Date.parse(next + 'T02:00:00Z')
  const { focusHoursChanges, ...state } = fixture('ready')
  state.version = 7
  state.stops = { [shiftDay(day, -2)]: cutoff - 3 * 86400000, [day]: cutoff }
  const note = 'Sample.md'
  const late = { id: 'overnight', kind: 'other', type: 'walk', title: 'Evening walk', links: [{ path: note }],
    planned: null, taskId: null, start: Date.parse(next + 'T00:05:00Z'), end: Date.parse(next + 'T00:20:00Z') }
  // Legacy rows without planDay inherit ownership from the saved overnight deadline.
  state.records.push(late, { ...late, id: 'earlier', start: Date.parse(previous + 'T10:00:00Z'), end: Date.parse(previous + 'T10:30:00Z') })
  const dataFile = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  await writeFile(dataFile, JSON.stringify(state))
  await writeFile(join(vault, note), 'A fictional linked note.')
  await openPlanner(page, vault, 'zh', cutoff - 1)
  const key = name => '[data-op-focus="' + name + '"]'
  const date = key('date')
  const status = '.op-history-edit-status'
  const read = async () => JSON.parse(await readFile(dataFile, 'utf8'))
  const assertStatus = async (expected, locked) => {
    if (locked) assert.equal(await page.$(status), null)
    else assert.equal(await page.$eval(status, el => el.textContent), expected)
    assert.equal(await page.$eval(date, el => el.getAttribute('aria-description')), expected)
    await openHistoryTimeline(page)
    assert.equal(await page.$('.op-timeline .op-add-record, .op-timeline .op-record .op-row-action') === null, locked, expected)
  }
  assert.equal(await page.$(status), null)
  // "Today" is only offered while another day is shown.
  assert.equal(await page.$(key('today')), null)
  const edit = async title => {
    await page.click(key('record-overnight'))
    await waitForEditor(page)
    await page.locator('.op-record-notes textarea').fill(title)
  }
  await edit('Saved before cutoff')
  await page.click('.op-record-form .mod-cta')
  await page.waitForSelector('.op-record-form', { hidden: true })
  const before = await read()
  const saved = before.records.find(r => r.id === late.id)
  assert.deepEqual([saved.title, saved.planDay], ['Saved before cutoff', day])
  assert.deepEqual(before.stops, state.stops)

  await edit('Attempt at cutoff')
  // Submit the already-open form exactly at the boundary, before the next timer repaint.
  const feedback = await page.$('.op-record-form .op-form-error')
  await page.$eval('.op-record-form .mod-cta', (button, time) => {
    window.plannerTestTime = time
    button.click()
  }, cutoff)
  await page.waitForFunction(el => el.textContent === '当天计划已截止，记录已锁定。', {}, feedback)
  assert.deepEqual(await read(), before)
  await page.waitForSelector(key('sleep-' + next))
  assert.equal(await page.$(status), null)

  await page.click(key('previous-day'))
  await assertStatus('只读', true)
  assert.equal(await page.$eval('.op-sleep-slot', el => el.innerText), '未记录睡眠')
  assert.equal(await page.$('.op-add-record, .op-scrub, .op-record-form, .op-log-sleep, .op-sleep-slot button, .op-gap-row-actions, [data-op-focus^="gap-actions-"], .op-record > button'), null)
  await page.focus('[data-history-day] summary')
  await page.keyboard.press('Enter')
  await page.focus('[data-history-day] button')
  await page.keyboard.press('Enter')
  assert.ok(await page.evaluate(() => document.activeElement.matches('.op-record-gap')))
  await page.click(key('strip-record-overnight'))
  assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'timeline-record-overnight')
  await page.click(key('record-summary-overnight'))
  assert.ok(await page.waitForSelector(key('linked-overnight-0'), { visible: true }))
  await page.focus(key('linked-overnight-0'))
  await page.keyboard.press('Enter')
  await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, note)
  // Switch back through the workspace tab after following the linked note.
  await page.locator('.workspace-tab-header[data-type="open-pomodoro-plan"]').click()
  await page.locator(key('previous-day')).click()
  await assertStatus('可补录', false)
  assert.equal(await page.$eval('.op-sleep-slot button', el => el.innerText), '填写睡眠')
  assert.ok(await page.$(key('record-earlier')))
  assert.ok(await page.$('.op-add-record'))
  await page.click('.op-sleep-slot button')
  assert.equal(await page.$eval('.op-sleep-times input[readonly]', el => el.value), previous)
  await page.keyboard.press('Escape')
  await page.click(key('next-day'))
  await assertStatus('只读', true)
  assert.deepEqual(await read(), before)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await openPlanner(page, vault, 'en', cutoff)
    for (const [file, label] of [['read-only', 'Read-only'], ['editable', 'Open for edits']]) {
      await page.click(key('previous-day'))
      await assertStatus(label, file === 'read-only')
      await (await page.$('.op-date-nav')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'history-' + file + '.png') })
    }
  }
})

async function moduleSettingsWindow(page) {
  await page.waitForFunction(() => app.setting.activeTab?.containerEl.querySelector('.op-folder-search input'))
  for (const candidate of await page.browser().pages()) {
    if (await candidate.$('.op-folder-search input')) return candidate
  }
  throw new Error('Module settings window did not open')
}

test('the open planner refreshes when data.json is restored externally', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  await page.click('.op-later-toggle')
  const restored = emptyPlan()
  restored.later = [{ id: 'restored', text: 'Restored from backup', state: 'open' }]
  await writeFile(join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json'), JSON.stringify(restored))
  const row = await page.waitForSelector('.op-later-list li', { visible: true, timeout: 10000 })
  assert.match(await row.evaluate(el => el.textContent), /Restored from backup/)
})

test('daily focus hours in Settings autosave edits and clear both fields while preserving a legacy cutoff', async t => {
  const { page, vault } = await openTestVault(t)
  const date = '2026-03-11'
  const stamp = (day, time) => Date.parse(day + 'T' + time + ':00Z')
  const { focusHoursChanges, ...legacy } = fixture('ready')
  legacy.version = 7
  legacy.stops = { '2026-03-10': stamp(date, '01:00') }
  const row = { id: 'read', title: 'Reading', day: '2026-03-10', folder: null, note: null, estimate: 25, completedAt: null }
  legacy.defaults = { [row.day]: [row] }
  legacy.days = { [row.day]: [row] }
  legacy.tasks = [row]
  legacy.records = []
  await writeFile(join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json'), JSON.stringify(legacy))
  await openPlanner(page, vault, 'en', stamp(date, '00:30'))
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
  const settings = await moduleSettingsWindow(page)
  const controls = '.op-focus-hours-controls'
  const field = attr => controls + ' input[aria-label="' + attr + '"]'
  const positions = () => settings.$eval(controls, el => Array.from(el.querySelectorAll('input, button'), control => {
    const { x, y } = control.getBoundingClientRect()
    return [x, y]
  }))
  const originalPositions = await positions()
  assert.equal(originalPositions.length, 2)
  assert.equal(await settings.$(controls + ' button'), null)
  const assertSteadyRow = async () => {
    const info = await settings.$eval(controls, el => el.closest('.setting-item').querySelector('.setting-item-info').textContent)
    assert.equal(info, 'Daily focus hours')
    assert.deepEqual(await positions(), originalPositions)
  }
  const values = () => settings.$$eval(controls + ' input', inputs => inputs.map(el => el.value))
  const waitForHours = (start, end) => page.waitForFunction((start, end) => {
    const latest = app.plugins.plugins['open-pomodoro'].store.state.focusHoursChanges[0]
    return latest && (latest.hours?.start ?? '') === start && (latest.hours?.end ?? '') === end
  }, {}, start, end)
  const fill = async (start, end) => {
    for (const [name, value] of [['Start time', start], ['End time', end]]) {
      await settings.$eval(field(name), (input, value) => {
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }, value)
    }
  }
  const tick = (date, time) => page.evaluate(now => {
    window.plannerTestTime = now
    app.plugins.plugins['open-pomodoro'].tick()
  }, stamp(date, time))
  // Today's heading no longer shows the cutoff, so read the active day's deadline from the saved plan and pair it with
  // the timer card's closed face, in the wording the heading used.
  const heading = async () => {
    const [state, at, closed] = await page.evaluate(() => [app.plugins.plugins['open-pomodoro'].store.state, Date.now(),
      document.querySelector('.op-now').dataset.face === 'closed'])
    const stop = dayDeadline(state, activePlanDay(state, at))
    return stop === null ? '' : (closed ? 'Ended at ' : 'Deadline ') + wallClock(stop, state.settings)
  }
  await assertSteadyRow()
  assert.deepEqual(await values(), ['', ''])
  assert.equal(await settings.$(controls + ' select'), null)
  const assertFeedback = async expected => {
    const actual = await settings.$eval(field('End time'), input => {
      const message = input.ownerDocument.getElementById(input.getAttribute('aria-errormessage'))
      return [input.getAttribute('aria-invalid'), message.textContent, message.checkVisibility()]
    })
    assert.deepEqual(actual, [String(!!expected), expected, !!expected])
  }
  await assertFeedback('')
  await fill('08:00', '')
  await assertSteadyRow()
  await assertFeedback('')
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.focusHoursChanges.length), 0)
  for (const end of ['01:00', '22:00', '23:59']) {
    await fill('22:00', end)
    await assertFeedback('The end time must be later than the start time and before 23:59.')
    assert.deepEqual(await values(), ['22:00', end])
    assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.focusHoursChanges.length), 0)
  }
  // Finishing an earlier write must preserve edits made while it was pending.
  await page.evaluate(() => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const save = plugin.saveData.bind(plugin)
    plugin.saveData = async data => {
      plugin.saveData = save
      await new Promise(resolve => { window.releaseFocusHoursWrite = resolve })
      return save(data)
    }
  })
  await fill('22:00', '23:58')
  await assertFeedback('')
  await page.waitForFunction(() => !!window.releaseFocusHoursWrite)
  await fill('08:00', '22:30')
  await page.evaluate(() => window.releaseFocusHoursWrite())
  await assertSteadyRow()
  await assertFeedback('')
  await waitForHours('08:00', '22:30')
  assert.match(await heading(), /01:00/)
  await tick(date, '01:00')
  assert.match(await heading(), /22:30/)
  await tick(date, '07:30')
  assert.match(await page.$eval('.op-now-title', el => el.textContent), /Focus opens at 08:00/)
  // Before focus hours open the card shows the face alone, with nothing to press.
  assert.deepEqual(await page.$$eval('.op-now-actions button', buttons => buttons.map(el => el.disabled)), [])
  assert.equal(await page.$eval('.op-now', el => el.dataset.face), 'waiting')
  assert.ok(await page.$('.op-add-record'))
  await tick(date, '08:00')
  assert.equal(await page.$eval('.op-now-actions button', el => el.disabled), false)
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].act({ type: 'start-break', id: 'test-break' }))
  assert.equal(await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state.timer?.kind), 'break')
  await fill('07:00', '09:00')
  await assertSteadyRow()
  await waitForHours('07:00', '09:00')
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].act({ type: 'end-break', id: 'test-break' }))
  await fill('08:00', '22:30')
  await waitForHours('08:00', '22:30')
  await tick(date, '22:31')
  assert.match(await heading(), /Ended at 22:30/)
  await assertSteadyRow()
  assert.equal(await settings.$(controls + ' :disabled'), null)
  const card = () => page.$eval('.op-now', el => el.textContent)
  await fill('08:00', '21:00')
  await page.waitForFunction(() =>
    app.plugins.plugins['open-pomodoro'].store.state.focusHoursChanges.some(change => change.hours?.end === '21:00') &&
    document.querySelector('.op-now-title').textContent === 'Done for today')
  assert.match(await heading(), /Ended at 21:00/)
  await fill('08:00', '23:00')
  await page.waitForFunction(() => !document.querySelector('.op-now-closed'))
  assert.equal(await page.$eval('.op-phase', el => el.textContent), 'Ready')
  assert.match(await heading(), /Deadline 23:00$/)
  await page.$eval('.op-now-actions .op-solid', el => el.click())
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.timer?.kind === 'focus')
  await tick(date, '23:00')
  await page.waitForSelector('.op-now-closed')
  assert.match(await card(), /Done for today/)
  assert.match(await heading(), /Ended at 23:00/)

  await tick('2026-03-12', '09:00')
  assert.deepEqual(await values(), ['08:00', '23:00'])
  assert.match(await heading(), /Deadline 23:00$/)
  await tick('2026-03-12', '23:01')
  // Older vaults could schedule a clear for tomorrow. Today's cutoff can still be edited.
  await page.evaluate(async () => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const state = plugin.store.state
    await plugin.store.replace({ ...state, focusHoursChanges: [
      { from: '2026-03-13', hours: null, timeZone: 'UTC' }, ...state.focusHoursChanges,
    ] })
    plugin.tick()
  })
  assert.deepEqual(await values(), ['08:00', '23:00'])
  await fill('', '23:00')
  assert.match(await heading(), /Ended at 23:00/)
  await fill('', '')
  await page.waitForFunction(() => {
    const latest = app.plugins.plugins['open-pomodoro'].store.state.focusHoursChanges[0]
    return latest.from === '2026-03-12' && latest.hours === null
  })
  assert.doesNotMatch(await card(), /Closed|Focus ended|Until/)
  assert.doesNotMatch(await heading(), /Deadline|Ended at/)
  assert.equal(await page.$eval('.op-now-actions button', el => el.disabled), false)
  await page.$eval('.op-now-actions .op-solid', el => el.click())
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.timer?.kind === 'focus')
  await tick('2026-03-13', '23:59')
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.timer === null)
  assert.doesNotMatch(await heading(), /Deadline/)
  assert.equal(await page.$eval('.op-now-actions button', el => el.disabled), false)
})

test('settings search opens localized controls and the legacy settings tab saves the same values', async t => {
  const { page, vault } = await openTestVault(t)
  for (const [lang, labels] of [
    ['en', ['Short break', 'Time zone', 'System notifications', 'Module folders', 'Daily focus hours', 'Long Other time threshold', 'Default gap labels']],
    ['zh', ['短休息', '时区', '系统通知', '模块目录', '每日专注时段', '其他时间高亮阈值', '默认空档标签']],
  ]) {
    await openPlanner(page, vault, lang, now)
    await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
    const settings = await moduleSettingsWindow(page)
    const search = '.setting-search-container input'
    const groups = await page.evaluate(() => Object.fromEntries(app.setting.activeTab.getSettingDefinitions()
      .map(group => [group.heading, group.items.map(item => item.name)])))
    if (lang === 'en') {
      assert.deepEqual(groups.Day, ['Daily focus hours', 'Time zone'])
      assert.deepEqual(groups.Timeline, ['Long Other time threshold', 'Automatically record short breaks', 'Default gap labels', '1 · Wash up', '2 · Meal', '3 · Commute'])
    } else {
      assert.deepEqual(groups['计划日'], ['每日专注时段', '时区'])
      assert.deepEqual(groups['时间线'], ['其他时间高亮阈值', '自动记录短休息', '默认空档标签', '1 · 洗漱', '2 · 吃饭', '3 · 通勤'])
    }
    const names = await settings.$$eval('.op-settings .setting-item-name', rows => rows.map(row => row.textContent))
    assert.ok(!names.includes(lang === 'en' ? 'Daily focus goal' : '每日专注目标'))
    const option = await settings.$$eval('.op-settings .setting-item', (rows, label) =>
      rows.find(row => row.querySelector('.setting-item-name')?.textContent === label)
        ?.querySelector('option[value="5"]')?.textContent, labels[0])
    assert.equal(option, '5m')
    if (await page.evaluate(() => typeof app.setting.activeTab.update === 'function')) {
      for (const label of labels) {
        await settings.$eval(search, (input, value) => {
          input.value = value
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }, label)
        await settings.locator(() => {
          const label = document.querySelector('.setting-search-container input').value
          const group = [...document.querySelectorAll('.setting-search-result-group')]
            .find(group => group.querySelector('.setting-search-result-tab-label')?.textContent === 'OpenPomodoro')
          return group && [...group.querySelectorAll('.setting-search-result-item')].find(item => item.textContent === label)
        }).click()
        await settings.waitForFunction(label => [...document.querySelectorAll('.op-settings .setting-item')]
          .some(row => row.querySelector('.setting-item-name')?.textContent === label && row.contains(document.activeElement)), {}, label)
      }
    }
    const value = lang === 'en' ? '10' : '15'
    await settings.evaluate((label, value) => {
      const row = [...document.querySelectorAll('.op-settings .setting-item')].find(el => el.querySelector('.setting-item-name')?.textContent === label)
      const select = row.querySelector('select')
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }, labels[0], value)
    await page.waitForFunction(value => app.plugins.plugins['open-pomodoro'].store.state.settings.shortBreak === Number(value), {}, value)
    assert.equal(await page.evaluate(async () => (await app.plugins.plugins['open-pomodoro'].loadData()).settings.shortBreak), Number(value))
    await page.evaluate(() => app.setting.close())
  }
})

test('module settings survive browsing all vault folders, reload, rename and removal', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  await page.evaluate(async () => {
    await app.vault.createFolder('System Design')
    await app.vault.create('System Design/Cache.md', '')
    await app.vault.createFolder('System Design Archive')
    await app.vault.create('System Design Archive/Other.md', '')
    app.plugins.plugins['open-pomodoro'].openModuleSettings()
  })
  const settings = await moduleSettingsWindow(page)
  await settings.type('.op-folder-search input', 'system design')
  await settings.waitForSelector('.op-folder-results [aria-selected="true"]')
  await settings.click('.op-folder-results [aria-selected="true"]')
  // The same folder change refreshes both the open list and the 1.13+ global search index.
  async function checkModule(settingsPage, path, present) {
    await settingsPage.waitForFunction((path, present) =>
      [...document.querySelectorAll('.op-module-entry .setting-item-name')].some(el => el.title === path) === present, {}, path, present)
    if (!await page.evaluate(() => typeof app.setting.activeTab.update === 'function')) return
    const search = '.setting-search-container input'
    const query = value => settingsPage.$eval(search, (input, value) => {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
    await query('Module folder')
    await settingsPage.waitForFunction((path, present) => {
      const group = [...document.querySelectorAll('.setting-search-result-group')]
        .find(el => el.querySelector('.setting-search-result-tab-label')?.textContent === 'OpenPomodoro')
      if (!group) return false
      const names = Array.from(group.querySelectorAll('.setting-search-result-item'), el => el.textContent)
      return names.includes('Module folders') && names.includes('Module folder · ' + path) === present
    }, {}, path, present)
    await query('')
  }
  const choose = async label => {
    await page.waitForFunction(label => [...document.querySelectorAll('.suggestion-item')].some(el => el.textContent === label), {}, label)
    await page.$$eval('.suggestion-item', (els, label) => els.find(el => el.textContent === label).click(), label)
  }
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.settings.moduleFolders.includes('System Design'))
  await checkModule(settings, 'System Design', true)
  await page.evaluate(async () => {
    app.setting.close()
    const plugin = app.plugins.plugins['open-pomodoro']
    await plugin.store.replace(await plugin.loadData())
  })
  const addModule = await page.waitForSelector('[data-op-focus="plan-add"]')
  await addModule.evaluate(button => button.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await addModule.click()
  await page.waitForSelector('.suggestion-item')
  assert.deepEqual(await page.$$eval('.suggestion-item', els => els.map(el => el.textContent)), ['System Design', 'System Design Archive', 'Other'])
  await choose('System Design')
  await page.locator('.op-path-use').click()
  await page.focus('.op-module-budget input[type=number]')
  await page.keyboard.press('Enter')
  assert.equal(await page.$('.op-tasks .op-task-detail'), null)
  // A focus record's task files come from the new module's folder only, not from a similarly named sibling.
  await openCodingTaskFiles(page, 'System Design')
  await page.waitForSelector('.op-path-result')
  assert.deepEqual(await page.$$eval('.op-path-result', els => els.map(el => el.dataset.path)), ['System Design/Cache.md'])
  // Wait for the picker to own keyboard focus and finish filtering before Escape.
  const search = '.op-path-picker .prompt-input'
  await page.locator(search).click()
  await page.type(search, 'Other')
  await page.waitForFunction(selector => document.activeElement === document.querySelector(selector)
    && document.querySelector('.op-path-picker .prompt-results')?.textContent === 'No matching folders or files.', {}, search)
  assert.equal(await page.$('.op-path-actions button'), null)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-path-picker', { hidden: true })
  await page.$eval('.op-record-form input', input => input.focus())
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-record-form', { hidden: true })
  await page.evaluate(async () => {
    await app.fileManager.renameFile(app.vault.getFolderByPath('System Design'), 'Design')
  })
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.settings.moduleFolders.includes('Design'), { polling: 50 })
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
  await page.waitForFunction(() => app.setting.activeTab?.containerEl.querySelector('[aria-label="Remove module · Design"]'))
  const reopened = await moduleSettingsWindow(page)
  await checkModule(reopened, 'Design', true)
  await page.evaluate(() => app.setting.activeTab.containerEl.querySelector('[aria-label="Remove module · Design"]').click())
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.settings.moduleFolders.length === 0)
  await checkModule(reopened, 'Design', false)
  assert.equal(await page.evaluate(() => !!app.vault.getFileByPath('Design/Cache.md')), true)
})

test('folder search dismisses results before inline settings or the separate settings window', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const version = (await page.title()).match(/Obsidian (\d+)\.(\d+)\.\d+/)
  assert.ok(version, 'expected the desktop runtime version in the window title')
  const separate = Number(version[1]) > 1 || Number(version[2]) >= 13
  if (separate) await page.evaluate(() => app.vault.setConfig('settingsPopoutWindow', true))
  const path = 'Job-Search/Interview-Prep/System-Design/' + 'Distributed-Systems-'.repeat(7) + 'Notes'
  await page.evaluate(async path => {
    await app.vault.createFolder(path)
    app.plugins.plugins['open-pomodoro'].openModuleSettings()
  }, path)
  let settings = await moduleSettingsWindow(page)
  assert.equal(settings !== page, separate, 'expected the settings target for this runtime')
  if (!separate) assert.ok(await settings.$('.modal.mod-settings .op-folder-search input'))
  t.diagnostic(version[0] + (separate ? ' · separate settings window' : ' · inline settings dialog'))
  for (const width of [900, 700]) {
    await settings.setViewport({ width, height: 700 })
    const layout = await settings.$eval('.op-module-controls', controls => {
      const row = controls.closest('.setting-item')
      const info = row.querySelector('.setting-item-info')
      const visible = el => {
        const box = el.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth &&
          el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      }
      return {
        info: visible(info), search: visible(controls.querySelector('input')), description: info.textContent,
      }
    })
    assert.ok(layout.info && layout.search, width + 'px ' + JSON.stringify(layout))
    assert.match(layout.description, /尚未配置任务模块/)
  }
  const search = '.op-folder-search input'
  async function dismissResults(query) {
    const input = await settings.waitForSelector(search, { visible: true })
    const state = () => input.evaluate(el => ({
      connected: el.isConnected, focused: el.ownerDocument.activeElement === el,
      value: el.value, expanded: el.getAttribute('aria-expanded'),
    }))
    const expected = { connected: true, focused: true, value: query }
    assert.deepEqual(await state(), { ...expected, expanded: 'true' })
    await settings.keyboard.press('Escape')
    assert.deepEqual(await state(), { ...expected, expanded: 'false' })
    assert.equal(await settings.$eval('.op-folder-results', list => list.hidden), true)
  }
  await settings.type(search, 'Job-Search')
  assert.ok(await settings.$('.op-folder-results [role="option"]'))
  await dismissResults('Job-Search')
  await settings.$eval(search, el => { el.value = '' })
  await settings.type(search, 'missing-folder')
  assert.equal(await settings.$$eval('.op-folder-results [role="option"]', options => options.length), 0)
  assert.match(await settings.$eval('.op-folder-search [role="status"]', el => el.textContent), /没有匹配/)
  await settings.keyboard.press('Enter')
  await dismissResults('missing-folder')
  assert.equal(await settings.$eval('.op-folder-search [role="status"]', el => el.textContent), '')
  await settings.$eval(search, el => { el.value = '' })
  await settings.type(search, 'interview-prep/SYSTEM')
  assert.deepEqual(await settings.$$eval('.op-folder-results [role="option"]', options => options.map(el => el.textContent)),
    ['Job-Search/Interview-Prep/System-Design', path])
  const lines = await settings.$$eval('.op-folder-results [role="option"]', options => options.map(option => {
    const range = document.createRange()
    range.selectNodeContents(option)
    const left = option.getBoundingClientRect().left + parseFloat(getComputedStyle(option).paddingLeft)
    return Array.from(range.getClientRects(), rect => rect.left - left)
  }))
  assert.ok(lines[1].length > 1, 'the long path wraps')
  assert.ok(lines.flat().every(offset => Math.abs(offset) < 1), 'each line starts at the left padding')
  const longOption = await settings.$('::-p-aria([role="option"][name="' + path + '"])')
  assert.ok(longOption, 'the full long path is the accessible option name')
  assert.equal(await longOption.evaluate(el => el.title), path)
  await dismissResults('interview-prep/SYSTEM')
  await settings.keyboard.press('ArrowDown') // Reopen at the first result.
  await settings.keyboard.press('ArrowDown')
  assert.equal(await settings.$eval('.op-folder-results [aria-selected="true"]', el => el.title), path)
  await settings.keyboard.press('Enter')
  await page.waitForFunction(async path =>
    (await app.plugins.plugins['open-pomodoro'].loadData())?.settings.moduleFolders.includes(path), {}, path)
  await settings.waitForSelector('.op-module-entry', { visible: true })
  assert.equal(await settings.$$eval('.op-folder-results [role="option"]', (options, path) => options.some(el => el.textContent === path), path), false)
  // Saving can rebuild the search field. Exercise a later Escape from the collapsed field.
  await settings.click(search)
  await dismissResults(await settings.$eval(search, el => el.value))
  await settings.keyboard.press('Escape')
  if (!separate) {
    await page.waitForSelector('.modal.mod-settings', { hidden: true })
    assert.equal(await page.$('.modal.mod-settings'), null)
    await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
    settings = await moduleSettingsWindow(page)
  }
  await settings.waitForSelector('.op-module-entry', { visible: true })
  assert.equal(await settings.$eval('.op-module-entry .setting-item-name', el => el.title), path)
  assert.equal(await settings.$eval('.op-module-entry', row => {
    const name = row.querySelector('.setting-item-name')
    const remove = row.querySelector('.extra-setting-button').getBoundingClientRect()
    return name.scrollWidth <= name.clientWidth + 1 && remove.right <= innerWidth
  }), true)
})

test('settings recover after a failed load and keep timer locks and default plan summaries live', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const saved = await page.evaluate(async () => {
    const manager = app.plugins
    const id = 'open-pomodoro'
    const plugin = manager.plugins[id]
    const state = plugin.store.state
    await plugin.saveData({ version: -1 })
    await manager.disablePlugin(id)
    await manager.enablePlugin(id)
    manager.plugins[id].openModuleSettings()
    return state
  })
  await page.waitForFunction(() => app.setting.activeTab?.containerEl.textContent.includes('Retry loading plan'))
  await page.evaluate(async state => {
    await app.plugins.plugins['open-pomodoro'].saveData(state)
    const retry = [...app.setting.activeTab.containerEl.querySelectorAll('button')].find(button => button.textContent === 'Retry loading plan')
    retry.click()
  }, saved)
  const settings = await moduleSettingsWindow(page)
  const zone = '.setting-item input[type="text"][placeholder]'
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].act({ type: 'start-break', id: 'settings-test' }))
  assert.equal(await settings.$eval(zone, input => input.disabled), true)
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].act({ type: 'end-break', id: 'settings-test' }))
  assert.equal(await settings.$eval(zone, input => input.disabled), false)

  await settings.$$eval('.setting-item button', buttons => buttons.find(button => button.textContent === 'Edit default plan').click())
  await page.waitForFunction(() => document.querySelector('.op-default-rows') || app.setting.activeTab.containerEl.ownerDocument.querySelector('.op-default-rows'))
  const modal = await page.$('.op-default-rows') ? page : settings
  const clickButton = label => modal.$$eval('.modal-content button', (buttons, label) => buttons.find(button => button.textContent === label).click(), label)
  await clickButton('+ Add Other')
  await modal.type('.op-default-rows input[type="text"]', 'Settings test')
  await clickButton('Save default plan')
  await settings.waitForFunction(() => document.querySelector('.op-default-summary')?.textContent.includes('Settings test'))
})

test('Edit record Now keeps exact instants, pending edits and existing validation', async t => {
  const { page, vault } = await openTestVault(t)
  await page.emulateTimezone('UTC')
  const clock = Date.parse('2026-01-02T07:10:47Z')
  await openPlanner(page, vault, 'en', clock)
  await page.setViewport({ width: 1200, height: 900 })
  assert.equal(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), 'UTC')
  const state = fixture('ready')
  state.settings.timeZone = 'America/Los_Angeles'
  state.tasks = state.tasks.map(task => ({ ...task, day: '2026-01-01' }))
  state.days = { '2026-01-01': state.tasks }
  const original = { ...state.records[0], id: 'fictional-now', type: 'pomodoro', planDay: '2026-01-01',
    title: 'Coding', folder: 'Coding', note: null,
    start: Date.parse('2026-01-02T06:40:15Z'), end: Date.parse('2026-01-02T06:55:30Z'),
    comment: 'Fictional session note', tasks: [
      { id: 'example-a', title: 'Example Task A', path: 'Coding/Example Task A.md', standalone: true },
      { id: 'example-b', title: 'Fictional second task', comment: 'Keep this note' },
    ],
    links: [{ url: 'https://example.org/fictional' }] }
  state.records = [original]
  const form = '.op-record-form'
  const end = form + ' input[aria-label="End time"]'
  const nowButton = form + ' button[aria-label="Set end time to now"]'
  const load = () => page.evaluate(async state => {
    for (const path of state.settings.moduleFolders) {
      if (!app.vault.getFolderByPath(path)) await app.vault.createFolder(path)
    }
    await app.plugins.plugins['open-pomodoro'].store.replace(state)
  }, state)
  const snapshot = () => page.evaluate(() => structuredClone(app.plugins.plugins['open-pomodoro'].store.state))
  const setClock = time => page.evaluate(time => { window.plannerTestTime = time }, time)
  const open = async () => {
    const edit = '[data-op-focus="record-fictional-now"]'
    if (!await page.$(edit)) {
      const owner = state.records.find(row => row.id === 'fictional-now').planDay
      await page.$eval('[data-op-focus="date"]', button => button.click())
      await page.locator(`.op-calendar [data-day="${owner}"]`).click()
      await openHistoryTimeline(page)
    }
    await page.$eval(edit, button => button.click())
    await waitForEditor(page)
  }
  const cancel = async () => {
    await page.$eval(form + ' .modal-button-container', el => [...el.querySelectorAll('button')].find(b => b.textContent === 'Cancel').click())
    await page.waitForSelector(form, { hidden: true })
  }
  const save = async () => {
    await page.focus(form + ' .mod-cta')
    await page.keyboard.press('Enter')
  }
  const message = () => page.$eval(end, el => el.closest('.setting-item').querySelector('[role="alert"]').textContent)
  const values = () => page.$$eval(form + ' input[type="datetime-local"], ' + form + ' .op-form-time input', fields => fields.map(el => el.value))
  const manualEnd = value => page.$eval(end, (el, value) => {
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)

  function assertSavedEnd(before, saved, endTime) {
    const [record] = before.records
    assert.deepEqual(saved.days[record.planDay], before.days[record.planDay])
    assert.deepEqual(saved.records, [{ ...record, end: endTime }])
  }

  for (const seconds of [true, false]) {
    state.records = [{ ...original,
      start: Date.parse('2026-01-02T06:40:00Z') + (seconds ? 15_000 : 0),
      end: Date.parse('2026-01-02T06:55:00Z') + (seconds ? 30_000 : 0) }]
    await load()
    const before = await snapshot()
    await open()
    const button = await page.$(nowButton)
    assert.ok(button, 'Edit record exposes the same Now control as Add record')
    assert.deepEqual(await button.evaluate(el => [el.textContent, el.title, el.tabIndex,
      el.previousElementSibling?.getAttribute('aria-label')]), ['NOW', 'Set end time to now', 0, 'End time'])
    // Tab from the final segment of the date picker; no programmatic button focus.
    await page.focus(end)
    for (let i = 0; i < 12 && !await button.evaluate(el => el === document.activeElement); i++) await page.keyboard.press('Tab')
    assert.equal(await button.evaluate(el => el === document.activeElement), true)
    await page.keyboard.press(seconds ? 'Enter' : 'Space')
    assert.deepEqual(await values(), ['30', '2026-01-01T22:40', '2026-01-01T23:10'])
    assert.equal(await message(), '')
    assert.deepEqual(await snapshot(), before, 'Now is only a pending edit')
    if (seconds && process.env.OPENPOMODORO_NOW_SCREENSHOT) {
      await (await page.$(form)).screenshot({ path: process.env.OPENPOMODORO_NOW_SCREENSHOT })
    }
    const session = await page.createCDPSession()
    try {
      const { root } = await session.send('DOM.getDocument')
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: nowButton })
      const { nodes } = await session.send('Accessibility.getPartialAXTree', { nodeId })
      assert.ok(nodes.some(node => !node.ignored && node.role?.value === 'button' && node.name?.value === 'Set end time to now'))
    } finally { await session.detach() }
    await save()
    await page.waitForSelector(form, { hidden: true })
    const saved = await snapshot()
    assertSavedEnd(before, saved, clock)
    assert.equal(saved.version, before.version)
    await openPlanner(page, vault, 'en', clock)
    assert.deepEqual((await snapshot()).records, saved.records, 'saved history reopens without a migration')
  }

  // A later manual edit uses the existing minute picker rules after Now.
  await load()
  await open()
  await page.locator(nowButton).click()
  await manualEnd('2026-01-01T23:09')
  await save()
  await page.waitForSelector(form, { hidden: true })
  assert.equal((await snapshot()).records[0].end, Date.parse('2026-01-02T07:09:00Z'))

  const midnight = Date.parse('2026-01-02T08:10:00Z')
  await setClock(midnight)
  state.records = [{ ...original, start: Date.parse('2026-01-02T07:50:00Z'), end: Date.parse('2026-01-02T07:55:00Z') }]
  await load()
  const beforeMidnight = await snapshot()
  await open()
  await page.locator(nowButton).click()
  assert.deepEqual(await values(), ['20', '2026-01-01T23:50', '2026-01-02T00:10'])
  await cancel()
  assert.deepEqual(await snapshot(), beforeMidnight)
  await open()
  await page.locator(nowButton).click()
  await save()
  await page.waitForSelector(form, { hidden: true })
  assertSavedEnd(beforeMidnight, await snapshot(), midnight)

  for (const invalid of [state.records[0].start, state.records[0].start - MINUTE]) {
    await setClock(midnight)
    await load()
    const before = await snapshot()
    await open()
    await setClock(invalid)
    await page.locator(nowButton).click()
    assert.equal(await message(), 'The end time must be after the start time.')
    assert.equal(await page.$eval(end, el => el.getAttribute('aria-invalid')), 'true')
    await save()
    assert.ok(await page.$(form))
    assert.deepEqual(await snapshot(), before)
    const nowMessage = await message()
    await manualEnd('2026-01-01T23:49')
    assert.equal(await message(), nowMessage, 'manual invalid end has the same inline feedback')
    await cancel()
  }

  await setClock(clock)
  state.records = [original]
  for (const running of [true, false]) {
    state.timer = running ? { id: 'fictional-live', kind: 'focus', taskId: null, title: 'Fictional live task',
      planned: 60, startedAt: clock - 5 * MINUTE } : null
    state.records = running ? [original] : [original, { id: 'fictional-neighbor', kind: 'break', type: null,
      title: '', planned: null, taskId: null, start: clock - 5 * MINUTE, end: clock - MINUTE }]
    await load()
    const before = await snapshot()
    await open()
    await page.locator(nowButton).click()
    await save()
    await page.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-invalid') === 'true', {}, end)
    const error = await message()
    assert.match(error, running ? /overlaps the running timer/ : /overlaps the record/)
    assert.deepEqual(await snapshot(), before, 'failed Save changes neither completed records nor the live timer')
    await manualEnd('2026-01-01T23:10')
    await save()
    assert.equal(await message(), error)
    await cancel()
  }

  // With no configured planner zone the same control uses the device zone.
  state.timer = null
  state.settings.timeZone = ''
  state.records = [{ ...original, planDay: '2026-01-02' }]
  state.days['2026-01-02'] = state.tasks.map(task => ({ ...task, day: '2026-01-02' }))
  await load()
  await open()
  await page.locator(nowButton).click()
  assert.deepEqual(await values(), ['30', '2026-01-02T06:40', '2026-01-02T07:10'])
  await cancel()
})

test('Daily Plan discloses unique focus files without changing the records', async t => {
  const { page, vault } = await openTestVault(t)
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  const state = fixture('ready')
  const path = letter => 'Coding/Example Note ' + letter + '.md'
  const focus = (id, hour, details = {}) => {
    const start = Date.parse(day + 'T' + hour + ':00:00Z')
    return { id, kind: 'focus', type: 'pomodoro', title: '', folder: 'Coding', taskId: null, planned: 25,
      start, end: start + 25 * MINUTE, ...details }
  }
  state.records = [
    focus('A', '09', { title: 'Stored task title', note: path('A'), comment: 'Draft outline',
      additionalTasks: [{ title: 'Second task', note: path('B') }],
      links: [{ path: path('A') }, { url: 'https://example.org/outline' }] }),
    focus('B', '10', { note: path('C'), links: [...'DEFG'].map(letter => ({ path: path(letter) })) }),
    focus('C', '11', { folder: 'Writing', title: 'Example outline', comment: 'First pass',
      links: [{ url: 'https://example.org/reference' }, { url: 'https://example.org/reference' }] }),
    focus('D', '14'),
    focus('E', '15', { note: path('F') }),
  ]
  await page.evaluate(async paths => {
    await app.vault.createFolder('Coding')
    for (const path of paths) await app.vault.create(path, '')
  }, [...'ABCDEFG'].map(path))
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(state))
  await openPlanner(page, vault, 'en', Date.parse(day + 'T18:00:00Z'))
  const stored = () => page.evaluate(async () => (await app.plugins.plugins['open-pomodoro'].loadData()).records)
  const before = await stored()
  assert.deepEqual(before, state.records)
  const row = id => '[data-op-focus="timeline-record-' + id + '"]'
  for (const width of [360, 1024]) {
    await page.setViewport({ width, height: 900 })
    const boxes = await page.$$eval('.op-record[data-kind="focus"]', rows => rows.map(row => {
      const title = row.querySelector('.op-record-title')
      const caption = title.querySelector('.op-record-caption')
      const fits = title.scrollWidth <= title.clientWidth + 1 && caption.getBoundingClientRect().right <= title.getBoundingClientRect().right + 1
      return { fits, height: row.getBoundingClientRect().height, left: title.getBoundingClientRect().left,
        // The kind is drawn as a tag whose separator is hidden, so read the caption's text rather than its rendering.
        title: title.querySelector('.op-record-caption').textContent, tag: !!caption.querySelector('.op-time-kind'), count: title.querySelector('.op-record-link-count')?.innerText ?? '',
        controls: title.querySelectorAll('summary').length }
    }))
    assert.deepEqual(boxes.map(box => box.title), ['Focus · Coding', 'Focus · Coding', 'Focus · Writing', 'Focus · Coding', 'Focus · Example Note F · Coding'])
    assert.deepEqual(boxes.map(box => box.tag), [true, true, true, true, true])
    assert.deepEqual(boxes.map(box => box.controls), [1, 1, 1, 0, 1])
    assert.deepEqual(boxes.map(box => box.count), ['3', '5', '1', '', '1'])
    for (const box of boxes) {
      assert.ok(box.fits, width + 'px clipped caption')
      if (width === 1024) assert.ok(Math.abs(box.height - boxes[3].height) <= 1, 'wide row heights: ' + boxes.map(b => b.height))
      assert.ok(Math.abs(box.left - boxes[3].left) <= 1)
    }
  }
  const toggle = async (id, open) => {
    await page.focus(row(id) + ' summary')
    await page.keyboard.press('Enter')
    assert.equal(await page.$eval(row(id) + ' details', el => el.open), open)
    assert.equal(await page.$('.op-record-form'), null)
  }
  const checkFiles = async (id, letters) => {
    const items = await page.$$eval(row(id) + ' li a[href^="obsidian:"]', links =>
      links.map(a => [a.innerText, new URL(a.href).searchParams.get('file')]))
    assert.deepEqual(items, [...letters].map(letter => ['Example Note ' + letter, path(letter)]))
  }

  await toggle('A', true)
  await checkFiles('A', 'AB')
  assert.equal(await page.$eval(row('A') + ' li:has(.op-record-comment)', el => el.innerText), 'Example Note A\nStored task title\nDraft outline')
  assert.equal(await page.$eval(row('A') + ' a[target="_blank"]', el => el.href), 'https://example.org/outline')
  if (process.env.OPENPOMODORO_FOCUS_FILES_SCREENSHOT) {
    await (await page.$('.op-records')).screenshot({ path: process.env.OPENPOMODORO_FOCUS_FILES_SCREENSHOT })
  }
  for (const letter of 'AB') {
    await page.click(row('A') + ' a[aria-label="Open ' + path(letter) + '"]')
    await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, path(letter))
    await page.evaluate(() => app.workspace.revealLeaf(app.workspace.getLeavesOfType('open-pomodoro-plan')[0]))
    await page.waitForSelector(row('A') + ' summary', { visible: true })
  }
  await toggle('A', false)
  assert.equal(await page.$eval(row('A') + ' summary', el => el.ariaLabel), 'Focus · Coding · 3 linked items')
  await toggle('B', true)
  await checkFiles('B', 'CDEFG')
  assert.equal(await page.$eval(row('B') + ' summary .op-record-link-count', el => el.innerText), '5')
  await toggle('C', true)
  assert.equal(await page.$eval(row('C') + ' li:has(.op-record-comment)', el => el.innerText), 'Example outline\nFirst pass')
  assert.deepEqual(await page.$$eval(row('C') + ' a[target="_blank"]', els => els.map(el => el.href)),
    ['https://example.org/reference', 'https://example.org/reference'])
  await toggle('E', true)
  await checkFiles('E', 'F')
  for (const [id, count] of [['A', 2], ['B', 5]]) {
    await page.hover('[data-op-focus="strip-record-' + id + '"]')
    assert.ok((await page.$eval('.op-curve-tooltip:not([hidden])', el => el.innerText)).includes(count + ' linked files'))
  }
  assert.deepEqual(await stored(), before)
  assert.equal(before[0].note, path('A'))
  assert.deepEqual(before[0].links[0], { path: path('A') })
  for (const [id, hour] of [['A', '09'], ['B', '10'], ['C', '11']]) {
    await page.click('[data-op-focus="record-' + id + '"]')
    await waitForEditor(page)
    assert.equal(await page.$eval('.op-record-form input[type="datetime-local"]', input => input.value), day + 'T' + hour + ':00')
    // Pressing Cancel must not fold the record's own details above the form and move the button away mid-click.
    await page.click('.op-record-form ::-p-aria(Cancel)')
    await page.waitForSelector('.op-record-form', { hidden: true })
  }
  assert.deepEqual(await stored(), before)
})

test('focus file counts exclude a linked folder and its README remains accessible', async t => {
  const { page, vault } = await openTestVault(t)
  const state = fixture('ready')
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  const folder = 'Coding/Examples'
  const first = 'Coding/First note.md', second = 'Coding/Second note.md'
  const readme = folder + '/README.md'
  await page.evaluate(async (folder, paths) => {
    await app.vault.createFolder('Coding')
    await app.vault.createFolder(folder)
    for (const path of paths) await app.vault.create(path, '')
  }, folder, [first, second, readme])
  state.records = [{ ...state.records[0], folder: 'Coding', note: first,
    additionalTasks: [{ title: 'Second note', note: second }], links: [{ path: first }, { path: folder }] }]
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(state))
  await openPlanner(page, vault, 'en', now)
  const summary = '.op-record[data-kind="focus"] summary'
  assert.equal(await page.$eval(summary, el => el.getAttribute('aria-label')), 'Focus · Coding · 3 linked items')
  await page.hover('[data-op-focus="strip-record-record-0"]')
  assert.match(await page.$eval('.op-curve-tooltip:not([hidden])', el => el.innerText), /2 linked files/)
  await page.click(summary)
  const details = '.op-record-expanded'
  assert.deepEqual(await page.$$eval(details + ' a', links => links.map(link => link.textContent)), ['First note', 'Second note'])
  const folderButton = details + ' button[aria-label="Open Coding/Examples"]'
  assert.equal(await page.$eval(folderButton, button => button.innerText), 'Examples')
  await page.click(folderButton)
  await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, readme)
  assert.deepEqual(await page.evaluate(async () => (await app.plugins.plugins['open-pomodoro'].loadData()).records), state.records)
})

test('focus counts follow the saved task list when references or tasks are removed', async t => {
  const { page, vault } = await openTestVault(t)
  const alpha = 'Projects/Alpha.md', beta = 'Projects/Beta.md', assets = 'Projects/Assets', url = 'https://example.com/spec'
  await page.evaluate(async (alpha, beta, assets) => {
    await app.vault.createFolder('Projects')
    await app.vault.createFolder(assets)
    for (const path of [alpha, beta]) await app.vault.create(path, '')
  }, alpha, beta, assets)
  const state = fixture('ready')
  Object.assign(state.records[0], { folder: 'Coding', title: 'Coding', comment: 'Draft outline',
    tasks: [alpha, beta, assets].map(path => ({ id: 'file:' + path, title: path.split('/').at(-1), path, standalone: true })), links: [{ url }] })
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(state))
  await openPlanner(page, vault, 'en', now)
  const summary = '[data-op-focus="record-summary-record-0"]'
  const count = summary + ' .op-record-link-count'
  for (const [index, path] of [url, assets, beta, alpha].entries()) {
    const total = 4 - index
    const tasks = Math.min(3, total)
    const label = 'Focus · Coding · ' + tasks + (tasks === 1 ? ' task' : ' tasks')
    assert.ok(await page.$('::-p-aria(' + label + ')'))
    assert.equal(await page.$eval(count, el => el.innerText), String(tasks))
    if (index === 0) {
      await page.click(summary)
      assert.equal(await page.$eval(count, el => el.innerText), '3')
      await page.click(summary)
    }
    await page.hover('[data-op-focus="strip-record-record-0"]')
    const tooltip = await page.$eval('.op-curve-tooltip:not([hidden])', el => el.innerText)
    assert.match(tooltip, /Alpha.md/)
    assert.equal(tooltip.includes('Beta.md'), tasks >= 2)
    assert.doesNotMatch(tooltip, /https:\/\//)
    await page.click('[data-op-focus="record-record-0"]')
    await waitForEditor(page)
    assert.equal(await page.$$eval('.op-record-links .op-record-link-chip', els => els.length), total - tasks)
    assert.equal(await page.$$eval('.op-record-plan-choice .op-task-entry', els => els.length), tasks)
    await page.locator(index === 0 ? '.op-record-links button[aria-label="Remove ' + path + '"]'
      : '.op-task-entry[data-task-id="file:' + path + '"] .op-task-action').click()
    await page.locator('.op-record-form .mod-cta').click()
    await page.waitForSelector('.op-record-form', { hidden: true })
  }
  assert.equal(await page.$(count), null)
  await page.click(summary)
  assert.equal(await page.$eval('details[open] .op-record-comment', el => el.innerText), 'Draft outline')
})

test('focus file details retain remarks and missing paths in a narrow pane', async t => {
  const { page, vault } = await openTestVault(t)
  await page.setViewport({ width: 360, height: 900 })
  const state = fixture('ready')
  const name = 'Long fictional filename '.repeat(7).trim()
  const note = 'Coding/' + name + '.md'
  state.records = [{ ...state.records[0], folder: 'Long fictional module '.repeat(8).trim(), note, type: 'legacy-focus', comment: 'First remark',
    additionalTasks: [{ title: 'Archived task', note, comment: 'Next remark' }],
    links: Array.from({ length: 11 }, (_, i) => ({ path: 'Coding/Archived ' + i + '.md' })) }]
  for (const language of ['zh', 'en']) {
    await openPlanner(page, vault, language, now)
    await page.evaluate(measure, state)
    const layout = await page.$eval('.op-record-disclosure summary', el => {
      const count = el.querySelector('.op-record-link-count')
      const title = el.closest('.op-record-title').getBoundingClientRect()
      const box = el.getBoundingClientRect()
      const caption = el.closest('.op-record-title').querySelector('.op-record-caption')
      const cs = getComputedStyle(caption)
      return { label: el.ariaLabel, count: count.innerText, height: box.height,
        ellipsis: cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap' && caption.scrollWidth > caption.clientWidth,
        fits: box.left >= title.left - 1 && box.right <= title.right + 1 && count.scrollWidth <= count.clientWidth + 1 }
    })
    assert.ok(layout.label.endsWith(language === 'zh' ? '12 个关联项目' : '12 linked items'))
    assert.equal(layout.count, '12')
    // Record captions stay on one line and end in an ellipsis; the summary's name keeps the full text.
    assert.ok(layout.fits && layout.ellipsis && layout.height < 30, JSON.stringify(layout))
  }
  await page.click('.op-record-disclosure summary')
  const list = '.op-record-expanded'
  assert.equal(await page.$eval(list + ' > div', el => el.innerText), 'legacy-focus')
  assert.equal(await page.$eval(list + ' li:first-child span', el => el.innerText), name)
  assert.deepEqual(await page.$$eval(list + ' li:first-child .op-record-comment', els => els.map(el => el.innerText)),
    ['First remark', 'Next remark'])
  assert.equal(await page.$(list + ' :is(a,button)'), null)
  assert.equal(await page.$$eval(list + ' li', els => els.length), 12)
  assert.ok(await page.$eval(list, el => el.scrollWidth <= el.clientWidth + 1))
})

test('file notes follow their filenames in the timeline and editor, wrapping in narrow panes', async t => {
  const titles = ['LeetCode_0005_Longest_Palindromic_Substring.md',
    'LeetCode_0019_Remove_Nth_Node_From_End_of_List.md', 'LeetCode_0198_House_Robber.md']
  const tasks = titles.map(title => ({ id: title, title, path: 'Coding/' + title }))
  tasks[0].comment = '中心扩展法'
  tasks[2].comment = 'Dynamic programming'
  await checkAssignmentNotes(t, tasks, 'file', async tasks => {
    for (const task of tasks) await app.vault.create(task.path, '')
  })
})

test('task notes follow folders, plain tasks and missing files in the timeline and editor', async t => {
  const folder = 'chapter-04-evaluation-and-model-comparison'
  await checkAssignmentNotes(t, [
    { id: 'chapter', title: folder, path: 'Coding/' + folder, comment: 'Review' },
    { id: 'plain', title: 'Compare the baseline with the new model results', comment: '复查指标' },
    { id: 'missing', title: 'Previous experiment results', path: 'Coding/Old.md', comment: 'Archived' },
  ], 'task', async tasks => {
    await app.vault.createFolder(tasks[0].path)
  })
})

async function checkAssignmentNotes(t, tasks, kind, createItems) {
  const { page, vault } = await openTestVault(t)
  await page.setViewport({ width: 1200, height: 900 })
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  const titles = tasks.map(task => task.title)
  state.records[0].tasks = tasks
  await page.evaluate(async () => { await app.vault.createFolder('Coding') })
  await page.evaluate(createItems, tasks)
  await page.evaluate(measure, state)
  await page.locator('[data-op-focus="record-summary-record-0"]').click()
  await motionSettled(page)
  const expanded = '.op-record-disclosure[open] .op-record-expanded'
  const comments = await page.$$eval(expanded + ' .op-record-plan-task .op-record-comment', notes => notes.map(note => {
    const title = note.previousElementSibling?.getBoundingClientRect()
    const box = note.getBoundingClientRect()
    return { title: note.previousElementSibling?.textContent, inline: !!title && title.right < box.left && Math.abs(title.top - box.top) < 4 }
  }))
  assert.deepEqual(comments, tasks.filter(task => task.comment).map(task => ({ title: task.title, inline: true })))
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$(expanded)).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'timeline-' + kind + '-notes.png') })
  }
  await page.locator('[data-op-focus="record-record-0"]').click()
  await waitForEditor(page)
  assert.equal(await page.$('.op-record-links .op-record-link-chip'), null)
  assert.equal(await page.$('.op-task-entry .op-assignment-comment:not([hidden])'), null)
  assert.deepEqual(await page.$$eval('.op-task-entry .op-session-title', els => els.map(el => el.textContent)),
    titles.map(title => title.replace(/\.md$/i, '')))
  assert.equal(await page.$$eval('.op-task-entry button.op-session-title', els => els.length), kind === 'file' ? 3 : 1)
  await page.$$eval('.op-edit-task-note', buttons => buttons.forEach(button => button.click()))
  assert.deepEqual(await page.$$eval('.op-assignment-comment:not([hidden])', els => els.map(el => el.value)),
    tasks.map(task => task.comment ?? ''))
  for (const width of [1200, 360]) {
    await page.setViewport({ width, height: 900 })
    await motionSettled(page)
    assert.ok(await page.$eval(expanded, el => el.scrollWidth <= el.clientWidth + 1))
    if (width === 360) {
      assert.ok(await page.$eval(expanded + ' .op-record-plan-task .op-record-comment', note =>
        note.getBoundingClientRect().top >= note.previousElementSibling.getBoundingClientRect().bottom))
    }
    const layout = await page.$$eval('.op-task-entry', rows => rows.map(row => {
      const box = row.getBoundingClientRect()
      const title = row.querySelector('.op-session-title').getBoundingClientRect()
      const input = row.querySelector('.op-assignment-comment').getBoundingClientRect()
      const action = row.querySelector('.op-task-action').getBoundingClientRect()
      const note = row.querySelector('.op-edit-task-note').getBoundingClientRect()
      return { sameLine: Math.abs(action.top - note.top) <= 1 && title.right <= note.left && title.top < note.bottom,
        fits: row.scrollWidth <= row.clientWidth + 1 && action.right <= box.right + 1,
        aligned: Math.abs(input.left - box.left) <= 1 && Math.abs(input.right - box.right) <= 1,
        below: input.top >= Math.max(title.bottom, action.bottom) - 1 }
    }))
    assert.equal(layout.length, tasks.length)
    assert.ok(layout.every(item => item.sameLine && item.fits && item.aligned && item.below), JSON.stringify({ width, layout }))
    if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
      const field = await page.$('.op-record-task-field')
      await field.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await field.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, kind + '-notes-' + width + '.png') })
    }
  }
}

test('session tasks keep separate identities, draft notes and references without changing the plan', async t => {
  const { page, vault } = await openTestVault(t)
  await page.setViewport({ width: 1280, height: 920 })
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  const folder = 'machine-learning-system-design'
  const titles = ['04-functional-vs-non-functional-requirements.md', '05-defining-success-business-metrics-vs-ml-metrics.md',
    '07-back-of-the-envelope-estimation-for-ml-systems.md']
  const children = titles.map((title, index) => ({
    id: String(index), title, path: folder + '/' + title, done: index < 2,
    ...(index < 2 && { completedAt: now - (150 - index) * MINUTE }),
  }))
  const shared = folder + '/Notes'
  children.push(...['Draft', 'Review'].map(title => ({ id: title, title, path: shared, done: false })))
  state.settings.moduleFolders = [folder]
  state.days[day] = state.tasks = [{ ...state.tasks[0], folder, id: folder, children, title: '' }]
  const tasks = children.slice(0, 2).map(({ id, title, path }) => ({ id, title, path }))
  tasks[0].comment = '补充延迟、吞吐量和可用性的例子。'
  state.records = [{ ...state.records[0], title: folder, folder, taskId: folder, tasks, planDay: day,
    start: now - 161 * MINUTE, end: now - 130 * MINUTE }]
  await page.evaluate(measure, state)
  await page.evaluate(async ({ children, shared }) => {
    for (const task of children.slice(0, 3)) await app.vault.create(task.path, '')
    await app.vault.createFolder(shared)
    await app.vault.create('Reference.md', '')
  }, { children, shared })
  const open = async () => {
    await page.locator('[data-op-focus="record-record-0"]').click()
    await waitForEditor(page)
  }
  await open()
  const picker = '.op-record-form .op-record-plan-choice'
  const select = id => page.locator(picker + ' .op-task-action[value="' + id + '"]').click()
  assert.equal(await page.$(picker + ' .op-session-status'), null)
  const notes = picker + ' .op-edit-task-note'
  const icons = await page.$$eval(picker + ' .op-task-entry .clickable-icon', buttons => buttons.map(button => ({
    label: button.ariaLabel, text: button.textContent, svg: !!button.querySelector('svg'),
    width: button.offsetWidth, height: button.offsetHeight,
  })))
  assert.deepEqual(icons.map(icon => icon.label.split(' · ')[0]), ['查看备注', '从本轮移除', '写备注', '从本轮移除'])
  assert.ok(icons.every(icon => !icon.text && icon.svg && icon.width === icon.height && icon.width >= 32))
  assert.deepEqual(await page.$$eval(notes, buttons => buttons.map(button => getComputedStyle(button, '::after').width)), ['5px', 'auto'])
  assert.equal(await page.$(picker + ' input[type=checkbox], .op-record-link-chip'), null)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$('.op-record-form')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'session-tasks.png') })
  }
  await page.focus(notes)
  await page.keyboard.press('Enter')
  await page.$eval('.op-assignment-comment:focus', input => input.select())
  await page.keyboard.press('Backspace')
  assert.equal(await page.$(notes + '.op-has-note'), null)
  await page.keyboard.type('Draft note')
  // Dismissing an IME candidate must leave the field and the record open.
  const ime = await page.createCDPSession()
  await ime.send('Input.imeSetComposition', { text: '字', selectionStart: 1, selectionEnd: 1 })
  await page.keyboard.press('Escape')
  await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  await ime.detach()
  assert.equal(await page.$eval('.op-record-form:not([inert]) .op-assignment-comment:focus', el => el.value), 'Draft note')
  await page.keyboard.press('Escape')
  assert.ok(await page.$(notes + '.op-has-note[aria-expanded=false]:focus'))
  await select('0')
  await page.locator('.op-undo-unlink').click()
  assert.deepEqual(await page.$$eval(picker + ' .op-task-entry', rows => rows.map(row => row.dataset.taskId)), ['0', '1'])
  assert.equal(await page.$eval('[data-task-id="0"] .op-assignment-comment', input => input.value), 'Draft note')
  await select('0')
  await page.locator('.op-plan-candidates > summary').click()
  await select('0')
  assert.equal(await page.$eval('[data-task-id="0"] .op-assignment-comment', input => input.value), 'Draft note')
  await select('Draft')
  await select('Review')
  await select('Draft')
  await page.locator('.op-record-form .op-add-record-link').click()
  await page.locator('.op-path-result[data-path="Reference.md"]').click()
  await page.locator('.op-record-form .mod-cta').click()
  await page.waitForSelector('.op-record-form', { hidden: true })
  const saved = await page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state)
  assert.deepEqual(saved.days[day][0].children, children)
  assert.deepEqual(saved.records[0].tasks.map(task => task.id), ['1', '0', 'Review'])
  assert.equal(saved.records[0].tasks[1].comment, 'Draft note')
  assert.deepEqual(saved.records[0].links, [{ path: 'Reference.md' }])
  assert.equal(totals(recordsOn(saved, day)).focus, 31 * MINUTE)
})

test('one focus task list retains files, folders, remarks and plan IDs through edits and a desktop restart', async t => {
  const desktop = await openTestVault(t)
  let page = desktop.page
  const state = fixture('ready')
  const folder = 'Coding'
  const paths = ['Coding/A.md', 'Coding/Notes/A.md', 'Coding/B.md']
  const children = [{ id: 'planned-a', title: 'Planned A', path: paths[0], done: false }]
  const coding = { ...state.tasks[0], folder, title: '', children }
  state.days[day] = state.tasks = [coding, state.tasks[2]]
  const start = now - 60 * MINUTE
  const link = { url: 'https://example.org/outline' }
  const original = { kind: 'focus', id: 'example', taskId: coding.id, folder, title: folder, note: null, type: null,
    comment: 'Session remark', tasks: [{ id: children[0].id, title: children[0].title, path: paths[0], comment: 'First draft' }],
    links: [link], planned: 25, planDay: day, start, end: start + 25 * MINUTE }
  state.records = [original]
  await page.evaluate(async paths => {
    await app.vault.createFolder('Coding')
    await app.vault.createFolder('Writing')
    await app.vault.createFolder('Coding/Notes')
    for (const path of paths) await app.vault.create(path, '')
  }, paths)
  const file = join(desktop.vault, '.obsidian/plugins/open-pomodoro/data.json')
  await writeFile(file, JSON.stringify(state))
  await openPlanner(page, desktop.vault, 'en', now)
  const form = '.op-record-form'
  const open = async () => {
    await page.locator('[data-op-focus="record-example"]').click()
    await waitForEditor(page)
  }
  const close = async selector => {
    await page.$eval(form + ' ' + selector, button => button.click())
    await page.waitForSelector(form, { hidden: true })
  }
  const pick = async path => {
    await page.locator(form + ' .op-add-task-file').click()
    await page.locator('.op-path-picker input').fill(path.split('/').at(-1))
    await page.locator('.op-path-result[data-path="' + path + '"]').click()
    if (path === 'Coding/Notes') await page.locator('.op-path-use').click()
    await page.waitForSelector('.op-path-picker', { hidden: true })
  }
  const taskRow = path => form + ' .op-task-entry:has(.op-session-title[title="' + path + '"])'
  const remove = path => page.locator(taskRow(path) + ' .op-task-action').click()
  const save = () => close('.mod-cta')
  const read = async () => JSON.parse(await readFile(file, 'utf8')).records[0]

  await open()
  await remove(paths[0])
  assert.equal(await page.$(taskRow(paths[0])), null)
  await page.locator(form + ' .op-plan-candidates > summary').click()
  await page.locator(form + ' .op-task-action[value="planned-a"]').click()
  assert.equal(await page.$eval(taskRow(paths[0]) + ' input', el => el.value), 'First draft')
  await close('::-p-aria(Cancel)')
  assert.deepEqual(await read(), original)

  await open()
  await pick(paths[1])
  await pick('Coding/Notes')
  await page.locator(taskRow(paths[1]) + ' .op-edit-task-note').click()
  await page.locator(taskRow(paths[1]) + ' input[aria-label="Task note · A"]').fill('The second A')
  await save()
  const saved = await read()
  assert.deepEqual(saved.tasks.map(task => [task.path, task.comment]), [
    [paths[0], 'First draft'], [paths[1], 'The second A'], ['Coding/Notes', undefined],
  ])
  assert.deepEqual(saved.links, [link])
  assert.equal(saved.comment, 'Session remark')
  assert.deepEqual([saved.start, saved.end], [original.start, original.end])

  page = await desktop.restart()
  await openPlanner(page, desktop.vault, 'en', now)
  const summary = '[data-op-focus="record-summary-example"]'
  assert.equal(await page.$eval(summary, el => el.ariaLabel), 'Focus · Coding · 3 tasks')
  await page.focus(summary)
  await page.keyboard.press('Enter')
  const body = '.op-record-disclosure[open] .op-record-expanded'
  assert.deepEqual(await page.$$eval(body + ' .op-record-plan-task a', els => els.map(el => new URL(el.href).searchParams.get('file'))), paths.slice(0, 2))
  assert.equal(await page.$eval(body + ' .op-record-plan-task button', el => el.ariaLabel), 'Open Coding/Notes')
  assert.deepEqual(await page.$$eval(body + ' .op-record-comment', els => els.map(el => el.textContent)), ['First draft', 'The second A', 'Session remark'])
  assert.equal(await page.$eval(body + ' a[target="_blank"]', el => el.href), link.url)
  await open()
  await remove(paths[1])
  // Returning to the original date restores the edited selection, including the removal.
  for (const date of [shiftDay(day, -1), day]) {
    for (const [field, time] of [['Start time', saved.start], ['End time', saved.end]]) {
      await page.$eval(form + ' input[aria-label="' + field + '"]', (input, value) => {
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }, date + 'T' + new Date(time).toISOString().slice(11, 16))
    }
  }
  await pick(paths[2])
  await save()
  assert.deepEqual((await read()).tasks.map(task => task.path), [paths[0], 'Coding/Notes', paths[2]])

  await open()
  await page.locator(form + ' button[aria-haspopup="menu"]').click()
  await page.locator('.menu-item ::-p-text(Writing)').click()
  await save()
  const moved = await read()
  assert.equal(moved.taskId, 'Writing')
  assert.deepEqual(moved.tasks ?? [], [])
  assert.deepEqual(moved.links, [link])
  assert.equal(moved.comment, 'Session remark')
  assert.equal(moved.end - moved.start, 25 * MINUTE)
})

function quickLabelFixture(owner = day, left = '08:00:00', right = '09:00:00') {
  const state = fixture('ready')
  const stamp = time => Date.parse(owner + 'T' + time + 'Z')
  const record = { planDay: owner, title: '', planned: null, taskId: null, type: null }
  state.records = [
    { ...record, id: 'left', kind: 'break', start: stamp(left) - 25 * MINUTE, end: stamp(left) },
    { ...record, id: 'right', kind: 'focus', start: stamp(right), end: stamp(right) + 25 * MINUTE, title: 'Fictional study' },
  ]
  return state
}

function loadQuickLabelFixture(state) {
  return app.plugins.plugins['open-pomodoro'].store.replace(state)
}

function quickLabelTimeline(page) {
  const buttons = '.op-gap-labels [data-op-focus^="label-"]'
  const read = () => page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state)
  const figures = () => page.$$eval('.op-focus-summary, .op-wake-legend', els => els.map(el => el.textContent))
  const labels = () => page.$$eval(buttons, els => els.map(el => el.textContent))
  const click = async (name, start, end, owner, gesture = 'click') => {
    const before = await read()
    const stats = await figures()
    const button = '[data-op-focus="label-' + name + '-' + start + '"]'
    await page.click(button)
    assert.deepEqual((await read()).records, before.records)
    assert.equal(await page.$eval(button, el => el.ariaPressed), 'true')
    const save = '[data-op-focus="apply-labels-' + start + '"]'
    if (gesture === 'double') {
      assert.equal(await page.$eval(save, el => {
        el.click()
        el.click()
        return [...el.closest('.op-record-gap').querySelectorAll('button')].every(button => button.disabled)
      }), true)
    } else if (gesture === 'keyboard') {
      await focusWindow(page)
      await page.focus(button)
      await page.keyboard.press('Enter')
    } else await page.click(save)
    await page.waitForSelector(button, { hidden: true })
    const after = await read()
    const added = after.records.at(-1)
    assert.deepEqual(after.records.slice(0, -1), before.records)
    assert.deepEqual(added, { id: added.id, planDay: owner, kind: 'other', type: name, note: null, title: '',
      planned: null, taskId: null, start, end })
    assert.deepEqual(after.timer, before.timer)
    assert.deepEqual(await figures(), stats)
    return added
  }
  return { read, labels, click }
}

test('a seven-minute gap between focus sessions becomes an editable break without an inline Undo', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = quickLabelFixture(day, '11:32:14', '11:39:14')
  state.records[0].kind = 'focus'
  state.settings.gapLabelDefaults = []
  await page.evaluate(loadQuickLabelFixture, state)
  const { read } = quickLabelTimeline(page)
  const before = await read()
  const start = before.records[0].end, end = before.records[1].start
  const shortcut = '[data-op-focus="log-break-' + start + '"]'
  assert.equal(await page.$eval(shortcut, el => el.textContent), '休息')
  await page.$eval(shortcut, el => { el.click(); el.click() })
  const breakRow = '.op-record[data-kind="break"]'
  await page.waitForSelector(breakRow)
  const after = await read()
  assert.deepEqual(after.records.slice(0, -1), before.records)
  const record = after.records.at(-1)
  assert.deepEqual([record.kind, record.start, record.end, record.planDay], ['break', start, end, day])
  assert.deepEqual(totals(after.records), { ...totals(before.records), rest: 7 * MINUTE })
  assert.equal(await page.$('.op-record-gap, .op-record-form'), null)
  const pencil = '[data-op-focus="record-' + record.id + '"]'
  assert.deepEqual(await page.$$eval(breakRow + ' button', buttons => buttons.map(b => b.dataset.opFocus)), ['record-' + record.id])
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$('.op-records')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'filled-gap-break.png') })
  }
  await page.click(pencil)
  await waitForEditor(page)
})

test('opting in records a short gap when the focus finishes and the break stays editable after reopening the planner', async t => {
  const desktop = await openTestVault(t)
  let page = desktop.page
  await openPlanner(page, desktop.vault, 'zh', now)
  const state = fixture('focus')
  const start = state.timer.startedAt
  const previous = { ...state.records[0], start: start - 32 * MINUTE, end: start - 7 * MINUTE }
  const older = { ...previous, id: 'older', start: previous.start - 32 * MINUTE, end: previous.start - 7 * MINUTE }
  state.records = [older, previous]
  await page.evaluate(measure, state)
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
  const settings = await moduleSettingsWindow(page)
  const toggle = settings.locator(() => [...document.querySelectorAll('.op-settings .setting-item')]
    .find(row => row.querySelector('.setting-item-name')?.textContent === '自动记录短休息')?.querySelector('.checkbox-container'))
  assert.equal(await toggle.map(el => el.classList.contains('is-enabled')).wait(), false)
  await toggle.click()
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.settings.autoBreakShortGaps)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    const row = await settings.evaluateHandle(() => [...document.querySelectorAll('.op-settings .setting-item')]
      .find(el => el.querySelector('.setting-item-name')?.textContent === '自动记录短休息'))
    await row.asElement().screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'auto-gap-break-setting.png') })
  }
  await page.evaluate(() => app.setting.close())
  assert.deepEqual((await quickLabelTimeline(page).read()).records.map(r => r.id), ['older', previous.id])
  await page.click('.op-now-actions .op-solid')
  await page.waitForFunction(start => app.plugins.plugins['open-pomodoro'].store.state.records
    .some(r => r.kind === 'break' && r.start === start), {}, previous.end)
  await page.evaluate(async () => {
    const plugin = app.plugins.plugins['open-pomodoro']
    await plugin.run({ type: 'end-break', id: plugin.store.state.timer.id })
  })
  const before = await quickLabelTimeline(page).read()
  const rest = before.records.find(r => r.kind === 'break' && r.start === previous.end)
  assert.deepEqual([rest.kind, rest.start, rest.end], ['break', previous.end, start])
  page = await desktop.restart()
  await openPlanner(page, desktop.vault, 'zh', now)
  const row = '[data-op-focus="timeline-record-' + rest.id + '"]'
  await page.waitForSelector(row)
  assert.deepEqual(await page.$$eval(row + ' button', buttons => buttons.map(b => b.dataset.opFocus)), ['record-' + rest.id])
  const after = await quickLabelTimeline(page).read()
  assert.deepEqual(after.records, before.records)
  assert.equal(after.settings.autoBreakShortGaps, true)
  await page.click(row + ' button')
  await waitForEditor(page)
})

test('the Break shortcut shares the activity button style before and after expanding the gap', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = quickLabelFixture(day, '11:32:14', '11:39:14')
  state.records[0].kind = 'focus'
  state.settings.gapLabelDefaults = ['wash-up', 'meal', 'commute', 'poop']
  await page.evaluate(loadQuickLabelFixture, state)
  const start = state.records[0].end
  const shortcut = '[data-op-focus="log-break-' + start + '"]'
  const appearance = el => {
    const style = getComputedStyle(el)
    return [style.borderTopWidth, style.backgroundColor, style.boxShadow, style.height, style.fontSize,
      style.fontWeight, style.paddingInline, style.gap, getComputedStyle(el.querySelector('svg')).width]
  }
  const collapsed = await page.$eval(shortcut, appearance)
  assert.deepEqual(collapsed.slice(0, 3), ['0px', 'rgba(0, 0, 0, 0)', 'none'])
  await openGapActions(page, start)
  await page.mouse.move(0, 0)
  assert.deepEqual(await page.$eval(shortcut, appearance), collapsed)
  assert.deepEqual(await page.$eval('.op-gap-labels button', appearance), collapsed)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$('.op-records')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'gap-shortcuts-expanded.png') })
  }
  await page.click('[data-op-focus="label-meal-' + start + '"]')
  await page.focus(shortcut)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.op-record[data-kind="break"] [data-op-focus^="record-"]:focus')
  const { records } = await quickLabelTimeline(page).read()
  assert.deepEqual(records.map(record => record.kind), ['focus', 'focus', 'break'])
})

test('configured gap labels take precedence over recorded activity, save once through the timeline, and reject a stale row', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const { read, labels, click } = quickLabelTimeline(page)
  const state = quickLabelFixture(day, '08:00:00.123', '09:00:00.456')
  const [left, right] = state.records
  state.settings.gapLabelDefaults = ['commute', 'meal', 'exercise', 'walk']
  const history = (type, daysAgo, time, minutes) => {
    const owner = shiftDay(day, -daysAgo)
    const start = Date.parse(owner + 'T' + time + 'Z')
    return { ...left, id: type + daysAgo + time, planDay: owner, kind: 'other', type, title: 'Fictional remark', start, end: start + minutes * MINUTE }
  }
  for (let n = 1; n <= 4; n++) {
    state.records.push(history('walk', n, '18:00', 30), history('sleep', n, '00:00', 360))
    if (n <= 3) state.records.push(history('commute', n, '08:10', 40))
    if (n <= 2) state.records.push(history('meal', n, '08:00', 30))
  }
  state.records.push(history('commute', 1, '08:50', 10), { ...history('other', 1, '08:15', 5), title: 'Dentist' },
    history('game', 20, '08:00', 30))
  // Waking and the first focus bound today's gap.
  Object.assign(left, { kind: 'other', type: 'sleep', start: left.end - 8 * 60 * MINUTE })
  await page.evaluate(loadQuickLabelFixture, state)
  await openGapActions(page, left.end)
  assert.deepEqual(await labels(), ['Commute', 'Meal', 'Exercise', 'Walk'])
  assert.deepEqual(await page.$$eval('.op-gap-labels button', els => els.map(el => el.getAttribute('aria-label'))).then(names => names.slice(0, 4)),
    ['Commute', 'Meal', 'Exercise', 'Walk'].map(name => 'Label 08:00–09:00 as ' + name))
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    const list = await page.$('.op-records')
    await list.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'gap-labels.png') })
  }
  await page.setViewport({ width: 360, height: 900 })
  const firstButton = '[aria-label="Label 08:00–09:00 as Commute"]'
  await focusWindow(page)
  await page.focus(firstButton)
  for (const next of ['Meal', 'Exercise', 'Walk', 'Other…', 'Merge into previous', 'Merge into next']) {
    await page.keyboard.press('Tab')
    const label = await page.evaluate(() => document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent)
    assert.ok(label.includes(next), label)
  }
  assert.ok(await page.$eval('.op-record-gap', row => [...row.querySelectorAll('button')].every(button => {
    const box = button.getBoundingClientRect()
    const bounds = row.getBoundingClientRect()
    return box.width > 0 && box.left >= bounds.left && box.right <= bounds.right
  })))
  const initial = (await read()).records
  const saved = await click('commute', left.end, right.start, day, 'double')
  const pencil = '[data-op-focus="record-' + saved.id + '"]'
  await page.click(pencil)
  await waitForEditor(page)
  await page.select('.op-record-form select[aria-label="Activity type"]', 'walk')
  await page.click('.op-record-form .mod-cta')
  await page.waitForSelector('.op-record-form', { hidden: true })
  assert.equal((await read()).records.at(-1).type, 'walk')
  await page.click(pencil)
  await waitForEditor(page)
  await page.click('.op-form-remove')
  await page.click('.modal .mod-warning')
  await page.waitForSelector(pencil, { hidden: true })
  assert.deepEqual((await read()).records, initial)

  state.records = [left, right, history('commute', 1, '08:20', 20)]
  await page.evaluate(loadQuickLabelFixture, state)
  await openGapActions(page, left.end)
  assert.deepEqual(await labels(), ['Commute', 'Meal', 'Exercise', 'Walk'])
  const partial = { kind: 'other', type: 'nap', title: '', taskId: null, start: left.end + 10 * MINUTE, end: left.end + 25 * MINUTE }
  const before = await read()
  for (const label of ['commute', 'meal']) await page.click('[data-op-focus="label-' + label + '-' + left.end + '"]')
  // Start another ordinary save while this row is still visible. The store serializes both actions.
  await page.evaluate(async record => {
    const save = app.plugins.plugins['open-pomodoro'].run({ type: 'add-record', id: 'partial', record })
    document.querySelector('[data-op-focus^="apply-labels-"]').click()
    await save
  }, partial)
  await page.waitForFunction(() => document.querySelector('.notice-container')?.textContent.includes('This gap has changed'))
  const after = await read()
  assert.equal(after.records.length, before.records.length + 1)
  assert.deepEqual(after.records.slice(0, -1), before.records)
  assert.equal(after.records.at(-1).id, 'partial')
  assert.equal(await page.$$eval('.op-record-gap', els => els.length), 2)
})

test('gap label defaults, timer boundaries, long gaps and plan ownership survive ordinary planner workflows', async t => {
  const { page: first, vault, restart } = await openTestVault(t)
  let page = first
  const state = quickLabelFixture()
  const dataFile = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const legacy = JSON.stringify(state, null, 2)
  await writeFile(dataFile, legacy)
  await openPlanner(page, vault, 'en', now)
  let timeline = quickLabelTimeline(page)
  const restartPlanner = async () => {
    page = await restart()
    // Let Obsidian reveal the interactive workspace before installing the fixture clock.
    await page.waitForSelector('#startup-snapshot', { hidden: true })
    await openPlanner(page, vault, 'en', now)
    timeline = quickLabelTimeline(page)
  }
  assert.equal(await readFile(dataFile, 'utf8'), legacy)
  await openGapActions(page)
  assert.deepEqual(await timeline.labels(), ['Wash up', 'Meal', 'Commute'])
  const original = (await timeline.read()).records
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
  const settings = await moduleSettingsWindow(page)
  const add = () => settings.locator('button::-p-text(Add label)')
  const checkOrder = async labels => {
    await settings.waitForFunction(labels => {
      const names = [...document.querySelectorAll('.op-settings .setting-item-name')].map(el => el.textContent)
      return JSON.stringify(names.filter(name => /^\d+ · /.test(name))) === JSON.stringify(labels.map((name, i) => (i + 1) + ' · ' + name))
    }, {}, labels)
    assert.deepEqual(await timeline.labels(), labels)
  }
  const savedLabels = async () => JSON.parse(await readFile(dataFile, 'utf8')).settings.gapLabelDefaults
  await checkOrder(['Wash up', 'Meal', 'Commute'])
  assert.equal(await add().map(el => el.disabled).wait(), false)
  await settings.click('[aria-label="Move up · Commute"]')
  await checkOrder(['Wash up', 'Commute', 'Meal'])
  await settings.click('[aria-label="Move down · Wash up"]')
  await checkOrder(['Commute', 'Wash up', 'Meal'])
  assert.deepEqual(await savedLabels(), ['commute', 'wash-up', 'meal'])
  for (const [i, label] of ['Commute', 'Wash up', 'Meal'].entries()) {
    await settings.click('[aria-label="Remove · ' + label + '"]')
    await checkOrder(['Commute', 'Wash up', 'Meal'].slice(i + 1))
  }
  assert.deepEqual(await savedLabels(), [])
  const edited = ['Shower', 'Cooking', 'Chores', 'Nap']
  for (const [i, label] of edited.entries()) {
    await add().click()
    const picker = await settings.$('.prompt-input') ? settings : page
    await picker.waitForSelector('.suggestion-item')
    const choices = await picker.$$eval('.suggestion-item', els => els.map(el => el.textContent))
    assert.ok(!choices.some(choice => ['Sleep', 'Other', ...edited.slice(0, i)].includes(choice)))
    await picker.type('.prompt-input', label)
    await picker.locator('.suggestion-item::-p-text(' + label + ')').click()
    await checkOrder(edited.slice(0, i + 1))
  }
  assert.deepEqual(await savedLabels(), ['shower', 'cooking', 'chores', 'nap'])
  await page.evaluate(() => app.setting.close())
  const reopen = async () => {
    await page.evaluate(() => app.workspace.detachLeavesOfType('open-pomodoro-plan'))
    await page.waitForFunction(() => !app.workspace.getLeavesOfType('open-pomodoro-plan').length)
    await page.evaluate(() => app.plugins.plugins['open-pomodoro'].open())
    await page.waitForSelector('.op-view .op-now')
  }
  await reopen()
  await openGapActions(page)
  assert.deepEqual(await timeline.labels(), edited)
  await restartPlanner()
  await openGapActions(page)
  assert.deepEqual(await timeline.labels(), edited)
  assert.deepEqual((await timeline.read()).records, original)
  await page.click(GAP_ADD)
  await waitForEditor(page)
  const gapTypes = () => page.$eval('.op-record-form select[aria-label="Activity type"]', el => [...el.options].map(option => option.text))
  assert.deepEqual(await gapTypes(), [...edited, 'Other'])
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].run({ type: 'settings', value: { gapLabelDefaults: [] } }))
  assert.deepEqual(await gapTypes(), ['Other'])
  await page.click('.op-record-form ::-p-aria(Cancel)')
  await page.waitForSelector('.op-record-form', { hidden: true })
  await page.click(GAP_ADD)
  await waitForEditor(page)
  assert.deepEqual(await gapTypes(), ['Other'])
  await page.click('.op-record-form ::-p-aria(Cancel)')
  await page.waitForSelector('.op-record-form', { hidden: true })

  const owner = '2026-11-27'
  const zone = quickLabelFixture(owner, '02:25:00', '03:15:00')
  await page.evaluate(loadQuickLabelFixture, zone)
  const show = date => page.evaluate(day => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(day), date)
  await show(owner)
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].run({ type: 'settings', value: { timeZone: 'America/Los_Angeles' } }))
  await openGapActions(page, zone.records[0].end)
  const saved = await timeline.click('commute', zone.records[0].end, zone.records[1].start, owner, 'keyboard')
  const checkDay = async () => {
    await show(shiftDay(owner, -1))
    assert.equal(await page.$('[data-op-focus="record-' + saved.id + '"]'), null)
    await show(owner)
    assert.ok(await page.$('[data-op-focus="record-' + saved.id + '"]'))
    assert.deepEqual(await timeline.labels(), [])
  }
  await reopen()
  await checkDay()
  await restartPlanner()
  await checkDay()

  const overnight = quickLabelFixture(owner, '23:40:00', '00:20:00')
  for (const key of ['start', 'end']) overnight.records[1][key] += 1440 * MINUTE
  await page.evaluate(loadQuickLabelFixture, overnight)
  await show(owner)
  await openGapActions(page, overnight.records[0].end)
  await timeline.click('meal', overnight.records[0].end, overnight.records[1].start, owner)

  const live = quickLabelFixture(day, '10:00:00', '10:30:00')
  const startedAt = live.records.pop().start
  live.timer = { kind: 'focus', id: 'running', title: 'Fictional timer', taskId: null, planned: 25, startedAt, planDay: day }
  await page.evaluate(loadQuickLabelFixture, live)
  await show(day)
  await openGapActions(page, live.records[0].end)
  await timeline.click('commute', live.records[0].end, startedAt, day)

  const long = quickLabelFixture(owner, '00:35:00', '01:35:00')
  for (const key of ['start', 'end']) long.records[1][key] += 1440 * MINUTE
  long.stops[owner] = Date.parse(day + 'T05:00:00Z')
  await page.evaluate(at => { window.plannerTestTime = at }, long.stops[owner] - MINUTE)
  await page.evaluate(loadQuickLabelFixture, long)
  await show(owner)
  assert.deepEqual(await timeline.labels(), [])
  await openGapActions(page, long.records[0].end)
  assert.deepEqual(await timeline.labels(), [])
  assert.deepEqual(await page.$$eval('.op-gap-row-actions button', els => els.map(el => el.disabled)), [true, true, false])
  await page.click(GAP_ADD)
  await waitForEditor(page)
  await page.$eval('.op-form-time input', input => { input.value = '30'; input.dispatchEvent(new Event('input', { bubbles: true })) })
  await page.click('.op-record-form .mod-cta')
  await page.waitForSelector('.op-record-form', { hidden: true })
  assert.equal((await timeline.read()).records.at(-1).end, long.records[0].end + 30 * MINUTE)

  const locked = quickLabelFixture(owner)
  locked.stops[owner] = long.stops[owner]
  await page.evaluate(loadQuickLabelFixture, locked)
  await show(owner)
  const last = await timeline.read()
  const start = locked.records[0].end
  await openGapActions(page, start)
  for (const label of ['meal', 'commute']) await page.click('[data-op-focus="label-' + label + '-' + start + '"]')
  await page.evaluate(at => {
    window.plannerTestTime = at
    document.querySelector('[data-op-focus^="apply-labels-"]').click()
  }, locked.stops[owner])
  await page.waitForFunction(() => document.querySelector('.notice-container')?.textContent.includes('This plan day is locked'))
  await show(owner)
  assert.ok(await page.$('.op-record-gap'))
  assert.deepEqual(await timeline.labels(), [])
  assert.deepEqual((await timeline.read()).records, last.records)
})

test('multi-activity gap labels follow settings and round-trip through pencil edits and desktop restarts', async t => {
  const { page: first, vault, restart } = await openTestVault(t)
  let page = first
  const today = '2026-11-20', prior = '2026-11-19'
  const stamp = (day, clock) => Date.parse(day + 'T' + clock + 'Z')
  const clock = stamp(today, '10:00')
  await openPlanner(page, vault, 'en', clock)
  const state = quickLabelFixture(today, '08:45', '09:30')
  state.records[0].kind = 'focus'
  const history = (day, time, minutes, type, additionalTypes) => {
    const start = stamp(day, time)
    return { id: day + '-' + time, planDay: day, start, end: start + minutes * MINUTE, kind: 'other',
      type, ...(additionalTypes ? { additionalTypes } : {}), planned: null, title: '', taskId: null }
  }
  const routine = { ...history(prior, '07:00', 60, 'wash-up', ['meal', 'commute']), title: 'Morning routine',
    links: [{ path: 'Morning.md' }] }
  state.records.push(routine, history(prior, '06:00', 20, 'commute'), history('2026-11-18', '06:00', 20, 'commute'),
    history('2026-11-18', '07:00', 60, 'meal', ['commute']), history('2026-11-17', '07:00', 60, 'meal'))
  for (let i = 4; i <= 7; i++) state.records.push(history(shiftDay(today, -i), '18:00', 30, 'walk'))
  state.settings.gapLabelDefaults = ['meal', 'commute', 'wash-up', 'exercise', 'chores']
  await page.evaluate(loadQuickLabelFixture, state)
  await openGapActions(page, state.records[0].end)
  assert.deepEqual(await quickLabelTimeline(page).labels(), ['Meal', 'Commute', 'Wash up', 'Exercise', 'Chores'])
  const focusFigures = async day => {
    const snapshot = await quickLabelTimeline(page).read()
    const { focus, pomodoros } = totals(recordsOn(snapshot, day))
    const displayed = await page.$$eval('.op-focus-summary, .op-wake-legend', els => els.map(el => el.textContent))
    return { focus, pomodoros, displayed }
  }
  const before = await quickLabelTimeline(page).read()
  const stats = await focusFigures(today)
  assert.equal(stats.pomodoros, 2)
  const gap = stamp(today, '08:45')
  const key = name => '[data-op-focus="' + name + '"]'
  const apply = key('apply-labels-' + gap)
  assert.ok(await page.$(apply + ':disabled'))
  const mealLabel = key('label-meal-' + gap)
  await page.click(mealLabel)
  assert.equal(await page.$eval(mealLabel, button => button.ariaPressed), 'true')
  await page.click(mealLabel)
  assert.equal(await page.$eval(mealLabel, button => button.ariaPressed), 'false')
  assert.ok(await page.$(apply + ':disabled'))
  for (const type of ['meal', 'wash-up', 'meal', 'commute', 'meal']) {
    await page.click(key('label-' + type + '-' + gap))
  }
  assert.equal(await page.$('.op-record-form'), null)
  assert.deepEqual((await quickLabelTimeline(page).read()).records, before.records)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    const row = await page.$('.op-record-gap')
    await row.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'multiple-gap-labels.png') })
  }
  await page.$eval(apply, button => { button.click(); button.click() })
  await page.waitForSelector('.op-record-gap', { hidden: true })
  const after = await quickLabelTimeline(page).read()
  const added = after.records.at(-1)
  assert.deepEqual(after.records.slice(0, -1), before.records)
  assert.deepEqual(added, { id: added.id, kind: 'other', type: 'wash-up', additionalTypes: ['commute', 'meal'],
    title: '', note: null, taskId: null, planned: null, planDay: today, start: gap, end: stamp(today, '09:30') })
  assert.deepEqual(await focusFigures(today), stats)

  const row = async (id, range, duration, activities) => {
    const text = await page.$eval(key('timeline-record-' + id), el =>
      ['.op-record-time', '.op-record-length', '.op-activity-name'].map(selector => el.querySelector(selector)?.textContent ?? ''))
    assert.deepEqual(text, [range, duration, activities])
  }
  await row(added.id, '08:45–09:30', '45m', 'Wash up, Commute, Meal')
  const meal = history(prior, '12:00', 30, 'cooking')
  const afternoon = history(prior, '14:00', 60, 'reading', ['walk'])
  const priorFocus = { ...history(prior, '10:00', 25, null), kind: 'focus', title: 'Reading' }
  after.records.push(meal, afternoon, priorFocus)
  await page.evaluate(loadQuickLabelFixture, after)
  const showPrior = () => page.evaluate(date => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].view.show(date), prior)
  await showPrior()
  const priorStats = await focusFigures(prior)
  assert.equal(priorStats.pomodoros, 1)
  const edit = async id => {
    const pencil = key('record-' + id)
    // Obsidian's floating status bar can cover an otherwise visible pencil at the pane's bottom edge.
    await page.$eval(pencil, el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await page.locator(pencil).click()
    await waitForEditor(page)
  }
  const form = '.op-record-form'
  const add = form + ' select[aria-label="Add activity"]'
  const single = form + ' select[aria-label="Activity type"]'
  const remove = name => page.click(form + ' button[aria-label="Remove ' + name + '"]')
  const activities = () => page.$$eval(form + ' .op-record-activities button', els => els.map(el => el.getAttribute('aria-label')))
  const save = async () => {
    await page.click(form + ' .mod-cta')
    await page.waitForSelector(form, { hidden: true })
    assert.deepEqual(await focusFigures(prior), priorStats)
  }
  const relaunch = async () => {
    page = await restart()
    await page.waitForSelector('#startup-snapshot', { hidden: true })
    await openPlanner(page, vault, 'en', clock)
    await showPrior()
  }
  const checkRoutine = async () => {
    await row(routine.id, '07:00–08:00', '1h', 'Wash up, Commute, Exercise')
    const persisted = (await quickLabelTimeline(page).read()).records.find(record => record.id === routine.id)
    assert.deepEqual(persisted.links, routine.links)
  }
  await edit(routine.id)
  assert.deepEqual(await activities(), ['Remove Wash up', 'Remove Meal', 'Remove Commute'])
  const options = await page.$eval(add, el => [...el.options].map(option => option.value))
  assert.deepEqual(options, ['', 'exercise', 'chores'])
  await page.select(add, 'exercise')
  await remove('Meal')
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    const editor = await page.$(form)
    await editor.screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'multiple-activity-editor.png') })
  }
  await save()
  await checkRoutine()
  await page.evaluate(() => app.workspace.detachLeavesOfType('open-pomodoro-plan'))
  await page.waitForSelector('.op-view', { hidden: true })
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].open())
  await showPrior()
  await checkRoutine()
  await relaunch()
  await checkRoutine()
  await edit(routine.id)
  assert.deepEqual(await activities(), ['Remove Wash up', 'Remove Commute', 'Remove Exercise'])
  assert.deepEqual(await page.$$eval(form + ' input[type="datetime-local"]', els => els.map(el => el.value)),
    [prior + 'T07:00', prior + 'T08:00'])
  assert.equal(await page.$eval(form + ' textarea', el => el.value), routine.title)
  await remove('Exercise')
  await remove('Wash up')
  await save()
  await row(routine.id, '07:00–08:00', '1h', 'Commute')

  await edit(afternoon.id)
  assert.deepEqual(await page.$eval(add, el => [...el.options].map(option => option.value)),
    ['', 'meal', 'commute', 'wash-up', 'exercise', 'chores'])
  await page.select(add, 'chores')
  await save()
  await row(afternoon.id, '14:00–15:00', '1h', 'Reading, Walk, Chores')
  await edit(afternoon.id)
  await remove('Chores')
  await remove('Reading')
  await remove('Walk')
  await page.waitForSelector(single, { visible: true })
  assert.equal(await page.$eval(single, el => el.value), 'other')
  await save()
  await row(afternoon.id, '14:00–15:00', '1h', '')

  await row(meal.id, '12:00–12:30', '30m', 'Cooking')
  await edit(meal.id)
  assert.equal(await page.$(add), null)
  assert.equal(await page.$eval(single, el => el.value), 'cooking')
  await page.select(single, 'wash-up')
  await save()
  await relaunch()
  await row(routine.id, '07:00–08:00', '1h', 'Commute')
  await row(afternoon.id, '14:00–15:00', '1h', '')
  await row(meal.id, '12:00–12:30', '30m', 'Wash up')
  const records = (await quickLabelTimeline(page).read()).records
  for (const [id, type] of [[routine.id, 'commute'], [afternoon.id, 'other'], [meal.id, 'wash-up']]) {
    const record = records.find(record => record.id === id)
    assert.equal(record.type, type)
    assert.equal(Object.hasOwn(record, 'additionalTypes'), false)
  }
  assert.deepEqual(await focusFigures(prior), priorStats)
  await edit(routine.id)
  assert.equal(await page.$(add), null)
  assert.equal(await page.$eval(single, el => el.value), 'commute')
  assert.equal(await page.$eval(form + ' textarea', el => el.value), routine.title)
})

test('long Other time highlighting follows recorded durations and a vault-local display setting', async t => {
  const { page: first, vault, restart } = await openTestVault(t)
  let page = first
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const at = clock => Date.parse(day + 'T' + clock + 'Z')
  const record = (id, kind, type, start, end, planned = null) => ({
    id, kind, type, start: at(start), end: at(end), planDay: day, planned, taskId: null, title: '',
  })
  state.records = [
    { ...record('sleep', 'other', 'sleep', '23:30', '07:00'), start: at('23:30') - 24 * 60 * MINUTE },
    record('wash', 'other', 'wash-up', '07:00', '07:30'),
    { ...record('focus', 'focus', null, '07:30', '08:20', 50), folder: 'Coding' },
    record('timer-break', 'break', null, '08:20', '08:30', 10),
    record('commute', 'other', 'commute', '08:30', '09:50'),
    // This chip rounds up to 30 minutes and absorbs the millisecond before the next row.
    record('errand', 'other', 'errand', '10:35', '11:04:59.999'),
    record('long-timer-break', 'break', null, '11:05', '12:00', 55),
    record('long-break', 'break', null, '12:00', '12:40'),
    record('meal', 'other', 'meal', '12:40', '13:09'),
  ]
  const dataFile = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const original = JSON.stringify(state, null, 2)
  await writeFile(dataFile, original)
  const modified = async () => (await stat(dataFile, { bigint: true })).mtimeNs
  const originalTime = await modified()
  await openPlanner(page, vault, 'en', now)
  // A long Other block is now flagged only by a red alert mark beside its time range (no row tint or text tag).
  const highlights = () => page.$$eval('.op-record:has(.op-long-mark)', rows => rows.map(row => row.dataset.opFocus.replace('timeline-record-', '')))
  const key = name => '[data-op-focus="' + name + '"]'
  const form = '.op-record-form'
  const openEdit = async id => { await page.click(key('record-' + id)); await waitForEditor(page) }
  const cancel = async () => {
    await page.click(form + ' ::-p-aria(Cancel)')
    await page.waitForSelector(form, { hidden: true })
  }
  const figures = () => page.$$eval('.op-summary-total, .op-summary-goal', els => els.map(el => el.textContent))
  const originalFigures = await figures()
  assert.match(originalFigures[0], /50m/)
  // This vault has no planned modules.
  assert.equal(originalFigures.length, 1)
  assert.deepEqual(await highlights(), ['wash', 'commute'])
  assert.equal(await readFile(dataFile, 'utf8'), original)
  assert.equal(await modified(), originalTime)

  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {
      document.body.classList.remove('theme-light', 'theme-dark')
      document.body.classList.add('theme-' + theme)
    }, theme)
    for (const width of [1024, 360]) {
      await page.setViewport({ width, height: 900 })
      const rows = await page.$$eval('.op-record:has(.op-long-mark)', rows => rows.map(row => {
        const mark = row.querySelector('.op-long-mark')
        const chip = row.querySelector('.op-record-length')
        const edit = row.querySelector('button')
        const rect = el => el.getBoundingClientRect()
        const pixels = document.createElement('canvas').getContext('2d')
        const luminance = color => {
          pixels.fillStyle = color
          pixels.fillRect(0, 0, 1, 1)
          const [r, g, b] = Array.from(pixels.getImageData(0, 0, 1, 1).data, x => {
            const s = x / 255
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
          })
          return .2126 * r + .7152 * g + .0722 * b
        }
        const contrast = (a, b) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
        let surface = row
        while (surface && ['rgba(0, 0, 0, 0)', 'transparent'].includes(getComputedStyle(surface).backgroundColor)) surface = surface.parentElement
        const background = getComputedStyle(surface ?? document.body).backgroundColor
        return {
          name: mark.getAttribute('aria-label'), role: mark.getAttribute('role'), icon: !!mark.querySelector('svg'),
          size: [rect(mark).width, rect(mark).height].map(Math.round).join('x'),
          markContrast: contrast(luminance(background), luminance(getComputedStyle(mark).color)),
          // The mark sits inside the row without touching the duration chip, which may wrap below it in compact rows.
          fits: rect(mark).left >= rect(row).left && rect(edit).right <= rect(row).right
            && (rect(mark).right <= rect(chip).left + 1 || rect(mark).bottom <= rect(chip).top + 1 || rect(chip).right <= rect(mark).left + 1)
            && rect(mark).top >= rect(row).top && rect(mark).bottom <= rect(row).bottom,
          boxes: [mark, chip, row].map(el => Object.values(rect(el).toJSON()).slice(0, 4).map(Math.round)),
        }
      }))
      for (const row of rows) {
        assert.deepEqual([row.name, row.role, row.icon, row.size], ['Long block', 'img', true, '16x16'])
        assert.ok(row.fits, width + ' ' + JSON.stringify(row))
        // A non-text mark needs 3:1 against the row.
        assert.ok(row.markContrast >= 3, theme + ' ' + JSON.stringify(row))
      }
      if (width === 1024 && process.env.OPENPOMODORO_EVIDENCE_DIR) {
        await (await page.$('.op-records')).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'long-other-' + theme + '.png') })
      }
    }
    await openEdit('commute')
    await cancel()
  }

  const gap = key('timeline-gap-' + at('09:50'))
  assert.equal(await page.$eval(gap + ' .op-record-length', el => el.innerText), '45m')
  assert.equal(await page.$(gap + ' .op-long-mark'), null)
  await openGapActions(page, at('09:50'))
  await page.click(gap + ' ' + GAP_ADD.replace('.op-record-gap ', ''))
  await waitForEditor(page)
  await cancel()
  assert.equal(await readFile(dataFile, 'utf8'), original)

  for (const [end, expected] of [['13:15', ['wash', 'commute', 'meal']], ['13:09', ['wash', 'commute']]]) {
    await openEdit('meal')
    await page.$eval(form + ' input[aria-label="End time"]', (input, value) => {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, day + 'T' + end)
    await page.click(form + ' .mod-cta')
    await page.waitForSelector(form, { hidden: true })
    assert.deepEqual(await highlights(), expected)
    assert.deepEqual(await figures(), originalFigures)
  }
  const saved = await readFile(dataFile, 'utf8')
  const savedTime = await modified()
  const savedTotals = totals(recordsOn(readPlan(JSON.parse(saved)), day))
  assert.equal(savedTotals.focus, 50 * MINUTE)
  assert.equal(savedTotals.pomodoros, 1)
  const threshold = async () => {
    await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
    const settings = await moduleSettingsWindow(page)
    return settings.waitForSelector('::-p-aria(Long Other time threshold)')
  }
  const select = await threshold()
  assert.equal(await select.evaluate(el => el.value), '30')
  await select.select('60')
  assert.deepEqual(await highlights(), ['commute'])
  await page.evaluate(() => app.setting.close())
  await page.evaluate(() => app.workspace.detachLeavesOfType('open-pomodoro-plan'))
  await page.waitForFunction(() => !app.workspace.getLeavesOfType('open-pomodoro-plan').length)
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].open())
  assert.deepEqual(await highlights(), ['commute'])
  assert.equal(await readFile(dataFile, 'utf8'), saved)
  page = await restart()
  await page.waitForSelector('#startup-snapshot', { hidden: true })
  await openPlanner(page, vault, 'en', now)
  assert.deepEqual(await highlights(), ['commute'])
  assert.deepEqual(await figures(), originalFigures)
  assert.equal(await (await threshold()).evaluate(el => el.value), '60')
  assert.equal(await readFile(dataFile, 'utf8'), saved)
  assert.equal(await modified(), savedTime)

  await page.evaluate(() => app.setting.close())
  await openGapActions(page, at('09:50'))
  await quickLabelTimeline(page).click('meal', at('09:50'), at('10:35'), day)
  assert.equal(await page.$(gap), null)
  assert.deepEqual(await highlights(), ['commute'])
  assert.deepEqual(await figures(), originalFigures)
})

test('history calendar browses recorded plan days and commits only the chosen date', async t => {
  const { page, vault } = await openTestVault(t)
  const clock = Date.parse('2026-12-02T00:15:00Z')
  await openPlanner(page, vault, 'en', clock)
  const state = fixture('ready')
  state.settings.timeZone = 'America/Los_Angeles'
  state.stops['2026-12-01'] = clock + 45 * MINUTE
  const focus = { ...state.records[0], id: 'overnight-focus', title: 'Overnight focus', folder: 'Coding',
    start: Date.parse('2026-12-01T07:45:00Z'), end: Date.parse('2026-12-01T09:00:00Z') }
  state.records = [focus,
    { ...focus, id: 'only-break', kind: 'break', start: Date.parse('2026-11-29T18:00:00Z'), end: Date.parse('2026-11-29T18:10:00Z') },
    { ...focus, id: 'only-other', kind: 'other', type: 'walk', start: Date.parse('2026-11-28T18:00:00Z'), end: Date.parse('2026-11-28T18:10:00Z') }]
  await page.evaluate(async state => {
    const plugin = app.plugins.plugins['open-pomodoro']
    await plugin.store.replace(state)
    await plugin.act({ type: 'settings', value: { timeZone: 'UTC' } })
  }, state)
  const trigger = '[data-op-focus="date"]'
  const cell = day => `.op-calendar [data-day="${day}"]`
  const activeDay = () => page.evaluate(() => document.activeElement.dataset.day)
  const focusedTrigger = () => page.waitForFunction(selector => document.activeElement.matches(selector), {}, trigger)
  const label = day => page.$eval(cell(day), el => el.getAttribute('aria-label'))
  const press = key => page.keyboard.press(key)

  await page.focus(trigger)
  await press('Enter')
  assert.equal(await activeDay(), '2026-12-01', 'saved cutoff keeps yesterday active after midnight')
  assert.equal(await page.$eval(cell('2026-12-01'), el => el.getAttribute('aria-current')), 'date')
  assert.equal(await page.$eval(cell('2026-12-02'), el => el.disabled), true)
  assert.equal(await page.$eval('.op-calendar [aria-label="Next month"]', el => el.disabled), true)
  await press('ArrowRight')
  assert.equal(await activeDay(), '2026-12-01')
  await press('ArrowLeft')
  assert.equal(await activeDay(), '2026-11-30')
  assert.equal(await label('2026-11-30'), 'Monday, November 30, 2026, Has records, 75m focus')
  for (const day of ['2026-11-29', '2026-11-28']) {
    assert.match(await label(day), /Has records, 0m focus$/)
    assert.equal(await page.$eval(cell(day), el => getComputedStyle(el, '::after').borderTopWidth), '2px')
  }
  assert.match(await label('2026-11-27'), /No records, 0m focus$/)
  await press('ArrowUp')
  assert.equal(await activeDay(), '2026-11-23')
  await press('ArrowDown')
  await press('Escape')
  await focusedTrigger()
  assert.ok(await page.$('.op-now'), 'cancel keeps the active plan open')
  await press('Enter')
  await press('ArrowLeft')
  await press('Enter')
  await focusedTrigger()
  assert.equal(await page.$eval('.op-history-summary .op-summary-total', el => el.textContent), '1h15m')
  assert.ok(await page.$('.op-timeline [data-op-focus="record-overnight-focus"]'))
  assert.match(await page.$eval('.op-history-modules tbody', el => el.textContent), /Coding75m/)

  await press('Enter')
  await press('ArrowLeft')
  const selected = cell('2026-11-30')
  assert.equal(await page.$eval(selected, el => el.getAttribute('aria-selected')), 'true')
  const session = await page.createCDPSession()
  try {
    const { nodes } = await session.send('Accessibility.getFullAXTree')
    const day = nodes.find(node => node.role.value === 'gridcell' && node.name?.value === 'Monday, November 30, 2026, Has records, 75m focus')
    assert.ok(day?.properties.some(property => property.name === 'selected' && property.value.value === true))
  } finally { await session.detach() }
  const borders = await page.$eval(selected, el => [getComputedStyle(el).borderColor, getComputedStyle(el).color])
  assert.equal(borders[0], borders[1], 'viewed date keeps a visible outline when keyboard focus moves away')
  if (process.env.OPENPOMODORO_CALENDAR_SCREENSHOT) {
    await (await page.$('.op-calendar')).screenshot({ path: process.env.OPENPOMODORO_CALENDAR_SCREENSHOT })
  }
  await page.click('.op-calendar [aria-label="Previous month"]')
  await page.click('.op-calendar [aria-label="Next month"]')
  assert.match(await label('2026-11-30'), /Has records, 75m focus$/)
  await press('Escape')
  await focusedTrigger()
  assert.ok(await page.$('.op-timeline [data-op-focus="record-overnight-focus"]'))
  await page.click('[data-op-focus="previous-day"]')
  assert.ok(await page.$('.op-timeline [data-op-focus="record-only-break"]'))
  await page.click('[data-op-focus="next-day"]')
  assert.ok(await page.$('.op-timeline [data-op-focus="record-overnight-focus"]'))
  await page.click('[data-op-focus="today"]')
  assert.ok(await page.$('.op-now'))
  assert.equal(await page.$eval('[data-op-focus="next-day"]', el => el.disabled), true)
})

test('history gap totals link to the same rows on editable and locked days', async t => {
  const { page, vault } = await openTestVault(t)
  const owner = shiftDay(day, -1)
  const at = time => Date.parse(owner + 'T' + time + ':00Z')
  const state = quickLabelFixture(owner, '09:55', '12:00')
  state.records[1].end = at('12:30')
  state.records.push({ ...state.records[1], id: 'afternoon', start: at('14:00'), end: at('14:25') })
  const dataFile = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  const original = JSON.stringify(state, null, 2)
  await writeFile(dataFile, original)
  const modified = (await stat(dataFile)).mtimeMs
  await openPlanner(page, vault, 'zh', Date.parse(day + 'T00:05:00Z'))
  await page.setViewport({ width: 840, height: 480 })
  await focusWindow(page)
  await page.click('[data-op-focus="previous-day"]')
  const key = name => '[data-op-focus="' + name + '"]'
  const press = async selector => { await page.focus(selector); await page.keyboard.press('Enter') }
  const fact = '.op-history-summary dl > div:last-child'
  const summary = fact + ' summary'
  const ranges = ['09:55–12:00', '12:30–14:00']
  const check = async (total, expected) => {
    assert.equal(await page.$eval(fact + ' dt', el => el.textContent), '记录间空档')
    assert.equal(await page.$eval(expected.length ? summary : fact + ' dd', el => el.textContent), total)
    assert.deepEqual(await page.$$eval(fact + ' button', els => els.map(el => el.textContent)), expected)
    assert.deepEqual(await page.$$eval('.op-record-gap .op-record-time', els => els.map(el => el.textContent)), expected)
    if (!expected.length) assert.equal(await page.$(summary), null)
  }
  const locate = async (index, range) => {
    // The list unfolds over a short motion that keeps it in view; let it finish before jumping to a row.
    if (!await page.$(fact + ' details[open]')) { await press(summary); await motionSettled(page) }
    await press(fact + ' button:nth-child(' + (index + 1) + ')')
    const focused = await page.evaluate(() => {
      const row = document.activeElement
      const bounds = row.getBoundingClientRect()
      const pane = document.querySelector('.op-view').getBoundingClientRect()
      return [row.matches('.op-record-gap'), row.querySelector('.op-record-time')?.textContent,
        getComputedStyle(row).outlineStyle, bounds.top >= pane.top && bounds.bottom <= pane.bottom]
    })
    assert.deepEqual(focused, [true, range, 'solid', true])
  }
  const start = at('09:55')
  const toggle = key('gap-actions-' + start)
  const total = '3h 35m · 2 段'
  await check(total, ranges)
  await locate(0, ranges[0])
  // The row's merge buttons now come before its + button, which unfolds the labels.
  for (let i = 0; i < 3 && !await page.$eval(toggle, el => el === document.activeElement); i++) await page.keyboard.press('Tab')
  assert.ok(await page.$eval(toggle, el => el === document.activeElement))
  assert.equal(await page.$('.op-gap-actions'), null)
  await page.keyboard.press('Space')
  await page.keyboard.press('Tab')
  assert.ok(await page.evaluate(() => document.activeElement.matches('.op-gap-labels button')))
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    const dir = process.env.OPENPOMODORO_EVIDENCE_DIR
    await (await page.$('.op-history-summary')).screenshot({ path: join(dir, 'history-gap-summary.png') })
    await (await page.$('.op-record-gap')).screenshot({ path: join(dir, 'history-gap-actions.png') })
  }
  await page.keyboard.press('Space')
  await page.keyboard.press('Escape')
  // The labels fold over a short motion before focus returns to the redrawn + button.
  await motionSettled(page)
  assert.equal(await page.$eval(toggle, el => el === document.activeElement && el.getAttribute('aria-expanded') === 'false'), true)
  assert.equal(await page.$('.op-gap-actions'), null)
  await page.evaluate(loadQuickLabelFixture, { ...state, stops: { [owner]: at('23:00') } })
  await check(total, ranges)
  await locate(1, ranges[1])
  assert.equal(await page.$('.op-record-gap button'), null)
  assert.equal(await readFile(dataFile, 'utf8'), original)
  assert.equal((await stat(dataFile)).mtimeMs, modified)

  for (const action of ['merge-previous', 'merge-next', 'log', 'label-meal']) {
    await page.evaluate(loadQuickLabelFixture, state)
    await press(toggle)
    if (action === 'log') {
      await press(key('gap-' + start))
      await waitForEditor(page)
      await press('.op-record-form .mod-cta')
      await page.waitForSelector('.op-record-form', { hidden: true })
    } else {
      await press(key(action + '-' + start))
      if (action === 'label-meal') await press(key('apply-labels-' + start))
    }
    await page.waitForSelector(key('timeline-gap-' + start), { hidden: true })
    await check('1h 30m · 1 段', ranges.slice(1))
  }

  const overnight = quickLabelFixture(owner)
  overnight.records = [{ ...overnight.records[1], start: at('22:00'), end: at('23:00') }]
  overnight.timer = { kind: 'focus', id: 'running', title: 'Fictional timer', taskId: null, folder: null, note: null, planned: 25, startedAt: at('23:55'), planDay: owner }
  await page.evaluate(loadQuickLabelFixture, overnight)
  await check('55m · 1 段', ['23:00–23:55'])
  await locate(0, '23:00–23:55')
  const live = name => key(name + '-' + at('23:00'))
  await press(live('gap-actions'))
  assert.ok(await page.$(live('merge-next') + ':disabled'))
  for (const type of ['meal', 'commute']) {
    await page.focus(live('label-' + type))
    await page.keyboard.press('Space')
  }
  await press(live('apply-labels'))
  await page.waitForSelector('.op-record-gap', { hidden: true })
  await check('0m · 0 段', [])
  const saved = await quickLabelTimeline(page).read()
  assert.deepEqual(saved.timer, overnight.timer)
  assert.equal(saved.records.length, 2)
  const added = saved.records[1]
  assert.deepEqual([added.type, added.additionalTypes, added.planDay, added.start, added.end],
    ['meal', ['commute'], owner, at('23:00'), at('23:55')])
})

test('past rows distinguish recorded activities from gaps and fit the existing focus caption', async t => {
  const { page, vault } = await openTestVault(t)
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const folder = 'Quarterly planning notes for the fictional example project'
  const key = name => '[data-op-focus="' + name + '"]'
  const at = (date, time) => Date.parse(date + 'T' + time + ':00Z')
  const dates = ['2026-11-19', '2026-11-20', '2026-11-21']
  for (const date of dates) {
    function record(id, start, end, kind, type, extra = {}) {
      state.records.push({ id: date + '-' + id, planDay: date, kind, type, title: '', taskId: null,
        planned: null, start: at(date, start), end: at(date, end), ...extra })
    }
    if (date === dates[2]) {
      record('meal', '08:00', '08:30', 'other', 'meal')
      record('morning', '09:00', '09:25', 'focus', null, { folder })
    } else {
      if (date === dates[1]) record('sleep', '23:30', '07:00', 'other', 'sleep', { start: at(dates[0], '23:30') })
      record('morning', '08:00', '08:25', 'focus', null, { folder })
      record('break', '09:00', '09:30', 'break', null)
      record('meal', '11:00', '11:30', 'other', 'meal')
      record('noon', '12:00', '12:25', 'focus', null, { folder, links: [{ path: 'Example/Note A.md' }, { path: 'Example/Note B.md' }] })
      record('commute', '17:00', '17:29', 'other', 'commute')
    }
  }
  state.stops[dates[0]] = at(dates[1], '04:00')
  const saved = JSON.stringify(state, null, 2)
  const file = join(vault, '.obsidian', 'plugins', 'open-pomodoro', 'data.json')
  await writeFile(file, saved)
  await openPlanner(page, vault, 'en', at(dates[2], '10:00'))
  const checkRows = async (date, past) => {
    // Long blocks carry an alert mark named for the day; every gap row now reads "Unrecorded".
    assert.deepEqual(await page.$$eval('.op-long-mark', tags => tags.map(tag =>
      [tag.closest('.op-record').dataset.opFocus, tag.getAttribute('aria-label')])), [
      ['timeline-record-' + date + '-meal', past ? 'Long activity' : 'Long block'],
    ])
    const gap = key('timeline-gap-' + at(date, past ? '11:30' : '08:30'))
    assert.equal(await page.$eval(gap + ' .op-record-title', el => el.textContent), 'Unrecorded')
  }
  // A minute tick can redraw the toolbar between press and release, which swallows the click, so retry until the day shows.
  const go = async (control, date) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.click(key(control))
      if (await page.waitForSelector(key('timeline-record-' + date + '-meal'), { timeout: 2000 }).catch(() => null)) return
    }
  }
  await checkRows(dates[2], false)
  await go('previous-day', dates[1])
  await checkRows(dates[1], true)
  await page.$eval('.op-view', pane => { pane.style.width = '360px' })
  const noon = key('timeline-record-' + dates[1] + '-noon')
  // Compact rows stack the icon and a one-line, ellipsized caption above the time and duration chips.
  const layout = await page.$eval(noon, row => {
    const box = selector => row.querySelector(selector).getBoundingClientRect()
    const caption = row.querySelector('.op-record-caption')
    const title = box('.op-record-title')
    const time = box('.op-record-time')
    const length = box('.op-record-length')
    const edit = box(':scope > button')
    const bounds = row.getBoundingClientRect()
    return { pane: row.closest('.op-view').getBoundingClientRect().width,
      ellipsis: getComputedStyle(caption).textOverflow === 'ellipsis' && caption.scrollWidth > caption.clientWidth
        && caption.getBoundingClientRect().height <= 26,
      timeFits: time.top >= title.bottom - 1 && length.top >= title.bottom - 1,
      durationFits: length.left >= time.right,
      controlFits: edit.left >= title.right && edit.right <= bounds.right,
      inside: [title, time, length].every(rect => rect.left >= bounds.left && rect.right <= bounds.right) }
  })
  assert.equal(layout.pane, 360)
  assert.ok(layout.ellipsis && layout.timeFits && layout.durationFits && layout.controlFits && layout.inside, JSON.stringify(layout))
  await focusWindow(page)
  await page.focus(noon + ' summary')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.$$eval(noon + ' details[open] li', items => items.map(item => item.innerText)), ['Note A', 'Note B'])
  await go('previous-day', dates[0])
  await checkRows(dates[0], true)
  assert.equal(await page.$('.op-records button, .op-sleep-slot button'), null)
  await go('today', dates[2])
  await checkRows(dates[2], false)
  assert.ok(await page.$('.op-records .op-record-gap'))
  assert.equal(await readFile(file, 'utf8'), saved)
})
