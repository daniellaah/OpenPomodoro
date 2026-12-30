import { access, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import puppeteer from 'puppeteer-core'

export async function openTestVault(t) {
  const defaults = {
    darwin: '/Applications/Obsidian.app/Contents/MacOS/Obsidian',
    linux: '/opt/Obsidian/obsidian',
    win32: join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Obsidian', 'Obsidian.exe'),
  }
  const executablePath = process.env.OBSIDIAN_BINARY || defaults[process.platform]
  await access(executablePath).catch(() => {
    throw new Error('Set OBSIDIAN_BINARY to your installed Obsidian Desktop executable to run the layout suite.')
  })

  const root = await mkdtemp(join(tmpdir(), 'openpomodoro-layout-'))
  const profile = join(root, 'profile')
  const vault = join(root, 'Layout test')
  const pluginDir = join(vault, '.obsidian', 'plugins', 'open-pomodoro')
  let browser
  t.after(async () => {
    try { await browser?.close() }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }) }
  })

  await mkdir(profile)
  await mkdir(pluginDir, { recursive: true })
  // openPlanner sets the language and clock before it loads the plugin.
  // Auto-enabling it here can leave a still-loading instance registered as the view owner.
  await writeFile(join(vault, '.obsidian', 'community-plugins.json'), '[]')
  const id = randomBytes(8).toString('hex')
  await writeFile(join(profile, 'obsidian.json'), JSON.stringify({
    vaults: { [id]: { path: vault, open: true, ts: Date.now() } },
  }))
  for (const file of ['main.js', 'styles.css', 'manifest.json']) {
    const source = process.env.OPENPOMODORO_ASSET_DIR
      ? join(process.env.OPENPOMODORO_ASSET_DIR, file)
      : new URL('../../dist/' + file, import.meta.url)
    await copyFile(source, join(pluginDir, file))
  }

  async function launch() {
    browser = await puppeteer.launch({
      executablePath, headless: false, pipe: true, ignoreDefaultArgs: true,
      args: ['--user-data-dir=' + profile, '--lang=en-US', '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
      defaultViewport: null, protocolTimeout: 15000,
    })
    const target = await browser.waitForTarget(target => target.type() === 'page' && target.url().startsWith('app://obsidian.md/'))
    const page = await target.page()
    await page.waitForFunction(() => window.app?.workspace?.layoutReady)
    await page.waitForFunction(vault => {
      if (window.app.vault.adapter.getBasePath() !== vault) throw new Error('Unexpected test vault')
      if (window.app.plugins.isEnabled()) return true
      const trust = [...document.querySelectorAll('.modal button')].find(button => /trust author|信任/i.test(button.textContent))
      trust?.click()
      return false
    }, { polling: 100 }, vault)
    return page
  }
  return { page: await launch(), vault, restart: async () => {
    await browser.close()
    return launch()
  } }
}

export async function openPlanner(page, vault, language, now) {
  await page.evaluate(async (vault, language, now) => {
    const { workspace, plugins } = window.app
    if (window.app.vault.adapter.getBasePath() !== vault) throw new Error('Unexpected test vault')
    // Trusting a fresh vault on older desktop builds can leave Community plugins covering the planner.
    if (window.app.setting.activeTab?.id === 'community-plugins' && document.querySelector('.modal.mod-settings')) {
      window.app.setting.close()
    }
    if (plugins.plugins['open-pomodoro']) await plugins.disablePlugin('open-pomodoro')
    localStorage.setItem('language', language)
    window.plannerTestTime = now
    Date.now = () => window.plannerTestTime
    await plugins.loadManifests()
    if (!await plugins.enablePluginAndSave('open-pomodoro')) throw new Error('Could not enable OpenPomodoro in the test vault')
    await plugins.plugins['open-pomodoro'].open()
    workspace.leftSplit.collapse()
    workspace.rightSplit.collapse()
    // The host animates the sidebars on first open. Sample the plan after that transition.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    // Obsidian can also collapse a dock via the Web Animations API.
    const animations = document.getAnimations().filter(animation => animation instanceof CSSTransition
      || (animation.effect?.target?.matches('.mod-sidedock') && animation.effect.getTiming().iterations !== Infinity))
    await Promise.allSettled(animations.map(animation => animation.finished))
  }, vault, language, now)
  await page.waitForSelector('.op-view .op-now', { visible: true })
}

/** Days with saved modules open on the plan. Record-only days open on the timeline. */
export async function openHistoryTimeline(page) {
  // A pending vault refresh can replace the button between a lookup and a later click.
  await page.evaluate(() => document.querySelector('[data-op-focus="history-timeline"][aria-pressed="false"]')?.click())
}

export async function confirmRound(page) {
  const button = await page.waitForSelector('.op-round-tasks .modal-button-container .mod-cta', { visible: true })
  await button.evaluate(el => el.click())
  await page.waitForSelector('.op-round-tasks', { hidden: true })
}
