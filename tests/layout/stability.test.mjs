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
    sleeping: !!view.querySelector('.op-sleep-face'),
    hasTimer: !!view.querySelector('.op-dial [role="timer"]'),
    cardText: view.querySelector('.op-now').textContent,
    closedHeading: view.querySelector('.op-now-title').textContent,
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
          assert.equal(result.sleeping, name === 'past deadline', name + ' sleeping tomato')
          assert.equal(result.hasTimer, name !== 'past deadline', name + ' timer')
          if (name === 'past deadline') assert.equal(result.cardText, result.closedHeading + result.badge)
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

test('timeline edits and Later deletions keep the scrolled pane in place', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  await page.setViewport({ width: 1024, height: 760 })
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
    await page.waitForSelector(form)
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
      assert.equal(await active(), id === 49 ? 'record-row-48' : 'gap-' + (start + id * 8 * MINUTE))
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
  const panel = '.op-later'
  const last = panel + ' li:last-child .op-danger'
  await center(last)
  const bottom = await scroll(panel)
  await page.click(last)
  await page.waitForSelector('[data-op-focus="later-undo"]')
  await unchanged(bottom, panel)
  await page.click('[data-op-focus="later-undo"]')
  await page.waitForFunction(() => document.querySelectorAll('.op-later-list li').length === 60)
  const remove = panel + ' li:nth-child(40) .op-danger'
  await center(remove)
  const beforeDelete = await scroll(panel)
  assert.ok(beforeDelete > 0)
  await page.click(remove)
  await page.waitForFunction(() => document.querySelectorAll('.op-later-list li').length === 59)
  await unchanged(beforeDelete, panel)
  assert.equal(await active(), 'later-dropped-40')
})

test('sleeping tomato breathes and its Zs drift unless motion is reduced', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  await page.evaluate(measure, fixture('past deadline'))
  const motion = value => page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value }])
  const animations = () => page.$eval('.op-dial', dial => dial.getAnimations({ subtree: true })
    .map(animation => [animation.animationName, animation.effect.getTiming().delay]))
  await motion('no-preference')
  await page.evaluate(() => document.body.classList.remove('mod-reduce-motion'))
  assert.deepEqual(await animations(), [
    ['op-sleep-breathe', 0], ['op-sleep-drift', 0], ['op-sleep-drift', -1600], ['op-sleep-drift', -3200],
  ])
  await motion('reduce')
  assert.deepEqual(await animations(), [])
  await page.evaluate(() => document.body.classList.add('mod-reduce-motion'))
  await motion('no-preference')
  assert.deepEqual(await animations(), [])
})

