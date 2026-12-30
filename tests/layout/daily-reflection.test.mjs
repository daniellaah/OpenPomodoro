import assert from 'node:assert/strict'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { emptyPlan } from '../../src/model.ts'
import { openPlanner, openTestVault } from './obsidian.mjs'

const day = '2026-12-30'
const yesterday = '2026-12-29'
const at = time => Date.parse(day + 'T' + time + ':00Z')
const field = '.op-reflection textarea'
const edit = '.op-reflection-edit'
const save = '.op-reflection-save'
const cancel = '.op-reflection-cancel'
const preview = '.op-reflection-preview'
const mode = '.op-reflection-toggle'
const click = (page, selector) => page.$eval(selector, el => el.click())
const reading = async page => {
  await page.waitForSelector(edit, { visible: true, timeout: 5000 })
  assert.ok(await page.$eval(field, el => el.hidden && el.disabled))
  assert.equal(await page.$eval('.op-reflection-head', el => /\d{4}-\d{2}-\d{2}/.test(el.textContent)), false)
  assert.equal(await page.$eval('.op-reflection-actions', el => el.querySelectorAll('button:not([hidden])').length), 1)
}
const commit = async page => {
  await click(page, save)
  await reading(page)
}
const evidence = process.env.OPENPOMODORO_EVIDENCE_DIR

async function capture(page, name, selector = '.op-reflection') {
  if (!evidence) return
  await page.mouse.move(0, 0)
  const clip = await page.$eval(selector, el => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    const { x, y, width, height } = el.getBoundingClientRect()
    return { x: x - 10, y: y - 10, width: width + 20, height: height + 20 }
  })
  await page.screenshot({ path: join(evidence, 'reflection-' + name + '.png'), clip })
}

