import { ReflectionDrafts } from './reflection-drafts.ts'
import { restoreRound, roundBase } from './pending-round.ts'
import { bindingKey, pathsOf } from './task-content.ts'
import { CATEGORIES, sessionTitle } from './catalog.ts'
import { errorText, t } from './locale.ts'
import { addIcon, debounce, Notice, Plugin, type TAbstractFile, TFolder } from 'obsidian'
import { TOMATO_ICON, TOMATO_ICON_SVG } from './tomato-icon.ts'
import { NoteIndex } from './note-index.ts'
import { DeviceTimerStorage } from './device-timer.ts'
import { promptRecordTasks } from './modals.ts'
import { PlanStore } from './store.ts'
import { isObject, readStoredPlan, dailyPlan, defaultPlanOn, dayDeadline, focusOpensAt, wallClock, availableFocusMinutes, planBasis, advance, carryDue, phase, activePlanDay, dayLocked, recordDay, roundTasks, type Plan, type Task, type Action } from './model.ts'
import { LONG_OTHER_MINUTES, SettingsTab } from './settings.ts'
import { clockText, drawIcon, overText } from './ui.ts'
import { PlannerView, VIEW_TYPE } from './view.ts'

const pendingRoundKey = 'open-pomodoro:pending-round'

type PlanBindings = Map<string, { path: string; file: TAbstractFile | null }>

export default class OpenPomodoro extends Plugin {
  readonly notes = new NoteIndex(() => [...this.app.vault.getAllFolders(), ...this.app.vault.getMarkdownFiles()])
  readonly reflections = new ReflectionDrafts(this, () => {
    for (const view of this.views()) view.reflection?.refresh()
  })
  store?: PlanStore
  loadError = ''
  private settingsTab?: SettingsTab
  private status?: HTMLElement
  private statusText?: HTMLElement
  private statusIcon?: HTMLElement
  private phaseAnnouncement?: HTMLElement
  longOtherMinutes = 30
  private shownDay = ''
  private shownPhase = ''
  private settling = false
  private lastWriteError = ''
  private opening?: Promise<void>
  private taskPrompt?: { host: Window; close: () => void; refresh: (state: Plan) => void }

  moduleAvailable = (row: Task) => !row.folder || !!this.app.vault.getFolderByPath(row.folder)

  openModuleSettings() {
    const settings = (this.app as typeof this.app & { setting: { open(): void; openTabById(id: string): void } }).setting
    settings.open()
    settings.openTabById(this.manifest.id)
  }

  private readonly persistence = new DeviceTimerStorage(
    (): unknown => this.app.loadLocalStorage('open-pomodoro:device-timer'),
    value => this.app.saveLocalStorage('open-pomodoro:device-timer', value),
    value => this.saveData(value),
  )

  private async loadPlan(retry: boolean) {
    try {
      const data: unknown = await this.loadData()
      const path = [this.app.vault.configDir, 'plugins', this.manifest.id, 'data.json'].join('/')
      if (data == null && (retry || await this.app.vault.adapter.exists(path))) {
        throw new Error('OpenPomodoro could not read data.json. Keep a copy before restoring it.')
      }
      this.loadError = ''
      const initial = await this.persistence.load(data, true)
      if (data == null) initial.settings.carryDay = activePlanDay(initial, Date.now())
      this.store = new PlanStore(initial, async (next, previous, action) => {
        // Write the device marker first. If the interval never reaches disk,
        // restoreRound ignores it, just as it ignores a deleted record.
        if (previous.timer?.kind === 'focus' && next.timer?.kind === 'break' &&
          (action?.type === 'stop-focus' || action?.type === 'add-overtime' || action?.type === 'start-break')) {
          this.app.saveLocalStorage(pendingRoundKey, { id: previous.timer.id, start: previous.timer.startedAt })
        }
        if (action?.type !== 'set-best-alignment') return this.persistence.save(next, previous)
        // Changing the chart alignment must preserve the vault's original record and settings format.
        await this.app.vault.adapter.process(path, text => {
          const raw: unknown = JSON.parse(text)
          if (!isObject(raw)) throw new Error('Could not read the saved plan.')
          readStoredPlan(raw)
          return JSON.stringify({ ...raw, settings: { ...(isObject(raw.settings) ? raw.settings : {}), bestAlignment: action.value } }, null, 2)
        })
      }, (state, _previous, action) => {
        // Autosave should not rebuild the planner or interrupt an active editor.
        if (action?.type === 'save-reflection') return
        this.planUpdated(state)
      }, Date.now, this.moduleAvailable)
    } catch (error) {
      this.loadError = error instanceof Error ? errorText(error.message) : 'OpenPomodoro data could not be loaded.'
    }

  }