test('minute range labels, brief timer details and snapped manual handoffs agree in the planner', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  const at = time => Date.parse(day + 'T' + time + 'Z')
  const record = { kind: 'break', title: '', type: null, taskId: null, planned: 5 }
  state.records = [
    { ...record, id: 'session', start: at('09:12:43.125'), end: at('10:01:18.500') },
    { ...record, id: 'brief', start: at('12:59:57.000'), end: at('13:00:04.125') },
  ]
  await page.evaluate(measure, state)
  const duration = id => page.$eval('[data-op-focus="record-' + id + '"]', button => button.closest('li').querySelector('.op-record-length').textContent)
  assert.equal(await duration('session'), '49分')
  assert.equal(await page.$('[data-op-focus="record-brief"]'), null)
  await page.click('[data-op-focus="short-gaps"]')
  assert.equal(await duration('brief'), '不足 1 分钟')
  await page.click('[data-op-focus="record-session"]')
  assert.equal(await page.$eval('.op-form-time input', field => field.value), '49')
  await page.keyboard.press('Escape')
  await page.$eval('.op-record-gap .op-gap-add', button => button.click())
  await page.waitForSelector('.op-gap-picks button')
  await page.$eval('.op-gap-picks button', button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-gap-panel'))
  const saved = await page.evaluate(() => window.app.plugins.plugins['open-pomodoro'].store.state.records.find(r => r.kind === 'other'))
  assert.deepEqual([saved.start, saved.end], [state.records[0].end, state.records[1].start])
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
    assert.deepEqual(await ranges(), [saved, '12:50–14:58'])
    assert.equal(await page.$('.op-record-gap button[aria-label^="Merge into next"]:disabled') !== null, true)
  }
  state.records.push({ ...state.records[0], id: 'rest', kind: 'break', taskId: null, title: '', start: now - 2 * MINUTE, end: now })
  state.timer = null
  await page.evaluate(measure, state)
  assert.deepEqual(await ranges(), [saved, '12:50–14:58', '14:58–15:00'])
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
    await page.$eval('.op-record-gap .op-gap-add', button => button.click())
    assert.equal(await page.$('.op-form .setting-item'), null)
    await page.click('.op-gap-custom')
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
      await editTime('.op-form input[type=datetime-local]', day + 'T09:00')
      assert.equal(await page.$eval('.op-form input[aria-label="结束时间"]', el => el.value), day + 'T09:15')
      assert.equal(await page.$('.op-record-form .op-gap-merge'), null)
    }
    await page.select('.op-form select:has(option[value="wash-up"])', 'wash-up')
    await page.type('.op-form textarea.op-form-wide', 'AM')
    if (language === 'zh') {
      await page.evaluate(async () => { await window.app.vault.create('Notes.md', '') })
      await page.click('.op-add-record-link')
      await page.click('.op-path-result[data-path="Notes.md"]')
      await page.click('.op-add-record-link')
      await page.type('.prompt-input', 'https://example.org/notes')
      await page.click('.op-path-actions button')
      assert.equal(await page.$$eval('.op-record-link-chip', els => els.length), 2)
    }
    await page.click('.op-form .mod-cta')
    await page.waitForFunction(() => !document.querySelector('.op-records .op-form'))
    const saved = await page.evaluate(() => window.app.plugins.plugins['open-pomodoro'].store.state.records.filter(r => r.type === 'wash-up'))
    assert.deepEqual(saved.map(r => [r.kind, r.start, r.end]), [['other', stamp(language === 'zh' ? '09:00' : '08:40'), stamp(language === 'zh' ? '09:15' : '08:55')]])
    assert.equal(saved[0].title, 'AM')
    if (language === 'zh') {
      assert.deepEqual(saved[0].links, [{ path: 'Notes.md' }, { url: 'https://example.org/notes' }])
      assert.equal(await page.$eval('.op-linked-items a[target="_blank"]', el => el.href), 'https://example.org/notes')
    }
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
    await vault.createFolder('Projects-Archive')
    await vault.create('Projects/Child/Outline.md', '')
    await vault.create('Projects/Second.md', '')
  })
  const state = fixture('ready')
  state.records = [{ ...state.records[0], kind: 'other', type: 'retired-activity', title: '旧备注', planned: null, taskId: null }]
  await page.evaluate(measure, state)
  const rowText = () => page.$$eval('.op-record-title', els => els.map(el => el.textContent))
  assert.deepEqual(await rowText(), ['其他 · retired-activity · 旧备注'])
  assert.ok(await page.$('.op-sleep-slot button[aria-label="填写睡眠"]'))
  await page.click('.op-add-record')
  const form = '.op-timeline .op-form'
  const chooseKind = kind => page.click(form + ' .op-record-kinds label:has(input[value="' + kind + '"])')
  await chooseKind('focus')
  const save = form + ' .mod-cta'
  await page.$eval(save, button => button.click())
  assert.equal(await page.$eval(form + ' input[aria-label="任务名称"]', el => el.validity.customError), true, await page.$eval(form, el => el.innerText))
  const choose = async (name, path, add = false) => {
    if (add) await page.click('.op-add-linked-task')
    else if (name === '活动类型') await page.click(form + ' button[aria-label^="活动类型 ·"]')
    else await page.$$eval('.op-form .setting-item', (rows, name) => rows.find(r => r.querySelector('.setting-item-name').textContent === name).querySelector('button').click(), name)
    const input = '.prompt-input'
    await page.waitForSelector(input, { visible: true })
    if (name === '任务') {
      const paths = await page.$$eval('.op-path-result', items => items.map(el => el.dataset.path))
      assert.ok(paths.every(item => item.startsWith('Projects/') && item.split('/').length === 2))
      await page.type(input, path)
      const result = '.op-path-result[data-path="' + path + '"]'
      await page.waitForSelector(result)
      await page.click(result)
      if (path === 'Projects/Child') await page.click('.op-path-use')
    } else {
      await page.type(input, path)
      await page.waitForFunction(path => [...document.querySelectorAll('.suggestion-item')].some(el => el.textContent === path), {}, path)
      await page.$$eval('.suggestion-item', (items, path) => items.find(el => el.textContent === path).click(), path)
    }
    await page.waitForFunction(() => !document.querySelector('.prompt-input'))
  }
  await choose('活动类型', 'Projects')
  assert.equal(await page.$(form + ' input[aria-label="任务名称"]'), null)
  await page.$eval(save, button => button.click())
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-invalid')), 'true')
  await choose('任务', 'Projects/Child')
  await choose('活动类型', 'Projects-Archive')
  assert.match(await page.$eval(form + ' button[aria-label^="任务 ·"]', el => el.textContent), /选择子目录或文件/)
  await page.click(form + ' button[aria-label^="任务 ·"]')
  await page.waitForSelector('.prompt-input')
  assert.equal(await page.$$eval('.suggestion-item', items => items.length), 0)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.op-path-picker', { hidden: true })
  await choose('活动类型', 'Projects')
  await choose('任务', 'Projects/Child/Outline.md')
  assert.equal(await page.$(form + ' .op-path-context'), null)
  const taskNotes = form + ' .op-task-comment-input'
  await page.type(taskNotes, '第一稿')
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  const disclosure = '.op-record-disclosure:has(li)'
  const summary = disclosure + ' summary'
  const taskNames = () => page.$$eval(disclosure + ' li', els => els.map(el => el.firstElementChild.textContent))
  const shownNotes = () => page.$$eval(disclosure + ' li', els => els.map(el => el.querySelector('.op-record-comment')?.textContent ?? ''))
  assert.equal(await page.$eval(summary, el => el.textContent), '专注 · Projects')
  assert.equal(await page.$eval(disclosure, el => el.open), false)
  assert.equal(await page.$eval(disclosure, el => el.innerText.trim()), '专注 · Projects')
  const recordRow = '.op-record:has(.op-record-disclosure)'
  await page.$eval(recordRow, el => el.scrollIntoView({ block: 'center' }))
  const titleBox = await (await page.$(recordRow + ' .op-record-title')).boundingBox()
  await page.mouse.click(titleBox.x + titleBox.width - 4, titleBox.y + 5)
  assert.equal(await page.$eval(disclosure, el => el.open), true)
  await page.click(recordRow + ' .op-record-length')
  assert.equal(await page.$eval(disclosure, el => el.open), false)
  const edge = await (await page.$(recordRow + ' .op-scrub')).boundingBox()
  await page.mouse.move(edge.x + 3, edge.y + 3)
  await page.mouse.down()
  await page.mouse.move(edge.x + 3, edge.y + 15)
  await page.mouse.move(edge.x + 3, edge.y + 3)
  await page.mouse.up()
  assert.equal(await page.$eval(disclosure, el => el.open), false)
  await page.click(recordRow + ' .op-scrub')
  assert.equal(await page.$eval(disclosure, el => el.open), true)
  await page.click(summary)
  assert.equal(await page.$eval(disclosure, el => el.open), false)
  await page.focus(summary)
  await page.keyboard.press('Enter')
  assert.equal(await page.$(disclosure + ' .op-path-context'), null)
  assert.equal(await page.$(disclosure + ' .op-record-comment svg'), null)
  assert.equal(await page.$eval(disclosure + ' a.op-file-link', el => new URL(el.href).searchParams.get('file')), 'Projects/Child/Outline.md')
  assert.deepEqual(await taskNames(), ['Outline'])
  assert.deepEqual(await shownNotes(), ['第一稿'])
  const edit = () => page.$eval(disclosure, el => el.closest('.op-record').querySelector('button.clickable-icon').click())
  await edit()
  assert.equal(await page.$eval(disclosure, el => el.open), true)
  await choose('任务', 'Projects/Second.md', true)
  assert.deepEqual(await page.$$eval(taskNotes, els => els.map(el => el.value)), ['第一稿', ''])
  await page.type(form + ' .op-task-entry:nth-child(2) .op-task-comment-input', '另一道题')
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  await page.evaluate(async () => {
    const vault = window.app.vault
    await vault.delete(vault.getAbstractFileByPath('Projects/Child/Outline.md'))
  })
  await page.evaluate(async () => { const plugin = window.app.plugins.plugins['open-pomodoro']; await plugin.store.replace(await plugin.loadData()) })
  assert.deepEqual(await taskNames(), ['Outline', 'Second'])
  assert.deepEqual(await shownNotes(), ['第一稿', '另一道题'])
  assert.equal(await page.$('.op-record-title [aria-label="打开 Projects/Child/Outline.md"]'), null)
  await edit()
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.deepEqual(await taskNames(), ['Outline', 'Second'])
  assert.deepEqual(await shownNotes(), ['第一稿', '另一道题'])
  await edit()
  await choose('任务', 'Projects/Child')
  assert.deepEqual(await page.$$eval(taskNotes, els => els.map(el => el.value)), ['第一稿', '另一道题'])
  await page.click(form + ' button[aria-label="移除任务 · Child"]')
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.deepEqual(await taskNames(), ['Second'])
  assert.deepEqual(await shownNotes(), ['另一道题'])
  await edit()
  await choose('活动类型', '其他')
  await page.type(form + ' input[aria-label="任务名称"]', '准备讨论')
  await page.type(taskNotes, '带提纲')
  await choose('活动类型', 'Projects')
  assert.deepEqual(await page.$$eval(taskNotes, els => els.map(el => el.value)), ['另一道题'])
  await choose('活动类型', '其他')
  assert.deepEqual(await page.$$eval(taskNotes, els => els.map(el => el.value)), ['带提纲'])
  await page.click('.op-add-linked-task')
  await page.$eval(save, button => button.click())
  assert.equal(await page.evaluate(() => document.activeElement.placeholder), '输入任务名称')
  await page.keyboard.type('另一个任务')
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.equal(await page.$eval(summary, el => el.textContent), '专注 · 其他')
  assert.deepEqual(await taskNames(), ['准备讨论', '另一个任务'])
  assert.deepEqual(await shownNotes(), ['带提纲', ''])
  await edit()
  await chooseKind('break')
  assert.deepEqual(await page.$$eval(form + ' .setting-item[hidden] .setting-item-name', els => els.map(el => el.textContent)), ['任务'])
  await page.$eval(save, button => button.click())
  await page.waitForFunction(() => !document.querySelector('.op-form'))
  assert.ok((await rowText()).includes('休息'))
  assert.equal(await page.$(disclosure), null)
  assert.equal(await page.$$eval('.op-record-icon', els => els.every(el => el.querySelector('svg'))), true)
})

