import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyPlan, MINUTE } from '../../src/model.ts'
import { openPlanner, openTestVault } from './obsidian.mjs'

const day = '2026-11-28'
const now = Date.parse(day + 'T15:00:00Z')
const widths = [1512, 1024, 768, 640, 480, 360]
const cases = [
  { name: 'ready', badge: ['Practice', '练习'] },
  { name: 'focus', badge: ['Focus', '专注'] },
  { name: 'focus overtime', badge: ['Overtime', '超时'] },
  { name: 'break', badge: ['Break', '休息'] },
  { name: 'break overtime', badge: ['Overtime', '超时'] },
  { name: 'past deadline', badge: ['Closed', '已截止'] },
  { name: 'near deadline', badge: ['Practice', '练习'] },
  { name: 'targets met', badge: ['Targets met', '已达标'] },
]

function fixture(name) {
  const state = emptyPlan()
  state.settings = { ...state.settings, timeZone: 'UTC', goalHours: 0, notifications: false }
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
  if (name === 'focus' || name === 'focus overtime') {
    state.timer = { id: 'focus', kind: 'focus', taskId: null, title: 'Unplanned focus', planned: 60,
      startedAt: now - (name === 'focus' ? 20 : 62) * MINUTE }
  } else if (name === 'break' || name === 'break overtime') {
    state.timer = { id: 'break', kind: 'break', planned: 5, startedAt: now - (name === 'break' ? 2 : 7) * MINUTE }
  } else if (name === 'past deadline' || name === 'near deadline') {
    state.stops[day] = now + (name === 'near deadline' ? 20 : -1) * MINUTE
  }
  return state
}

// Runs in the actual Obsidian renderer, after the store has notified the view.
async function measure(state) {
  await window.app.plugins.plugins['open-pomodoro'].store.replace(state)
  const view = document.querySelector('.op-view')
  view.scrollTop = 0
  await document.fonts.ready
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const bounds = {}
  for (const selector of ['.op-toolbar', '.op-now', '.op-now-header', '.op-dial', '.op-now-actions',
    '.op-tasks', '.op-table-footer', '.op-timeline', '.op-focus-curve', '.op-records', '.op-status']) {
    const element = selector === '.op-status' ? document.querySelector(selector) : view.querySelector(selector)
    if (!element) throw new Error('Missing ' + selector)
    const { x, y, width, height } = element.getBoundingClientRect()
    bounds[selector] = { x, y, width }
    // Adding a record can grow the list and timeline. Their top edges should stay anchored.
    if (selector !== '.op-timeline' && selector !== '.op-records') bounds[selector].height = height
  }
  const actions = view.querySelector('.op-now-actions')
  const buttons = [...actions.querySelectorAll('button')]
  const actionBoxes = buttons.map(button => button.getBoundingClientRect())
  return {
    sameRow: actionBoxes.every(box => Math.abs(box.top - actionBoxes[0].top) <= 1),
    bounds, viewport: window.innerWidth, badge: view.querySelector('.op-phase').textContent,
    firstDisabled: buttons[0]?.disabled, overtimeOptions: !!actions.querySelector('[aria-haspopup="menu"]'),
    overflowing: buttons.filter(button => button.scrollWidth > button.clientWidth + 1).map(button => button.innerText),
  }
}

test('Daily Plan keeps its layout across timer states', async t => {
  const { page, vault } = await openTestVault(t)
  for (const [index, language] of ['en', 'zh'].entries()) {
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
        for (const { name, badge } of cases) {
          const result = await page.evaluate(measure, fixture(name))
          assert.equal(result.viewport, width)
          assert.equal(result.badge, badge[index], name + ' phase')
          assert.equal(result.overtimeOptions, name === 'focus overtime', name + ' recording options')
          if (name === 'near deadline' || name === 'ready') assert.equal(result.firstDisabled, name === 'near deadline', name + ' start button')
          assert.ok(result.sameRow, name + ' action buttons split across rows')
          assert.deepEqual(result.overflowing, [], name + ' action text overflow')
          baseline ??= result.bounds
          for (const [selector, rect] of Object.entries(result.bounds)) {
            assert.ok(rect.width > 0 && (rect.height ?? 1) > 0, name + ' hidden ' + selector)
            for (const [axis, actual] of Object.entries(rect)) {
              const expected = baseline[selector][axis]
              assert.ok(Math.abs(actual - expected) <= 1, name + ' ' + selector + '.' + axis + ' changed from ' + expected + ' to ' + actual)
            }
          }
        }
      })
    }
  }
})

