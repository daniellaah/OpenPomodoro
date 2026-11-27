import { type App, FuzzySuggestModal, ItemView, Modal, Notice, setIcon, type TFile, type WorkspaceLeaf } from 'obsidian'
import type OpenPomodoro from './main.ts'
import {
  EARLY_FINISH_MS, FOCUS_DURATIONS, focusByTask, taskGroup, workDay,
  type Plan, type Task, type TaskGroup, type TaskInput, type Timer,
} from './model.ts'

export const VIEW_TYPE = 'open-pomodoro-plan'
const MINUTE = 60_000
const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC',
})
const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles',
})

export function clockText(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
}

function minutesText(ms: number) {
  const minutes = Math.floor(ms / MINUTE)
  if (minutes < 60) return minutes + 'm'
  return Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '')
}

function button(parent: HTMLElement, label: string, click: () => void, cls?: string, icon?: string) {
  const control = parent.createEl('button', { cls, attr: { type: 'button' } })
  if (icon) {
    setIcon(control, icon)
    control.setAttribute('aria-label', label)
    control.title = label
  } else {
    control.setText(label)
  }
  control.addEventListener('click', click)
  return control
}

function inFlight(control: HTMLButtonElement, action: () => Promise<unknown>) {
  control.disabled = true
  void action().finally(() => { control.disabled = false })
}

class NotePicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private readonly choose: (file: TFile) => void) {
    super(app)
    this.setPlaceholder('Find a note in this vault')
  }

  getItems() { return this.app.vault.getMarkdownFiles() }
  getItemText(file: TFile) { return file.path }
  onChooseItem(file: TFile) { this.choose(file) }
}

class TaskEditor extends Modal {
  constructor(
    app: App,
    private readonly task: Task | undefined,
    private readonly day: string,
    private readonly onSave: (input: TaskInput) => Promise<boolean>,
  ) { super(app) }

  onOpen() {
    this.setTitle(this.task ? 'Edit task' : 'New task')
    const form = this.contentEl.createEl('form', { cls: 'op-task-form' })
    const title = form.createEl('label', { text: 'Task title' }).createEl('input', {
      attr: { type: 'text', required: '', maxlength: '160', placeholder: 'What do you want to work on?' },
    })
    title.value = this.task?.title ?? ''
    const dates = form.createDiv({ cls: 'op-form-fields' })
    const day = dates.createEl('label', { text: 'Plan date' }).createEl('input', { attr: { type: 'date' } })
    day.value = this.task ? this.task.day ?? '' : this.day
    const estimate = dates.createEl('label', { text: 'Estimate (minutes)' }).createEl('input', {
      attr: { type: 'number', min: '1', max: '1440', step: '1', placeholder: 'Optional' },
    })
    estimate.value = this.task?.estimate === null || !this.task ? '' : String(this.task.estimate)
    const fields = form.createDiv({ cls: 'op-form-note' })
    let note = this.task?.note ?? null
    const noteText = fields.createSpan({ text: note ?? 'No linked note', cls: 'op-note-path' })
    const link = button(fields, 'Link note', () => new NotePicker(this.app, file => {
      note = file.path
      noteText.setText(file.path)
      unlink.hidden = false
      link.focus()
    }).open())
    const unlink = button(fields, 'Remove note link', () => {
      note = null
      noteText.setText('No linked note')
      unlink.hidden = true
      link.focus()
    }, 'op-icon', 'x')
    unlink.hidden = !note

    const footer = form.createDiv({ cls: 'modal-button-container' })
    button(footer, 'Cancel', () => this.close())
    const save = footer.createEl('button', { text: 'Save task', cls: 'mod-cta', attr: { type: 'submit' } })
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (save.disabled) return
      inFlight(save, async () => {
        if (await this.onSave({
          title: title.value, note, day: day.value || null, estimate: estimate.value ? estimate.valueAsNumber : null,
        })) this.close()
      })
    })
    title.focus()
  }
}

export class PlannerView extends ItemView {
  private selectedId: string | undefined
  private minutes = 25
  private ring?: HTMLDivElement
  private remaining?: HTMLSpanElement
  private timerAction?: HTMLButtonElement

  constructor(leaf: WorkspaceLeaf, private readonly plugin: OpenPomodoro) { super(leaf) }

