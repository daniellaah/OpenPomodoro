import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { emptyPlan, MINUTE } from '../../src/model.ts'
import { openHistoryTimeline, openPlanner, openTestVault } from './obsidian.mjs'

const history = '2026-03-09', today = '2026-03-10'
const now = Date.parse(today + 'T10:00Z')
const url = 'https://example.com/guide'
const longTitle = '整理访谈提纲'.repeat(10)
const folder = '写作'
const outline = { folder, title: '大纲', note: '写作/大纲.md' }
const interview = { activityName: folder, title: '整理访谈提纲', note: '资料/访谈记录.md', links: [{ url }], comment: '先列问题清单' }
const fixtures = {
  A1: { folder, title: '整理访谈提纲', note: '写作/整理访谈提纲.md' },
  A2: { folder, title: '起草第一节', note: '写作/起草第一节.md' },
  B: interview,
  C: { folder, title: '访谈记录', note: '写作/访谈记录.md', additionalTasks: [{ title: '起草第一节', note: null }] },
  D: { ...outline, links: [{ path: '写作/素材' }] },
  D2: { ...outline, links: [{ path: '写作/提纲.md' }, { url: 'https://example.com/ref' }] },
  E: { ...outline, links: [{ url: 'https://example.com/ref' }] },
  F: { folder, title: folder, links: [{ url }] },
  G: { folder, title: folder }, H1: {}, H2: { activityName: '阅读', title: '阅读' },
  L1: { title: '复盘上周计划' }, L2: { title: '周报', note: '工作/周报.md' },
  M1: { folder, title: '草稿甲', note: '写作/草稿甲.md' },
  M2: interview, M3: { folder, title: '旧稿', note: '写作/旧稿.md' },
  M4: { activityName: folder, title: '整理访谈提纲', note: '资料/已删除.md' },
  M5: { title: '草稿丙', note: '资料/草稿丙.md', taskId: 'draft' },
  M6: { title: '草稿戊', note: '资料/草稿己.md' },
  W: { activityName: folder, title: longTitle },
  // A path can also be supplied exclusively via links, including a duplicated note or a folder.
  linked: { links: [{ path: '写作/提纲.md' }, { path: '写作/提纲.md' }] },
  legacyType: { type: 'legacy-focus' },
  folderOnly: { links: [{ path: '写作/素材' }] },
  formatted: { title: '1 · Two Sum', note: '资料/LeetCode_0001_Two_Sum.md' },
}

function focusRecord(id, date, index, fields) {
  const start = Date.parse(date + 'T06:00Z') + index * 25 * MINUTE
  return { id, kind: 'focus', type: null, title: '', taskId: null, planned: 25,
    start, end: start + 25 * MINUTE, planDay: date, ...fields }
}
const key = name => '[data-op-focus="' + name + '"]'
const row = id => key('timeline-record-' + id)
const summary = id => key('record-summary-' + id)