test('timeline keeps the live gap current and the open draft fixed', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  state.settings.goalHours = 6
  const last = state.records[0]
  last.end = now - 4 * MINUTE
  await page.evaluate(measure, state)
  const row = '.op-record-gap'
  assert.equal(await page.$eval(row, el => el.hidden), true)
  const advanceView = async minutes => {
    await page.evaluate(stamp => {
      Date.now = () => stamp
      window.app.plugins.plugins['open-pomodoro'].tick()
    }, now + minutes * MINUTE)
  }
  await advanceView(1)
  assert.equal(await page.$eval(row, el => el.hidden), false)
  await page.$eval(row + ' button', (button, stamp) => {
    Date.now = () => stamp
    button.click()
  }, now + 2 * MINUTE)
  const length = '.op-form input[aria-label="Minutes"]'
  assert.equal(await page.$(length), null)
  assert.match(await page.$eval('.op-gap-range', el => el.textContent), /6m/)
  assert.equal(await page.evaluate(() => document.activeElement.closest('.op-gap-options') !== null), true)
  await advanceView(26)
  assert.equal(await page.$eval(row + ' .op-record-length', el => el.textContent), '30m')
  assert.match(await page.$eval('.op-gap-range', el => el.textContent), /6m/)
  await page.click('.op-gap-custom')
  assert.equal(await page.$eval(length, field => field.value), '6')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => document.activeElement.matches('.op-record-gap button')), true)
  assert.equal(await page.$('.op-form'), null)
  await page.$eval('.op-focus-curve', svg => svg.focus())
  await page.keyboard.press('ArrowLeft')
  assert.equal(await page.$eval('.op-curve-cursor', el => el.getAttribute('visibility')), 'visible')
  assert.match(await page.$eval('.op-chart-readout', el => el.textContent), /15:21/)
  assert.match(await page.$eval('.op-focus-curve', el => el.textContent), /Next day 04:00/)
})