test('a named focus category sits alongside folders and can be reused with optional tasks', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  state.records.push({ ...state.records[0], id: 'rest', kind: 'break', start: now - 10 * MINUTE, end: now })
  await page.evaluate(measure, state)
  await page.$eval('.op-record-gap .op-gap-add', el => el.click())
  await page.click('.op-gap-custom')
  const form = '.op-record-form'
  const name = form + ' input[aria-label="专注分类名称"]'
  const picker = form + ' button[aria-label^="活动类型 ·"]'
  const kind = value => page.click(form + ' label:has(input[value="' + value + '"])')
  const save = async () => {
    await page.click(form + ' .mod-cta')
    await page.waitForSelector(form, { hidden: true })
  }
  await kind('focus')
  await page.type(name, 'Obsidian 插件优化')
  await save()
  const row = '.op-record:has(button[aria-label$="Obsidian 插件优化"])'
  assert.equal(await page.$eval(row + ' .op-record-caption', el => el.textContent), '专注 · Obsidian 插件优化')
  assert.equal(await page.$(row + ' details'), null)
  await page.evaluate(async () => {
    const plugin = window.app.plugins.plugins['open-pomodoro']
    await plugin.store.replace(await plugin.loadData())
  })
  await page.click(row + ' button.clickable-icon')
  assert.equal(await page.$eval(picker, el => el.textContent), 'Obsidian 插件优化')
  await page.type(form + ' input[aria-label="任务名称"]', '调整时间线布局')
  await page.type(form + ' .op-task-comment-input', '检查窄分栏')
  await save()
  await page.click(row + ' summary')
  assert.equal(await page.$eval(row + ' .op-record-expanded', el => el.innerText.trim()), '调整时间线布局\n检查窄分栏')
  await page.click(row + ' button.clickable-icon')
  await kind('other')
  await page.select(form + ' select', 'other')
  assert.equal(await page.$eval(name, el => el.hidden), true)
  await kind('break')
  assert.equal(await page.$eval(name, el => el.hidden), true)
  await page.keyboard.press('Escape')
  await page.click('.op-add-record')
  await kind('focus')
  await page.click(picker)
  await page.type('.prompt-input', 'Obsidian')
  await page.waitForFunction(() => document.querySelector('.suggestion-item')?.textContent === 'Obsidian 插件优化')
  await page.click('.suggestion-item')
  assert.equal(await page.$eval(picker, el => el.textContent), 'Obsidian 插件优化')
  assert.equal(await page.$eval(name, el => el.hidden), true)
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
  assert.match(await readout(), /1小时 14分/)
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
  assert.equal(await page.$eval('[data-op-focus="short-gaps"]', el => el.getAttribute('aria-pressed')), 'false')
  assert.ok(await scroll() > position)
  await page.$eval('[data-op-focus="short-gaps"]', button => button.click())
  assert.equal(await page.$eval('[data-op-focus="gap-' + at('09:58') + '"]', button =>
    button.closest('.op-record').querySelector('.op-record-time').textContent), '09:58–10:01')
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
    { ...state.records[0], id: 'rest', start: stamp('10:30'), end: stamp('10:35'), planned: null, kind: 'break', taskId: null, title: '' },
  ]
  const read = () => page.evaluate(() => window.app.plugins.plugins['open-pomodoro'].store.state.records)
  const gap = '.op-record-gap .op-gap-add'
  const open = async () => { await page.click(gap); await page.waitForSelector('.op-gap-options') }
  const closed = () => page.waitForFunction(() => !document.querySelector('.op-gap-panel'))
  await page.setViewport({ width: 390, height: 900 })
  for (const side of ['previous', 'next']) {
    await page.evaluate(measure, state)
    const before = await read()
    const selector = '[data-op-focus="merge-' + side + '-' + stamp('09:45') + '"]'
    const buttons = await page.$$eval('.op-record-gap .op-gap-row-actions button', els =>
      els.slice(0, 3).map(el => ({ x: el.getBoundingClientRect().x, y: el.getBoundingClientRect().y, disabled: el.disabled })))
    assert.equal(buttons.length, 3)
    assert.ok(buttons.every(b => !b.disabled && Math.abs(b.y - buttons[0].y) <= 2))
    assert.ok(buttons[0].x < buttons[1].x && buttons[1].x < buttons[2].x)
    await page.focus(selector)
    await page.keyboard.press('Enter')
    await page.waitForSelector('.op-gap-saved')
    const records = await read()
    assert.equal(records.length, 2)
    const index = side === 'previous' ? 0 : 1
    assert.deepEqual(records[index], { ...before[index], note: null, ...(side === 'previous' ? { end: stamp('10:30') } : { start: stamp('09:45') }) })
    assert.deepEqual(records[1 - index], before[1 - index])
    assert.equal(await page.$('.op-gap-panel'), null)
    assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'record-' + records[index].id)
  }
  assert.equal(await page.$('[data-op-focus="gap-' + stamp('10:35') + '"]'), null)
  await page.setViewport({ width: 1024, height: 900 })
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

