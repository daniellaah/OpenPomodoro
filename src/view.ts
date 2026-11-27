import { type App, FuzzySuggestModal, ItemView, Modal, Notice, setIcon, type TFile, type WorkspaceLeaf } from 'obsidian'
import type OpenPomodoro from './main.ts'
import tomatoArtwork from './tomato.svg'
import { renderFocusCurve } from './focus-curve.ts'
import {
  EARLY_FINISH_MS, FOCUS_DURATIONS, focusByTask, taskGroup, workDay,
  type Plan, type Session, type Task, type TaskInput, type Timer,
} from './model.ts'

export const VIEW_TYPE = 'open-pomodoro-plan'
const MINUTE = 60_000
const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
})
const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Los_Angeles',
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
  private titleField?: HTMLInputElement

  constructor(
    app: App,
    private readonly task: Task | undefined,
    private readonly day: string,
    private readonly onSave: (input: TaskInput, reportError: (message: string) => void) => Promise<boolean>,
    private readonly onDismiss: () => void,
  ) { super(app) }

  onOpen() {
    this.setTitle(this.task ? 'Edit task' : 'New task')
    const form = this.contentEl.createEl('form', { cls: 'op-task-form' })
    const title = form.createEl('label', { text: 'Task title' }).createEl('input', {
      attr: { type: 'text', required: '', maxlength: '160', placeholder: 'What do you want to work on?' },
    })
    title.value = this.task?.title ?? ''
    this.titleField = title
    const dates = form.createDiv({ cls: 'op-form-fields' })
    const day = dates.createEl('label', { text: 'Plan date (optional)' }).createEl('input', { attr: { type: 'date', 'aria-describedby': 'op-plan-date-help' } })
    day.value = this.task ? this.task.day ?? '' : this.day
    day.parentElement?.createSpan({ text: 'Leave blank to add to Later.', cls: 'op-form-help', attr: { id: 'op-plan-date-help' } })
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

    const error = form.createEl('p', { cls: 'op-task-error', attr: { role: 'alert' } })
    error.hidden = true
    const reportError = (message: string) => {
      error.setText(message)
      error.hidden = false
    }
    const footer = form.createDiv({ cls: 'modal-button-container' })
    button(footer, 'Cancel', () => this.close())
    const save = footer.createEl('button', { text: 'Save task', cls: 'mod-cta', attr: { type: 'submit' } })
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (save.disabled) return
      error.hidden = true
      if (!title.value.trim()) {
        reportError('Enter a task title.')
        title.focus()
        return
      }
      inFlight(save, async () => {
        try {
          const saved = await this.onSave({
            title: title.value, note, day: day.value || null, estimate: estimate.value ? estimate.valueAsNumber : null,
          }, reportError)
          if (saved) this.close()
        } catch (failure) {
          reportError(failure instanceof Error ? failure.message : 'Could not save the task.')
        }
      })
    })
    this.focusTitle()
  }

  focusTitle() {
    const title = this.titleField
    title?.ownerDocument.defaultView?.requestAnimationFrame(() => {
      if (this.titleField === title && title.isConnected) title.focus({ preventScroll: true })
    })
  }

  onClose() {
    this.titleField = undefined
    this.onDismiss()
  }
}

export class PlannerView extends ItemView {
  private selectedId: string | undefined
  private minutes: (typeof FOCUS_DURATIONS)[number] = 25
  private editing = false
  private taskEditor?: TaskEditor
  private auxiliary: 'later' | 'done' | null = null
  private ring?: SVGCircleElement
  private knob?: SVGCircleElement
  private remaining?: HTMLSpanElement
  private timerAction?: HTMLButtonElement

  constructor(leaf: WorkspaceLeaf, private readonly plugin: OpenPomodoro) { super(leaf) }

  getViewType() { return VIEW_TYPE }
  getDisplayText() { return 'Daily Plan' }
  getIcon() { return 'timer' }
  async onOpen() { this.render() }
  async onClose() { this.contentEl.empty() }

  addTask() {
    this.openTaskEditor()
  }