test('timeline durations stay on one line at a stable size and wash-up fills the selected gap', async t => {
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
    let expectedSize
    for (const width of [1512, 390, 360]) {
      await page.setViewport({ width, height: 900 })
      const pills = await page.$$eval('.op-record-length', elements => elements.map(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const box = el.getBoundingClientRect()
        const text = range.getBoundingClientRect()
        return { size: [box.width, box.height], lines: range.getClientRects().length,
          fits: text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom }
      }))
      assert.ok(pills.length >= 5)
      expectedSize ??= pills[0].size
      for (const pill of pills) {
        assert.deepEqual(pill.size, expectedSize)
        assert.equal(pill.lines, 1)
        assert.ok(pill.fits, language + ' duration overflow at ' + width)
      }
    }
    await page.$eval('.op-record-gap button', button => button.click())
    assert.equal(await page.$('.op-form .setting-item'), null)
    await page.click('.op-gap-custom')
    const editTime = (selector, value) => page.$eval(selector, (field, value) => {
      field.value = value
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
    const duration = '.op-form-time input'
    await editTime(duration, '0')
    assert.equal(await page.$eval('.op-gap-merges', el => el.hidden), true)
    await editTime(duration, '15')
    if (language === 'zh') {
      await editTime('.op-form input[type=datetime-local]', day + 'T09:00')
      assert.equal(await page.$eval('.op-form input[aria-label="结束时间"]', el => el.value), day + 'T09:15')
      assert.equal(await page.$$eval('.op-gap-merges button', buttons => buttons.some(b => b.textContent.startsWith('并入'))), false)
    }
    await page.select('.op-form select:has(option[value="wash-up"])', 'wash-up')
    await page.type('.op-form .op-form-wide', 'AM')
    await page.click('.op-form .mod-cta')
    await page.waitForFunction(() => !document.querySelector('.op-records .op-form'))
    const saved = await page.evaluate(() => window.app.plugins.plugins['open-pomodoro'].store.state.records.filter(r => r.type === 'wash-up'))
    assert.deepEqual(saved.map(r => [r.kind, r.start, r.end]), [['other', stamp(language === 'zh' ? '09:00' : '08:40'), stamp(language === 'zh' ? '09:15' : '08:55')]])
    assert.equal(saved[0].title, 'AM')
    assert.equal(await page.evaluate(() => document.activeElement.closest('.op-record')?.querySelector('.op-gap-saved')?.textContent), language === 'zh' ? '已补录' : 'Logged')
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
    await vault.create('Projects/Child/Outline.md', '')
  })
  const state = fixture('ready')
  state.records = [{ ...state.records[0], kind: 'other', type: 'retired-activity', title: '旧备注', planned: null, taskId: null }]
  await page.evaluate(measure, state)
  const rowText = () => page.$$eval('.op-record-title', els => els.map(el => el.textContent))
  assert.ok((await rowText()).includes('其他 · retired-activity · 旧备注'))
  assert.ok((await rowText()).includes('睡眠'))
  await page.click('.op-add-record')
  const form = '.op-timeline .op-form'
  const select = form + ' select'
  await page.select(select, 'focus')
  const save = form + ' .mod-cta'
  await page.$eval(save, button => button.click())
  assert.equal(await page.$eval(form + ' input[aria-label="任务名称"]', el => el.validity.customError), true, await page.$eval(form, el => el.innerText))
  const choose = async (name, path) => {
    await page.$$eval('.op-form .setting-item', (rows, name) => rows.find(r => r.querySelector('.setting-item-name').textContent === name).querySelector('button').click(), name)
    const input = '.prompt-input'
    await page.waitForSelector(input, { visible: true })
    await page.type(input, path)
    await page.waitForFunction(path => [...document.querySelectorAll('.suggestion-item')].some(el => el.textContent === path), {}, path)
    await page.$$eval('.suggestion-item', (items, path) => items.find(el => el.textContent === path).click(), path)
    await page.waitForFunction(() => !document.querySelector('.prompt-input'))
  }
  await choose('活动类型', 'Projects')
  await choose('任务', 'Projects/Child')
  await choose('任务', 'Projects/Child/Outline.md')
  await page.type(form + ' input.op-form-wide', '第一稿')
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.ok((await rowText()).includes('专注 · Projects › Outline · 第一稿'))
  const edit = () => page.$$eval('.op-record', rows => rows.find(r => r.querySelector('.op-record-title')?.textContent.includes('第一稿')).querySelector('button.clickable-icon').click())
  await page.evaluate(async () => {
    const vault = window.app.vault
    await vault.delete(vault.getAbstractFileByPath('Projects/Child/Outline.md'))
  })
  await page.evaluate(async () => { const plugin = window.app.plugins.plugins['open-pomodoro']; await plugin.store.replace(await plugin.loadData()) })
  assert.ok((await rowText()).includes('专注 · Projects › Outline · 第一稿'))
  assert.equal(await page.$('.op-record-title button[aria-label="打开 Projects/Child/Outline.md"]'), null)
  await edit()
  await choose('任务', '其他')
  await page.type(form + ' input[aria-label="任务名称"]', '手写任务')
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.ok((await rowText()).includes('专注 · Projects › 手写任务 · 第一稿'))
  await edit()
  await choose('活动类型', '其他')
  await page.type(form + ' input[aria-label="任务名称"]', '准备讨论')
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.ok((await rowText()).includes('专注 · 其他 › 准备讨论 · 第一稿'))
  await edit()
  await page.select(select, 'break')
  assert.deepEqual(await page.$$eval(form + ' .setting-item[hidden] .setting-item-name', els => els.map(el => el.textContent)), ['活动类型', '任务'])
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.ok((await rowText()).includes('休息 · 第一稿'))
  assert.equal(await page.$$eval('.op-record-icon', els => els.every(el => el.querySelector('svg'))), true)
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
  const readout = () => page.$eval('.op-chart-readout', el => el.textContent)
  const activeRow = () => page.$eval('.op-record-preview .op-record-title', el => el.textContent)
  const scroll = () => page.$eval('.op-view', el => el.scrollTop)
  await page.$eval(chart, svg => svg.scrollIntoView({ block: 'center' }))
  const position = await scroll()
  // Convert planner minutes into a pointer coordinate using the rendered grid endpoints.
  const point = async clock => page.$eval(chart, (svg, minutes) => {
    const grid = svg.querySelector('.op-curve-grid')
    const p = new DOMPoint(grid.x1.baseVal.value + minutes / 1440 * (grid.x2.baseVal.value - grid.x1.baseVal.value), 90)
    const local = p.matrixTransform(svg.getScreenCTM())
    return { x: local.x, y: local.y }
  }, (at(clock) - at('04:00')) / MINUTE + 0.5)
  const hover = async time => { const p = await point(time); await page.mouse.move(p.x, p.y) }
  await hover('06:00')
  assert.equal(await activeRow(), '睡眠')
  assert.equal(await page.$eval('.op-curve-interval', el => el.getAttribute('x')), '36')
  await hover('08:58')
  assert.equal(await activeRow(), '未记录')
  await hover('09:20')
  assert.match(await activeRow(), /整理访谈笔记/)
  assert.match(await readout(), /整理访谈笔记/)
  assert.equal(await scroll(), position)
  await hover('14:55')
  assert.match(await activeRow(), /专注中/)
  assert.match(await readout(), /1小时 14分/)
  await hover('16:00')
  assert.match(await readout(), /尚未开始/)
  assert.equal(await page.$('.op-record-preview'), null)
  await hover('09:59')
  assert.match(await readout(), /短空档/)
  assert.equal(await page.$('.op-record-preview'), null)
  assert.equal(await scroll(), position)
  await page.$eval(chart, svg => svg.focus({ preventScroll: true }))
  await page.keyboard.press('Enter')
  assert.equal(await activeRow(), '未记录')
  assert.equal(await page.evaluate(() => document.activeElement.querySelector('.op-record-time').textContent), '09:58–10:01')
  assert.equal(await page.$eval('[data-op-focus="short-gaps"]', el => el.getAttribute('aria-pressed')), 'true')
  assert.ok(await scroll() > position)
  const focusEdit = '[data-op-focus="record-notes"]'
  await page.$eval(focusEdit, button => button.focus({ preventScroll: true }))
  assert.match(await readout(), /09:00–09:45.*整理访谈笔记/)
  assert.equal(await page.$eval('.op-curve-interval', el => el.getAttribute('visibility')), 'visible')

  await page.$eval(chart, svg => svg.scrollIntoView({ block: 'center' }))
  const p = await point('10:15')
  await page.mouse.click(p.x, p.y)
  assert.match(await activeRow(), /提纲/)
  assert.equal(await page.evaluate(() => document.activeElement.matches('.op-record-preview')), true)
  assert.equal(await page.$('.op-timeline .op-form'), null)
})