test('focus headings, chart labels and disclosures survive a tracked rename and reload', async t => {
  const { page, vault } = await openTestVault(t)
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  const data = join(vault, '.obsidian/plugins/open-pomodoro/data.json')
  const state = emptyPlan()
  Object.assign(state.settings, { timeZone: 'UTC', moduleFolders: [folder], notifications: false })
  state.days[history] = [{ id: 'draft', day: history, folder: null, title: '', note: fixtures.M5.note, estimate: 25, completedAt: null }]
  state.records = Object.entries(fixtures).map(([id, fields], index) => focusRecord(id, history, index, fields))
  state.records.push(
    { ...focusRecord('sleep', history, 0, { kind: 'other', type: 'sleep' }), start: Date.parse(history + 'T00:00Z'), end: Date.parse(history + 'T06:00Z') },
    focusRecord('rest', history, 25, { kind: 'break' }),
    focusRecord('meal', history, 26, { kind: 'other', type: 'meal' }),
  )
  const todayIds = ['A1', 'B', 'C', 'G', 'D', 'D2']
  todayIds.forEach((id, index) => state.records.push(focusRecord('today-' + id, today, index, fixtures[id])))
  await page.evaluate(async () => {
    for (const folder of ['写作', '写作/素材', '工作', '资料']) await app.vault.createFolder(folder)
    for (const path of ['写作/整理访谈提纲', '写作/起草第一节', '资料/访谈记录', '写作/访谈记录', '写作/大纲',
      '写作/提纲', '工作/周报', '写作/草稿甲', '资料/草稿丙', '资料/草稿己', '资料/LeetCode_0001_Two_Sum']) {
      await app.vault.create(path + '.md', '')
    }
  })
  await writeFile(data, JSON.stringify(state))
  await openPlanner(page, vault, 'zh', now)
  const checkRow = async (id, primary, secondary, count) => {
    const values = await page.$eval(row(id), el => ['.op-time-kind', '.op-activity-name', '.op-caption-note', '.op-record-link-count']
      .map(selector => el.querySelector(selector)?.textContent ?? ''))
    assert.deepEqual(values, ['专注', primary, secondary, String(count || '')], id)
  }
  const expected = {
    A1: ['整理访谈提纲', folder, 1], A2: ['起草第一节', folder, 1], B: ['整理访谈提纲', folder, 2],
    C: [folder, '', 1], D: [folder, '', 2], D2: [folder, '', 3], E: [folder, '', 2], F: [folder, '', 1],
    G: [folder, '', 0], H1: ['其他', '', 0], H2: ['阅读', '', 0],
    L1: ['复盘上周计划', '其他', 0], L2: ['周报', '其他', 1],
    M1: ['草稿甲', folder, 1], M2: ['整理访谈提纲', folder, 2], M3: ['旧稿', folder, 1],
    M4: ['整理访谈提纲', folder, 1], M5: ['草稿丙', '其他', 1], M6: ['草稿戊', '其他', 1],
    W: [longTitle, folder, 0], legacyType: ['legacy-focus', '', 0], linked: ['提纲', '其他', 1], folderOnly: ['其他', '', 1], formatted: ['1 · Two Sum', '其他', 1],
  }
  const checkCharts = async prefix => {
    for (const [id, text] of [['B', '访谈记录 · 先列问题清单'], ['C', '访谈记录 · 起草第一节'], ['D', '大纲'], ['D2', '2 个关联文件']]) {
      const label = await page.$eval(key('strip-record-' + prefix + id), el => el.getAttribute('aria-label'))
      assert.ok(label.includes(' · 专注 · 写作 · ' + text + ' · '), label)
      assert.doesNotMatch(label, /个关联项目|素材|整理访谈提纲/)
    }
  }
  for (const id of todayIds) await checkRow('today-' + id, ...expected[id])
  await checkCharts('today-')
  await page.click(key('previous-day'))
  await openHistoryTimeline(page)
  for (const [id, fields] of Object.entries(expected)) await checkRow(id, ...fields)
  await checkCharts('')
  for (const [id, caption] of [['rest', '休息'], ['meal', '其他 · 吃饭'], ['sleep', '其他 · 睡眠']]) {
    assert.equal(await page.$eval(row(id) + ' .op-record-caption', el => el.textContent), caption)
  }
  assert.deepEqual(JSON.parse(await readFile(data, 'utf8')), state)

  const toggle = async (id, open) => {
    await page.focus(summary(id))
    await page.keyboard.press(id === 'C' ? 'Space' : 'Enter')
    assert.equal(await page.$eval(row(id) + ' details', el => el.open), open, id)
  }
  for (const [id, text] of [['M3', '旧稿'], ['M4', '已删除']]) {
    await toggle(id, true)
    assert.equal(await page.$eval(row(id) + ' li > span', el => el.innerText), text)
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'record-' + id)
    await toggle(id, false)
  }
  await toggle('C', true)
  assert.deepEqual(await page.$$eval(row('C') + ' li', els => els.map(el => el.innerText)), ['访谈记录', '起草第一节'])
  await toggle('C', false)

  await page.$eval('.op-view', view => { view.style.width = '360px' })
  const geometry = await page.$eval(row('W'), el => {
    const rect = selector => el.querySelector(selector).getBoundingClientRect()
    const pane = el.closest('.op-view').getBoundingClientRect()
    const boxes = ['summary', '.op-record-time', '.op-record-length', 'button'].map(rect)
    return { width: pane.width, fits: boxes.every(b => b.width > 0 && b.height > 0 && b.left >= pane.left && b.right <= pane.right),
      separate: boxes.every((a, i) => boxes.slice(i + 1).every(b => a.bottom <= b.top || b.bottom <= a.top || a.right <= b.left || b.right <= a.left)) }
  })
  assert.deepEqual(geometry, { width: 360, fits: true, separate: true })
  const tabFromEdit = async (from, id) => {
    await page.focus(key('record-' + from))
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => document.activeElement.dataset.opFocus), 'record-summary-' + id)
  }
  await tabFromEdit('M6', 'W')
  const accessible = await page.mainFrame().accessibility.snapshot({ root: await page.$(summary('W')), interestingOnly: false })
  assert.ok(accessible.name.includes(longTitle), accessible.name)
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval(row('W') + ' li', el => el.innerText), longTitle)
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval(row('W') + ' details', el => el.open), false)
  if (process.env.OPENPOMODORO_EVIDENCE_DIR) {
    await (await page.$(row('W'))).screenshot({ path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'focus-heading-360.png') })
    await page.$eval(row('A1'), el => el.scrollIntoView({ block: 'start' }))
    const first = await (await page.$(row('A1'))).boundingBox()
    const last = await (await page.$(row('B'))).boundingBox()
    await page.screenshot({ clip: { ...first, height: last.y + last.height - first.y },
      path: join(process.env.OPENPOMODORO_EVIDENCE_DIR, 'focus-headings.png') })
  }

  const openNote = async (id, path) => {
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(() => new URL(document.activeElement.href).searchParams.get('file')), path)
    await page.keyboard.press('Enter')
    await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, path)
    await page.evaluate(async () => {
      const note = app.workspace.activeLeaf
      await app.workspace.revealLeaf(app.workspace.getLeavesOfType('open-pomodoro-plan')[0])
      note.detach()
    })
    await page.waitForSelector(summary(id), { visible: true })
  }
  await tabFromEdit('A2', 'B')
  await page.keyboard.press('Enter')
  const details = row('B') + ' .op-record-expanded'
  const expanded = await page.$eval(details, el => el.innerText)
  for (const text of [interview.title, '访谈记录', interview.comment, url]) assert.ok(expanded.includes(text), expanded)
  await openNote('B', interview.note)
  await toggle('B', false)
  await toggle('B', true)
  assert.equal(await page.$eval(details, el => el.innerText), expanded)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  // Observe native keyboard activation without launching a browser outside the disposable test profile.
  await page.$eval(details + ' a[target="_blank"]', el => el.addEventListener('click', event => {
    event.preventDefault()
    el.dataset.activated = String(event.isTrusted && event.detail === 0 && document.activeElement === el)
  }, { once: true }))
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.$eval(details + ' a[target="_blank"]', el => [el.href, el.dataset.activated]), [url, 'true'])

  const rename = async (id, path) => {
    await page.evaluate(async (oldPath, path) => app.fileManager.renameFile(app.vault.getAbstractFileByPath(oldPath), path), fixtures[id].note, path)
    await page.waitForFunction((id, path) => app.plugins.plugins['open-pomodoro'].store.state.records.find(r => r.id === id)?.note === path, {}, id, path)
  }
  await rename('M1', '写作/草稿乙.md')
  await rename('M2', '资料/访谈纪要.md')
  await rename('M5', '资料/草稿丁.md')
  const checkRenamed = async id => {
    const [primary, category, count, name, path] = {
      M1: ['草稿乙', folder, 1, '草稿乙', '写作/草稿乙.md'],
      M1b: ['草稿乙', folder, 1, '草稿乙', '写作/草稿乙.md'],
      M2: ['整理访谈提纲', folder, 2, '访谈纪要', '资料/访谈纪要.md'],
      M5: ['草稿丁', '其他', 1, '草稿丁', '资料/草稿丁.md'],
      M6: ['草稿戊', '其他', 1, '草稿己', '资料/草稿己.md'],
    }[id]
    await checkRow(id, primary, category, count)
    await toggle(id, true)
    assert.equal(await page.$eval(row(id) + ' li a', el => el.innerText), name)
    await openNote(id, path)
    await toggle(id, false)
  }
  for (const id of ['M1', 'M2', 'M5', 'M6']) await checkRenamed(id)

  // Load one record first seen after its rename, separately from the one that observed the event.
  await page.evaluate(() => app.plugins.disablePlugin('open-pomodoro'))
  const saved = JSON.parse(await readFile(data, 'utf8'))
  const tracked = saved.records.find(r => r.id === 'M1')
  assert.deepEqual(tracked, { ...state.records.find(r => r.id === 'M1'), note: '写作/草稿乙.md' })
  saved.records.push(focusRecord('M1b', history, Object.keys(fixtures).length, { ...fixtures.M1, note: tracked.note }))
  await writeFile(data, JSON.stringify(saved))
  await openPlanner(page, vault, 'zh', now)
  await page.click(key('previous-day'))
  await openHistoryTimeline(page)
  for (const id of ['M1', 'M1b', 'M5']) await checkRenamed(id)
  assert.deepEqual(JSON.parse(await readFile(data, 'utf8')), saved)
})