  private openTaskEditor(task?: Task) {
    if (!this.plugin.store) return
    if (this.taskEditor) {
      this.taskEditor.focusTitle()
      return
    }
    const editor = new TaskEditor(this.app, task, workDay(Date.now()), async (input, reportError) => {
      if (task) return this.plugin.act({ ...input, type: 'edit', id: task.id }, reportError)
      const saved = await this.plugin.act({ ...input, type: 'add', id: crypto.randomUUID() }, reportError)
      if (saved && (input.day === null || input.day > workDay(Date.now()))) {
        this.auxiliary = 'later'
        this.render()
      }
      return saved
    }, () => { this.taskEditor = undefined })
    this.taskEditor = editor
    editor.open()
  }

  render() {
    const active = this.contentEl.ownerDocument.activeElement
    const focusKey = active instanceof HTMLElement && this.contentEl.contains(active) ? active.dataset.opFocus : undefined
    const tableScroll = this.contentEl.querySelector('.op-table-scroll')?.scrollTop ?? 0
    this.contentEl.empty()
    this.contentEl.addClass('op-view')
    this.ring = this.knob = this.remaining = this.timerAction = undefined

    const day = workDay(Date.now())
    const state = this.plugin.store?.state
    const header = this.contentEl.createEl('header', { cls: 'op-header' })
    header.createEl('h1', { text: 'Daily Plan' })
    header.createEl('time', { cls: 'op-day', text: dayFormat.format(new Date(day + 'T00:00:00Z')), attr: { datetime: day } })
    const headerActions = header.createDiv({ cls: 'op-header-actions' })
    const page = this.contentEl.createDiv({ cls: 'op-page' })
    if (!state) {
      page.createEl('p', { text: this.plugin.loadError || 'OpenPomodoro is loading.', cls: 'op-error', attr: { role: 'alert' } })
      return
    }

    const today = state.tasks.filter(task => taskGroup(task, day) === 'today')
    const later = state.tasks.filter(task => taskGroup(task, day) === 'later')
    const done = state.tasks.filter(task => taskGroup(task, day) === 'done')
    const completedToday = done.filter(task => task.completedAt !== null && workDay(task.completedAt) === day)
    const selected = today.find(task => task.id === this.selectedId) ?? today[0]
    const totals = focusByTask(state.sessions)
    const counts = new Map<string, number>()
    const todaySessions = state.sessions.filter(session => workDay(session.startedAt) === day)
    for (const session of state.sessions) {
      if (session.kind === 'focus') counts.set(session.taskId, (counts.get(session.taskId) ?? 0) + 1)
    }
    const focusMs = todaySessions.reduce((sum, session) => session.kind === 'focus' ? sum + session.endedAt - session.startedAt : sum, 0)
    const columns = page.createDiv({ cls: 'op-columns' })
    const tasks = columns.createEl('section', { cls: 'op-panel op-tasks', attr: { 'aria-label': 'Today’s plan' } })
    const taskRows = [...today, ...completedToday]
    const currentTask = state.timer?.kind === 'focus' ? state.timer.taskId : selected?.id
    const scroll = this.renderGroup(tasks, taskRows, currentTask, totals, counts, true)
    scroll.scrollTop = tableScroll

    const footer = tasks.createDiv({ cls: 'op-table-footer' })
    const planned = taskRows.reduce((sum, task) => sum + (task.estimate ?? 0), 0)
    const summary = footer.createSpan({ cls: 'op-plan-total' })
    summary.createEl('strong', { text: minutesText(focusMs) })
    if (planned) summary.createSpan({ text: ' / ' + minutesText(planned * MINUTE) })
    const actions = footer.createDiv({ cls: 'op-plan-actions' })
    const edit = button(actions, this.editing ? 'Done editing' : 'Edit plan', () => {
      this.editing = !this.editing
      this.render()
    }, 'op-quiet')
    edit.dataset.opFocus = 'edit-plan'
    edit.setAttribute('aria-pressed', String(this.editing))
    const add = button(actions, 'New task', () => this.addTask(), 'op-quiet')
    add.dataset.opFocus = 'add'

    const timer = columns.createEl('section', { cls: 'op-panel op-timer', attr: { 'aria-label': 'Now' } })
    this.renderTimer(timer, state, selected)
    for (const section of [
      { id: 'later', label: 'Later', items: later },
      { id: 'done', label: 'Completed', items: done },
    ] as const) {
      if (section.id === 'done' && !section.items.length) continue
      const expanded = this.auxiliary === section.id
      const toggle = button(headerActions, section.label, () => {
        this.auxiliary = expanded ? null : section.id
        this.render()
      }, 'op-quiet op-aux-toggle')
      toggle.dataset.opFocus = section.id
      toggle.setAttribute('aria-expanded', String(expanded))
      const icon = toggle.createSpan({ cls: 'op-aux-icon', attr: { 'aria-hidden': 'true' } })
      setIcon(icon, section.id === 'later' ? 'notebook-pen' : 'list-checks')
      if (section.items.length) toggle.createSpan({ text: String(section.items.length), cls: 'op-aux-count' })
      if (!expanded) continue
      const panel = page.createEl('section', { cls: 'op-panel op-aux-panel', attr: { 'aria-label': section.label } })
      panel.createEl('h2', { text: section.label, cls: 'op-panel-title' })
      this.renderGroup(panel, section.items, undefined, totals, counts, false)
    }

    this.renderHistory(page, state, day, todaySessions, focusMs)
    if (focusKey) {
      const control = Array.from(this.contentEl.querySelectorAll<HTMLElement>('[data-op-focus]')).find(element => element.dataset.opFocus === focusKey)
      control?.focus({ preventScroll: true })
    }
  }