test('gap quick picks save in place, preserve short remainders and merge with adjacent records', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  const stamp = clock => Date.parse(day + 'T' + clock + ':00Z')
  state.records = [
    { ...state.records[0], start: stamp('09:00'), end: stamp('09:45') },
    { ...state.records[0], id: 'rest', start: stamp('10:30'), end: stamp('10:35'), planned: null, kind: 'break', title: '' },
  ]
  const read = () => page.evaluate(() => window.app.plugins.plugins['open-pomodoro'].store.state.records)
  const gap = '.op-record-gap button'
  const open = async () => { await page.click(gap); await page.waitForSelector('.op-gap-options') }
  const closed = () => page.waitForFunction(() => !document.querySelector('.op-gap-panel'))
  await page.evaluate(measure, state)
  await open()
  await page.keyboard.press('Escape')
  assert.equal((await read()).length, 2)
  await open()
  await page.keyboard.press('Enter')
  await closed()
  const quick = (await read()).find(r => r.type === 'meal')
  assert.ok(quick)
  assert.deepEqual([quick.start, quick.end], [stamp('09:45'), stamp('10:30')])
  assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'record-' + quick.id)

  await page.evaluate(measure, state)
  await open()
  await page.click('.op-gap-custom')
  const duration = '.op-form-time input'
  await page.$eval(duration, field => {
    field.value = '46'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.click('.op-form .mod-cta')
  assert.equal((await read()).length, 2)
  assert.match(await page.$eval('.op-field-message:not(:empty)', el => el.textContent), /所选空档/)
  await page.$eval(duration, field => {
    field.value = '42'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.click('.op-form .mod-cta')
  await closed()
  const short = '[data-op-focus="gap-' + stamp('10:27') + '"]'
  await page.waitForSelector(short, { visible: true })
  assert.equal(await page.$eval(short, el => el.closest('li').querySelector('.op-record-length').textContent), '3分')
  await page.click(short)
  await page.$$eval('.op-gap-merge', buttons => buttons.find(b => b.textContent.startsWith('并入下一段')).click())
  await closed()
  assert.equal((await read()).find(r => r.id === 'rest').start, stamp('10:27'))
  assert.equal(await page.evaluate(() => document.activeElement.closest('li')?.querySelector('.op-gap-saved')?.textContent), '已并入')
})
