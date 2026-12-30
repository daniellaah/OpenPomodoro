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
const mode = '.op-reflection-toggle'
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

test('reflections autosave in plugin data, survive navigation and remain independent of the prompt', async t => {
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
  const saved = () => page.waitForFunction(() => document.querySelector('.op-reflection-status')?.textContent === '已保存', { timeout: 5000 })
  const read = async () => JSON.parse(await readFile(plan, 'utf8'))
  const click = selector => page.$eval(selector, el => el.click())
  const prompt = '离当前目标还差多远？'
  await loaded(prompt)
  assert.equal((await read()).reflections, undefined)
  const files = await page.evaluate(() => app.vault.getMarkdownFiles().map(file => file.path))
  await page.setViewport({ width: 1200, height: 1060, deviceScaleFactor: evidence ? 2 : 1 })
  await page.$eval('.op-view', el => { el.style.width = '948px' })
  assert.ok(await page.$('.op-page > .op-timeline + .op-reflection:last-child'))
  await capture(page, 'new')
  const draft = '**离当前目标还差多远？**\n\n第一章还差一个结尾。今天把开头从三段缩到一段，读起来顺了很多。\n\n- 保留访谈里的原话，删掉重复的解释。\n- 明早第一个番茄，先写完结尾，再回头润色。'
  await input(draft)
  await saved()
  assert.deepEqual((await read()).reflections, { [day]: draft })
  assert.deepEqual((await read()).records, state.records)
  const stamp = () => stat(plan, { bigint: true }).then(info => info.mtimeNs)
  const modified = await stamp()
  await input('一段撤回的文字')
  await input(draft)
  await saved()
  assert.equal(await stamp(), modified)
  await capture(page, 'editing')
  await click(mode)
  await page.waitForSelector('.op-reflection-preview strong', { visible: true, timeout: 4000 })
  if (evidence) {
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
  await capture(page, 'narrow')
  await click(mode)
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
  await click('[data-op-focus="previous-day"]')
  await loaded(prompt)
  await input('')
  await saved()
  assert.deepEqual((await read()).reflections, { [day]: draft + '\n继续写。', [yesterday]: '' })
  await click('[data-op-focus="today"]')
  await loaded(draft + '\n继续写。')
  await click('[data-op-focus="previous-day"]')
  await loaded('')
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
  await loaded('')
  await click('[data-op-focus="previous-day"]')
  await loaded('明天，先做什么？')
  await input('# 新的一天\n\n## 随想')
  await saved()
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
    await page.waitForSelector(field, { hidden: true })
    await page.evaluate(() => app.plugins.plugins['open-pomodoro'].open())
    await wait(field)
  }
  await open()
  assert.equal(await text(), 'Original')
  await page.evaluate(() => {
    const plugin = app.plugins.plugins['open-pomodoro']
    plugin.saveData = async () => { throw new Error('Test write failure') }
  })
  await input('Unsaved draft')
  await wait(warning)
  await reopen()
  assert.equal(await text(), 'Unsaved draft')
  assert.equal(JSON.parse(await readFile(plan, 'utf8')).reflections[day], 'Original')
  page = await fixture.restart()
  await open()
  await wait(warning)
  assert.equal(await text(), 'Unsaved draft')
  await page.$eval(warning, el => el.click())
  await page.waitForFunction(() => document.querySelector('.op-reflection-status').textContent === 'Saved')
  assert.equal(JSON.parse(await readFile(plan, 'utf8')).reflections[day], 'Unsaved draft')
  await input('My next draft')
  await page.evaluate(async day => {
    const plugin = app.plugins.plugins['open-pomodoro']
    const next = { ...plugin.store.state, reflections: { [day]: 'Changed elsewhere' } }
    await plugin.saveData(next)
    await plugin.store.replace(next)
  }, day)
  await wait(warning)
  await reopen()
  await wait(warning)
  assert.equal(await text(), 'My next draft')
  assert.equal(JSON.parse(await readFile(plan, 'utf8')).reflections[day], 'Changed elsewhere')
  await page.evaluate(() => {
    const copy = async text => { window.copiedDraft = text }
    navigator.clipboard.writeText = copy
    if (navigator.clipboard.writeText !== copy) throw new Error('Clipboard is not stubbed')
  })
  await page.$eval(warning, el => el.click())
  await page.waitForFunction(field => document.querySelector(field).value === 'Changed elsewhere', {}, field)
  assert.equal(await page.evaluate(() => window.copiedDraft), 'My next draft')
  await reopen()
  assert.equal(await text(), 'Changed elsewhere')
})

test('typing through a slow save keeps the newest Markdown on its original day', async t => {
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
  await page.$eval(field, el => {
    el.focus()
    el.value = 'First line'
    el.dispatchEvent(new Event('input'))
  })
  await page.waitForFunction(() => !!window.resumeWrite, { timeout: 5000 })
  await page.$eval(field, el => {
    el.value += '\nSecond line'
    el.dispatchEvent(new Event('input'))
    document.querySelector('[data-op-focus="previous-day"]').click()
  })
  await page.waitForFunction(date => document.querySelector('.op-reflection-date').textContent === date, {}, yesterday)
  await page.$eval(field, el => {
    el.value = 'Yesterday'
    el.dispatchEvent(new Event('input'))
    window.resumeWrite()
  })
  await page.waitForFunction(day => {
    const saved = app.plugins.plugins['open-pomodoro'].store.state.reflections
    return saved?.[day] === 'First line\nSecond line' && Object.keys(saved).length === 2
  }, { timeout: 5000 }, day)
  assert.deepEqual(JSON.parse(await readFile(plan, 'utf8')).reflections, {
    [day]: 'First line\nSecond line', [yesterday]: 'Yesterday',
  })
  assert.equal(await page.$eval(field, el => el.value), 'Yesterday')
})