test('focus rows preserve custom task names beside formatted and multi-task note links', async t => {
  const { page, vault } = await openTestVault(t)
  const rawTitle = 'LeetCode_0001_Two_Sum'
  const formatted = { title: rawTitle, note: 'Notes/' + rawTitle + '.md' }
  const first = { title: 'Draft the introduction', note: 'Notes/Introduction notes.md', comment: 'First draft' }
  const second = { title: 'Verify the references', note: 'Notes/Source list.md', comment: 'Check citations' }
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  state.records = [
    focusRecord('single', history, 0, formatted),
    focusRecord('with-url', history, 1, { ...formatted, links: [{ url }] }),
    focusRecord('two-tasks', history, 2, { ...first, additionalTasks: [second] }),
  ].map(record => ({ ...record, activityName: 'Writing' }))
  await page.evaluate(async paths => {
    await app.vault.createFolder('Notes')
    for (const path of paths) await app.vault.create(path, '')
  }, [formatted.note, first.note, second.note])
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(state))
  await openPlanner(page, vault, 'en', now)
  await page.click(key('previous-day'))

  const formattedItem = { title: rawTitle, name: '1 · Two Sum', path: formatted.note }
  for (const { id, title, count, items, chart } of [
    { id: 'single', title: rawTitle, count: 1, items: [formattedItem], chart: '1 · Two Sum' },
    { id: 'with-url', title: rawTitle, count: 2, items: [formattedItem], chart: '1 · Two Sum' },
    { id: 'two-tasks', title: 'Writing', count: 2, items: [
      { title: first.title, name: 'Introduction notes', path: first.note, comment: first.comment },
      { title: second.title, name: 'Source list', path: second.note, comment: second.comment },
    ], chart: '2 linked files · First draft · Check citations' },
  ]) {
    const caption = title === 'Writing' ? 'Focus · Writing' : 'Focus · ' + title + ' · Writing'
    assert.equal(await page.$eval(summary(id) + ' .op-record-caption', el => el.textContent), caption, id)
    assert.equal(await page.$eval(summary(id) + ' .op-record-link-count', el => el.textContent), String(count))
    const label = await page.$eval(key('strip-record-' + id), el => el.getAttribute('aria-label'))
    assert.equal(label.split(' · ').slice(1, -1).join(' · '), 'Focus · Writing · ' + chart)
    await page.focus(summary(id))
    await page.keyboard.press('Enter')
    const noteItems = await page.$$eval(row(id) + ' li:has(a[href^="obsidian:"])', rows => rows.map(el => {
      const link = el.querySelector('a')
      return { text: el.innerText, name: link.innerText, path: new URL(link.href).searchParams.get('file') }
    }))
    assert.equal(noteItems.length, items.length)
    for (const [index, item] of items.entries()) {
      const { text, name, path } = noteItems[index]
      assert.ok(text.includes(item.title), id + ': ' + text)
      if (item.comment) assert.ok(text.includes(item.comment))
      assert.equal(name, item.name)
      assert.equal(path, item.path)
    }
    if (id === 'with-url') assert.equal(await page.$eval(row(id) + ' a[target="_blank"]', el => el.href), url)
  }
})