test('curve tooltip compares the selected minute and stays inside a narrow chart', async t => {
  const { page, vault } = await openTestVault(t)
  const stamp = Date.parse(day + 'T15:37:00Z')
  await openPlanner(page, vault, 'zh', stamp)
  const state = fixture('ready')
  const start = Date.parse('2026-11-27T12:56:00Z')
  state.records = [{ ...state.records[0], start, end: start + 360 * MINUTE }]
  state.settings.goalHours = 6
  await page.evaluate(measure, state)
  const curve = '.op-focus-curve'
  const tip = '.op-curve-tooltip'
  await page.$eval(curve, svg => svg.focus({ preventScroll: true }))
  const value = selector => page.$eval(tip + ' ' + selector, el => el.innerText)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowRight')
  assert.equal(await value('.op-tip-time'), '15:37')
  assert.equal(await value('.op-tip-focus strong'), '0分')
  assert.equal(await value('.op-tip-best strong'), '2小时 41分')
  assert.match(await value('.op-tip-delta'), /2小时 41分.*落后/)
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
  assert.equal(await value('.op-tip-focus strong'), '0分')
})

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
  state.tasks[0].folder = root
  state.tasks[0].title = ''
  await page.evaluate(measure, state)
  await page.click('[data-op-focus="edit-plan"]')
  await page.click('.op-task-detail[aria-label$="Coding"]')
  const row = path => '.op-path-result[data-path="' + path + '"]'
  const paths = () => page.$$eval('.op-path-result', els => els.map(el => el.dataset.path))
  await page.waitForSelector(row(problems))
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
  assert.match(await page.$eval('.op-task-detail[aria-label$="Coding"]', el => el.textContent), /0112_Path_Sum/)
})

