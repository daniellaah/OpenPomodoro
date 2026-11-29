import { bindRowSort } from './row-sort.ts'
import { locale, t } from './locale.ts'
import { type HoverParent, type HoverPopover, ItemView, Keymap, Menu, Notice, Scope, TFile, TFolder, type WorkspaceLeaf } from 'obsidian'
import type OpenPomodoro from './main.ts'
import tomatoArtwork from './tomato.svg'
import { renderFocusCurve } from './focus-curve.ts'
import { addSleep, askText, CategoryPicker, confirm, DetailPicker, openPlanPicker, renderRecordForm } from './modals.ts'
import {
  availableFocusMinutes, BREAK_OPTIONS, EARLY_FINISH_MS, FOCUS_OPTIONS, MINUTE, bestDay, dayEnd, dayStart, floorMinute, dayDeadline, gaps, phase,
  categoryName, recordContext, recordsOn, shiftDay, sleepOn, specificTask, dailyPlan, planBasis, suggestedModule, moduleStats, targetMet, totals, wallClock, workDay,
  type LaterNote, type TimeRecord, type DailyRecord, type Plan, type RecordKind, type Task,
} from './model.ts'
import { CATEGORIES, GAP_ICONS, UI_ICONS, QUICK_TYPES, recordIcons, recordTitle, typeName } from './catalog.ts'
import { clockText, displayCategory, drawIcon, iconButton, inFlight, minutesText, overText, textButton } from './ui.ts'

export const VIEW_TYPE = 'open-pomodoro-plan'