test('today and history require Edit and Save, preserve local drafts and let Cancel discard them', async t => {
  const { page, vault } = await openTestVault(t)
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const focus = { kind: 'focus', planDay: day, planned: 25, taskId: null, folder: '写作', note: null, type: null }
  state.records = [
    { ...focus, id: 'draft', start: at('09:00'), end: at('09:25'), title: '整理访谈笔记' },
    { ...focus, id: 'rest', kind: 'break', folder: null, start: at('09:25'), end: at('09:30'), planned: 5, title: '' },
    { ...focus, id: 'revise', start: at('09:30'), end: at('09:55'), title: '改写第一章开头' },
  ]
  const plan = join(vault, '.obsidian/plugins/open-pomodoro/data.json')
  await writeFile(plan, JSON.stringify(state))
  await page.evaluate(() => {
    document.body.classList.remove('theme-dark')
    document.body.classList.add('theme-light')
  })
  await openPlanner(page, vault, 'zh', at('10:00'))
  const input = text => page.$eval(field, (el, text) => {
    el.focus()
    el.value = text
    el.dispatchEvent(new Event('input'))
  }, text)
  const loaded = text => page.waitForFunction((field, text) => {
    const el = document.querySelector(field)
    return el && !el.disabled && el.value === text
  }, { timeout: 5000 }, field, text)
  const read = async () => JSON.parse(await readFile(plan, 'utf8'))
  const prompt = '离当前目标还差多远？'
  await reading(page)
  await click(page, preview)
  await reading(page)
  assert.equal((await read()).reflections, undefined)
  const files = await page.evaluate(() => app.vault.getMarkdownFiles().map(file => file.path))
  await page.setViewport({ width: 1200, height: 1060, deviceScaleFactor: evidence ? 2 : 1 })
  await page.$eval('.op-view', el => { el.style.width = '948px' })
  assert.ok(await page.$('.op-page > .op-timeline + .op-reflection:last-child'))
  await capture(page, 'new')
  await click(page, edit)
  await loaded(prompt)
  const draft = '**离当前目标还差多远？**\n\n第一章还差一个结尾。今天把开头从三段缩到一段，读起来顺了很多。\n\n- 保留访谈里的原话，删掉重复的解释。\n- 明早第一个番茄，先写完结尾，再回头润色。'
  await input(draft)
  await capture(page, 'editing')
  await click(page, mode)
  await page.waitForSelector('.op-reflection-preview strong', { visible: true, timeout: 4000 })
  assert.equal((await read()).reflections, undefined)
  await click(page, mode)
  await loaded(draft)
  await commit(page)
  assert.deepEqual((await read()).reflections, { [day]: draft })
  assert.deepEqual((await read()).records, state.records)
  const stamp = () => stat(plan, { bigint: true }).then(info => info.mtimeNs)
  const modified = await stamp()
  await click(page, edit)
  await input('一段撤回的文字')
  await page.$eval(field, el => el.blur())
  // Wait past the former 600 ms autosave delay.
  await new Promise(resolve => setTimeout(resolve, 750))
  assert.equal(await stamp(), modified)
  await click(page, cancel)
  await reading(page)
  assert.equal(await stamp(), modified)
  await page.waitForSelector('.op-reflection-preview strong', { visible: true, timeout: 4000 })
  if (evidence) {
    await page.$eval(edit, el => el.blur())
    const clip = await page.$eval('.op-view', el => {
      el.scrollTop = el.scrollHeight
      const { x, width } = el.querySelector('.op-reflection').getBoundingClientRect()
      const bottom = el.querySelector('.op-reflection').getBoundingClientRect().bottom
      const top = el.querySelector('.op-records').getBoundingClientRect().top
      return { x: x - 16, y: top - 2, width: width + 32, height: bottom - top + 18 }
    })
    await page.screenshot({ path: join(evidence, 'reflection-context.png'), clip })
  }
  await page.$eval('.op-view', el => {
    el.style.width = '360px'
    document.body.classList.replace('theme-light', 'theme-dark')
  })
  // Let the button's theme transition finish before capturing the dark pane.
  if (evidence) await new Promise(resolve => setTimeout(resolve, 250))
  await capture(page, 'narrow')
  await click(page, edit)
  await loaded(draft)
  await input('很长的一段复盘。'.repeat(500))
  assert.ok(await page.$eval(field, el => el.clientHeight > 1000 && el.scrollHeight <= el.clientHeight + 1
    && el.closest('.op-reflection').scrollWidth <= el.closest('.op-reflection').clientWidth))
  // Exercise the older renderer's explicit-height fallback as well.
  const fallback = await page.$eval(field, el => {
    const supports = CSS.supports
    CSS.supports = (...args) => args[0] === 'field-sizing: content' ? false : supports.apply(CSS, args)
    try {
      el.dispatchEvent(new Event('input'))
      const tall = el.clientHeight > 1000 && el.scrollHeight <= el.clientHeight + 1
      el.value = '短文'
      el.dispatchEvent(new Event('input'))
      return tall && el.clientHeight < 150 && !!el.style.getPropertyValue('--op-reflection-height')
    } finally {
      CSS.supports = supports
      el.style.removeProperty('--op-reflection-height')
    }
  })
  assert.equal(fallback, true)
  await input(draft + '\n继续写。')
  await click(page, '[data-op-focus="previous-day"]')
  await reading(page)
  assert.deepEqual((await read()).reflections, { [day]: draft })
  await click(page, edit)
  await loaded(prompt)
  await input('历史记录的草稿')
  await click(page, cancel)
  await reading(page)
  assert.deepEqual((await read()).reflections, { [day]: draft })
  await click(page, edit)
  await loaded(prompt)
  await input('')
  await commit(page)
  await click(page, '[data-op-focus="today"]')
  await reading(page)
  assert.ok(!(await page.$eval(preview, el => el.textContent)).includes('继续写。'))
  assert.equal(await page.$eval('.op-reflection-status', el => el.textContent), '有未保存的草稿')
  await click(page, edit)
  await loaded(draft + '\n继续写。')
  await commit(page)
  await click(page, '[data-op-focus="previous-day"]')
  await reading(page)
  await page.$eval('.op-view', el => {
    el.style.width = '948px'
    document.body.classList.replace('theme-dark', 'theme-light')
  })
  await page.evaluate(() => app.plugins.plugins['open-pomodoro'].openModuleSettings())
  await page.waitForFunction(() => app.setting.activeTab?.containerEl.querySelector('.op-reflection-setting textarea'))
  for (const candidate of await page.browser().pages()) {
    if (!await candidate.$('.op-reflection-setting textarea')) continue
    await capture(candidate, 'settings', '.op-reflection-setting')
    await candidate.$eval('.op-reflection-setting textarea', el => {
      el.value = '明天，先做什么？'
      el.dispatchEvent(new Event('change'))
    })
    break
  }
  await page.waitForFunction(() => app.plugins.plugins['open-pomodoro'].store.state.settings.reflectionPrompt === '明天，先做什么？', { timeout: 4000 })
  await page.evaluate(() => app.setting.close())
  await click(page, edit)
  await loaded('')
  await click(page, cancel)
  await click(page, '[data-op-focus="previous-day"]')
  await reading(page)
  await click(page, edit)
  await loaded('明天，先做什么？')
  await input('# 新的一天\n\n## 随想')
  await commit(page)
  assert.deepEqual((await read()).reflections, {
    [day]: draft + '\n继续写。', [yesterday]: '', '2026-12-28': '# 新的一天\n\n## 随想',
  })
  assert.deepEqual(await page.evaluate(() => app.vault.getMarkdownFiles().map(file => file.path)), files)
})