  private renderTimer(parent: HTMLElement, state: Plan, selected?: Task) {
    const timer = state.timer
    const resting = timer?.kind === 'break' || state.breakReady !== null
    const restMinutes = timer?.kind === 'break' ? timer.minutes : state.breakReady
    const phase = resting ? (restMinutes === 15 ? 'Long break' : 'Short break') : timer ? 'Focus' : 'Ready'
    const title = resting ? (timer ? 'On a break' : 'Take a break') : timer?.kind === 'focus' ? timer.title : selected?.title ?? 'No task selected'
    const header = parent.createDiv({ cls: 'op-now-header' })
    const heading = header.createEl('h2', { cls: 'op-timer-title' })
    if (resting) setIcon(heading.createSpan({ cls: 'op-break-icon', attr: { 'aria-hidden': 'true' } }), 'coffee')
    heading.createSpan({ text: title })
    header.createSpan({ cls: 'op-phase', text: phase, attr: { 'data-tone': resting ? 'break' : timer ? 'focus' : 'ready' } })

    const clock = parent.createDiv({ cls: 'op-clock' })
    const adjustable = !timer && !resting
    const previous = button(clock, 'Decrease focus duration by 5 minutes', () => changeDuration(-1), 'op-duration', 'minus')
    const dial = clock.createDiv({ cls: 'op-dial' })
    const art = dial.createSvg('svg', { cls: 'op-dial-track', attr: { viewBox: '0 0 264 264', 'aria-hidden': 'true' } })
    art.createSvg('circle', { attr: { cx: '132', cy: '132', r: '109' } })
    this.ring = art.createSvg('circle', { cls: 'op-dial-progress', attr: { cx: '132', cy: '132', r: '109', pathLength: '1' } })
    if (adjustable) {
      this.ring.addClass('op-dial-preview')
      this.knob = art.createSvg('circle', { cls: 'op-dial-knob', attr: { cx: '132', cy: '23', r: '6' } })
    }
    dial.createEl('img', { cls: 'op-dial-fruit', attr: { src: tomatoArtwork, alt: '' } })
    this.remaining = dial.createSpan({ cls: 'op-countdown', attr: { role: 'timer' } })
    const next = button(clock, 'Increase focus duration by 5 minutes', () => changeDuration(1), 'op-duration', 'plus')
    previous.dataset.opFocus = 'shorter'
    next.dataset.opFocus = 'longer'
    previous.hidden = next.hidden = !adjustable
    const changeDuration = (step: -1 | 1) => {
      const index = FOCUS_DURATIONS.indexOf(this.minutes)
      this.minutes = FOCUS_DURATIONS[Math.max(0, Math.min(FOCUS_DURATIONS.length - 1, index + step))]
      paintReady()
    }
    const paintReady = () => {
      const minutes = restMinutes ?? this.minutes
      this.paintClock(minutes * MINUTE, adjustable ? minutes / 60 : 0)
      if (this.knob) this.knob.style.transform = 'rotate(' + minutes * 6 + 'deg)'
      previous.setAttribute('aria-disabled', String(this.minutes === FOCUS_DURATIONS[0]))
      next.setAttribute('aria-disabled', String(this.minutes === FOCUS_DURATIONS[FOCUS_DURATIONS.length - 1]))
    }

    if (adjustable) {
      clock.addEventListener('keydown', event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        changeDuration(event.key === 'ArrowLeft' ? -1 : 1)
      })
    }