test('Other starts a named focus outside the folder plan', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'zh', now)
  const state = fixture('ready')
  const coding = { ...state.tasks[0], estimate: 180 }
  state.tasks = [coding, { ...coding, id: 'legacy', folder: null, title: 'Coding' }]
  state.days[day] = state.tasks
  state.records = [{ ...state.records[0], title: '', activityName: 'Coding', folder: null, taskId: null }]
  await page.evaluate(measure, state)
  const planText = () => page.$eval('.op-plan-total', el => el.textContent)
  assert.deepEqual(await page.$$eval('.op-task-title', rows => rows.map(el => el.textContent)), ['Coding'])
  assert.equal(await planText(), '计划进度 0分 / 3小时')
  await page.click('[data-op-focus="edit-plan"]')
  await page.click('.op-add-category')
  await page.waitForSelector('.prompt-input')
  assert.ok((await page.$$eval('.suggestion-item', els => els.map(el => el.textContent))).every(name => name !== '其他'))
  await page.keyboard.press('Escape')
  await page.click('.op-plan-actions button')
  // Native macOS menu items live outside the renderer controlled by this test.
  await page.evaluate(() => window.app.vault.setConfig('nativeMenus', false))
  await page.click('.op-now-choose')
  await page.waitForSelector('.menu-item')
  await page.$$eval('.menu-item', els => els.find(el => el.textContent.includes('其他…')).click())
  await page.waitForSelector('input[aria-label="专注类别"]')
  await page.type('input[aria-label="专注类别"]', 'Coding')
  await page.type('input[aria-label="具体任务（选填）"]', '调整时间线')
  await page.click('.modal .mod-cta')
  await page.waitForFunction(() => document.querySelector('.op-phase').textContent === '专注')
  assert.equal(await page.$eval('.op-now-title', el => el.textContent), 'Coding')
  assert.equal(await page.$eval('.op-now-detail', el => el.textContent), '调整时间线')
  await page.evaluate(stamp => {
    window.plannerTestTime = stamp
    window.app.plugins.plugins['open-pomodoro'].tick()
  }, now + 20 * MINUTE)
  await page.click('.op-now-actions button')
  await page.waitForFunction(() => document.querySelectorAll('.op-record[data-kind="focus"]').length === 2)
  assert.equal(await planText(), '计划进度 0分 / 3小时')
  assert.equal(await page.$eval('.op-legend-focus strong', el => el.textContent), '1小时 20分')
  assert.match(await page.$eval('.op-legend', el => el.textContent), /计划外 · Coding 1小时 20分/)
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
  assert.deepEqual(await ranges(), ['前一日 23:11–08:40', '23:55–次日 00:20'])
  assert.equal(await page.$('.op-add-record, .op-gap-row-actions, .op-scrub, [data-op-focus="record-overnight"]'), null)
})