  private planUpdated(state: Plan) {
    this.renderViews()
    if (this.taskPrompt) this.taskPrompt.refresh(state)
    else this.resumeRound()
  }

  private resumeRound() {
    const store = this.store
    if (!store || this.taskPrompt) return
    const state = store.state
    const pending: unknown = this.app.loadLocalStorage(pendingRoundKey)
    if (!pending) return
    const restored = restoreRound(state.records, pending)
    if (!restored) {
      this.app.saveLocalStorage(pendingRoundKey, null)
      return
    }
    const { record, draft } = restored
    const unavailable = () => {
      const live = store.state
      const current = live.records.find(item => item.id === record.id)
      if (JSON.stringify(current) !== JSON.stringify(record))
        return t('The record changed elsewhere. Confirm to keep the latest version.', '记录已在别处更改，确认后保留最新版本。')
      if (dayLocked(live, recordDay(live, record), Date.now()))
        return t('This plan day is locked. Confirm to keep the saved record.', '当天计划已截止，确认后保留已保存的记录。')
      return ''
    }
    // Confirming an untouched draft must not backfill legacy paths or rewrite history.
    let dirty = !!draft
    const prompt = promptRecordTasks(this.app, roundTasks(state, record), {
      record, draft, unavailable,
      changed: value => {
        dirty = true
        this.app.saveLocalStorage(pendingRoundKey, {
          id: record.id, start: record.start, base: roundBase(record), draft: value,
        })
      },
      confirmed: () => {
        this.app.saveLocalStorage(pendingRoundKey, null)
        this.taskPrompt = undefined
      },
    }, async (tasks, comment, complete) => {
      if (!dirty) return
      await this.run({ type: 'edit-record', id: record.id, expected: record, record: { ...record, tasks, comment, complete } })
    })
    this.taskPrompt = { host: prompt.host, close: prompt.close, refresh: next => prompt.refresh(roundTasks(next, record)) }
  }

  async retryLoad() {
    if (!this.store) {
      await this.loadPlan(true)
      if (this.store) await this.act({ type: 'refresh-module-availability' })
    }
    this.resumeRound()
    this.renderViews()
    this.tick()
  }

  setLongOtherMinutes(minutes: number) {
    this.app.saveLocalStorage('open-pomodoro:long-other-minutes', minutes)
    this.longOtherMinutes = minutes
    this.renderViews()
  }