  getViewType() { return VIEW_TYPE }
  getDisplayText() { return 'Daily Plan' }
  getIcon() { return 'timer' }
  async onOpen() { this.render() }
  async onClose() { this.contentEl.empty() }

  addTask() {
    if (!this.plugin.store) return
    new TaskEditor(this.app, undefined, workDay(Date.now()), input => this.plugin.act({
      ...input, type: 'add', id: crypto.randomUUID(),
    })).open()
  }

  render() {
    const focused = this.contentEl.ownerDocument.activeElement
    const focusKey = focused instanceof HTMLElement && this.contentEl.contains(focused) ? focused.dataset.opFocus : undefined
    this.contentEl.empty()
    this.contentEl.addClass('op-view')
    this.ring = this.remaining = this.timerAction = undefined

    const page = this.contentEl.createDiv({ cls: 'op-page' })
    const day = workDay(Date.now())
    const state = this.plugin.store?.state
    const header = page.createDiv({ cls: 'op-header' })
    const title = header.createDiv()
    title.createEl('p', { text: dayFormat.format(new Date(day + 'T00:00:00Z')), cls: 'op-day' })
    title.createEl('h1', { text: 'Daily Plan' })
    const add = button(header, 'New task', () => this.addTask(), 'mod-cta op-new-task')
    add.dataset.opFocus = 'add'
    add.disabled = !state
    if (!state) {
      page.createEl('p', { text: this.plugin.loadError || 'OpenPomodoro is loading.', cls: 'op-error', attr: { role: 'alert' } })
      return
    }

    const pending = state.tasks.filter(task => taskGroup(task, day) === 'today')
    const selected = pending.find(task => task.id === this.selectedId) ?? pending[0]
    const totals = focusByTask(state.sessions)
    const todayFocus = state.sessions.filter(session => session.kind === 'focus' && workDay(session.startedAt) === day)
    const focusMs = todayFocus.reduce((sum, session) => sum + session.endedAt - session.startedAt, 0)
    const columns = page.createDiv({ cls: 'op-columns' })
    const timer = columns.createEl('section', { cls: 'op-panel op-timer', attr: { 'aria-label': 'Pomodoro timer' } })
    this.renderTimer(timer, state, selected)
    const tasks = columns.createEl('section', { cls: 'op-panel op-tasks', attr: { 'aria-label': 'Daily tasks' } })
    const todayCount = state.tasks.filter(task => task.completedAt !== null && workDay(task.completedAt) === day).length
    const taskHeading = tasks.createDiv({ cls: 'op-section-heading' })
    taskHeading.createEl('h2', { text: 'Today' })
    taskHeading.createSpan({ cls: 'op-caption', text: todayCount + ' done · ' + pending.length + ' open' })
    this.renderGroup(tasks, pending, 'today', selected?.id, totals)
    if (pending.length === 0) tasks.createEl('p', { cls: 'op-empty', text: 'Add a task to plan your first focus session.' })
    for (const group of ['later', 'done'] as const) {
      const items = state.tasks.filter(task => taskGroup(task, day) === group)
      if (!items.length) continue
      const section = tasks.createDiv({ cls: 'op-task-section' })
      const heading = section.createDiv({ cls: 'op-section-heading' })
      heading.createEl('h3', { text: group === 'later' ? 'Later' : 'Completed' })
      heading.createSpan({ cls: 'op-caption', text: String(items.length) })
      this.renderGroup(section, items, group, selected?.id, totals)
    }
    this.renderHistory(page, state, focusMs, todayFocus.length)
    if (focusKey) {
      Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-op-focus]')).find(element => element.dataset.opFocus === focusKey)?.focus()
    }
  }

  private renderTimer(parent: HTMLElement, state: Plan, selected?: Task) {
    const timer = state.timer
    const phase = timer?.kind === 'focus' ? 'Focusing' : timer?.kind === 'break' ? 'On a break' : state.breakReady ? 'Break ready' : 'Ready to focus'
    const title = timer?.kind === 'focus' ? timer.title : timer?.kind === 'break' || state.breakReady
      ? (timer?.kind === 'break' ? timer.minutes : state.breakReady) === 15 ? 'Long break' : 'Short break'
      : selected?.title ?? 'No task selected'

    parent.createEl('p', { cls: 'op-phase', text: phase, attr: { 'aria-live': 'polite' } })
    parent.createEl('h2', { cls: 'op-timer-title', text: title })
    this.ring = parent.createDiv({ cls: 'op-dial', attr: { 'data-phase': timer?.kind ?? 'ready' } })
    const inner = this.ring.createDiv({ cls: 'op-dial-inner' })
    this.remaining = inner.createSpan({ cls: 'op-countdown', attr: { role: 'timer', 'aria-label': phase } })
    inner.createSpan({ cls: 'op-caption', text: timer?.kind === 'break' || state.breakReady ? 'REST' : 'FOCUS' })
    this.remaining.setText(clockText((state.breakReady ?? this.minutes) * MINUTE))
    const actions = parent.createDiv({ cls: 'op-timer-actions' })

    if (timer?.kind === 'focus') {
      this.timerAction = button(actions, 'Give up', () => {
        if (Date.now() - timer.startedAt >= EARLY_FINISH_MS) {
          if (this.timerAction) inFlight(this.timerAction, () => this.plugin.act({ type: 'finish-focus', id: timer.id }))
        } else {
          this.confirmDiscard(timer)
        }
      })
      this.timerAction.dataset.opFocus = 'timer-action'
    } else if (timer?.kind === 'break') {
      const end = button(actions, 'End break', () => inFlight(end, () => this.plugin.act({ type: 'end-break', id: timer.id })))
      end.dataset.opFocus = 'timer-action'
    } else if (state.breakReady !== null) {
      const skip = button(actions, 'Skip break', () => inFlight(skip, () => this.plugin.act({ type: 'skip-break' })))
      const start = button(actions, 'Start break', () => inFlight(start, () => this.plugin.act({ type: 'start-break', id: crypto.randomUUID() })), 'mod-cta')
      skip.dataset.opFocus = 'skip-break'
      start.dataset.opFocus = 'timer-action'
    } else {
      const duration = actions.createEl('select', { attr: { 'aria-label': 'Focus duration' } })
      duration.dataset.opFocus = 'duration'
      for (const minutes of FOCUS_DURATIONS) duration.createEl('option', { value: String(minutes), text: minutes + ' min' })
      duration.value = String(this.minutes)
      duration.addEventListener('change', () => {
        this.minutes = Number(duration.value)
        this.remaining?.setText(clockText(this.minutes * MINUTE))
      })
      const start = button(actions, 'Start focus', () => {
        if (selected) inFlight(start, () => this.plugin.act({
          type: 'start-focus', taskId: selected.id, minutes: this.minutes, id: crypto.randomUUID(),
        }))
      }, 'mod-cta')
      start.dataset.opFocus = 'timer-action'
      start.disabled = !selected
    }
    this.paintTimer(Date.now())
  }

  paintTimer(now: number) {
    const timer = this.plugin.store?.state.timer
    if (!timer || !this.ring || !this.remaining) return
    const remaining = Math.max(0, timer.endsAt - now)
    const percent = Math.min(100, 100 * remaining / (timer.endsAt - timer.startedAt))
    this.ring.style.setProperty('--op-progress', percent + '%')
    const text = clockText(remaining)
    if (this.remaining.textContent !== text) this.remaining.setText(text)
    if (timer.kind === 'focus' && this.timerAction) {
      const label = now - timer.startedAt >= EARLY_FINISH_MS ? 'Finish early' : 'Give up'
      if (this.timerAction.textContent !== label) this.timerAction.setText(label)
    }
  }

  private confirmDiscard(timer: Timer) {
    const modal = new Modal(this.app)
    modal.setTitle('Give up this focus session?')
    modal.contentEl.createEl('p', { text: 'This session will be discarded and its time will not be counted.' })
    const footer = modal.contentEl.createDiv({ cls: 'modal-button-container' })
    button(footer, 'Keep focusing', () => modal.close()).focus()
    const discard = button(footer, 'Give up', () => inFlight(discard, async () => {
      if (await this.plugin.act({ type: 'discard-focus', id: timer.id })) modal.close()
    }), 'mod-warning')
    modal.open()
  }

  private renderGroup(container: HTMLElement, tasks: Task[], group: TaskGroup, selected: string | undefined, totals: Map<string, number>) {
    if (!tasks.length) return
    const list = container.createEl('ul', { cls: 'op-task-list' })
    for (const [index, task] of tasks.entries()) {
      const row = list.createEl('li', { cls: 'op-task' })
      if (group === 'today' && selected === task.id) row.addClass('op-task-selected')
      const toggle = button(row, (group === 'done' ? 'Reopen ' : 'Complete ') + task.title, () =>
        inFlight(toggle, () => this.plugin.act({ type: 'toggle', id: task.id })), 'op-task-check', group === 'done' ? 'check' : 'circle')
      toggle.dataset.opFocus = task.id + '-toggle'
      const body = row.createDiv({ cls: 'op-task-body' })
      if (group === 'today') {
        const choose = button(body, task.title, () => {
          this.selectedId = task.id
          this.render()
        }, 'op-task-title')
        choose.dataset.opFocus = task.id + '-select'
        choose.setAttribute('aria-pressed', String(selected === task.id))
      } else {
        body.createSpan({ text: task.title, cls: 'op-task-name' })
      }
      const spent = totals.get(task.id) ?? 0
      if (spent || task.estimate) {
        body.createSpan({ text: minutesText(spent) + (task.estimate ? ' / ' + minutesText(task.estimate * MINUTE) : ''), cls: 'op-caption' })
      }
      if (task.note) {
        const note = task.note
        const link = button(body, note.split('/').at(-1)?.replace(/\.md$/i, '') || note, () => {
          const file = this.app.vault.getFileByPath(note)
          if (file) void this.app.workspace.getLeaf('tab').openFile(file).catch(() => new Notice('Could not open the linked note.'))
          else new Notice('The linked note could not be found.')
        }, 'op-note-link')
        link.dataset.opFocus = task.id + '-note'
      }
      const tools = row.createDiv({ cls: 'op-task-tools' })
      if (group !== 'done') {
        const up = button(tools, 'Move task up', () => inFlight(up, () => this.plugin.act({ type: 'move', id: task.id, direction: -1 })), 'op-icon', 'arrow-up')
        up.disabled = index === 0
        up.dataset.opFocus = task.id + '-up'
        const down = button(tools, 'Move task down', () => inFlight(down, () => this.plugin.act({ type: 'move', id: task.id, direction: 1 })), 'op-icon', 'arrow-down')
        down.disabled = index === tasks.length - 1
        down.dataset.opFocus = task.id + '-down'
        const move = button(tools, group === 'today' ? 'Move to Later' : 'Plan for today', () =>
          inFlight(move, () => this.plugin.act({ type: 'postpone', id: task.id })), 'op-icon', group === 'today' ? 'calendar-arrow-down' : 'calendar-check')
        move.dataset.opFocus = task.id + '-postpone'
      }
      const edit = button(tools, 'Edit task', () => {
        new TaskEditor(this.app, task, workDay(Date.now()), input => this.plugin.act({ ...input, type: 'edit', id: task.id })).open()
      }, 'op-icon', 'pencil')
      edit.dataset.opFocus = task.id + '-edit'
    }
  }

  private renderHistory(page: HTMLElement, state: Plan, focusMs: number, focusCount: number) {
    const history = page.createEl('section', { cls: 'op-panel op-history' })
    const heading = history.createDiv({ cls: 'op-section-heading' })
    heading.createEl('h2', { text: 'Focus history' })
    heading.createSpan({ cls: 'op-caption', text: minutesText(focusMs) + ' today · ' + focusCount + (focusCount === 1 ? ' session' : ' sessions') })
    if (!state.sessions.length) {
      history.createEl('p', { cls: 'op-empty', text: 'Completed focus sessions and breaks will appear here.' })
      return
    }
    const list = history.createEl('ul', { cls: 'op-history-list' })
    for (const session of state.sessions.slice(-20).reverse()) {
      const row = list.createEl('li')
      const icon = row.createSpan({ cls: 'op-history-icon', attr: { 'aria-hidden': 'true' } })
      setIcon(icon, session.kind === 'focus' ? 'timer' : 'coffee')
      row.createSpan({ text: session.kind === 'focus' ? session.title : (session.minutes === 15 ? 'Long break' : 'Short break'), cls: 'op-history-title' })
      const started = session.startedAt
      row.createSpan({ text: workDay(started).slice(5) + ' · ' + timeFormat.format(started), cls: 'op-caption' })
      row.createSpan({ text: minutesText(session.endedAt - started) })
    }
  }
}