const longDay = new Intl.DateTimeFormat(locale, { year: 'numeric', weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
const shortDay = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
const dayText = (day: string, format = shortDay) => format.format(new Date(day + 'T00:00:00Z'))

type Kept = { focus?: string; page: number; table: number }

export class PlannerView extends ItemView implements HoverParent {
  hoverPopover: HoverPopover | null = null
  private readonly plugin: OpenPomodoro
  /** The day on show; null follows today. */
  private day: string | null = null
  /** The task Start would begin: undefined is the first of today's, null is none on purpose. */
  private choice: string | null | undefined
  private nextFocusMinutes?: number
  private nextDeadlineUpdate = Infinity
  private later = false
  private categoryPicker?: CategoryPicker
  private draft?: { day: string; basis: string; rows: Task[] }
  private laterText = ''
  private undoNote?: { id: string; expected: LaterNote['state'] }
  private editor?: { key: string; element: HTMLElement; trigger?: string }
  private shortGaps = false
  private message = ''
  private hidden = new Set<string>()
  private selectionDay = ''
  private runningRow?: HTMLElement
  private refreshGap?: (now: number) => void
  private resizeCurve?: () => void
  private categoryPaths = new Map<string, Set<string>>()
  private moveFocusedRow?: (focus: string | undefined, step: number) => boolean
  private cancelRowSort?: () => void
  private ring?: SVGCircleElement
  private knob?: SVGCircleElement
  private clock?: HTMLElement
  private stop?: HTMLButtonElement
  private overtimeDuration?: HTMLElement

  constructor(leaf: WorkspaceLeaf, plugin: OpenPomodoro) {
    super(leaf)
    this.plugin = plugin
    this.scope = new Scope(this.app.scope)
    for (const key of ['ArrowUp', 'ArrowDown']) {
      this.scope.register([], key, event => {
        const target = this.contentEl.ownerDocument.activeElement
        if (!target?.matches('.op-grip') || !this.contentEl.contains(target)) return
        const handled = this.moveFocusedRow?.((target as HTMLElement).dataset.opFocus, key === 'ArrowUp' ? -1 : 1)
        if (handled) { event.preventDefault(); return false }
      })
    }
  }

  getViewType() { return VIEW_TYPE }
  getDisplayText() { return t('Daily Plan', '每日计划') }
  getIcon() { return CATEGORIES.focus.icons[0] }
  async onOpen() { this.render() }
  onResize() { this.resizeCurve?.() }
  async onClose() { this.cancelRowSort?.(); this.resizeCurve = undefined; this.categoryPicker?.close(); this.contentEl.empty() }

  // --- Entry points the plugin's commands share ---------------------------------------------------------------------

  private openDraft(state: Plan, day: string) {
    this.draft = { day, basis: planBasis(state, day), rows: dailyPlan(state, day).map(row => ({ ...row })) }
    this.message = ''
    this.render()
  }

  addTask(anchor?: HTMLElement) {
    const state = this.plugin.store?.state
    if (!state) return
    const day = workDay(Date.now(), state.settings)
    if (!this.draft) { this.day = null; this.openDraft(state, day) }
    const draft = this.draft!
    this.pickCategory(folder => {
      if (this.draft !== draft || draft.rows.some(row => row.folder === folder)) return
      draft.rows.push({ id: crypto.randomUUID(), folder, title: '', note: null, estimate: 25, day, completedAt: null })
      this.render()
    }, anchor, draft.rows.map(row => row.folder))
  }

  private pickCategory(choose: (folder: string | null) => void, anchor?: HTMLElement, excluded: (string | null)[] = []) {
    if (this.categoryPicker) { this.categoryPicker.inputEl.focus(); return }
    this.categoryPicker = new CategoryPicker(this.app, choose, () => { this.categoryPicker = undefined }, excluded)
    openPlanPicker(this.categoryPicker, anchor?.isConnected ? anchor : undefined)
  }

  private categoryLabel(task: Pick<Task, 'folder'>) {
    const name = displayCategory(task)
    return task.folder && (this.categoryPaths.get(name)?.size ?? 0) > 1 ? task.folder : name
  }

  private detailButton(parent: HTMLElement, task: Task, key: string) {
    const button = textButton(parent, '', () => {
      const picker = new DetailPicker(this.app, task, this.plugin.notes, ({ title, note }) => {
        if (!this.draft?.rows.includes(task)) return
        if (title !== undefined) task.title = title
        if (note !== undefined) task.note = note
        this.render()
      })
      openPlanPicker(picker, button)
    }, 'op-task-detail')
    button.createSpan({ text: specificTask(task) || t('+ Add specific task', '＋ 补充具体任务') })
    button.dataset.opFocus = key + task.id
    button.setAttribute('aria-label', t('Choose specific task for ', '补充具体任务 · ') + this.categoryLabel(task))
    drawIcon(button.createSpan(), UI_ICONS.expand)
  }

  addRecord(draft?: { start: number; end: number; kind: RecordKind }) {
    const state = this.plugin.store?.state
    if (!state) return
    const now = Date.now()
    const day = this.day ?? workDay(now, state.settings)
    this.openRecordEditor(state, draft ?? this.suggestRecord(state, day, now), draft ? 'gap-' + draft.start : 'new')
  }

  private openRecordEditor(state: Plan, draft: { start: number; end: number; kind: RecordKind }, key: string, record?: TimeRecord) {
    const isGap = key.startsWith('gap-')
    const trigger = isGap ? key : (this.contentEl.ownerDocument.activeElement as HTMLElement)?.dataset.opFocus
    const element = this.contentEl.ownerDocument.createElement('div')
    let saved: { id: string; merged: boolean } | undefined
    const close = () => {
      this.editor = undefined
      this.render()
      const focusKey = saved ? 'record-' + saved.id : trigger
      const origin = focusKey && this.contentEl.querySelector<HTMLElement>('[data-op-focus="' + CSS.escape(focusKey) + '"]')
      const next = origin || this.contentEl.querySelector<HTMLElement>('.op-add-record')
      if (origin && saved) {
        const title = origin.closest('.op-record')?.querySelector<HTMLElement>('.op-record-title')
        const feedback = title?.createSpan({ cls: 'op-gap-saved', attr: { role: 'status' } })
        feedback?.setText(saved.merged ? t('Merged', '已并入') : t('Logged', '已补录'))
      }
      next?.focus({ preventScroll: isGap && !!origin })
      if (isGap) next?.closest('.op-record')?.scrollIntoView({ block: 'nearest' })
    }
    if (this.editor?.key === key) { close(); return }
    this.editor = { key, element, trigger }
    const markSaved = (id: string, merged: boolean, range: { start: number; end: number }) => {
      saved = { id, merged }
      // A partial fill can leave a short gap on either side of the new record.
      if ([range.start - draft.start, draft.end - range.end].some(ms => ms >= MINUTE && ms < 5 * MINUTE)) this.shortGaps = true
    }
    const finishQuick = (id: string, merged: boolean, range: { start: number; end: number }) => {
      if (this.editor?.element !== element) return
      markSaved(id, merged, range)
      close()
    }
    const fullForm = () => {
      element.empty()
      renderRecordForm(this.app, element, {
        state, draft, record, close: () => { if (this.editor?.element === element) close() },
        mergeActions: isGap ? (parent, range) => this.renderGapActions(parent, state, range, finishQuick, true) : undefined,
        save: async input => {
          const id = record?.id ?? crypto.randomUUID()
          await this.plugin.run(record ? { type: 'edit-record', id, expected: record, record: input } :
            { type: 'add-record', id, record: input })
          if (isGap && this.editor?.element === element) markSaved(id, false, input)
        },
        remove: record ? () => this.plugin.run({ type: 'delete-record', id: record.id, expected: record }) : undefined,
      })
    }
    if (isGap) {
      element.addClass('op-form', 'op-gap-panel')
      const heading = element.createDiv({ cls: 'op-gap-heading' })
      heading.createSpan({ cls: 'op-gap-range', text: wallClock(draft.start, state.settings) + '–' +
        wallClock(draft.end, state.settings) + ' · ' + minutesText(draft.end - draft.start) })
      iconButton(heading, 'x', t('Close', '关闭'), close)
      const picks = element.createDiv({ cls: 'op-gap-picks' })
      this.renderGapActions(picks, state, draft, finishQuick)
      textButton(element, t('Custom entry', '自定义补录'), fullForm, 'op-gap-custom')
    } else fullForm()
    element.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); close() } }
    this.render()
    element.scrollIntoView({ block: 'nearest' })
    if (isGap) element.querySelector<HTMLElement>('.op-gap-picks button')?.focus({ preventScroll: true })
  }

  /** Where a new record most likely belongs: right after the day's last one, half an hour long. */
  private suggestRecord(state: Plan, day: string, now: number) {
    const { settings } = state
    const records = recordsOn(state, day)
    const today = day === workDay(now, settings)
    const limit = today ? floorMinute(state.timer ? state.timer.startedAt : now) : dayEnd(day, settings)
    const last = records.length ? records[records.length - 1].end : null
    let start = last !== null && last < limit ? last : today ? limit - 30 * MINUTE : dayStart(day, settings) + 5 * 60 * MINUTE
    start = Math.max(start, dayStart(day, settings))
    const end = Math.max(start + MINUTE, Math.min(limit, start + 30 * MINUTE))
    return { start, end, kind: 'focus' as const }
  }

  /** Start a focus on the chosen task, or ask what it is for when there is none. */
  async startFocus(taskId?: string | null) {
    const store = this.plugin.store
    if (!store) return
    const state = store.state
    const now = Date.now()
    const choices = availableFocusMinutes(dayDeadline(state, workDay(now, state.settings)), now)
    const minutes = Math.min(this.nextFocusMinutes ?? state.settings.focusMinutes, choices.at(-1) ?? 0)
    if (!choices.includes(minutes)) {
      new Notice(t('Too little time before today’s focus cutoff.', '距离今日专注截止时间不足一个番茄。'))
      return
    }
    const task = taskId === undefined ? this.chosen(state, workDay(Date.now(), state.settings)) : state.tasks.find(item => item.id === taskId)
    let title: string | undefined
    if (!task) {
      const words = await askText(this.app, { title: t('What is this focus for?', '这次要专注做什么？'), placeholder: t('A few words for the timeline', '填写要记在时间线上的内容'), action: t('Start', '开始') })
      if (words === null) return
      title = words
    }
    const saved = await this.plugin.act({
      type: 'start-focus', id: crypto.randomUUID(), taskId: task?.id ?? null, title,
      minutes,
    })
    if (saved) {
      this.choice = undefined
      this.nextFocusMinutes = undefined
      if (this.day) this.show(null)
    }
  }

  /** End the running focus: recorded once it has run 15 minutes, given up (after asking) before that. */
  async stopFocus() {
    const timer = this.plugin.store?.state.timer
    if (timer?.kind !== 'focus') return
    const counts = () => Date.now() - timer.startedAt >= EARLY_FINISH_MS
    if (!counts() && !await confirm(this.app, {
      title: t('Give up this focus?', '放弃本次专注？'), message: t('Elapsed: ', '本次已用 ') + clockText(Date.now() - timer.startedAt) + t('. Discarding a focus under 15 minutes leaves no record.', '。放弃不足 15 分钟的专注将不会生成记录。'), action: t('Give up', '放弃本次'), keep: t('Keep focusing', '继续专注'),
    })) return
    // The answer may have taken long enough for the focus to count after all.
    await this.plugin.act(counts() ? { type: 'stop-focus', id: timer.id, breakId: crypto.randomUUID() } : { type: 'discard-focus', id: timer.id })
  }

  private chosen(state: Plan, today: string): Task | undefined {
    return suggestedModule(state, today, this.choice)
  }

  private show(day: string | null) {
    this.editor = undefined
    this.day = day
    this.render()
  }

  // --- Rendering ----------------------------------------------------------------------------------------------------

  render() {
    const root = this.contentEl
    this.cancelRowSort?.()
    this.cancelRowSort = undefined
    this.resizeCurve = undefined
    this.refreshGap = undefined
    this.nextDeadlineUpdate = Infinity
    const kept = this.remember()
    root.empty()
    root.addClass('op-view')
    root.lang = locale
    this.ring = this.knob = this.clock = this.stop = this.overtimeDuration = undefined

    const state = this.plugin.store?.state
    if (!state) {
      root.createEl('p', { text: this.plugin.loadError || t('OpenPomodoro is loading.', '正在读取计划…'), cls: 'op-error', attr: { role: 'alert' } })
      if (this.plugin.loadError) {
        root.createEl('p', { text: t('Check or restore the plugin data.json from a backup, then reload the plan.', '请检查插件的 data.json 或从备份恢复，然后重新读取计划。') })
        const retry = textButton(root, t('Retry loading plan', '重新读取计划'), () => inFlight(retry, () => this.plugin.retryLoad()))
      }
      return
    }
    const now = Date.now()
    const today = workDay(now, state.settings)
    if (this.day === today) this.day = null
    const day = this.day ?? today
    if (this.selectionDay !== today) { this.choice = undefined; this.selectionDay = today }
    if (this.draft && this.draft.day !== today) this.draft = undefined
    this.moveFocusedRow = undefined
    this.runningRow = undefined

    this.categoryPaths.clear()
    for (const task of state.tasks) {
      if (!task.folder) continue
      const name = displayCategory(task)
      const paths = this.categoryPaths.get(name) ?? new Set<string>()
      paths.add(task.folder)
      this.categoryPaths.set(name, paths)
    }
    const page = root.createDiv({ cls: 'op-page' })
    this.renderToolbar(page, state, day, today)
    if (this.later) this.renderLater(page, state)
    if (day === today) {
      const columns = page.createDiv({ cls: 'op-columns' })
      this.renderTasks(columns, state, day, today, now)
      this.renderNow(columns, state, now, today)
      this.renderTimeline(page, state, day, today, now)
      this.renderNotices(page, state, day, now)
    } else {
      this.renderHistory(page, state, day, today, now)
    }
    root.onpointerdown = this.later ? event => {
      if ((event.target as Element).closest('.op-later,.op-later-toggle')) return
      this.later = false
      root.querySelector('.op-later')?.remove()
      root.querySelector('.op-later-toggle')?.setAttribute('aria-expanded', 'false')
    } : null
    root.tabIndex = -1
    root.onkeydown = event => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || this.draft || this.editor || this.later || day !== today
        || (event.target as Element).closest('button,input,select,textarea,a,[contenteditable=true],[role=dialog],.op-focus-curve,.op-record')) return
      const selector = event.code === 'Space' ? '.op-dial-press' : event.key === 'ArrowLeft' ? '.op-shorter' : event.key === 'ArrowRight' ? '.op-longer' : ''
      const button = selector && root.querySelector<HTMLButtonElement>(selector)
      if (button && !button.disabled) { event.preventDefault(); button.click() }
    }
    this.restore(kept)
  }

  /** What a redraw must not lose: where the keyboard is, what is half typed, how far the page is scrolled. */
  private remember(): Kept {
    const root = this.contentEl
    const active = root.ownerDocument.activeElement
    return {
      focus: active instanceof HTMLElement && root.contains(active) ? active.dataset.opFocus : undefined,
      page: root.scrollTop, table: root.querySelector('.op-table-scroll')?.scrollTop ?? 0,
    }
  }

  private restore(kept: Kept) {
    const root = this.contentEl
    const named = new Map(Array.from(root.querySelectorAll<HTMLElement>('[data-op-focus]')).map(control => [control.dataset.opFocus, control]))
    const table = root.querySelector('.op-table-scroll')
    if (table) table.scrollTop = kept.table
    root.scrollTop = kept.page
    if (kept.focus) named.get(kept.focus)?.focus({ preventScroll: true })
  }

  private renderToolbar(page: HTMLElement, state: Plan, day: string, today: string) {
    const bar = page.createDiv({ cls: 'op-toolbar' })
    const nav = bar.createDiv({ cls: 'op-date-nav' })
    iconButton(nav, UI_ICONS.previous, t('Previous day', '前一天'), () => this.show(shiftDay(day, -1))).dataset.opFocus = 'previous-day'
    const picker = nav.createEl('input', { cls: 'op-date-picker', attr: { type: 'date', tabindex: '-1', 'aria-hidden': 'true' } })
    picker.max = today
    picker.value = day
    picker.addEventListener('change', () => { if (picker.value && picker.value <= today) this.show(picker.value) })
    const date = textButton(nav, '', () => {
      try { picker.showPicker() } catch { picker.focus() }
    }, 'op-date')
    date.createSpan({ cls: 'op-date-long', text: dayText(day, longDay) })
    date.createSpan({ cls: 'op-date-short', text: dayText(day) })
    drawIcon(date.createSpan({ cls: 'op-button-icon' }), UI_ICONS.calendar)
    date.setAttribute('aria-label', t('Choose a day. Showing ', '选择日期 · 当前显示 ') + dayText(day, longDay))
    date.dataset.opFocus = 'date'
    const forward = iconButton(nav, UI_ICONS.next, t('Next day', '后一天'), () => this.show(shiftDay(day, 1)))
    forward.disabled = day >= today
    forward.dataset.opFocus = 'next-day'
    const todayButton = textButton(nav, t('Today', '今天'), () => this.show(null), 'op-today')
    todayButton.disabled = day === today
    todayButton.dataset.opFocus = 'today'

    const actions = bar.createDiv({ cls: 'op-toolbar-actions' })
    const waiting = state.later.filter(note => note.state === 'open').length
    const later = actions.createEl('button', { cls: 'op-later-toggle', attr: { type: 'button', 'aria-expanded': String(this.later) } })
    drawIcon(later.createSpan({ cls: 'op-button-icon' }), ...UI_ICONS.later)
    later.createSpan({ text: t('Later', '稍后') })
    if (waiting) later.createSpan({ text: String(waiting), cls: 'op-count' })
    later.setAttribute('aria-label', t('Open Later notes: ', '稍后 · 条目数 ') + waiting)
    later.dataset.opFocus = 'later'
    later.addEventListener('click', () => {
      this.later = !this.later
      this.render()
      if (this.later) this.contentEl.querySelector<HTMLElement>('[data-op-focus="later-add"]')?.focus()
    })

  }

  private renderTasks(columns: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const past = day < today
    const saved = dailyPlan(state, day)
    const draft = !past ? this.draft : undefined
    const stale = draft && (draft.day !== day || draft.basis !== planBasis(state, day))
    const rows = draft?.rows ?? saved
    const records = recordsOn(state, day)
    const stats = moduleStats(state, records)
    const time = (row: Task) => stats.get(row.folder)?.time ?? 0
    const met = (row: Task) => saved.some(original => original.folder === row.folder && targetMet(original, time(row)))
    const pending = rows.filter(row => !met(row))
    const ordered = [...pending, ...rows.filter(met)]
    const panel = columns.createEl('section', { cls: 'op-panel op-tasks' })
    columns.toggleClass('op-other-day', past)
    const scroll = panel.createDiv({ cls: 'op-table-scroll' })
    const table = scroll.createEl('table', { cls: 'op-table', attr: { 'aria-label': t('Daily plan', '每日计划') } })
    table.toggleClass('op-editing', !!draft)
    const head = table.createEl('thead').createEl('tr')
    for (const [label, cls] of [['#', 'op-order-head'], [t('Module', '模块'), ''], [t('Pomodoros', '番茄数'), 'op-pomodoros-head'],
      [draft ? t('Target minutes', '目标分钟') : t('Completed / target', '已完成 / 目标'), 'op-spent-head']]) head.createEl('th', { text: label, cls, attr: { scope: 'col' } })
    if (draft) {
      const add = textButton(head.createEl('th', { cls: 'op-menu-head' }), t('＋ Add', '＋ 添加'), () => this.addTask(add), 'op-add-category')
      add.disabled = !!stale
    }
    const body = table.createEl('tbody')
    const saveButtons: HTMLButtonElement[] = []
    const valid = () => rows.every(row => row.estimate !== null && Number.isInteger(row.estimate) && row.estimate >= 0 && row.estimate <= 1440)
    const updateSaveButtons = () => {
      const disabled = !!stale || !valid()
      for (const button of saveButtons) button.disabled = disabled
    }
    const move = async (source: string, target: string) => {
      if (source === target || !pending.some(row => row.id === source) || !pending.some(row => row.id === target)) return
      const sorted = pending.slice()
      const from = sorted.findIndex(row => row.id === source), to = sorted.findIndex(row => row.id === target)
      sorted.splice(to, 0, sorted.splice(from, 1)[0])
      let i = 0
      const next = rows.map(row => met(row) ? row : sorted[i++])
      if (draft) { draft.rows = next; this.message = t('Moved to position ', '已移至第 ') + (to + 1); this.render() }
      else await this.plugin.act({ type: 'save-plan', day, rows: next, basis: planBasis(state, day) })
    }
    if (!stale && !past) this.moveFocusedRow = (key, step) => {
      const index = pending.findIndex(row => 'grip-' + row.id === key)
      if (index < 0 || !pending[index + step]) return false
      void move(pending[index].id, pending[index + step].id)
      return true
    }
    const timer = state.timer
    const canSelect = !past && !draft && !timer && availableFocusMinutes(dayDeadline(state, day), now).length > 0
    const selected = timer?.kind === 'focus' ? state.tasks.find(row => row.id === timer.taskId) : canSelect ? this.chosen(state, today) : undefined
    const activeFolder = timer?.kind === 'focus' ? selected?.folder ?? null
      : canSelect && this.choice === null ? null : selected?.folder
    const display = (row: Task, index: number, offPlan: boolean) => {
      const line = body.createEl('tr', { cls: 'op-task' })
      line.toggleClass('op-task-current', !past && activeFolder === row.folder)
      line.toggleClass('op-task-done', !offPlan && met(row))
      const order = line.createEl('td', { cls: 'op-order-cell' }).createSpan({ cls: 'op-order-slot' })
      const sortable = !past && !offPlan && !met(row) && pending.length > 1 && !stale
      if (!offPlan && !(draft && sortable)) {
        const marker = order.createSpan({ cls: 'op-order-number' })
        if (met(row)) { drawIcon(marker, UI_ICONS.complete); marker.setAttribute('role','img'); marker.ariaLabel = t('Time target met', '已达到时间目标') }
        else marker.setText(String(index + 1))
      }
      if (sortable) {
        const grip = iconButton(order, UI_ICONS.reorder, t('Reorder · ', '调整顺序 · ') + this.categoryLabel(row), () => {}, 'op-grip')
        line.dataset.sortId = row.id
        grip.dataset.opFocus = 'grip-' + row.id
        grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
        grip.onkeydown = event => {
          const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
          if (step && !event.defaultPrevented && this.moveFocusedRow?.(grip.dataset.opFocus, step)) event.preventDefault()
        }
      }
      const cell = line.createEl('td', { cls: 'op-task-body' })
      const select = () => { this.choice = row.id || null; this.render() }
      if (canSelect) {
        const title = textButton(cell, this.categoryLabel(row), select, 'op-task-title')
        title.dataset.opFocus = 'select-' + row.id
        title.setAttribute('aria-pressed', String(activeFolder === row.folder))
        line.onclick = event => { if (!(event.target as Element).closest('button,a,input')) select() }
      } else cell.createSpan({ cls: 'op-task-title', text: this.categoryLabel(row) })
      if (draft && !offPlan) this.detailButton(cell, row, 'detail-')
      else if (row.note) {
        if (row.title) cell.createDiv({ cls: 'op-task-detail', text: row.title })
        this.noteLink(cell, row.note, 'note-' + row.id, !!row.title)
      }
      else cell.createDiv({ cls: 'op-task-detail', text: specificTask(row) || t('No linked task', '未关联任务') })
      const count = stats.get(row.folder)?.pomodoros ?? 0
      const poms = line.createEl('td', { cls: 'op-pomodoros' })
      if (count) {
        const amount = poms.createSpan({ cls: 'op-tomato-count' })
        amount.createEl('img', { cls: 'op-tomato', attr: { src: tomatoArtwork, alt: t('Pomodoros', '番茄数') } })
        amount.appendText(' × ' + count)
      } else poms.setText('—')
      const spent = line.createEl('td', { cls: 'op-spent' })
      if (draft && !offPlan) {
        const field = spent.createEl('input', { cls: 'op-target-minutes', attr: { type: 'number', min: 0, max: 1440, step: 1, 'aria-label': t('Target minutes · ', '目标分钟 · ') + this.categoryLabel(row) } })
        field.defaultValue = row.estimate?.toString() ?? ''
        field.dataset.opFocus = 'minutes-' + row.id
        field.oninput = () => {
          row.estimate = field.value === '' ? null : field.valueAsNumber
          field.setAttribute('aria-invalid', String(!field.validity.valid || row.estimate === null))
          updateSaveButtons()
          refreshTotal()
        }
        const remove = iconButton(line.createEl('td', { cls: 'op-menu-cell' }), UI_ICONS.remove, t('Remove · ', '移除 · ') + this.categoryLabel(row), () => {
          draft.rows = draft.rows.filter(item => item !== row); this.render()
        }, 'op-danger')
        remove.disabled = !!stale
      } else {
        spent.createEl('strong', { text: minutesText(time(row)) })
        const target = row.estimate ?? 0
        spent.appendText(' / ' + (offPlan ? '—' : target > 0 ? target + t('m', '分') : t('No target', '未设目标')))
        if (!offPlan && target > 0) spent.createDiv({ cls: 'op-target-track' }).createSpan().style.width = Math.min(100, time(row) / (target * MINUTE) * 100) + '%'
        if (draft) line.createEl('td')
      }
    }
    this.cancelRowSort = bindRowSort(body, scroll, move)
    ordered.forEach((row, index) => display(row, index, false))
    for (const folder of stats.keys()) {
      if (rows.some(item => item.folder === folder)) continue
      const row = state.tasks.find(task => task.folder === folder && task.completedAt === null)
      display(row ?? { id: '', folder, day, estimate: null, completedAt: null, note: null, title: '' }, -1, true)
    }
    if (!rows.length && !stats.size) body.createEl('tr').createEl('td', { cls: 'op-empty', attr: { colspan: draft ? 5 : 4 }, text: t('No modules planned.', '尚未安排模块。') })
    const footer = panel.createDiv({ cls: 'op-table-footer' })
    const total = footer.createSpan({ cls: 'op-plan-total' })
    const focus = totals(records).focus
    const refreshTotal = () => {
      const target = rows.reduce((sum, row) => sum + (row.estimate || 0), 0)
      total.setText(t('Plan total ', '计划合计 ') + minutesText(focus) + ' / ' + (target ? minutesText(target * MINUTE) : t('No target', '未设目标')))
    }
    refreshTotal()
    const actions = footer.createDiv({ cls: 'op-plan-actions' })
    if (draft) {
      if (stale) textButton(actions, t('Plan changed · reload draft', '计划已变化 · 重新载入草稿'), () => this.openDraft(state, day))
      const cancel = () => { this.draft = undefined; this.render(); this.contentEl.querySelector<HTMLElement>('[data-op-focus="edit-plan"]')?.focus() }
      textButton(actions, t('Cancel', '取消'), cancel)
      panel.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); cancel() } }
      const save = async (asDefault: boolean) => {
        if (await this.plugin.act({ type: 'save-plan', day, basis: draft.basis, rows: draft.rows, asDefault })) cancel()
      }
      saveButtons.push(textButton(actions, t('Save plan', '保存计划'), () => save(false), 'mod-cta'))
      saveButtons.push(textButton(actions, t('Save as default plan', '保存为默认计划'), () => save(true)))
      updateSaveButtons()
      panel.createSpan({ cls: 'op-sr-only', text: this.message, attr: { role: 'status' } })
    } else if (!past) {
      const edit = textButton(actions, t('Edit plan', '编辑计划'), () => this.openDraft(state, day))
      edit.dataset.opFocus = 'edit-plan'
    }
  }

  private noteLink(parent: HTMLElement, path: string, key: string, iconOnly = false, text?: string) {
    const folder = this.app.vault.getAbstractFileByPath(path) instanceof TFolder
    const name = path.split('/').at(-1)?.replace(/\.md$/i, '') || path
    const link = parent.createEl('button', { cls: 'op-note-link', attr: { type: 'button', 'aria-label': t('Open ', '打开 ') + path } })
    if (!text) drawIcon(link.createSpan({ cls: 'op-button-icon' }), folder ? UI_ICONS.folder : UI_ICONS.file)
    if (!iconOnly) link.createSpan({ text: text || name })
    link.dataset.opFocus = key
    link.addEventListener('click', event => this.openNote(path, event))
    link.addEventListener('auxclick', event => { if (event.button === 1) this.openNote(path, event) })
    if (!folder) link.addEventListener('mouseover', event => {
      this.app.workspace.trigger('hover-link', { event, source: VIEW_TYPE, hoverParent: this, targetEl: link, linktext: path, sourcePath: '' })
    })
    return link
  }

  /** Open a linked note beside the plan, or bring it forward when it is already open. A folder opens its README. */
  private openNote(path: string, event: MouseEvent | KeyboardEvent) {
    let file = this.app.vault.getAbstractFileByPath(path)
    if (file instanceof TFolder) {
      const readme = file.children.find(child => child instanceof TFile && child.name.toLowerCase() === 'readme.md')
      if (!readme) {
        new Notice('“' + path + t('” has no README to open.', '」没有可打开的 README。'))
        return
      }
      file = readme
    }
    if (!(file instanceof TFile)) {
      new Notice(t('The linked note could not be found: ', '找不到关联笔记：') + path)
      return
    }
    const target = file
    const mod = Keymap.isModEvent(event)
    const shown = mod ? undefined : this.app.workspace.getLeavesOfType('markdown').find(leaf => leaf.getViewState().state?.file === target.path)
    if (shown) void this.app.workspace.revealLeaf(shown)
    else void this.app.workspace.getLeaf(typeof mod === 'string' ? mod : 'tab').openFile(target).catch(() => new Notice(t('Could not open the linked note.', '无法打开关联笔记。')))
  }

  // --- Now ----------------------------------------------------------------------------------------------------------

  private renderNow(columns: HTMLElement, state: Plan, now: number, today: string) {
    const { settings } = state
    const card = columns.createEl('section', { cls: 'op-panel op-now', attr: { 'aria-label': t('Now', '当前专注') } })
    const current = phase(state, now)
    const cutoff = dayDeadline(state, today)
    const available = availableFocusMinutes(cutoff, now)
    const rows = dailyPlan(state, today)
    const done = current.name === 'idle' && rows.some(row => (row.estimate ?? 0) > 0) && this.choice === undefined && !this.chosen(state, today)
    const closed = current.name === 'idle' && cutoff !== null && now >= cutoff
    if (cutoff !== null && current.name === 'idle') {
      this.nextDeadlineUpdate = available.length ? cutoff - available[available.length - 1] * MINUTE + 1
        : now < cutoff ? Math.min(cutoff, floorMinute(now) + MINUTE) : Infinity
    }
    const resting = current.name === 'break' || current.name === 'break-overtime'
    const task = current.name === 'focus' || current.name === 'overtime'
      ? state.tasks.find(item => item.id === current.timer.taskId) : current.name === 'idle' && !closed ? this.chosen(state, today) : undefined

    const header = card.createDiv({ cls: 'op-now-header' })
    const heading = header.createDiv({ cls: 'op-now-heading' })
    const pill = header.createSpan({ cls: 'op-phase' })
    const title = heading.createEl('h2', { cls: 'op-now-title' })
    if (resting) {
      drawIcon(title.createSpan({ cls: 'op-break-icon', attr: { 'aria-hidden': 'true' } }), ...CATEGORIES.break.icons)
      title.createSpan({ text: t('On a break', '正在休息') })
      pill.setText(current.name === 'break' ? t('Break', '休息') : t('Overtime', '超时'))
      pill.dataset.tone = 'break'
    } else if (current.name === 'focus' || current.name === 'overtime') {
      title.createSpan({ text: task ? this.categoryLabel(task) : t('Other', '其他') })
      pill.setText(current.name === 'focus' ? t('Focus', '专注') : t('Overtime', '超时'))
      pill.dataset.tone = 'focus'
    } else if (closed) {
      title.createSpan({ text: t('Focus ended at ', '今日专注截止于 ') + wallClock(cutoff, settings) })
      pill.setText(t('Closed', '已截止'))
      heading.createEl('p', { cls: 'op-hint', text: t('Change today’s deadline in OpenPomodoro settings to continue.', '在 OpenPomodoro 设置中调整今日截止时间即可继续专注。') })
      pill.dataset.tone = 'ready'
    } else {
      const choose = title.createEl('button', { cls: 'op-now-choose', attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-label': t('Switch focus target · ', '切换专注对象 · ') + (task ? this.categoryLabel(task) : t('Other', '其他')) } })
      choose.createSpan({ text: task ? this.categoryLabel(task) : done ? t('Focused today', '今日专注') : t('Other', '其他'), cls: task ? undefined : 'op-now-open' })
      drawIcon(choose.createSpan({ cls: 'op-button-icon' }), UI_ICONS.expand)
      choose.dataset.opFocus = 'now-choose'
      choose.addEventListener('click', event => this.nowMenu(state, today).showAtMouseEvent(event))
      pill.setText(done ? t('Targets met', '已达标') : task ? t('Practice', '练习') : t('Other', '其他'))
      pill.dataset.tone = 'ready'
    }
    pill.toggleClass('op-phase-live', current.name === 'focus' || current.name === 'break')
    if (task) {
      const detail = current.name === 'focus' || current.name === 'overtime' ? current.timer.title : specificTask(task)
      const subtitle = heading.createDiv({ cls: 'op-now-detail' })
      if (detail && detail !== this.categoryLabel(task) && (specificTask(task) || detail !== categoryName(task))) subtitle.createSpan({ text: detail })
      const note = (current.name === 'focus' || current.name === 'overtime') && current.timer.note !== undefined ? current.timer.note : task.note
      if (note) this.noteLink(subtitle, note, 'now-note', true)
    }
    else if (current.name === 'focus' || current.name === 'overtime') heading.createDiv({ cls: 'op-now-detail', text: current.timer.title })
    else if (current.name === 'idle' && !closed && !done) heading.createEl('p', { cls: 'op-hint', text: t('Start asks what the focus is for.', '开始时可填写这次专注的内容。') })

    if (current.name === 'idle' && !closed && !available.length) {
      heading.createEl('p', { cls: 'op-hint', text: t('Less than 25 minutes before the deadline at ', '距截止时间不足 25 分钟 · ') + wallClock(cutoff!, settings) })
    } else if (current.name === 'idle' && !closed && available.length < FOCUS_OPTIONS.length) {
      heading.createEl('p', { cls: 'op-hint', text: t('Longest focus before cutoff: ', '截止前最长可专注 ') + minutesText((available.at(-1) ?? 0) * MINUTE) })
    }
    const dial = card.createDiv({ cls: 'op-clock' })
    const face = dial.createDiv({ cls: 'op-dial' })
    const art = face.createSvg('svg', { cls: 'op-dial-track', attr: { viewBox: '0 0 264 264', 'aria-hidden': 'true' } })
    art.createSvg('circle', { attr: { cx: '132', cy: '132', r: '109' } })
    this.ring = art.createSvg('circle', { cls: 'op-dial-progress', attr: { cx: '132', cy: '132', r: '109', pathLength: '1' } })
    face.createEl('img', { cls: 'op-dial-fruit', attr: { src: tomatoArtwork, alt: '' } })
    this.clock = face.createSpan({ cls: 'op-countdown', attr: { role: 'timer' } })

    if (current.name === 'idle' && !available.length && !closed) this.paintClock(clockText(settings.focusMinutes * MINUTE), 0)

    // Before a focus starts and while a break runs, the dial's length moves five minutes at a time.
    const options = current.name === 'idle' && !closed && !done && available.length ? available : current.name === 'break' ? BREAK_OPTIONS : null
    if (options) {
      const value = () => current.name === 'break' ? current.timer.planned : Math.min(this.nextFocusMinutes ?? settings.focusMinutes, options.at(-1)!)
      const change = (step: -1 | 1) => {
        const next = options[options.indexOf(value()) + step]
        if (next === undefined) return
        if (current.name === 'break') void this.plugin.act({ type: 'set-break', minutes: next })
        else {
          this.nextFocusMinutes = next
          preview()
          const start = card.querySelector<HTMLButtonElement>('[data-op-focus="now-main"]')
          if (start) start.disabled = !available.includes(next)
        }
      }
      const noun = current.name === 'break' ? 'break' : 'focus'
      const shorter = iconButton(dial, UI_ICONS.subtract, t('Shorten the ' + noun + ' by 5 minutes', '缩短 5 分钟'), () => change(-1), 'op-duration op-shorter')
      const longer = iconButton(dial, UI_ICONS.add, t('Lengthen the ' + noun + ' by 5 minutes', '延长 5 分钟'), () => change(1), 'op-duration op-longer')
      shorter.dataset.opFocus = 'shorter'
      longer.dataset.opFocus = 'longer'
      const preview = () => {
        shorter.disabled = options.indexOf(value()) <= 0
        longer.disabled = options.indexOf(value()) >= options.length - 1
        if (current.name !== 'idle') return
        const minutes = value()
        this.paintClock(clockText(minutes * MINUTE), minutes / 60, true)
        if (this.knob) this.knob.style.transform = 'rotate(' + minutes * 6 + 'deg)'
      }
      if (current.name === 'idle') {
        this.ring.addClass('op-dial-preview')
        this.knob = art.createSvg('circle', { cls: 'op-dial-knob', attr: { cx: '132', cy: '23', r: '6' } })
      }
      if (this.knob && current.name === 'idle') {
        const knob = art.createSvg('circle', { cls: 'op-dial-turn', attr: { cx: 132, cy: 132, r: 109 } })
        const turn = (event: PointerEvent) => {
          const rect = art.getBoundingClientRect()
          const angle = Math.atan2(event.clientX - rect.left - rect.width / 2, rect.top + rect.height / 2 - event.clientY)
          const minute = Math.round(((angle / (2 * Math.PI) + 1) % 1) * 12) * 5 || 60
          this.nextFocusMinutes = Math.min(options.at(-1)!, Math.max(25, minute))
          preview()
          const start = card.querySelector<HTMLButtonElement>('[data-op-focus="now-main"]')
          if (start) start.disabled = !available.includes(this.nextFocusMinutes)
        }
        knob.onpointerdown = event => { knob.setPointerCapture(event.pointerId); turn(event) }
        knob.onpointermove = event => { if (knob.hasPointerCapture(event.pointerId)) turn(event) }
      }
      dial.addEventListener('keydown', event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        change(event.key === 'ArrowLeft' ? -1 : 1)
      })
      preview()
    }

    const actions = card.createDiv({ cls: 'op-now-actions' })
    const press = (label: string, run: () => Promise<unknown>, solid = false) => {
      const control = textButton(actions, label, () => inFlight(control, run), 'op-now-button' + (solid ? ' op-solid' : ''))
      control.dataset.opFocus = solid ? 'now-main' : 'now-other'
      return control
    }
    if (current.name === 'focus') {
      this.stop = press(t('Discard session', '放弃本次'), () => this.stopFocus())
    } else if (current.name === 'overtime') {
      const timer = current.timer
      actions.addClass('op-overtime-actions')
      const actual = press(t('Record & rest', '记录并休息'), () => this.plugin.act({ type: 'add-overtime', id: timer.id, breakId: crypto.randomUUID() }), true)
      this.overtimeDuration = actual.createSpan({ cls: 'op-choice-time' })
      const options = iconButton(actions, UI_ICONS.expand, t('More recording options', '更多记录方式'), () => {
        const { left, bottom } = options.getBoundingClientRect()
        new Menu().addItem(item => item.setTitle(t('Record only ', '仅记录原定 ') + timer.planned + t(' min & rest', ' 分钟并休息')).onClick(() => {
          void this.plugin.act({ type: 'start-break', id: crypto.randomUUID(), focusId: timer.id })
        })).showAtPosition({ x: left, y: bottom }, options.ownerDocument)
      }, 'op-record-options')
      options.dataset.opFocus = 'now-options'
      options.setAttribute('aria-haspopup', 'menu')
    } else if (resting) {
      const timer = current.timer
      this.stop = press(t('End break', '结束休息'), () => this.plugin.act({ type: 'end-break', id: timer.id }))
    } else if (done && !closed) {
      this.paintClock(minutesText([...moduleStats(state, recordsOn(state, today)).values()].reduce((sum, v) => sum + v.time, 0)), 1, true)
      const start = press(t('Off-plan focus', '临时专注'), () => this.startFocus(null), true)
      start.disabled = !available.length
    } else if (closed) {
      const spent = totals(recordsOn(state, today)).focus
      this.paintClock(minutesText(spent), 0, true)
      actions.createSpan({ cls: 'op-hint', text: t('Total focus today', '今日累计专注') })
      card.addClass('op-now-closed')
    } else {
      const start = press(t('Start', '开始'), () => this.startFocus(), true)
      start.disabled = !available.length
      drawIcon(start.createSpan({ cls: 'op-leading-icon' }), UI_ICONS.start)
      const rest = press(t('Break', '休息'), () => this.plugin.act({ type: 'start-break', id: crypto.randomUUID() }))
      drawIcon(rest.createSpan({ cls: 'op-leading-icon' }), ...CATEGORIES.break.icons)
    }
    const primary = actions.querySelector<HTMLButtonElement>('.op-solid') ?? (resting ? this.stop : null)
    if (primary && !primary.disabled) {
      const pressFace = face.createEl('button', { cls: 'op-dial-press', attr: { type: 'button', tabindex: '-1', 'aria-hidden': 'true' } })
      pressFace.onclick = () => primary.click()
    }
    this.paintTimer(now)
  }

  private nowMenu(state: Plan, today: string): Menu {
    const menu = new Menu()
    const chosen = this.chosen(state, today)
    for (const task of dailyPlan(state, today)) {
      menu.addItem(item => item.setTitle(specificTask(task) ? this.categoryLabel(task) + ' · ' + specificTask(task) : this.categoryLabel(task)).setChecked(task.id === chosen?.id).onClick(() => {
        this.choice = task.id
        this.render()
      }))
    }
    menu.addItem(item => item.setTitle(t('Off-plan module…', '计划外模块…')).setIcon(UI_ICONS.folder).onClick(() => this.pickCategory(async folder => {
      let task = state.tasks.find(row => row.folder === folder && row.completedAt === null)
      if (!task) {
        task = { id: crypto.randomUUID(), title: '', day: today, estimate: null, note: null, folder, completedAt: null }
        if (!await this.plugin.act({ ...task, type: 'add-task' })) return
      }
      this.choice = task.id
      this.render()
    }, undefined, dailyPlan(state, today).map(row => row.folder))))
    menu.addSeparator()
    menu.addItem(item => item.setTitle(t('Other', '其他')).setIcon(UI_ICONS.edit).setChecked(!chosen).onClick(() => {
      this.choice = null
      this.render()
    }))
    return menu
  }

  private paintClock(text: string, progress: number, long = false) {
    this.ring?.style.setProperty('--op-progress', String(Math.max(0, Math.min(1, progress))))
    this.ring?.toggleAttribute('data-empty', progress <= 0)
    if (this.clock && this.clock.textContent !== text) {
      this.clock.setText(text)
      this.clock.toggleClass('op-countdown-long', long || text.length > 5)
    }
  }

  /** The part of the card that moves with the clock. The plugin calls it every second and redraws on a new phase. */
  paintTimer(now: number) {
    if (now >= this.nextDeadlineUpdate) { this.render(); return }
    this.refreshGap?.(now)
    this.resizeCurve?.()
    const state = this.plugin.store?.state
    if (this.runningRow && state?.timer) this.runningRow.setText(clockText(now - state.timer.startedAt))
    if (!state || !this.clock) return
    const current = phase(state, now)
    if (current.name === 'idle') return
    const length = current.endsAt - current.timer.startedAt
    if (current.name === 'focus' || current.name === 'break') {
      this.paintClock(clockText(current.endsAt - now), 1 - (current.endsAt - now) / length)
    } else {
      this.paintClock(overText(now - current.endsAt), 0)
    }
    if (current.name === 'focus' && this.stop) {
      const label = now - current.timer.startedAt >= EARLY_FINISH_MS ? t('Finish & record', '结束并记录') : t('Discard session', '放弃本次')
      this.stop.toggleClass('op-danger', now - current.timer.startedAt < EARLY_FINISH_MS)
      if (this.stop.textContent !== label) this.stop.setText(label)
    }
    if (current.name === 'overtime' && this.overtimeDuration) {
      const minutes = (floorMinute(now) - floorMinute(current.timer.startedAt)) / MINUTE
      const value = minutes + t(' min', ' 分钟')
      if (this.overtimeDuration.textContent !== value) this.overtimeDuration.setText(value)
    }
    if (current.name === 'break-overtime' && this.stop) {
      this.stop.setText(t('End break & record · ', '结束休息并记录 · ') + minutesText(now - current.timer.startedAt))
    }
  }

  private renderHistory(page: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const records = recordsOn(state, day)
    const stats = moduleStats(state, records)
    const sum = totals(records)
    const saved = state.days[day]
    const summary = page.createEl('section', { cls: 'op-panel op-history-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
    const facts = summary.createEl('dl')
    const fact = (name: string, value: string) => {
      const item = facts.createDiv()
      item.createEl('dt', { text: name })
      return item.createEl('dd', { text: value })
    }
    fact(t('Focus time', '专注用时'), minutesText(sum.focus))
    fact(t('Pomodoros', '番茄数'), String(sum.pomodoros))
    fact(t('Break time', '休息用时'), minutesText(sum.rest))
    const manual = records.filter(row => row.planned === null && row.end > row.start)
    fact(t('Manual records', '手动记录'), minutesText(manual.reduce((total, row) => total + row.end - row.start, 0)))
      .createEl('small', { text: String(manual.length) + t(' records', ' 条') })
    const holes = gaps(records, null)
    const gapTime = minutesText(holes.reduce((total, gap) => total + gap.end - gap.start, 0))
    const missing = fact(t('Unrecorded', '未记录'), holes.length ? '' : gapTime)
    if (holes.length) {
      const details = missing.createEl('details')
      details.createEl('summary', { text: gapTime })
      for (const gap of holes) textButton(details, wallClock(gap.start, state.settings) + '–' + wallClock(gap.end, state.settings), () => {
        const link = page.querySelector<HTMLElement>('[data-op-focus="gap-' + gap.start + '"]')
        link?.focus({ preventScroll: true })
        link?.scrollIntoView({ block: 'center' })
      })
    }
    this.renderTimeline(page, state, day, today, now)
    const breakdown = page.createEl('section', { cls: 'op-panel op-history-modules' })
    breakdown.createEl('h2', { text: t('Module breakdown', '模块明细') })
    breakdown.createEl('p', { cls: 'op-hint', text: (saved ? t('Targets are from the saved plan.', '目标取自当天保存的计划。') : t('No plan was saved for this date.', '这一天没有保存计划。')) })
    const folders = new Set([...(saved ?? []).map(row => row.folder), ...stats.keys()])
    if (!folders.size) return
    const table = breakdown.createEl('table')
    const head = table.createEl('thead').createEl('tr')
    for (const label of [t('Module', '模块'), t('Focus time', '专注用时'), t('Target', '目标'), t('Difference', '差额'), t('Pomodoros', '番茄数')]) head.createEl('th', { text: label, attr: { scope: 'col' } })
    const body = table.createEl('tbody')
    const report = (parent: HTMLElement, label: string, time: number, target: number | undefined, count: number) => {
      const row = parent.createEl('tr')
      row.createEl('th', { text: label, attr: { scope: 'row' } })
      const delta = time - (target ?? 0)
      const difference = delta ? (delta > 0 ? '+' : '−') + minutesText(Math.abs(delta)) : t('On target', '已达标')
      for (const text of [minutesText(time), target === undefined ? '—' : minutesText(target), target === undefined ? (saved ? t('Unplanned', '计划外') : '—') : difference, String(count)]) {
        row.createEl('td', { text })
      }
    }
    for (const folder of folders) {
      const task = saved?.find(row => row.folder === folder)
      report(body, this.categoryLabel({ folder }), stats.get(folder)?.time ?? 0, task ? (task.estimate ?? 0) * MINUTE : undefined, stats.get(folder)?.pomodoros ?? 0)
    }
    report(table.createEl('tfoot'), t('Total', '合计'), sum.focus, saved?.reduce((total, row) => total + (row.estimate ?? 0) * MINUTE, 0), sum.pomodoros)
  }

  // --- Later --------------------------------------------------------------------------------------------------------

  openLater() {
    this.later = true
    this.render()
    this.contentEl.querySelector<HTMLInputElement>('[data-op-focus="later-add"]')?.focus()
  }

  private noteList(parent: HTMLElement, state: Plan) {
    const notes = state.later.filter(note => note.state === 'open')
    if (!notes.length) parent.createEl('p', { cls: 'op-hint', text: t('Nothing saved for later.', '稍后清单为空。') })
    const list = notes.length ? parent.createEl('ul', { cls: 'op-later-list' }) : undefined
    for (const note of notes) {
      const row = list!.createEl('li')
      row.createSpan({ text: note.text })
      for (const value of ['done', 'dropped'] as const) {
        textButton(row, value === 'done' ? t('Done', '完成') : t('Delete', '删除'), async () => {
          if (await this.plugin.act({ type: 'park-state', id: note.id, expected: 'open', value })) {
            this.undoNote = { id: note.id, expected: value }; this.render()
          }
        }, value === 'dropped' ? 'op-danger' : undefined)
      }
    }
    const receipt = this.undoNote
    if (receipt && state.later.some(note => note.id === receipt.id && note.state === receipt.expected)) {
      textButton(parent, t('Undo', '撤销'), async () => {
        if (await this.plugin.act({ type: 'park-state', ...receipt, value: 'open' })) { this.undoNote = undefined; this.render() }
      })
    }
  }

  private renderLater(page: HTMLElement, state: Plan) {
    const panel = page.querySelector<HTMLElement>('.op-toolbar')!.createEl('section', { cls: 'op-panel op-later' })
    const toggle = page.querySelector<HTMLElement>('.op-later-toggle')!
    toggle.id ||= crypto.randomUUID()
    panel.setAttribute('aria-labelledby', toggle.id)
    const form = panel.createEl('form', { cls: 'op-later-form' })
    const input = form.createEl('input', { attr: { type: 'text', maxlength: 300, placeholder: t('Save a thought for later', '记下稍后处理的想法'), 'aria-label': t('Later note', '稍后速记') } })
    input.dataset.opFocus = 'later-add'
    input.value = this.laterText
    const add = form.createEl('button', { cls: 'mod-cta', text: t('Add', '添加'), attr: { type: 'submit' } })
    add.disabled = !input.value.trim()
    input.oninput = () => {
      this.laterText = input.value
      add.disabled = !input.value.trim()
    }
    form.onsubmit = async event => {
      event.preventDefault()
      if (!input.isConnected || !input.value.trim() || input.disabled) return
      input.disabled = add.disabled = true
      if (await this.plugin.act({ type: 'park', id: crypto.randomUUID(), text: input.value })) { this.laterText = ''; this.openLater() }
      else { input.disabled = false; add.disabled = !input.value.trim() }
    }
    const dismiss = () => { this.later = false; this.render(); this.contentEl.querySelector<HTMLElement>('[data-op-focus="later"]')?.focus() }
    iconButton(form, UI_ICONS.close, t('Close Later', '关闭稍后'), dismiss)
    panel.onkeydown = event => { if (event.key === 'Escape') dismiss() }
    this.noteList(panel, state)
  }

  private renderNotices(page: HTMLElement, state: Plan, day: string, now: number) {
    const records = recordsOn(state, day)
    const yesterday = shiftDay(day, -1)
    const prior = recordsOn(state, yesterday)
    const hidden = (key: string) => this.hidden.has(key) || this.app.loadLocalStorage('open-pomodoro:' + key) === true
    const notice = (key: string, text: string, label: string, run: () => void) => {
      if (hidden(key)) return
      const panel = page.createDiv({ cls: 'op-panel op-notice' })
      panel.createSpan({ text })
      textButton(panel, label, run)
      iconButton(panel, UI_ICONS.close, t('Dismiss', '收起'), () => {
        this.hidden.add(key); this.app.saveLocalStorage('open-pomodoro:' + key, true); this.render()
      })
    }
    if (!records.some(record => record.kind === 'focus') && !state.timer && (totals(prior).focus || totals(prior).pomodoros)) {
      const plan = state.days[yesterday] ?? []
      const sum = totals(prior)
      const facts = [t('Yesterday', '昨天'), minutesText(sum.focus) + ' / ' + minutesText(plan.reduce((sum, row) => sum + (row.estimate ?? 0), 0) * MINUTE),
        sum.pomodoros + t(' pomodoros', ' 个番茄'),
        minutesText(gaps(prior, null).reduce((sum, gap) => sum + gap.end - gap.start, 0)) + t(' unrecorded', ' 未记录'),
        t('Later ', '稍后 ') + state.later.filter(note => note.state === 'open').length]
      notice('recap-' + yesterday, facts.join(' · '), t('Open day review', '查看昨日回顾'), () => this.show(yesterday))
    }
    const gap = gaps(records, null).reverse().find(gap => gap.end - gap.start > 15 * MINUTE && now - gap.end <= 180 * MINUTE)
    if (gap && now < (dayDeadline(state, day) ?? Infinity)) {
      notice('gap-' + gap.start, wallClock(gap.start, state.settings) + '–' + wallClock(gap.end, state.settings) + t(' unrecorded', ' 未记录'), t('View gap', '查看空档'), () => {
        const button = page.querySelector<HTMLElement>('[data-op-focus="gap-' + gap.start + '"]')
        button?.focus({ preventScroll: true })
        button?.scrollIntoView({ block: 'center' })
      })
    }
  }

  // --- Timeline -----------------------------------------------------------------------------------------------------

  private renderTimeline(page: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const { settings } = state
    const records = recordsOn(state, day)
    const sum = totals(records)
    const panel = page.createEl('section', { cls: 'op-panel op-timeline', attr: { 'aria-label': t('Timeline', '时间线') } })
    const heading = panel.createDiv({ cls: 'op-timeline-heading' })
    heading.createEl('h2', { text: t('Timeline', '时间线') })
    if (day <= today) {
      const add = heading.createEl('button', { cls: 'op-add-record', attr: { type: 'button' } })
      drawIcon(add.createSpan({ cls: 'op-button-icon' }), UI_ICONS.add)
      add.createSpan({ text: t('Add record', '补录记录') })
      add.dataset.opFocus = 'add-record'
      add.addEventListener('click', () => this.addRecord())
      add.setAttribute('aria-expanded', String(this.editor?.key === 'new'))
    }
    if (this.editor?.key === 'new') panel.append(this.editor.element)
    const legend = panel.createDiv({ cls: 'op-legend' })
    const entry = (cls: string, name: string, value: string, note?: string) => {
      const item = legend.createSpan({ cls: 'op-legend-item ' + cls })
      item.createSpan({ text: name })
      item.createEl('strong', { text: value })
      if (note) item.createSpan({ text: note, cls: 'op-legend-note' })
    }
    entry('op-legend-focus', t('Cumulative focus', '累计专注'), minutesText(sum.focus))
    const sleep = sleepOn(state, day)
    const awakeEnd = day === today ? now : sleepOn(state, shiftDay(day, 1))?.start
    if (sleep && awakeEnd !== undefined && awakeEnd > sleep.end) {
      const elapsed = awakeEnd - sleep.end
      const focus = state.records.reduce((sum, record) => record.kind === 'focus'
        ? sum + Math.max(0, Math.min(awakeEnd, record.end) - Math.max(sleep.end, record.start)) : sum, 0)
      legend.createSpan({ cls: 'op-hint', text: t('Awake time in focus ', '清醒时段专注占比 ') + Math.round(100 * focus / elapsed) + '%' })
    }
    const best = day === today ? bestDay(state, day) : null
    if (best && day <= today) entry('op-legend-best', t('Personal best', '历史最佳'), minutesText(best.focus), '· ' + dayText(best.day))
    const goal = (day === today ? settings.goalHours : state.goalHoursByDay[day] ?? 0) * 60 * MINUTE
    if (goal) {
      entry('op-legend-goal', t('Daily focus goal', '每日专注目标'), minutesText(goal), sum.focus >= goal ? t('· reached', '· 已达成') : day === today ? '· ' + minutesText(goal - sum.focus) + t(' left', ' 剩余') : undefined)
    }
    const revealGap = (start: number) => {
      this.shortGaps = true
      this.render()
      return this.contentEl.querySelector<HTMLElement>(`[data-op-focus="gap-${start}"]`)?.closest<HTMLElement>('.op-record') ?? null
    }
    const curve = day === today || records.length
      ? renderFocusCurve(panel.createDiv(), state, day, records, goal, best?.day ?? null, day === today ? now : null, revealGap)
      : undefined
    if (curve) this.resizeCurve = () => curve.refresh(day === today ? Date.now() : null)
    if (!sum.focus) panel.createDiv({ cls: 'op-hint', text: t('No completed focus for this day.', '这一天还没有已完成的专注记录。') })

    const list = panel.createEl('ol', { cls: 'op-records' })
    const linkRecord = (record: DailyRecord, pinnedSleep = false) => {
      const row = this.renderRecord(list, state, record, pinnedSleep)
      curve?.linkRow(record, row, row.querySelector('.op-record-title')!.textContent ?? '')
    }
    if (sleep) linkRecord({ ...sleep, source: sleep }, true)
    else {
      const row = list.createEl('li', { cls: 'op-record op-sleep-prompt' })
      const edit = () => addSleep(this.app, day, settings, (start, end) =>
        this.plugin.run({ type: 'add-sleep', id: crypto.randomUUID(), day, start, end }))
      row.addEventListener('dblclick', edit)
      const meta = row.createSpan({ cls: 'op-record-meta' })
      meta.createSpan({ cls: 'op-record-time', text: t('To fill in', '待填写') })
      drawIcon(row.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } }), ...recordIcons({ kind: 'other', type: 'sleep' }))
      row.createSpan({ cls: 'op-record-title', text: typeName('sleep') })
      iconButton(row, UI_ICONS.edit, t('Edit sleep', '填写睡眠'), edit).dataset.opFocus = 'sleep-' + day
    }
    const until = day === today ? floorMinute(state.timer ? state.timer.startedAt : now) : null
    const awakeStart = sleep ? Math.max(sleep.end, dayStart(day, settings)) : null
    const spans = awakeStart !== null && awakeStart < (records[0]?.start ?? until ?? awakeStart)
      ? [{ ...sleep!, start: awakeStart, end: awakeStart }, ...records] : records
    const liveStart = day === today && !state.timer
      ? spans.reduce<number | null>((last, span) => Math.max(last ?? span.end, span.end), awakeStart) : null
    const allGaps = gaps(spans, liveStart === null ? until : null, MINUTE)
    const unrecorded = t('Unrecorded', '未记录')
    const rows = [...records.map(record => ({ record, start: record.start })), ...allGaps.map(gap => ({ gap, start: gap.start }))].sort((a, b) => a.start - b.start)
    for (const row of rows) {
      if ('gap' in row) {
        if (!this.shortGaps && row.gap.end - row.start < 5 * MINUTE) {
          curve?.linkRow(row.gap, null, t('Unrecorded · short gap', '未记录 · 短空档'))
          continue
        }
        const gapRow = this.renderGap(list, state, row.gap).row
        curve?.linkRow(row.gap, gapRow, unrecorded)
      } else if (row.record.id !== sleep?.id && row.record.end > row.record.start) linkRecord(row.record)
      if (this.editor && this.editor.key === ('gap' in row ? 'gap-' + row.start : row.record.id)) list.createEl('li').append(this.editor.element)
    }
    if (day === today && state.timer) {
      const running = list.createEl('li', { cls: 'op-record', attr: { 'data-kind': state.timer.kind } })
      const meta = running.createSpan({ cls: 'op-record-meta' })
      meta.createSpan({ cls: 'op-record-time', text: wallClock(state.timer.startedAt, settings) + '–' + t('Now', '现在') })
      this.runningRow = meta.createSpan({ cls: 'op-record-length', text: clockText(now - state.timer.startedAt) })
      const icon = running.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } })
      drawIcon(icon, ...CATEGORIES[state.timer.kind].icons)
      const subject = running.createSpan({ cls: 'op-record-title' })
      const timer = state.timer
      this.recordSubject(subject, state, { ...timer, start: timer.startedAt, type: null,
        title: timer.kind === 'focus' ? timer.title : '', taskId: timer.kind === 'focus' ? timer.taskId : null })
      const status = state.timer.kind === 'focus'
        ? t('Focusing · counts when finished', '专注中 · 结束后计入累计') : t('On break · not yet saved', '休息中 · 尚未保存')
      curve?.linkRow({ start: timer.startedAt, end: null }, running, subject.textContent + ' · ' + status)
      subject.createSpan({ cls: 'op-running-status', text: status })
    }
    const shortInside = allGaps.some(gap => gap.end - gap.start < 5 * MINUTE)
    const toggleRow = list.createEl('li')
    const toggle = textButton(toggleRow, this.shortGaps ? t('Hide short gaps', '隐藏短空档') : t('Show short gaps', '显示短空档'), () => { this.shortGaps = !this.shortGaps; this.render() })
    toggle.setAttribute('aria-pressed', String(this.shortGaps))
    toggle.dataset.opFocus = 'short-gaps'
    toggleRow.hidden = !shortInside
    if (liveStart !== null) {
      const currentEnd = () => Math.min(floorMinute(Date.now()), dayEnd(day, settings))
      const live = this.renderGap(list, state, { start: liveStart, end: currentEnd() }, currentEnd)
      curve?.linkRow({ start: liveStart, end: null }, live.row, unrecorded)
      toggleRow.before(live.row)
      if (this.editor?.key === 'gap-' + liveStart) {
        const slot = list.createEl('li')
        slot.append(this.editor.element)
        toggleRow.before(slot)
      }
      let lastMinute: number | undefined
      this.refreshGap = stamp => {
        const end = floorMinute(stamp)
        if (lastMinute === end) return
        lastMinute = end
        const length = end - liveStart
        live.row.hidden = length < (this.shortGaps ? MINUTE : 5 * MINUTE)
        toggleRow.hidden = !shortInside && !(length >= MINUTE && length < 5 * MINUTE)
        live.update(end)
      }
      this.refreshGap(now)
    }
    if (this.editor && !panel.contains(this.editor.element)) list.createEl('li').append(this.editor.element)
    if (day > today && !rows.length) {
      panel.createEl('p', { cls: 'op-empty', text: t('Nothing is recorded on a day that has not begun.', '这一天还没有开始。') })
    }
  }

  private recordSubject(parent: HTMLElement, state: Plan,
    record: Pick<TimeRecord, 'id' | 'kind' | 'type' | 'title' | 'comment' | 'folder' | 'taskId' | 'note' | 'start'>, pinnedSleep = false) {
    parent.createSpan({ text: pinnedSleep ? typeName('sleep') : CATEGORIES[record.kind].name })
    const part = (text: string, separator = ' · ', path?: string | null) => {
      if (!text) return
      parent.createSpan({ cls: 'op-record-separator', text: separator })
      if (path && this.app.vault.getAbstractFileByPath(path)) this.noteLink(parent, path, 'record-note-' + record.id, false, text)
      else parent.createSpan({ cls: 'op-record-detail', text, attr: path ? { title: path } : {} })
    }
    if (record.kind === 'focus') {
      const { folder, note } = recordContext(state, record)
      const legacyType = record.type && record.type !== 'pomodoro' ? typeName(record.type) : ''
      part(folder ? displayCategory({ folder }) : legacyType || CATEGORIES.other.name)
      if (folder && legacyType) part(legacyType)
      const task = record.title || note?.split('/').at(-1)?.replace(/\.md$/i, '') || ''
      if (task && (note || task !== displayCategory({ folder }))) part(task, ' › ', note)
      part(record.comment ?? '')
    } else {
      if (record.kind === 'other' && !pinnedSleep && record.type !== 'other') part(typeName(record.type))
      part(record.title)
    }
  }

  private renderRecord(list: HTMLElement, state: Plan, record: DailyRecord, pinnedSleep = false) {
    const { settings } = state
    const row = list.createEl('li', { cls: 'op-record', attr: { 'data-kind': record.kind } })
    const edit = () => this.openRecordEditor(this.plugin.store?.state ?? state, record.source, record.id, record.source)
    row.addEventListener('dblclick', edit)
    const meta = row.createSpan({ cls: 'op-record-meta' })
    const range = meta.createSpan({ cls: 'op-record-time' })
    const duration = meta.createSpan({ cls: 'op-record-length', text: minutesText(record.end - record.start) })
    for (const side of ['start', 'end'] as const) {
      if (side === 'end') range.appendText('–')
      const edge = range.createSpan({ text: wallClock(record[side], settings) })
      if (record[side] !== record.source[side]) continue
      edge.addClass('op-scrub')
      edge.title = t('Drag up or down to adjust time', '上下拖动以调整时间')
      let drag: { y: number; value: number } | undefined
      edge.onpointerdown = event => {
        if (event.button !== 0) return
        drag = { y: event.clientY, value: record[side] }; edge.setPointerCapture(event.pointerId)
      }
      edge.onpointermove = event => {
        if (!drag) return
        const offset = Math.round((event.clientY - drag.y) / 6) * MINUTE
        const value = record[side] + offset
        drag.value = side === 'start' ? Math.min(value, record.end - MINUTE) : Math.max(record.start + MINUTE, Math.min(value, floorMinute(Date.now())))
        edge.setText(wallClock(drag.value, settings))
        duration.setText(minutesText(side === 'start' ? record.end - drag.value : drag.value - record.start))
      }
      edge.onpointercancel = () => { drag = undefined; this.render() }
      edge.onpointerup = async () => {
        const value = drag?.value; drag = undefined
        if (value === undefined || value === record[side]) return
        if (!await this.plugin.act({ type: 'edit-record', id: record.id, expected: record.source, record: { ...record.source, [side]: value } })) this.render()
      }
    }
    const icon = row.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } })
    drawIcon(icon, ...recordIcons(record))
    this.recordSubject(row.createSpan({ cls: 'op-record-title' }), state, record.source, pinnedSleep)
    iconButton(row, UI_ICONS.edit, t('Edit record · ', '编辑记录 · ') + wallClock(record.start, settings) + ' · ' + recordTitle(record), edit).dataset.opFocus = 'record-' + record.id
    return row
  }

  private renderGapActions(parent: HTMLElement, state: Plan, gap: { start: number; end: number },
    done: (id: string, merged: boolean, range: typeof gap) => void, mergeOnly = false) {
    if (!mergeOnly) {
      const picks = parent.createDiv({ cls: 'op-gap-options', attr: { role: 'group', 'aria-label': t('Log directly as', '直接记为') } })
      picks.createSpan({ cls: 'op-hint', text: t('Log directly as', '直接记为') })
      for (const type of QUICK_TYPES) {
        const button = textButton(picks, typeName(type), () => inFlight(button, async () => {
          const id = crypto.randomUUID()
          if (await this.plugin.act({ type: 'add-record', id,
            record: { start: gap.start, end: gap.end, kind: 'other', type, title: '', taskId: null } })) done(id, false, gap)
        }))
      }
    }
    for (const adjacent of state.records) {
      if (adjacent.kind !== 'break' && adjacent.planned !== null) continue
      const previous = adjacent.end === gap.start
      if (!previous && adjacent.start !== gap.end) continue
      const label = previous ? t('Merge into previous · ', '并入上一段 · ') : t('Merge into next · ', '并入下一段 · ')
      const button = textButton(parent, label + recordTitle(adjacent), () => inFlight(button, async () => {
        if (await this.plugin.act({ type: 'edit-record', id: adjacent.id, expected: adjacent,
          record: { ...adjacent, ...(previous ? { end: gap.end } : { start: gap.start }) } })) done(adjacent.id, true, gap)
      }), 'op-gap-merge')
    }
  }

  private renderGap(list: HTMLElement, state: Plan, gap: { start: number; end: number }, endAtClick = () => gap.end) {
    const { settings } = state
    const row = list.createEl('li', { cls: 'op-record op-record-gap' })
    const meta = row.createSpan({ cls: 'op-record-meta' })
    const time = meta.createSpan({ cls: 'op-record-time' })
    const duration = meta.createSpan({ cls: 'op-record-length' })
    drawIcon(row.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } }), ...GAP_ICONS)
    row.createSpan({ cls: 'op-record-title', text: t('Unrecorded', '未记录') })
    const add = textButton(row, t('Log time', '补录'), () => this.addRecord({ start: gap.start, end: endAtClick(), kind: 'other' }))
    const update = (end: number) => {
      const range = wallClock(gap.start, settings) + '–' + wallClock(end, settings)
      time.setText(range)
      duration.setText(minutesText(Math.max(0, end - gap.start)))
      add.setAttribute('aria-label', t('Log time · ', '补录时段 · ') + range)
    }
    update(gap.end)
    add.dataset.opFocus = 'gap-' + gap.start
    add.setAttribute('aria-expanded', String(this.editor?.key === add.dataset.opFocus))
    return { row, update }
  }
}