  async onload() {
    const minutes: unknown = this.app.loadLocalStorage('open-pomodoro:long-other-minutes')
    if (typeof minutes === 'number' && LONG_OTHER_MINUTES.includes(minutes)) this.longOtherMinutes = minutes
    await this.loadPlan(false)
    this.register(() => this.taskPrompt?.close())
    this.registerView(VIEW_TYPE, leaf => new PlannerView(leaf, this))
    this.registerHoverLinkSource(VIEW_TYPE, { display: 'OpenPomodoro', defaultMod: true })
    this.settingsTab = new SettingsTab(this.app, this)
    this.addSettingTab(this.settingsTab)
    addIcon(TOMATO_ICON, TOMATO_ICON_SVG)
    this.addRibbonIcon(TOMATO_ICON, t('Open OpenPomodoro', '打开 OpenPomodoro'), () => void this.open())
    this.addCommands()

    this.status = this.addStatusBarItem()
    this.status.addClass('mod-clickable', 'op-status')
    this.status.tabIndex = 0
    this.status.setAttribute('role', 'button')
    this.registerDomEvent(this.status, 'keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        void this.open()
      }
    })
    this.statusIcon = this.status.createSpan({ cls: 'op-status-icon' })
    this.phaseAnnouncement = this.status.createSpan({ cls: 'op-sr-only', attr: { role: 'status' } })
    this.statusText = this.status.createSpan({ cls: 'op-status-time' })
    this.registerDomEvent(this.status, 'click', () => void this.open())
    this.registerDomEvent(window, 'focus', () => this.tick())
    // A folder operation emits events for each child. Only redraw views that actually
    // reference a changed path, so unrelated vault activity cannot interrupt an editor.
    const changedPaths = new Set<string>()
    const redraw = debounce((state: Plan) => {
      if (this.store?.state === state) {
        for (const view of this.views()) view.refreshLinkedPaths(state, changedPaths)
      }
      changedPaths.clear()
    }, 50, true)
    this.register(() => redraw.cancel())
    const refreshAvailability = () => {
      if (this.store) void this.act({ type: 'refresh-module-availability' }).then(() => this.renderViews())
    }
    this.app.workspace.onLayoutReady(() => {
      this.resumeRound()
      refreshAvailability()
    })
    const refreshPath = (file: TAbstractFile) => {
      this.notes.invalidate()
      const state = this.store?.state
      if (!state) return
      if (file instanceof TFolder) {
        const rows = dailyPlan(state, activePlanDay(state, Date.now()))
        if (rows.some(row => row.folder === file.path)) return refreshAvailability()
      }
      changedPaths.add(file.path)
      redraw(state)
    }
    this.registerEvent(this.app.vault.on('delete', refreshPath))
    this.registerEvent(this.app.vault.on('create', refreshPath))
    this.registerEvent(this.app.vault.on('rename', (file, from) => {
      this.notes.invalidate()
      if (this.store) void this.act({ type: 'rename-note', from, to: file.path }).then(saved => {
        if (saved) refreshPath(file)
        else refreshAvailability()
      })
    }))
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (!this.store || !this.moduleFor(file)) return
      menu.addItem(item => item.setTitle(t('Add module to Daily Plan', '将所属模块添加到每日计划')).setIcon(CATEGORIES.focus.icons[0]).setSection('action').onClick(() => void this.planNote(file)))
    }))
    this.registerInterval(window.setInterval(() => this.tick(), 1000))
    this.tick()
  }

  /** The file changed underneath: another device synced it, or it was restored. */
  async onExternalSettingsChange() {
    if (!this.store) return
    try {
      await this.store.reload(async () => {
        const raw: unknown = await this.loadData()
        if (raw == null) throw new Error('OpenPomodoro could not reload data.json. Your current plan is still open.')
        return this.persistence.load(raw)
      })
      await this.store.dispatch({ type: 'refresh-module-availability' })
      this.tick()
    } catch (error) {
      new Notice(error instanceof Error ? errorText(error.message) : 'OpenPomodoro could not read the changed data.')
    }
  }

  private addCommands() {
    const current = () => this.store ? phase(this.store.state, Date.now()).name : undefined
    const canStart = (focus: boolean) => {
      const state = this.store?.state
      if (!state) return false
      const now = Date.now()
      const day = activePlanDay(state, now)
      const cutoff = dayDeadline(state, day)
      return focus ? availableFocusMinutes(cutoff, now, focusOpensAt(state, day)).length > 0 : now < (cutoff ?? Infinity)
    }
    const inView = (use: (view: PlannerView) => void) => void this.open().then(() => {
      const view = this.view()
      if (view) use(view)
    })
    const when = (fits: () => boolean, run: () => void) => (checking: boolean) => {
      if (!fits()) return false
      if (!checking) run()
      return true
    }
    this.addCommand({ id: 'open', name: t('Open daily plan', '打开每日计划'), callback: () => void this.open() })
    this.addCommand({ id: 'add-task', name: t('Add a task', '添加任务'), callback: () => inView(view => view.addTask()) })
    this.addCommand({
      id: 'add-note-task', name: t('Add the current note’s module to today’s plan', '将当前笔记的所属模块添加到今天的计划'),
      checkCallback: when(() => !!this.moduleFor(this.app.workspace.getActiveFile()), () => {
        const file = this.app.workspace.getActiveFile()
        if (file) void this.planNote(file)
      }),
    })
    this.addCommand({
      id: 'start-focus', name: t('Start a focus', '开始专注'),
      checkCallback: when(() => canStart(true) && ['idle', 'break', 'break-overtime'].includes(current() ?? ''), () => inView(view => void view.startFocus())),
    })
    this.addCommand({
      id: 'stop-focus', name: t('Stop the focus', '结束专注'),
      checkCallback: when(() => ['focus', 'overtime'].includes(current() ?? ''), () => inView(view => void view.stopFocus())),
    })
    this.addCommand({
      id: 'start-break', name: t('Start a break', '开始休息'),
      checkCallback: when(() => canStart(false) && ['idle', 'overtime'].includes(current() ?? ''), () => {
        const timer = this.store?.state.timer
        if (timer?.kind === 'focus') void this.act({ type: 'add-overtime', id: timer.id, breakId: crypto.randomUUID() })
        else void this.act({ type: 'start-break', id: crypto.randomUUID() })
      }),
    })
    this.addCommand({
      id: 'end-break', name: t('End the break', '结束休息'),
      checkCallback: when(() => ['break', 'break-overtime'].includes(current() ?? ''), () => {
        const timer = this.store?.state.timer
        if (timer) void this.act({ type: 'end-break', id: timer.id })
      }),
    })
    this.addCommand({ id: 'later', name: t('Open Later', '打开稍后清单'), callback: () => inView(view => view.openLater()) })
    this.addCommand({ id: 'add-record', name: t('Add a time record', '补录一段时间'), callback: () => inView(view => view.addRecord()) })
  }

  /** Make the change and show why when it is refused. */
  async act(action: Action, bindings?: PlanBindings): Promise<boolean> {
    try {
      await this.run(action, bindings)
      return true
    } catch (error) {
      new Notice(error instanceof Error ? errorText(error.message) : t('Could not save OpenPomodoro.', '无法保存每日计划。'))
      return false
    }
  }

  /** Make the change; throws the sentence to show when it is refused or not saved. */
  async run(action: Action, bindings: PlanBindings = new Map()): Promise<void> {
    if (!this.store) throw new Error(this.loadError || t('OpenPomodoro is not ready.', '每日计划尚未就绪。'))
    // A previous write can hold the queue while a note is deleted and replaced at the same path.
    await this.store.dispatch(action, state => {
      this.validateSelection(action, state)
      for (const { path, file } of bindings.values()) {
        if (!file || this.app.vault.getAbstractFileByPath(path) !== file)
          throw new Error(t('The selected file changed. Choose it again.', '所选文件已变更，请重新选择。'))
      }
    })
    this.lastWriteError = ''
    this.tick()
  }

  /** Only check new links. Missing notes on older checklist items must not block edits. */
  planBindings(rows: Task[], previous: Task[], staged: PlanBindings) {
    const bindings: PlanBindings = new Map()
    const remember = (key: string, path: string) => bindings.set(key, staged.get(key) ?? { path, file: this.app.vault.getAbstractFileByPath(path) })
    for (const row of rows) {
      const prior = previous.find(item => item.id === row.id && item.folder === row.folder)
      if (row.children === prior?.children) continue
      const existing = new Map(prior?.children?.map(task => [task.id, task]))
      for (const task of row.children ?? []) {
        const old = existing.get(task.id)
        const priorPaths = new Set(old && pathsOf(old))
        for (const path of pathsOf(task)) if (!priorPaths.has(path)) remember(bindingKey(row.id, task.id, undefined, path), path)
        if (task.subtasks === old?.subtasks) continue
        const links = new Map(old?.subtasks?.map(item => [item.id, new Set(pathsOf(item))]))
        for (const item of task.subtasks ?? []) for (const path of pathsOf(item)) if (!links.get(item.id)?.has(path))
          remember(bindingKey(row.id, task.id, item.id, path), path)
      }
    }
    return bindings
  }

  private validateSelection(action: Action, state: Plan) {
    const verify = (folder: string, note: string | null) => {
      if (!this.app.vault.getFolderByPath(folder)) throw new Error(t('Choose an existing folder.', '请选择存在的目录。'))
      if (note && (note === folder || (folder !== '/' && !note.startsWith(folder + '/')) || !this.app.vault.getAbstractFileByPath(note)))
        throw new Error(t('Choose an existing file or subfolder inside the module.', '请重新选择模块内存在的文件或子目录。'))
    }
    if (action.type === 'save-default-plan') {
      const previous = action.fromPlan === undefined ? defaultPlanOn(state, action.day) : dailyPlan(state, action.day)
      for (const row of action.rows) {
        if (row.folder && !previous.some(old => old.id === row.id && old.folder === row.folder)) verify(row.folder, null)
      }
    } else if (action.type === 'save-plan') {
      const previous = dailyPlan(state, action.day)
      const target = action.laterTransfer?.moduleId
      if (target && !previous.some(row => row.id === target))
        throw new Error(t('Choose a module from the plan for this date.', '请选择当天计划中的模块。'))
      for (const row of action.rows) {
        const prior = previous.find(task => task.folder === row.folder && task.id === row.id)
        // An existing or undone row can still own a checklist after its folder disappears.
        if (row.folder && row !== action.restoredModule && (!prior || prior.note !== row.note)) verify(row.folder, row.note)
      }
    }
    if (action.type === 'start-focus') {
      if (this.taskPrompt) throw new Error(t('Confirm the previous round first.', '请先确认上一轮专注。'))
      const row = dailyPlan(state, activePlanDay(state, Date.now())).find(r => r.id === action.taskId)
      if (row?.folder) verify(row.folder, action.note ?? null)
    }
  }

  private moduleFor(file: TAbstractFile | null) {
    return file instanceof TFolder ? file.path : file?.parent?.path
  }

  private async planNote(file: TAbstractFile) {
    const state = this.store?.state
    const folder = this.moduleFor(file)
    if (!state || !folder) return
    const day = activePlanDay(state, Date.now())
    const rows = dailyPlan(state, day)
    if (this.views().some(view => view.editingPlan(day))) {
      new Notice(t('Save or cancel the plan before adding a module from a note.', '请先保存或取消计划修改，再从笔记添加模块。'))
      return
    }
    if (rows.some(row => row.folder === folder)) return
    const row = { id: crypto.randomUUID(), folder, note: null, title: '', day, estimate: 25, completedAt: null }
    if (await this.act({ type: 'save-plan', day, basis: planBasis(state, day),
      rows: [...rows, row] })) new Notice(t('Added to today’s plan.', '已加入今天的计划。'))

  }

  open(): Promise<void> {
    if (!this.opening) {
      this.opening = this.openView().catch(error => {
        new Notice(error instanceof Error ? errorText(error.message) : 'Could not open OpenPomodoro.')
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

  private views(): PlannerView[] {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE).flatMap(leaf => leaf.view instanceof PlannerView ? [leaf.view] : [])
  }

  private view(): PlannerView | undefined {
    return this.views()[0]
  }

  private renderViews() {
    for (const view of this.views()) view.render()
    this.settingsTab?.refreshPlanControls()
    this.paintStatus()
  }

  private tick() {
    // Obsidian opens a modal in the active window, which can be a popout.
    // Closing that window must neither accept the draft nor strand the timer.
    if (this.taskPrompt?.host.closed) {
      this.taskPrompt = undefined
      this.resumeRound()
    }
    const now = Date.now()
    const state = this.store?.state
    if (!state) return
    const current = phase(state, now)
    const timer = state.timer
    const key = current.name + ':' + (timer?.id ?? '') + (dayLocked(state, activePlanDay(state, now), now) ? ':locked' : '')
    const day = activePlanDay(state, now)
    if (day !== this.shownDay || key !== this.shownPhase) {
      // Announce a deadline only when it was seen to pass, not one found already over on opening the vault.
      if (timer && this.shownPhase === timer.kind + ':' + timer.id) {
        if (current.name === 'overtime') this.notify(t('Time’s up', '专注时间到'), current.timer.activityName || sessionTitle(this.app, current.timer))
        if (current.name === 'break-overtime') this.notify(t('Break time’s up', '休息时间到'), t('Ready for the next pomodoro?', '可以开始下一个番茄了。'))
      }
      this.shownDay = day
      this.shownPhase = key
      this.renderViews()
    }
    this.paintStatus(now)
    for (const view of this.views()) view.paintTimer(now)

    const rollover = carryDue(state, day) && !dayLocked(state, day, now)
    if (this.settling || (!rollover && (!timer || advance(state, now, this.moduleAvailable) === state))) return
    this.settling = true
    void this.store?.dispatch().then(() => {
      this.lastWriteError = ''
    }).catch(error => {
      const message = error instanceof Error ? errorText(error.message) : t('Could not save the daily plan.', '无法保存每日计划。')
      if (message !== this.lastWriteError) new Notice(message)
      this.lastWriteError = message
    }).finally(() => { this.settling = false })
  }

  private paintStatus(now = Date.now()) {
    const state = this.store?.state
    if (!this.status || !this.statusText || !state) return
    const current = phase(state, now)
    const opens = current.name === 'idle' ? focusOpensAt(state, activePlanDay(state, now)) : null
    const waiting = opens !== null && now < opens
    let text = waiting ? t('Resting until ', '休眠至 ') + wallClock(opens, state.settings) : t('Ready', '准备专注')
    let label = waiting ? text : t('Daily Plan', '每日计划')
    if (current.name !== 'idle') {
      const over = current.name === 'overtime' || current.name === 'break-overtime'
      text = over ? overText(now - current.endsAt) : clockText(current.endsAt - now)
      label = (current.timer.kind === 'focus' ? current.timer.activityName || sessionTitle(this.app, current.timer) : t('Break', '休息')) + (over ? t(' · overtime', ' · 超时') : '')
    }
    if (this.statusText.textContent !== text) this.statusText.setText(text)
    if (this.status.getAttribute('aria-label') !== label) this.status.setAttribute('aria-label', label)
    const statusPhase = waiting ? 'waiting' : current.name
    if (this.status.dataset.phase !== statusPhase && this.statusIcon) {
      drawIcon(this.statusIcon, ...CATEGORIES[current.name.startsWith('break') ? 'break' : 'focus'].icons)
      this.phaseAnnouncement?.setText(current.name === 'idle' ? text : label)
      this.status.dataset.phase = statusPhase
    }
  }

  private notify(title: string, body: string) {
    new Notice(title + ' — ' + body)
    if (!this.store?.state.settings.notifications || document.hasFocus()) return
    if (!('Notification' in window) || Notification.permission !== 'granted') return
    try {
      const notification = new Notification(title, { body, tag: 'open-pomodoro-timer' })
      notification.onclick = () => {
        window.focus()
        void this.open()
      }
    } catch {
      // Obsidian's own notice was shown.
    }
  }
}