test('focus disclosures retain module-named tasks and use the visible folder label', async t => {
  const { page, vault } = await openTestVault(t)
  const folderName = 'LeetCode_0002_Add_Two_Numbers'
  const taskTitle = '2 · Add Two Numbers'
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const namedTask = { title: 'Verify the references', note: 'Sources.md' }
  const moduleTask = { title: 'Writing', note: null }
  state.records = [
    focusRecord('module-second', history, 0, { ...namedTask, additionalTasks: [moduleTask] }),
    focusRecord('module-first', history, 1, { ...moduleTask, additionalTasks: [namedTask] }),
    focusRecord('folder-target', history, 2, { title: taskTitle, note: folderName }),
    focusRecord('folder-title', history, 3, { title: folderName, note: folderName }),
  ].map(record => ({ ...record, activityName: 'Writing' }))
  await page.evaluate(async folder => {
    await app.vault.create('Sources.md', '')
    await app.vault.createFolder(folder)
    await app.vault.create(folder + '/README.md', '')
  }, folderName)
  await writeFile(join(vault, '.obsidian/plugins/open-pomodoro/data.json'), JSON.stringify(state))
  await openPlanner(page, vault, 'en', now)
  await page.click(key('previous-day'))

  const expand = async (id, caption, chart) => {
    assert.equal(await page.$eval(summary(id) + ' .op-record-caption', el => el.textContent), caption)
    assert.equal(await page.$eval(summary(id) + ' .op-record-link-count', el => el.innerText), '1')
    const label = await page.$eval(key('strip-record-' + id), el => el.getAttribute('aria-label'))
    assert.equal(label.split(' · ').slice(1, -1).join(' · '), chart)
    await page.focus(summary(id))
    await page.keyboard.press('Enter')
    assert.equal(await page.$eval(row(id) + ' details', el => el.open), true)
  }
  await t.test('unlinked task named for the module in either position', async () => {
    for (const id of ['module-second', 'module-first']) {
      await expand(id, 'Focus · Writing', 'Focus · Writing · Sources')
      const entries = await page.$$eval(row(id) + ' li', els => els.map(el => el.innerText))
      const linked = 'Sources\nVerify the references'
      assert.deepEqual(entries, id === 'module-first' ? ['Writing', linked] : [linked, 'Writing'])
      assert.equal(await page.$eval(row(id) + ' li a', el => new URL(el.href).searchParams.get('file')), namedTask.note)
    }
  })
  await t.test('formatted task title and actual folder button name', async () => {
    await expand('folder-target', 'Focus · ' + taskTitle + ' · Writing', 'Focus · Writing')
    const button = row('folder-target') + ' li button'
    assert.equal(await page.$eval(button, el => el.innerText), folderName)
    assert.equal(await page.$eval(row('folder-target') + ' li', el => el.innerText), folderName + '\n' + taskTitle)
    await expand('folder-title', 'Focus · Writing', 'Focus · Writing')
    assert.equal(await page.$eval(row('folder-title') + ' li', el => el.innerText), folderName)
    await page.focus(button)
    await page.keyboard.press('Enter')
    await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, folderName + '/README.md')
  })
})