    const actions = parent.createDiv({ cls: 'op-timer-actions' })
    if (timer?.kind === 'focus') {
      this.timerAction = button(actions, 'Give up', () => {
        if (Date.now() - timer.startedAt >= EARLY_FINISH_MS) {
          if (this.timerAction) inFlight(this.timerAction, () => this.plugin.act({ type: 'finish-focus', id: timer.id }))
        } else {
          this.confirmDiscard(timer)
        }
      }, 'op-timer-button')
      this.timerAction.dataset.opFocus = 'timer-action'
    } else if (timer?.kind === 'break') {
      const end = button(actions, 'End break', () => inFlight(end, () => this.plugin.act({ type: 'end-break', id: timer.id })), 'op-timer-button')
      end.dataset.opFocus = 'timer-action'
    } else if (state.breakReady !== null) {
      const skip = button(actions, 'Skip break', () => inFlight(skip, () => this.plugin.act({ type: 'skip-break' })), 'op-timer-button')
      const start = button(actions, 'Start break', () => inFlight(start, () => this.plugin.act({ type: 'start-break', id: crypto.randomUUID() })), 'op-timer-button op-solid')
      skip.dataset.opFocus = 'skip-break'
      start.dataset.opFocus = 'timer-action'
    } else if (selected) {
      const start = button(actions, 'Start', () => inFlight(start, () => this.plugin.act({
        type: 'start-focus', taskId: selected.id, minutes: this.minutes, id: crypto.randomUUID(),
      })), 'op-timer-button op-solid')
      start.dataset.opFocus = 'timer-action'
    } else {
      const add = button(actions, 'New task', () => this.addTask(), 'op-timer-button op-solid')
      add.dataset.opFocus = 'timer-action'
    }
    if (timer) this.paintTimer(Date.now())
    else paintReady()
  }

  private paintClock(ms: number, progress: number) {
    this.ring?.style.setProperty('--op-progress', String(Math.max(0, Math.min(1, progress))))
    this.ring?.toggleAttribute('data-empty', progress <= 0)
    const text = clockText(ms)
    if (this.remaining?.textContent !== text) this.remaining?.setText(text)
  }

  paintTimer(now: number) {
    const timer = this.plugin.store?.state.timer
    if (!timer) return
    const remaining = Math.max(0, timer.endsAt - now)
    this.paintClock(remaining, 1 - remaining / (timer.endsAt - timer.startedAt))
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

  private renderGroup(
    container: HTMLElement, tasks: Task[], selected: string | undefined,
    totals: Map<string, number>, counts: Map<string, number>, main: boolean,
  ) {
    const scroll = container.createDiv({ cls: 'op-table-scroll', attr: { tabindex: '0', 'aria-label': main ? 'Today’s task table' : container.getAttribute('aria-label') ?? 'Task table' } })
    const actions = this.editing || !main
    const table = scroll.createEl('table', { cls: 'op-table' })
    table.toggleAttribute('data-editing', actions)
    const header = table.createEl('thead').createEl('tr')
    header.createEl('th', { text: '#', attr: { scope: 'col', 'aria-label': 'Order and completion' } })
    header.createEl('th', { text: 'Task', attr: { scope: 'col' } })
    header.createEl('th', { text: 'Pomodoros', attr: { scope: 'col', 'aria-label': 'Pomodoros' }, cls: 'op-pomodoros-head' })
    header.createEl('th', { text: 'Spent / target', attr: { scope: 'col' }, cls: 'op-spent-head' })
    if (actions) header.createEl('th', { attr: { scope: 'col', 'aria-label': 'Task actions' }, cls: 'op-row-actions-head' })
    const body = table.createEl('tbody')
    if (!tasks.length) {
      body.createEl('tr').createEl('td', {
        cls: 'op-empty', text: main ? 'No tasks planned for today.' : 'No tasks in Later.',
        attr: { colspan: actions ? '5' : '4' },
      })
      return scroll
    }

    const pending = tasks.filter(task => task.completedAt === null)
    for (const [index, task] of tasks.entries()) {
      const done = task.completedAt !== null
      const row = body.createEl('tr', { cls: 'op-task' })
      row.toggleClass('op-task-selected', main && !done && selected === task.id)
      row.toggleClass('op-task-done', done)
      const order = row.createEl('td', { cls: 'op-order-cell' })
      const label = (done ? 'Reopen ' : 'Complete ') + task.title
      const toggle = button(order, label, () =>
        inFlight(toggle, () => this.plugin.act({ type: 'toggle', id: task.id })), 'op-task-check', done ? 'check' : undefined)
      if (!done) toggle.setText(String(index + 1))
      toggle.setAttribute('aria-label', label)
      toggle.title = label
      toggle.dataset.opFocus = this.taskControlKey(task, 'toggle', main)
      const title = row.createEl('td', { cls: 'op-task-body' })
      if (main && !done) {
        const choose = button(title, task.title, () => {
          this.selectedId = task.id
          this.render()
        }, 'op-task-title')
        choose.dataset.opFocus = this.taskControlKey(task, 'select', main)
        choose.setAttribute('aria-pressed', String(selected === task.id))
        choose.title = task.title
      } else {
        title.createSpan({ text: task.title, cls: 'op-task-title', attr: { title: task.title } })
      }
      if (task.note) {
        const note = task.note
        const link = button(title, note.split('/').at(-1)?.replace(/\.md$/i, '') || note, () => {
          const file = this.app.vault.getFileByPath(note)
          if (file) void this.app.workspace.getLeaf('tab').openFile(file).catch(() => new Notice('Could not open the linked note.'))
          else new Notice('The linked note could not be found.')
        }, 'op-note-link')
        link.dataset.opFocus = this.taskControlKey(task, 'note', main)
        link.title = note
      }

      const count = counts.get(task.id) ?? 0
      const pomodoros = row.createEl('td', { cls: 'op-pomodoros' })
      if (count) {
        const amount = pomodoros.createSpan({ cls: 'op-tomato-count', attr: { role: 'img', 'aria-label': count + (count === 1 ? ' completed pomodoro' : ' completed pomodoros') } })
        amount.createEl('img', { cls: 'op-tomato', attr: { src: tomatoArtwork, alt: '' } })
        amount.createSpan({ text: '× ' + count, attr: { 'aria-hidden': 'true' } })
      } else {
        pomodoros.createSpan({ text: '—', attr: { 'aria-label': 'No completed pomodoros' } })
      }
      const spent = totals.get(task.id) ?? 0
      const time = row.createEl('td', { cls: 'op-spent' })
      const progress = time.createDiv()
      progress.createEl('strong', { text: minutesText(spent) })
      if (task.estimate !== null) {
        progress.createSpan({ text: ' / ' + minutesText(task.estimate * MINUTE) })
        const track = time.createDiv({ cls: 'op-target-track', attr: { 'aria-hidden': 'true' } })
        track.createSpan().style.width = Math.min(100, 100 * spent / (task.estimate * MINUTE)) + '%'
      }

      if (!actions) continue
      const tools = row.createEl('td').createDiv({ cls: 'op-task-tools' })
      if (!done) {
        const position = pending.indexOf(task)
        const up = button(tools, 'Move task up', () => inFlight(up, () => this.plugin.act({ type: 'move', id: task.id, direction: -1 })), 'op-icon', 'arrow-up')
        up.disabled = position === 0
        up.dataset.opFocus = this.taskControlKey(task, 'up', main)
        const down = button(tools, 'Move task down', () => inFlight(down, () => this.plugin.act({ type: 'move', id: task.id, direction: 1 })), 'op-icon', 'arrow-down')
        down.disabled = position === pending.length - 1
        down.dataset.opFocus = this.taskControlKey(task, 'down', main)
        const move = button(tools, main ? 'Move to Later' : 'Plan for today', () =>
          inFlight(move, () => this.plugin.act({ type: 'postpone', id: task.id })), 'op-icon', main ? 'calendar-arrow-down' : 'calendar-check')
        move.dataset.opFocus = this.taskControlKey(task, 'postpone', main)
      }
      const edit = button(tools, 'Edit task', () => this.openTaskEditor(task), 'op-icon', 'pencil')
      edit.dataset.opFocus = this.taskControlKey(task, 'edit', main)
    }
    return scroll
  }

  private taskControlKey(task: Task, control: string, main: boolean) {
    return (main ? 'today-' : 'aux-') + task.id + '-' + control
  }

  private renderHistory(page: HTMLElement, state: Plan, day: string, sessions: Session[], focusMs: number) {
    const history = page.createEl('section', { cls: 'op-panel op-history', attr: { 'aria-label': 'Timeline' } })
    const heading = history.createDiv({ cls: 'op-timeline-heading' })
    heading.createEl('h2', { text: 'Timeline' })
    const summary = heading.createSpan({ cls: 'op-timeline-summary' })
    summary.createSpan({ text: 'Focus' })
    summary.createEl('strong', { text: minutesText(focusMs) })
    renderFocusCurve(history, day, sessions, focusMs)
    if (state.timer) history.createEl('p', { cls: 'op-current-timer', text: state.timer.kind === 'focus' ? 'Focus in progress.' : 'Break in progress.' })
    if (sessions.length) this.renderTimelineRows(history, sessions)
    else history.createEl('p', { cls: 'op-empty', text: 'No completed focus sessions or breaks today.' })

    const older = state.sessions.filter(session => workDay(session.startedAt) !== day).slice(-20)
    if (older.length) {
      const details = history.createEl('details', { cls: 'op-previous-days' })
      details.createEl('summary', { text: 'Previous days' })
      this.renderTimelineRows(details, older, true)
    }
  }

  private renderTimelineRows(parent: HTMLElement, sessions: Session[], showDay = false) {
    const list = parent.createEl('ol', { cls: 'op-history-list' })
    for (const session of sessions) {
      const row = list.createEl('li', { attr: { 'data-kind': session.kind } })
      const time = row.createDiv({ cls: 'op-timeline-time' })
      const range = timeFormat.format(session.startedAt) + ' – ' + timeFormat.format(session.endedAt)
      time.createSpan({ text: (showDay ? workDay(session.startedAt).slice(5) + ' · ' : '') + range })
      time.createSpan({ text: minutesText(session.endedAt - session.startedAt), cls: 'op-timeline-duration' })
      const subject = row.createDiv({ cls: 'op-history-subject' })
      const icon = subject.createSpan({ cls: 'op-history-icon', attr: { 'aria-hidden': 'true' } })
      if (session.kind === 'focus') icon.createEl('img', { cls: 'op-tomato', attr: { src: tomatoArtwork, alt: '' } })
      else setIcon(icon, 'coffee')
      const name = session.kind === 'focus' ? session.title : (session.minutes === 15 ? 'Long break' : 'Short break')
      subject.createSpan({ text: name, cls: 'op-history-title' })
    }
  }
}