test('task planning keeps the selected deliverable, elapsed focus and cutoff drafts', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const fresh = emptyPlan()
  fresh.settings = { ...fresh.settings, timeZone: 'UTC', notifications: false }
  await page.evaluate(measure, fresh)
  await page.evaluate(async () => {
    await app.vault.createFolder('Client')
    await app.vault.create('Client/Quote.md', '')
    await app.vault.create('Client/Contract.md', '')
    await app.vault.create('Client/Invoice.md', '')
    app.vault.setConfig('nativeMenus', false)
  })
  const wait = async selector => page.waitForSelector(selector, { visible: true })
  const click = async selector => { await wait(selector); await page.click(selector) }
  const clock = minutes => page.evaluate(stamp => {
    window.plannerTestTime = stamp
    app.plugins.plugins['open-pomodoro'].tick()
  }, now + minutes * MINUTE)
  const read = () => page.evaluate(() => app.plugins.plugins['open-pomodoro'].store.state)
  const choose = async label => {
    await page.waitForFunction(label => [...document.querySelectorAll('.suggestion-item')].some(el => el.textContent === label), {}, label)
    await page.$$eval('.suggestion-item', (els, label) => els.find(el => el.textContent === label).click(), label)
  }
  // First-run action -> folder -> two specific tasks -> save and start the second.
  await click('.op-empty button')
  await choose('Client')
  await click('[aria-label="Choose specific task for Client"]')
  await click('.op-path-result[data-path="Client/Quote.md"]')
  await click('[aria-label="Add task · Client"]')
  await click('.op-path-result[data-path="Client/Contract.md"]')
  await page.waitForFunction(() => document.querySelector('.op-now-detail')?.textContent.includes('Contract'))
  await click('.op-now-actions .op-solid')
  await page.waitForFunction(() => document.querySelector('.op-phase')?.textContent === 'Focus')
  assert.equal((await read()).timer.note, 'Client/Contract.md')
  assert.equal(await page.$('.op-editing'), null)
  assert.equal(await page.$$eval('.op-deliverable input', els => els.length), 2)
  await clock(33)
  await page.evaluate(() => app.commands.executeCommandById('open-pomodoro:stop-focus'))
  await page.waitForFunction(() => document.querySelector('.op-phase')?.textContent === 'Break')
  assert.equal((await read()).records[0].end, now + 33 * MINUTE)
  await clock(35)
  await click('.op-now-actions button')
  // Add an open note after reaching this folder's time target.
  await page.evaluate(async () => {
    const leaf = app.workspace.getLeaf('tab')
    await leaf.openFile(app.vault.getAbstractFileByPath('Client/Invoice.md'))
    app.workspace.setActiveLeaf(leaf)
    app.commands.executeCommandById('open-pomodoro:add-note-task')
  })
  await page.waitForFunction(day => app.plugins.plugins['open-pomodoro'].store.state.days[day][0].items.length === 3, {}, day)
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].open())
  await wait('[aria-label="Task complete · Invoice"]')
  // Host notices cover the toolbar in a narrow pane and expire on real time.
  await page.waitForSelector('.notice', { hidden: true })
  assert.equal((await read()).days[day][0].items.length, 3)
  assert.equal((await read()).records[0].note, 'Client/Contract.md')
  await click('[aria-label="Task complete · Contract"]')
  await page.waitForFunction(() => document.querySelector('.op-now-detail')?.textContent.includes('Quote'))
  // Move the remaining item. The original stays visible on its day.
  await page.waitForFunction(day => app.plugins.plugins['open-pomodoro'].store.state.days[day][0].items.some(e => e.note === 'Client/Contract.md' && e.done), {}, day)
  await page.$eval('[aria-label="Task actions · Quote"]', button => button.click())
  await page.waitForSelector('.menu-item')
  await page.$$eval('.menu-item', items => items.find(el => el.textContent.includes('Move to tomorrow')).click())
  await page.waitForFunction(() => document.querySelector('.op-deliverable small')?.textContent.includes('2026-11-29'))
  assert.equal((await read()).days['2026-11-29'][0].note, 'Client/Quote.md')
  // Promote a Later note in one operation.
  await click('.op-later-toggle')
  await page.type('.op-later input', 'Call back')
  await page.keyboard.press('Enter')
  await wait('.op-later-list button')
  await page.$$eval('.op-later-list button', buttons => buttons.find(el => el.textContent === 'Add to today').click())
  await choose('Client')
  await page.waitForFunction(() => !document.querySelector('.op-later-list li'))
  assert.equal((await read()).later[0].state, 'planned')
  await click('[aria-label="Close Later"]')
  await page.setViewport({ width: 390, height: 880 })
  await page.waitForFunction(() => document.querySelector('.op-columns')?.firstElementChild.matches('.op-now'))
  await page.focus('.op-later-toggle')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('.op-now')), true)

  // While the form and plan are being edited, reach the chosen deadline.
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].run({ type: 'set-stop', day: '2026-11-28', clock: '15:40' }))
  await click('[data-op-focus="edit-plan"]')
  await page.$eval('.op-target-minutes', el => { el.value = '45'; el.dispatchEvent(new Event('input', { bubbles: true })) })
  await click('.op-add-record')
  await click('.op-record-kinds label:has(input[value="break"])')
  await page.type('.op-record-form textarea', 'Waiting for reply')
  await clock(40)
  await wait('.op-recovery summary')
  await click('.op-recovery summary')
  const recovery = await page.$eval('.op-recovery textarea', el => el.value)
  assert.match(recovery, /45 min/)
  assert.match(recovery, /Waiting for reply/)
  assert.equal((await read()).days[day][0].estimate, 25)
  await clock(24 * 60)
  await page.waitForFunction(() => document.querySelector('.op-task-body')?.textContent.includes('Quote'))
  assert.equal((await read()).days['2026-11-29'][0].items.length, 1)
  await click('[data-op-focus="previous-day"]')
  await wait('.op-history-items')
  await page.$$eval('.op-history-items .op-deliverable', rows => {
    const entry = rows.find(el => el.textContent.includes('Call back'))
    Array.from(entry.querySelectorAll('button')).find(el => el.textContent === 'Bring to today').click()
  })
  await page.waitForFunction(() => [...document.querySelectorAll('.op-history-items .op-deliverable')].some(row =>
    row.textContent.includes('Call back') && row.textContent.includes('In today’s plan')))
  await click('[data-op-focus="today"]')
  assert.equal(await page.$eval('.op-date-picker', el => el.value), '2026-11-29')
  await click('.op-now-actions .op-solid')
  await page.waitForFunction(() => document.querySelector('.op-phase')?.textContent === 'Focus')
  await clock(24 * 60 + 8)
  await click('.op-now-actions button')
  await click('.modal .mod-cta')
  await page.waitForFunction(() => document.querySelector('.op-phase')?.textContent === 'Break')
  const last = (await read()).records.at(-1)
  assert.equal(last.end - last.start, 8 * MINUTE)
  assert.equal(last.partial, true)
})

