import { Notice, Plugin, setIcon } from 'obsidian'
import { PlanStore } from './store.ts'
import { workDay, type Action } from './model.ts'
import { clockText, PlannerView, VIEW_TYPE } from './view.ts'

export default class OpenPomodoro extends Plugin {
  store?: PlanStore
  loadError = ''
  private status?: HTMLButtonElement
  private displayedDay = ''
  private settling = false
  private lastWriteError = ''
  private opening?: Promise<void>

  async onload() {
    try {
      const data: unknown = await this.loadData()
      const path = [this.app.vault.configDir, 'plugins', this.manifest.id, 'data.json'].join('/')
      if (data == null && await this.app.vault.adapter.exists(path)) {
        throw new Error('OpenPomodoro could not read data.json. Keep a copy before restoring it.')
      }
      this.store = PlanStore.restore(data, value => this.saveData(value), (_, expired) => {
        this.renderViews()
        if (expired) this.notify(expired.kind === 'focus' ? 'Focus complete' : 'Break complete')
      })
    } catch (error) {
      this.loadError = error instanceof Error ? error.message : 'OpenPomodoro data could not be loaded.'
    }

    this.registerView(VIEW_TYPE, leaf => new PlannerView(leaf, this))
    this.addRibbonIcon('timer', 'Open OpenPomodoro', () => void this.open())
    this.addCommand({ id: 'open', name: 'Open daily plan', callback: () => void this.open() })
    this.addCommand({
      id: 'add-task', name: 'Add a task', callback: () => void this.open().then(() => this.view()?.addTask()),
    })
    this.addCommand({
      id: 'enable-notifications', name: 'Enable system notifications', callback: () => void this.enableNotifications(),
    })

    this.status = this.addStatusBarItem().createEl('button', { cls: 'op-status', attr: { type: 'button' } })
    this.registerDomEvent(this.status, 'click', () => void this.open())
    this.registerDomEvent(window, 'focus', () => this.tick())
    this.registerEvent(this.app.vault.on('rename', (file, from) => {
      if (this.store) void this.act({ type: 'rename-note', from, to: file.path })
    }))
    this.registerInterval(window.setInterval(() => this.tick(), 1000))
    this.tick()
  }

  async act(action: Action, reportError?: (message: string) => void): Promise<boolean> {
    if (!this.store) return false
    try {
      await this.store.dispatch(action)
      this.lastWriteError = ''
      this.tick()
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save OpenPomodoro.'
      if (reportError) reportError(message)
      else new Notice(message)
      return false
    }
  }

  open(): Promise<void> {
    if (!this.opening) {
      this.opening = this.openView().catch(error => {
        new Notice(error instanceof Error ? error.message : 'Could not open OpenPomodoro.')
      }).finally(() => { this.opening = undefined })
    }
    return this.opening
  }

  private async openView() {
    let [leaf] = this.app.workspace.getLeavesOfType(VIEW_TYPE)
    if (!leaf) {
      leaf = this.app.workspace.getLeaf('tab')
      await leaf.setViewState({ type: VIEW_TYPE, active: true })
    }
    await this.app.workspace.revealLeaf(leaf)
  }

  private view(): PlannerView | undefined {
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view
    return view instanceof PlannerView ? view : undefined
  }

  private renderViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof PlannerView) leaf.view.render()
    }
    this.paintStatus()
  }

  private tick() {
    const now = Date.now()
    const day = workDay(now)
    if (day !== this.displayedDay) {
      this.displayedDay = day
      this.renderViews()
    }
    this.paintStatus(now)
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof PlannerView) leaf.view.paintTimer(now)
    }

    const timer = this.store?.state.timer
    if (!timer || now < timer.endsAt || this.settling) return
    this.settling = true
    void this.store?.dispatch().then(() => {
      this.lastWriteError = ''
    }).catch(error => {
      const message = error instanceof Error ? error.message : 'Could not save the finished timer.'
      if (message !== this.lastWriteError) new Notice(message)
      this.lastWriteError = message
    }).finally(() => { this.settling = false })
  }

  private paintStatus(now = Date.now()) {
    if (!this.status) return
    const timer = this.store?.state.timer
    const state = timer ? (timer.kind === 'focus' ? 'Focus' : 'Break') : 'OpenPomodoro'
    const label = timer ? state + ' ' + clockText(timer.endsAt - now) : state
    if (this.status.getAttribute('aria-label') === label) return
    this.status.empty()
    setIcon(this.status.createSpan({ cls: 'op-status-icon' }), 'timer')
    if (timer) this.status.createSpan({ text: clockText(timer.endsAt - now) })
    this.status.setAttribute('aria-label', label)
    this.status.title = label
  }

  private notify(message: string) {
    new Notice(message)
    if (document.hasFocus() || !('Notification' in window) || Notification.permission !== 'granted') return
    try {
      const notification = new Notification('OpenPomodoro', { body: message, tag: 'open-pomodoro-timer' })
      notification.onclick = () => {
        window.focus()
        void this.open()
      }
    } catch {
      // Obsidian's in-app notice remains available.
    }
  }

  private async enableNotifications() {
    try {
      if (!('Notification' in window)) throw new Error('System notifications are unavailable.')
      const status = await Notification.requestPermission()
      new Notice(status === 'granted' ? 'OpenPomodoro notifications enabled.' : 'System notification permission was not granted.')
    } catch (error) {
      new Notice(error instanceof Error ? error.message : 'Could not enable system notifications.')
    }
  }
}