test('focus popover keeps the selected minute while moving into a note and opens its exact vault path', async t => {
  const { page, vault } = await openTestVault(t)
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  await page.setViewport({ width: 1480, height: 950 })
  const names = ['0014_Longest_Common_Prefix', '0027_Remove_Element', '0075_Sort_Colors',
    '1768_Merge_Strings_Alternately', '0209_Minimum_Size_Subarray_Sum'].map(name => 'LeetCode_' + name + '.md')
  const paths = names.map(name => 'coding/' + name)
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const start = Date.parse(today + 'T12:13Z')
  const tasks = paths.map((path, i) => ({ id: 'file:' + path, title: names[i], path, standalone: true }))
  state.records = [
    focusRecord('current', today, 0, { start, end: start + 32 * MINUTE, folder: 'coding', tasks }),
    focusRecord('past', history, 0, { note: paths[0], additionalTasks: [{ title: 'Missing', note: 'missing.md' }] }),
  ]
  await page.evaluate(async paths => {
    await app.vault.createFolder('coding')
    for (const path of paths) await app.vault.create(path, '')
    await app.vault.create(paths[2].split('/')[1], '')
  }, paths)
  const data = join(vault, '.obsidian/plugins/open-pomodoro/data.json')
  await writeFile(data, JSON.stringify(state))
  await openPlanner(page, vault, 'zh', start + 34 * MINUTE)
  const chart = '.op-focus-curve', tip = '.op-curve-tooltip', links = tip + ' a.op-file-link'
  const settleChart = async () => {
    // Wait for the desktop sidebars to finish collapsing before computing a pointer trajectory.
    await page.$eval(chart, svg => svg.scrollIntoView({ block: 'center' }))
    await page.waitForFunction(() => {
      const svg = document.querySelector('.op-focus-curve')
      const box = svg.getBoundingClientRect()
      return Math.abs(box.width - svg.viewBox.baseVal.width) < 1 && (innerWidth === 360 || box.width > 1135)
    }, { timeout: 3000 })
  }
  const inspect = async () => {
    await settleChart()
    const point = await page.$eval(key('strip-record-current'), el => {
      const box = el.getBoundingClientRect()
      return { x: box.left + box.width * 0.9, y: box.top - 100 }
    })
    await page.mouse.move(point.x, point.y)
    await page.waitForSelector(links, { visible: true, timeout: 3000 })
    return point
  }
  const point = await inspect()
  const time = () => page.$eval('.op-tip-time', el => el.textContent)
  const selected = await time()
  assert.deepEqual(await page.$$eval(links, els => els.map(el => el.innerText)), names)
  assert.ok(await page.$$eval('.op-tip-filename', els => els.every(el => el.clientWidth >= el.scrollWidth)))
  assert.ok(await page.$eval('.op-tip-items', el => el.scrollHeight <= el.clientHeight))
  const target = await page.$$eval(links, els => {
    const rect = els[2].getBoundingClientRect()
    return { x: rect.right - 40, y: rect.top + rect.height / 2 }
  })
  await page.mouse.move(target.x, target.y, { steps: 38 })
  assert.equal(await time(), selected)
  assert.equal(await page.$eval(links + ':hover', el => new URL(el.href).searchParams.get('file')), paths[2])
  if (process.env.OPENPOMODORO_POPOVER_SCREENSHOT) {
    await (await page.$('.op-curve-frame')).screenshot({ path: process.env.OPENPOMODORO_POPOVER_SCREENSHOT })
  }
  await page.mouse.click(target.x, target.y)
  await page.waitForFunction(path => app.workspace.getActiveFile()?.path === path, {}, paths[2])
  await page.evaluate(() => app.workspace.revealLeaf(app.workspace.getLeavesOfType('open-pomodoro-plan')[0]))
  await page.waitForSelector(chart, { visible: true })
  await inspect()
  await page.click('.op-tip-pin')
  await page.mouse.move(point.x + 210, point.y)
  assert.equal(await time(), selected)
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), names[0])
  await page.keyboard.press('Escape')
  assert.ok(await page.$eval(tip, el => el.hidden))
  await page.setViewport({ width: 360, height: 900 })
  await inspect()
  assert.ok(await page.$eval(tip, el => {
    const box = el.getBoundingClientRect(), frame = el.parentElement.getBoundingClientRect()
    return box.left >= frame.left && box.right <= frame.right && box.bottom <= frame.bottom && el.scrollWidth <= el.clientWidth
  }))
  await page.mouse.move(0, 0)
  await page.click(key('previous-day'))
  await openHistoryTimeline(page)
  await page.hover(key('strip-record-past'))
  assert.deepEqual(await page.$$eval(links, els => els.map(el => el.textContent)), [names[0]])
  assert.match(await page.$eval(tip, el => el.innerText), /missing.md/)
  const past = await time()
  const link = await page.$eval(links, el => el.getBoundingClientRect().toJSON())
  await page.mouse.move(link.x + 50, link.y + 10, { steps: 24 })
  assert.equal(await time(), past)
  assert.ok(await page.$(links + ':hover'))

  // A short popover sits well above the baseline. Include a horizontal step
  // mid-approach before continuing diagonally to the file on the right.
  await page.mouse.move(0, 0)
  await page.setViewport({ width: 1480, height: 950 })
  if (await page.$(key('range-full'))) await page.click(key('range-full'))
  await settleChart()
  const { x, y } = await page.$eval(key('strip-record-past'), el => {
    const box = el.getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top - 17 }
  })
  await page.mouse.move(x, y)
  const minute = await time()
  const note = await page.$eval(links, el => el.getBoundingClientRect().toJSON())
  await page.mouse.move(x + 14, y - 9, { steps: 3 })
  await page.mouse.move(x + 19, y - 9)
  await page.mouse.move(note.x + 90, note.y + 10, { steps: 22 })
  assert.equal(await time(), minute)
  assert.ok(await page.$(links + ':hover'))
  assert.deepEqual(JSON.parse(await readFile(data, 'utf8')).records, state.records)
})