test('suggested entry and historical totals agree with the visible gaps', async t => {
  const { page, vault } = await openTestVault(t)
  await openPlanner(page, vault, 'en', now)
  const state = fixture('ready')
  const record = { kind: 'break', type: null, planned: 5, title: '', taskId: null }
  state.records = [
    { ...record, id: 'first', start: now - 7 * MINUTE, end: now - 5 * MINUTE },
    { ...record, id: 'second', start: now - 2 * MINUTE, end: now },
  ]
  await page.evaluate(measure, state)
  await page.click('.op-add-record')
  await page.waitForSelector('.op-record-form')
  assert.deepEqual(await page.$$eval('.op-record-form input[type=datetime-local]', inputs => inputs.map(el => el.value)),
    [day + 'T14:55', day + 'T14:58'])
  await page.keyboard.press('Escape')
  await page.evaluate(tomorrow => { window.plannerTestTime = tomorrow; app.plugins.plugins['open-pomodoro'].tick() }, now + 24 * 60 * MINUTE)
  await page.click('[data-op-focus="previous-day"]')
  await page.waitForSelector('.op-history-summary')
  const fact = name => page.$$eval('.op-history-summary dl > div', (rows, name) =>
    rows.find(row => row.querySelector('dt').textContent === name).querySelector('dd').innerText, name)
  assert.equal(await fact('Break time'), '7m')
  await page.click('[data-op-focus="short-gaps"]')
  assert.equal(await fact('Break time'), '4m')
  assert.equal(await fact('Unrecorded'), '3m')
})