test('a failed save and a concurrent change preserve drafts across close and restart', async t => {
  const fixture = await openTestVault(t)
  let page = fixture.page
  const plan = join(fixture.vault, '.obsidian/plugins/open-pomodoro/data.json')
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  state.reflections = { [day]: 'Original' }
  await writeFile(plan, JSON.stringify(state))
  const open = () => openPlanner(page, fixture.vault, 'en', at('10:00'))
  const text = () => page.$eval(field, el => el.value)
  const input = value => page.$eval(field, (el, value) => {
    el.focus()
    el.value = value
    el.dispatchEvent(new Event('input'))
  }, value)
  const warning = '.op-reflection-warning button'
  const wait = selector => page.waitForSelector(selector, { visible: true, timeout: 5000 })
  const reopen = async () => {
    await page.evaluate(() => app.workspace.getLeavesOfType('open-pomodoro-plan')[0].detach())
    await page.waitForSelector(edit, { hidden: true })
    await page.evaluate(() => app.plugins.plugins['open-pomodoro'].open())
    await reading(page)
  }
  await open()
  await reading(page)
  await click(page, edit)
  assert.equal(await text(), 'Original')
  await page.evaluate(() => {
    const plugin = app.plugins.plugins['open-pomodoro']
    plugin.saveData = async () => { throw new Error('Test write failure') }
  })
  await input('Unsaved draft')
  await click(page, save)
  await wait('.op-reflection-warning:not(:empty)')
  assert.equal(await text(), 'Unsaved draft')
  await reopen()
  await click(page, edit)
  assert.equal(await text(), 'Unsaved draft')
  assert.equal(JSON.parse(await readFile(plan, 'utf8')).reflections[day], 'Original')
  page = await fixture.restart()
  await open()
  await reading(page)
  await click(page, edit)
  assert.equal(await text(), 'Unsaved draft')
  await commit(page)
  assert.equal(JSON.parse(await readFile(plan, 'utf8')).reflections[day], 'Unsaved draft')
  await click(page, edit)
  await input('My next draft')
  await page.evaluate(async day => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const next = { ...plugin.store.state, reflections: { [day]: 'Changed elsewhere' } }
    await plugin.saveData(next)
    await plugin.store.replace(next)
  }, day)
  await wait(warning)
  assert.ok(await page.$eval(save, el => el.disabled))
  await reopen()
  await click(page, edit)
  await wait(warning)
  assert.equal(await text(), 'My next draft')
  assert.equal(JSON.parse(await readFile(plan, 'utf8')).reflections[day], 'Changed elsewhere')
  await page.evaluate(() => {
    const copy = async text => { window.copiedDraft = text }
    navigator.clipboard.writeText = copy
    if (navigator.clipboard.writeText !== copy) throw new Error('Clipboard is not stubbed')
  })
  await page.$eval(warning, el => el.click())
  await reading(page)
  await page.waitForFunction(preview => document.querySelector(preview).textContent === 'Changed elsewhere', {}, preview)
  assert.equal(await page.evaluate(() => window.copiedDraft), 'My next draft')
  await reopen()
  await click(page, edit)
  assert.equal(await text(), 'Changed elsewhere')
})

test('a slow explicit save stays on its original day and never submits the next draft', async t => {
  const { page, vault } = await openTestVault(t)
  const state = emptyPlan()
  state.settings.timeZone = 'UTC'
  const plan = join(vault, '.obsidian/plugins/open-pomodoro/data.json')
  await writeFile(plan, JSON.stringify(state))
  await openPlanner(page, vault, 'en', at('10:00'))
  await page.evaluate(() => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const write = plugin.saveData.bind(plugin)
    plugin.saveData = async data => {
      if (!window.resumeWrite) await new Promise(resolve => { window.resumeWrite = resolve })
      await write(data)
    }
  })
  await click(page, edit)
  await page.$eval(field, el => {
    el.value = 'First line'
    el.dispatchEvent(new Event('input'))
  })
  await click(page, save)
  await page.waitForFunction(() => !!window.resumeWrite, { timeout: 5000 })
  for (const selector of [save, cancel, field]) assert.ok(await page.$eval(selector, el => el.disabled))
  await click(page, '[data-op-focus="previous-day"]')
  await reading(page)
  await click(page, edit)
  await page.$eval(field, el => {
    el.value = 'Yesterday'
    el.dispatchEvent(new Event('input'))
    window.resumeWrite()
  })
  await page.waitForFunction(day => app.plugins.plugins['open-pomodoro'].store.state.reflections?.[day] === 'First line',
    { timeout: 5000 }, day)
  assert.deepEqual(JSON.parse(await readFile(plan, 'utf8')).reflections, { [day]: 'First line' })
  assert.equal(await page.$eval(field, el => el.value), 'Yesterday')
  await commit(page)
  assert.deepEqual(JSON.parse(await readFile(plan, 'utf8')).reflections, { [day]: 'First line', [yesterday]: 'Yesterday' })
})
