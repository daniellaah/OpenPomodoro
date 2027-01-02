import { DailyReflection } from './daily-reflection.ts'
import { openTaskReference, openNote } from './open-reference.ts'
import { assignmentGroups, assignmentKey, hasPlanItem, inPlanOrder, type TaskAssignment } from './plan-list.ts'
import { linkText, partText, pathsOf } from './task-content.ts'
import type { OpenModuleMenu } from './record-fields.ts'
import { DailyPlanList } from './daily-plan-list.ts'
import { dayText, longDay, locale, t } from './locale.ts'
import { renderHistoryModules, renderHistoryTasks } from './history-modules.ts'
import { renderHistoryWeek } from './history-week.ts'
import { openHistoryCalendar } from './history-calendar.ts'
import { type App, type HoverParent, type HoverPopover, ItemView, Menu, Notice, Scope, TFolder, type WorkspaceLeaf } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { timerFace, drawTimerFace } from './timer-face.ts'
import tomatoArtwork from './tomato.svg'
import { recordedPeriod } from './chart-range.ts'
import { focusAverages, type FocusAverages, dayShape } from './day-shape.ts'
import { registerAverageTooltipDismissal, renderHistoryHeadline, renderTodaySummary } from './focus-summary.ts'
import { renderFocusCurve } from './focus-curve.ts'
import { addSleep, confirm, extendLabel, promptDeadline, renderRecordForm, promptFocusTasks } from './modals.ts'
import {
  accountedSpans, availableFocusMinutes, BREAK_OPTIONS, EARLY_FINISH_MS, MAX_RECORD_MS, MINUTE, suggestRecordRange, dayLocked, extensionWindow, floorMinute, dayDeadline, focusOpensAt, dayGaps, gapLabelDefaults, phase,
  LATER_TEXT_LIMIT, isManualRecord, recordsOn, shiftDay, sleepOn, dailyPlan, hasFocusBudget, suggestedModule, moduleCompletion, totals, wallClock, activePlanDay, nearestRecordedDay, timerDay,
  planModuleKey, planModuleForFocus, recordDay, recordLinkedItems, type LaterNote, type Timer, type TimeRecord, type DailyRecord, type Plan, type RecordKind, type RecordLink, type Task,
} from './model.ts'
import { activityNames, CATEGORIES, GAP_ICONS, UI_ICONS, recordIcons, recordTitle, sessionTitle, typeName } from './catalog.ts'
import { clockText, dayClock, intervalRange, displayCategory, planTaskLabel, displayFileTitle, drawIcon, iconButton, inFlight, intervalText, minutesText, overText, runUiAction, textButton } from './ui.ts'
import { drawDialReading, type DialReading } from './dial-reading.ts'
import { closeMotion, isClosing, motionAllowed, openMotion, popMotion } from './motion.ts'
import { TOMATO_ICON } from './tomato-icon.ts'

export const VIEW_TYPE = 'open-pomodoro-plan'

function planDuration(rows: Task[]) {
  return rows.reduce((total, row) => total + (row.estimate ?? 0) * MINUTE, 0)
}

function recordCaption(parent: HTMLElement, kind: RecordKind, activity = '', note = '') {
  const caption = parent.createSpan({ cls: 'op-record-caption' })
  caption.createSpan({ cls: 'op-time-kind', text: CATEGORIES[kind].name })
  if (activity) {
    caption.createSpan({ cls: 'op-record-separator', text: ' · ' })
    caption.createSpan({ cls: 'op-activity-name', text: activity })
  }
  if (note) {
    caption.createSpan({ cls: 'op-record-separator', text: ' · ' })
    caption.createSpan({ cls: 'op-caption-note', text: note })
  }
  return caption
}

function queueEnded() { return t('Queue finished', '今日队列已结束') }

function focusCategory(app: App, folder?: string | null, activity?: string, legacyType = '') {
  return folder ? displayCategory(app, { folder }) : activity || legacyType || CATEGORIES.other.name
}

/** The running row's duration chip shows the length like any other row ("20m"); the clock already says "–now". */
function runningDuration(timer: Timer, now: number) {
  return minutesText(Math.max(0, now - timer.startedAt))
}

function linkedPathLabel(path: string, folder: boolean) {
  const name = path.split('/').at(-1)?.replace(/\.md$/i, '') || path
  return folder ? name : displayFileTitle(name)
}

function focusHeading(record: Pick<TimeRecord, 'title' | 'folder' | 'note' | 'additionalTasks'>, category: string,
  links: Map<string, RecordLink>, isFolder: (path: string) => boolean) {
  if (record.additionalTasks?.length) return category
  const title = record.title.trim()
  const note = record.note ? linkedPathLabel(record.note, isFolder(record.note)) : ''
  if (!record.folder && title && title !== category && title !== note) return title

  const [only] = links.values()
  if (links.size === 1 && 'path' in only && /\.md$/i.test(only.path) && !isFolder(only.path)) {
    return linkedPathLabel(only.path, false)
  }
  return category
}

type PreviewItem = { title: string; path?: string }

type FocusDetail = (RecordLink | { title: string; includeInChart: boolean }) & { tasks: Pick<TimeRecord, 'title' | 'comment'>[] }

function focusDetails(record: Pick<TimeRecord, 'title' | 'note' | 'comment' | 'additionalTasks' | 'links'>, category: string) {
  const items: FocusDetail[] = []
  const byPath = new Map<string, FocusDetail>()
  const addPath = (path: string) => {
    let item = byPath.get(path)
    if (!item) {
      item = { path, tasks: [] }
      byPath.set(path, item)
      items.push(item)
    }
    return item
  }
  for (const task of [record, ...(record.additionalTasks ?? [])]) {
    if (task.note) {
      addPath(task.note).tasks.push(task)
    } else {
      const title = task.title || category
      const includeInChart = !!task.comment || title !== category
      if (includeInChart || (record.additionalTasks?.length && task.title)) {
        items.push({ title, includeInChart, tasks: [task] })
      }
    }
  }
  for (const link of record.links ?? []) {
    if ('path' in link) addPath(link.path)
    else items.push({ ...link, tasks: [] })
  }
  return items
}

/**
 * Open and close a record's details by the shared motion (see motion.ts). The chevron turns over the same time.
 */
function expandDetails(summary: HTMLElement, body: HTMLElement) {
  const details = summary.parentElement as HTMLDetailsElement
  summary.addEventListener('click', event => {
    if (!motionAllowed(body)) return
    event.preventDefault()
    if (details.open && !details.hasClass('op-disclosure-closing')) {
      details.addClass('op-disclosure-closing')
      void closeMotion(body, () => {
        details.removeClass('op-disclosure-closing')
        details.open = false
      })
      return
    }
    details.removeClass('op-disclosure-closing')
    details.open = true
    openMotion(body, 0, details)
  })
}

/** Settles at the click that ends the current press (or soon after, if none comes), so a redraw cannot swallow it. */
function afterClick(doc: Document) {
  return new Promise<void>(resolve => {
    const controller = new AbortController()
    const { signal } = controller
    const win = doc.defaultView!
    const run = () => { controller.abort(); resolve() }
    doc.addEventListener('click', run, { signal })
    // A held press can last arbitrarily long. Only start the no-click fallback on release.
    doc.addEventListener('pointerup', () => win.setTimeout(run, 500), { signal, capture: true, once: true })
    doc.addEventListener('pointercancel', run, { signal, capture: true })
    win.addEventListener('blur', run, { signal })
  })
}

// Editors and prompts occupy their own list items between the saved records.
const timelineItem = '.op-records > li'

function timelineItemAtPaneTop(pane: HTMLElement, bounds: DOMRect) {
  const hit = pane.ownerDocument.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 1)
  return hit?.closest<HTMLElement>(timelineItem)
}

/** A wrapped list can grow by several screens while the pane keeps its old scrollTop. */
function preserveTimelinePosition(pane: HTMLElement, list: HTMLElement) {
  let width = list.getBoundingClientRect().width
  let anchor: HTMLElement | undefined
  let offset = 0

  const remember = () => {
    // A scroll event caused by reflow can arrive before ResizeObserver restores the old anchor.
    if (list.getBoundingClientRect().width !== width) return
    const bounds = pane.getBoundingClientRect()
    const active = pane.ownerDocument.activeElement
    const focus = active?.getBoundingClientRect()
    const focusedItem = focus && focus.top < bounds.bottom && focus.bottom > bounds.top
      ? active?.closest<HTMLElement>(timelineItem) : null
    const item = focusedItem && list.contains(focusedItem) ? focusedItem : timelineItemAtPaneTop(pane, bounds)
    anchor = item && list.contains(item) ? item : undefined
    if (anchor) offset = anchor.getBoundingClientRect().top - bounds.top
  }
  const observer = new ResizeObserver(() => {
    const nextWidth = list.getBoundingClientRect().width
    if (!nextWidth) return
    if (width !== nextWidth && anchor) {
      pane.scrollTop += anchor.getBoundingClientRect().top - pane.getBoundingClientRect().top - offset
    }
    width = nextWidth
    remember()
  })
  observer.observe(list)
  pane.addEventListener('scroll', remember, { passive: true })
  pane.addEventListener('focusin', remember)
  pane.addEventListener('focusout', remember)
  return () => {
    observer.disconnect()
    pane.removeEventListener('scroll', remember)
    pane.removeEventListener('focusin', remember)
    pane.removeEventListener('focusout', remember)
  }
}

const scrollPanes = ['.op-later-body', '.op-history-modules']
type Kept = {
  active: HTMLElement | SVGElement | null
  selection?: [start: number, end: number, direction: 'forward' | 'backward' | 'none']
  page: number
  row?: { key: string; offset: number }
  panes: { selector: string; top: number; left: number }[]
  openHistoryDisclosures: string[]
}
type GapRange = { start: number; end: number }

function gapDuration(gaps: GapRange[]) {
  return gaps.reduce((sum, gap) => sum + gap.end - gap.start, 0)
}

function gapKey(day: string, gap: GapRange) {
  return [day, gap.start, gap.end].join('/')
}

type MergeSide = 'previous' | 'next'
type LaterReceipt = { id: string; expected: LaterNote['state'] }

function mergeLabel(app: App, side: MergeSide, record?: TimeRecord) {
  const action = side === 'previous' ? t('Merge into previous', '并入上一段') : t('Merge into next', '并入下一段')
  return record ? action + ' · ' + recordTitle(app, record) : action
}

function mergedRange(record: TimeRecord, side: MergeSide, gap: GapRange) {
  if (gap.end <= gap.start) return
  const start = side === 'previous' ? record.start : gap.start
  const end = side === 'previous' ? gap.end : record.end
  if ((side === 'previous' ? record.end !== gap.start : record.start !== gap.end) || end - start > MAX_RECORD_MS) return
  return { start, end }
}

export class PlannerView extends ItemView implements HoverParent {
  hoverPopover: HoverPopover | null = null
  private readonly plugin: OpenPomodoro
  /** The day on show; null follows today. */
  private day: string | null = null
  reflection?: DailyReflection
  private historyWeekEnd?: string
  private focusThought = ''
  private nextModule?: { day: string; id: string }
  private nextFocusMinutes?: number
  private nextDeadlineUpdate = Infinity
  private later = false
  private planList: DailyPlanList
  private historyDetail?: 'plan' | 'timeline'
  private addingHistoryModule = false
  private laterText = ''
  private laterEditor?: { id: string; element: HTMLElement }
  private undoNote?: LaterReceipt
  private pendingLater = new Map<string, LaterReceipt | null>()
  private deferredFocus?: { target: HTMLElement | SVGElement; selection: Kept['selection']; cancel: () => void }
  private expandedGap?: { key: string; types: string[] }
  private readonly pendingGapWrites = new Set<string>()
  private editor?: { day: string; key: string; start: number; element: HTMLElement; close: () => void; dirty: () => boolean; leave: () => Promise<boolean>; refreshLabels: () => void }
  private expandedRecords = new Set<string>()
  private chartRange: 'recorded' | 'full' = 'recorded'
  private updateSummary?: (now: number) => void
  private resizeCurve?: () => void
  private stopTimelineTracking?: () => void
  private ring?: SVGCircleElement
  private knob?: SVGCircleElement
  private clock?: HTMLElement
  private lastReading?: DialReading
  private stop?: HTMLButtonElement
  private discard?: HTMLButtonElement
  private runningMarker?: HTMLElement

  constructor(leaf: WorkspaceLeaf, plugin: OpenPomodoro) {
    super(leaf)
    this.plugin = plugin
    this.planList = new DailyPlanList(plugin, this.contentEl, () => this.render(), () => {
      this.later = false
      this.render()
    }, (path, event, heading) => openTaskReference(this.app, path, event, heading),
    (day, module, item) => void this.startFocus({ day, id: module.id, item }))
    this.scope = new Scope(this.app.scope)
    // Cmd/Ctrl+Z undoes the latest removal from the plan while its prompt shows; text fields keep their own undo.
    this.scope.register(['Mod'], 'z', event => {
      const target = this.contentEl.ownerDocument.activeElement
      if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]')) return
      if (this.planList.undoLatest()) { event.preventDefault(); return false }
    })
    for (const key of ['ArrowUp', 'ArrowDown']) {
      this.scope.register([], key, event => {
        const target = this.contentEl.ownerDocument.activeElement
        if (!target?.matches('.op-grip') || !this.contentEl.contains(target)) return
        const handled = this.planList.move(target, key === 'ArrowUp' ? -1 : 1)
        if (handled) { event.preventDefault(); return false }
      })
    }
  }

  getViewType() { return VIEW_TYPE }
  getDisplayText() { return 'OpenPomodoro' }
  getIcon() { return TOMATO_ICON }
  async onOpen() {
    this.register(registerAverageTooltipDismissal(this.contentEl))
    const overlay = '.menu, .modal-container, .suggestion-container, .tooltip, .op-curve-tooltip'
    // A press anywhere outside an open part of the timeline closes it: record details fold (with their chevron's motion),
    // the record form closes, the gap's suggested labels collapse and the Later panel shuts. Menus, dialogs, pickers and
    // tooltips opened from them don't count, nor does the pane's own scrollbar.
    const onPress = (event: PointerEvent) => {
      this.planList.holdMinuteRefresh(event, () => afterClick(this.contentEl.doc))
      const target = event.target as Node | null
      if (!target?.instanceOf(Element) || target.closest(overlay)) return
      // The pane's empty margins count as outside; only its scrollbar doesn't.
      if (target.instanceOf(HTMLElement) && /auto|scroll/.test(target.win.getComputedStyle(target).overflow)) {
        const box = target.getBoundingClientRect()
        if (event.clientX >= box.left + target.clientLeft + target.clientWidth
          || event.clientY >= box.top + target.clientTop + target.clientHeight) return
      }
      const row = target.closest('.op-record')
      // Whatever folds or closes waits for the click to land: folding a record or closing a form above the pointer
      // would otherwise move the pressed button away before the click arrives. A press inside the open form leaves
      // the rows around it alone.
      const doc = this.contentEl.doc
      if (!this.contentEl.contains(target.closest('.op-child-add'))) this.planList.dismissTaskEntry?.(afterClick(doc))
      const inForm = !!target.closest('.op-record-form') || !!this.editor?.element.contains(target)
      const folding = inForm ? [] : Array.from(this.contentEl.querySelectorAll<HTMLDetailsElement>('.op-record-disclosure[open]:not(.op-disclosure-closing)'))
        .filter(details => !row || details.closest('.op-record') !== row)
      if (folding.length) void afterClick(doc).then(() => {
        for (const details of folding) if (details.isConnected && details.open && !details.hasClass('op-disclosure-closing')) details.querySelector('summary')?.click()
      })
      // The form's own trigger toggles it on click, so a press there is left to that click. A form with unsaved
      // changes stays open: only Cancel, Escape or its trigger discards them.
      const editor = this.editor
      if (editor && !editor.dirty() && editor.element.isConnected && !editor.element.contains(target) && !target.closest('.op-record-form')) {
        const trigger = target.closest<HTMLElement>('[data-op-focus]')?.dataset.opFocus
        if (trigger !== editor.key && trigger !== 'add-record' && !(editor.key.startsWith('gap-') && trigger === editor.key)) {
          void afterClick(doc).then(() => { if (this.editor === editor) editor.close() })
        }
      }
      if (this.expandedGap) {
        const open = this.contentEl.querySelector('.op-gap-actions')?.closest('.op-record-gap')
        if (!open || !open.contains(target)) this.collapseGap(afterClick(this.contentEl.doc))
      }
      if (this.later && !target.closest('.op-later, .op-later-toggle')) this.closeLater()
    }
    // Keep dismissal local to this planner's window when a leaf moves to a popout.
    const bind = (doc: Document) => {
      const controller = new AbortController()
      doc.addEventListener('pointerdown', onPress, { signal: controller.signal })
      return controller
    }
    let listeners = bind(this.contentEl.doc)
    this.register(this.contentEl.onWindowMigrated(win => {
      listeners.abort()
      listeners = bind(win.document)
    }))
    this.register(() => listeners.abort())
    this.render()
  }
  onResize() { this.resizeCurve?.() }
  async onClose() {
    this.deferredFocus?.cancel()
    this.stopTimelineTracking?.()
    this.planList.close()
    this.updateSummary = undefined
    this.resizeCurve = undefined
    this.contentEl.empty()
  }

  // --- Entry points the plugin's commands share ---------------------------------------------------------------------

  async addTask() {
    if (!this.plugin.store || !await this.show(null)) return
    const state = this.plugin.store.state
    this.planList.addModule(state, activePlanDay(state, Date.now()))
  }

  addRecord(draft?: { start: number; end: number; kind: RecordKind }, trigger?: HTMLButtonElement) {
    const state = this.plugin.store?.state
    if (!state) return
    const now = Date.now()
    const day = this.day ?? activePlanDay(state, now)
    if (dayLocked(state, day, now)) { new Notice(t('This plan day is locked.', '当天计划已截止，记录已锁定。')); return }
    const range = draft ?? suggestRecordRange(state, day, now)
    if (!range) {
      new Notice(t('This day has less than 1m free for a new record.', '当天可供补录的空闲时间不足 1m。'))
      return
    }
    this.openRecordEditor(state, { ...range, kind: draft?.kind ?? 'focus' }, draft ? 'gap-' + draft.start : 'new', undefined, trigger)
  }

  /** Fold the open gap's labels up, then draw the row without them. `ready` holds the redraw until the press's click. */
  private collapseGap(ready: Promise<void> = Promise.resolve(), focus?: string) {
    const panel = this.contentEl.querySelector<HTMLElement>('.op-gap-actions')
    this.expandedGap = undefined
    const redraw = () => void ready.then(() => {
      if (this.expandedGap) return
      this.render()
      if (focus) this.focusControl(focus)?.focus({ preventScroll: true })
    })
    if (!panel) { redraw(); return }
    if (isClosing(panel)) return
    panel.closest('.op-record')?.querySelector('.op-gap-add')?.setAttribute('aria-expanded', 'false')
    void closeMotion(panel, () => { panel.remove(); redraw() })
  }

  private closeLater(focus = false) {
    this.later = false
    this.laterEditor = undefined
    const toggle = this.contentEl.querySelector<HTMLElement>('.op-later-toggle')
    toggle?.setAttribute('aria-expanded', 'false')
    if (focus) toggle?.focus({ preventScroll: true })
    const panel = this.contentEl.querySelector<HTMLElement>('.op-later')
    if (panel) popMotion(panel, false, () => { if (!this.later) panel.remove() })
  }

  private leaving = false

  private async releaseEditor() {
    const editor = this.editor
    if (!editor || this.leaving || editor.element.inert) return false
    this.leaving = true
    try {
      // Adding a missing module may have temporarily put the plan in front of the draft.
      if (!editor.element.isConnected) {
        this.historyDetail = 'timeline'
        this.render()
        if (editor !== this.editor) return false
      }
      if (!await editor.leave() || editor !== this.editor) return false
      this.editor = undefined
      return true
    } finally {
      this.leaving = false
    }
  }

  private async openRecordEditor(state: Plan, draft: { start: number; end: number; kind: RecordKind }, key: string, record?: TimeRecord, addButton?: HTMLButtonElement) {
    if (this.editor?.key === key) { this.editor.close(); return }
    if (this.editor?.dirty()) {
      if (!await this.releaseEditor()) return
      state = this.plugin.store!.state
      if (record) {
        record = state.records.find(item => item.id === key)
        if (!record) { this.render(); return }
        draft = record
      } else {
        const day = this.day ?? activePlanDay(state, Date.now())
        const range = key.startsWith('gap-') ? dayGaps(state, day).find(gap => gap.start === draft.start)
          : suggestRecordRange(state, day, Date.now())
        if (!range) {
          this.render()
          new Notice(t('The timeline changed. Choose a new interval.', '时间线已变化，请重新选择时段。'))
          return
        }
        draft = { ...range, kind: draft.kind }
      }
    }
    const isGap = key.startsWith('gap-')
    const trigger = record ? 'record-' + record.id : isGap ? key : 'add-record'
    // Build the form detached in its view's document. render() moves it into the correct timeline slot.
    const element = this.contentEl.createDiv()
    element.detach()
    let savedId: string | undefined
    // Editing inserts a form below the record. Adding replaces a button that already occupies space, so the form
    // unfolds from that button's height and folds back to it.
    const compactHeight = addButton?.getBoundingClientRect().height ?? 0
    const finishClose = () => {
      if (this.editor?.element !== element) return
      this.editor = undefined
      this.render()
      const focusKey = savedId ? 'record-' + savedId : trigger
      const origin = this.focusControl(focusKey) ?? (isGap ? this.focusControl('gap-actions-' + draft.start) : null)
      // Deletion can replace several adjacent rows with one gap, or leave no rows at all.
      const next = origin ?? this.timelineControlAt(draft.start) ?? this.focusControl('add-record')
      next?.focus({ preventScroll: true })
    }
    const close = () => {
      if (element.inert) return
      element.inert = true
      void closeMotion(element, finishClose, compactHeight)
    }
    const day = this.day ?? activePlanDay(state, Date.now())
    if (this.day) this.historyDetail = 'timeline'
    const { first, dirty, leave, refreshLabels } = renderRecordForm(this.app, element, {
      state, draft, record, isGap,
      close: () => { if (this.editor?.element === element) close() },
      currentState: () => this.plugin.store!.state,
      currentGap: () => dayGaps(this.plugin.store!.state, day).find(gap => gap.start === draft.start),
      openModuleMenu: this.moduleMenu,
      openNote: (path, event) => openNote(this.app, path, event),
      save: async input => {
        const id = record?.id ?? crypto.randomUUID()
        await this.plugin.run(record ? { type: 'edit-record', id, expected: record, record: input } :
          { type: 'add-record', id, record: input, gap: isGap ? { day, start: draft.start, end: draft.end } : undefined })
        if (isGap && this.editor?.element === element) savedId = id
      },
      remove: record ? () => this.plugin.run({ type: 'delete-record', id: record.id, expected: record }) : undefined,
    })
    this.editor = { key, start: draft.start, element, day, close, dirty, leave, refreshLabels }
    element.onkeydown = event => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      close()
    }
    this.render()
    first.focus({ preventScroll: true })
    first.select()
    openMotion(element, compactHeight)
  }

  private timelineControlAt(time: number) {
    const controls = this.contentEl.querySelectorAll<HTMLElement>('[data-op-start]')
    return Array.from(controls).reverse().find(control => Number(control.dataset.opStart) <= time) ?? controls[0]
  }

  async startFocus(target?: { day: string; id: string; item: TaskAssignment }) {
    const store = this.plugin.store
    if (!store) return
    const state = store.state
    const now = Date.now()
    const today = activePlanDay(state, now)
    const opens = focusOpensAt(state, today)
    if (opens !== null && now < opens) {
      new Notice(t('Resting until ', '休眠至 ') + dayClock(opens, today, state.settings))
      return
    }
    const choices = availableFocusMinutes(dayDeadline(state, today), now)
    const minutes = Math.min(this.nextFocusMinutes ?? state.settings.focusMinutes, choices.at(-1) ?? 0)
    if (!choices.includes(minutes)) {
      new Notice(t('Too little time before today’s focus cutoff.', '距离今日专注截止时间不足一个番茄。'))
      return
    }
    const manual = target ?? this.nextModule
    const taskId = manual?.id ?? this.chosen(state, today)?.id
    if (!taskId) {
      if (dailyPlan(state, today).some(this.plugin.moduleAvailable)) new Notice(queueEnded())
      else this.addTask()
      return
    }
    const saved = await this.plugin.act({
      type: 'start-focus', id: crypto.randomUUID(), taskId, manualDay: manual?.day,
      tasks: target ? [target.item] : undefined,
      note: null,
      minutes,
    })
    if (saved) {
      this.nextFocusMinutes = undefined
      if (this.day) this.show(null)
    }
  }

  /** End the running focus: recorded once it has run 15m, given up (after asking) before that. */
  async stopFocus() {
    const timer = this.plugin.store?.state.timer
    if (timer?.kind !== 'focus') return
    const counts = () => Date.now() - timer.startedAt >= EARLY_FINISH_MS
    if (!counts() && !await confirm(this.app, {
      title: t('Discard this focus?', '放弃本次专注？'), message: t('Elapsed: ', '本次已用 ') + clockText(Date.now() - timer.startedAt) + t('. Discarding a focus under 15m leaves no record.', '。放弃不足 15m 的专注将不会生成记录。'), action: t('Discard', '放弃本次'), keep: t('Keep focusing', '继续专注'),
    })) return
    // The answer may have taken long enough for the focus to count after all.
    if (counts()) {
      await this.plugin.act({ type: 'stop-focus', id: timer.id, breakId: crypto.randomUUID() })
      return
    }
    await this.plugin.act({ type: 'discard-focus', id: timer.id })
  }

  private chosen(state: Plan, today: string): Task | undefined {
    if (this.nextModule) {
      const selected = this.nextModule.day === today && dailyPlan(state, today)
        .find(row => row.id === this.nextModule?.id && hasFocusBudget(row) && this.plugin.moduleAvailable(row))
      if (selected) return selected
      this.nextModule = undefined
    }
    return suggestedModule(state, today, this.plugin.moduleAvailable)
  }

  editingPlan(day: string) { return this.planList.isEditing(day) }

  private canNavigate(day: string | null) {
    if (day === this.day || !this.planList.dirty) return true
    new Notice(t('Save or cancel the plan before changing days.', '请先保存或取消计划修改，再切换日期。'))
    return false
  }

  private async locateRecord(record: TimeRecord) {
    if (!this.canNavigate(recordDay(this.plugin.store!.state, record))) return
    // Saving may change this record's owning day.
    if (this.editor?.dirty() && !await this.releaseEditor()) return
    const state = this.plugin.store!.state
    const current = state.records.find(item => item.id === record.id)
    if (!current) {
      new Notice(t('Record no longer available.', '这条记录已被移除。'))
      return
    }
    if (!await this.show(recordDay(state, current), 'timeline', current.id)) { this.render(); return }
    const target = this.focusControl('record-summary-' + current.id) ?? this.focusControl('timeline-record-' + current.id)
    if (target?.hasClass('op-record')) target.tabIndex = -1
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'center' })
  }

  private async locateTask(day: string, module: Task, task: TaskAssignment) {
    if (!this.day && this.planList.defaultEditor) {
      new Notice(t('Finish editing the default plan first.', '请先结束默认计划编辑。'))
      return
    }
    if (this.editor?.dirty() && !await this.releaseEditor()) return
    const state = this.plugin.store!.state
    const current = state.days[day]?.find(row => planModuleKey(row) === planModuleKey(module))
    if (!current || !hasPlanItem(current, task)) {
      new Notice(t('Task no longer in the plan.', '任务已从计划中移除。'))
      return
    }
    this.historyDetail = 'plan'
    this.planList.reveal(day, current, task)
  }

  private async show(day: string | null, detail?: 'timeline' | 'plan', recordId?: string) {
    if (!this.canNavigate(day)) return false
    if (this.editor?.dirty()) {
      if (!await this.releaseEditor()) return false
      // A record write can be queued while the user starts to edit this plan.
      if (!this.canNavigate(day)) { this.render(); return false }
    }
    if (day !== this.day) this.planList.endEditing()
    if (!day || !this.day) this.historyDetail = undefined
    this.addingHistoryModule = false
    this.expandedRecords.clear()
    if (detail) this.historyDetail = detail
    if (recordId) this.expandedRecords.add(recordId)
    this.expandedGap = undefined
    this.editor = undefined
    this.day = day
    this.render()
    return true
  }

  // --- Rendering ----------------------------------------------------------------------------------------------------

  refreshLinkedPaths(state: Plan, paths: ReadonlySet<string>) {
    const day = this.day ?? activePlanDay(state, Date.now())
    const changed = (path?: string | null) => !!path && paths.has(path)
    if (this.planList.defaultEditor?.references(paths)
      || this.planList.draftLinksChanged(paths)
      || dailyPlan(state, day).some(row => changed(row.folder) || changed(row.note) || row.children?.some(task => pathsOf(task).some(changed) || task.subtasks?.some(item => pathsOf(item).some(changed))))
      || recordsOn(state, day).some(record => changed(record.folder) || record.tasks?.some(task => pathsOf(task).some(changed) || (task.parent && pathsOf(task.parent).some(changed)))
        || [...recordLinkedItems(record).keys()].some(changed))) this.render()
  }

  render() {
    const root = this.contentEl
    this.stopTimelineTracking?.()
    this.stopTimelineTracking = undefined
    this.planList.reset()
    this.updateSummary = undefined
    this.resizeCurve = undefined
    this.nextDeadlineUpdate = Infinity
    const kept = this.remember()
    // A collapse that ends in a redraw is still being held at the end of the page: keep its spacer, or the page
    // would come up short and the pane would jump back by the height just given up.
    const hold = root.querySelector<HTMLElement>(':scope > .op-scroll-hold')
    hold?.detach()
    root.empty()
    root.addClass('op-view')
    root.lang = locale
    if (!this.clock) this.lastReading = undefined
    this.runningMarker = undefined
    this.ring = this.knob = this.clock = this.stop = this.discard = undefined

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
    const today = activePlanDay(state, now)
    if (this.day === today) this.day = null
    const day = this.day ?? today
    if (day >= today) this.historyWeekEnd = undefined
    if (state.timer || this.nextModule?.day !== today) this.nextModule = undefined
    if (state.timer?.kind !== 'focus') this.focusThought = ''
    if (this.editor && (this.editor.day !== day || dayLocked(state, day, now))) this.editor = undefined
    this.editor?.refreshLabels()
    this.planList.prepare(state, day, now)
    const page = root.createDiv({ cls: 'op-page' })
    this.renderToolbar(page, state, day, today, now)
    if (this.later) this.renderLater(page, state)
    else this.laterEditor = undefined
    if (day === today) {
      const averages = focusAverages(state, day)
      const rows = dailyPlan(state, day)
      const planned = planDuration(rows)
      const columns = page.createDiv({ cls: 'op-columns' })
      this.renderTasks(columns, state, day, today, now)
      const stack = columns.createDiv({ cls: 'op-focus-stack' })
      // Only the progress preview follows a draft. The timer and recorded timeline use the saved plan.
      const panel = stack.createEl('section', { cls: 'op-panel op-today-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
      const summary = (items: Task[]) => renderTodaySummary(panel, state, day, items, planDuration(items), averages.recent)
      let updateFocus = summary(this.planList.previewRows(state, day))
      this.planList.updatePreview = items => {
        panel.empty()
        updateFocus = summary(items)
        updateFocus(Date.now())
      }
      let lastUpdate: number
      this.updateSummary = stamp => {
        // An active session may reach its target between wall-clock minute boundaries.
        const tick = state.timer?.kind === 'focus' ? Math.floor(stamp / 1000) : floorMinute(stamp)
        if (tick === lastUpdate) return
        lastUpdate = tick
        updateFocus(stamp)
        this.planList.updateRunning?.(stamp)
      }
      this.updateSummary(now)
      this.renderNow(stack, state, now, today)
      this.renderTimeline(page, state, day, today, now, planned, averages)
    } else this.renderHistory(page, state, day, today, now)
    if (this.reflection && (day > today || this.reflection.day !== day)) {
      this.removeChild(this.reflection)
      this.reflection = undefined
    }
    if (day <= today) {
      this.reflection ??= this.addChild(new DailyReflection(this.plugin, day, page))
      this.reflection.attach(page)
    }
    root.tabIndex = -1
    root.onkeydown = event => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || this.editor || this.later || day !== today
        || (event.target as Element).closest('button,input,select,textarea,a,summary,[contenteditable=true],[role=dialog],.op-focus-curve,.op-record,.op-rich-label,.op-task-branch,.op-child-line,.op-subtask')) return
      const selector = event.code === 'Space' ? '.op-dial-press' : event.key === 'ArrowLeft' ? '.op-shorter' : event.key === 'ArrowRight' ? '.op-longer' : ''
      const button = selector && root.querySelector<HTMLButtonElement>(selector)
      if (button && !button.disabled) { event.preventDefault(); button.click() }
    }
    if (hold) root.appendChild(hold)
    this.restore(kept)
  }

  /** What a redraw must not lose: where the keyboard is, what is half typed, how far the page is scrolled. */
  private remember(): Kept {
    const root = this.contentEl
    const doc = root.ownerDocument
    // A previous background redraw may already have replaced the document's active element.
    const deferred = doc.activeElement === doc.body ? this.deferredFocus : undefined
    const focused = deferred?.target ?? doc.activeElement as HTMLElement | SVGElement | null
    this.deferredFocus?.cancel()
    const active = focused && root.contains(focused) ? focused : null
    const field = active?.instanceOf(HTMLInputElement) || active?.instanceOf(HTMLTextAreaElement) ? active : null
    const bounds = root.getBoundingClientRect()
    const row = timelineItemAtPaneTop(root, bounds)
    const panes = scrollPanes.flatMap(selector => {
      const pane = root.querySelector(selector)
      return pane && (pane.scrollTop || pane.scrollLeft) ? [{ selector, top: pane.scrollTop, left: pane.scrollLeft }] : []
    })
    for (const pane of Array.from(root.querySelectorAll<HTMLElement>('.op-plan-editing [data-task-viewport]'))) {
      if (!pane.scrollTop && !pane.scrollLeft) continue
      const selector = '[data-task-viewport="' + CSS.escape(pane.dataset.taskViewport!) + '"]'
      panes.push({ selector, top: pane.scrollTop, left: pane.scrollLeft })
    }
    return {
      active, page: root.scrollTop, panes,
      selection: deferred?.selection ?? (field && field.selectionStart !== null && field.selectionEnd !== null
        ? [field.selectionStart, field.selectionEnd, field.selectionDirection ?? 'none'] : undefined),
      row: row?.dataset.opFocus && root.contains(row) ? { key: row.dataset.opFocus, offset: row.getBoundingClientRect().top - bounds.top } : undefined,
      openHistoryDisclosures: Array.from(root.querySelectorAll<HTMLElement>('details[data-history-disclosure][open]'),
        details => details.dataset.historyDisclosure!),
    }
  }

  private restore(kept: Kept) {
    const root = this.contentEl
    for (const key of kept.openHistoryDisclosures) {
      const details = root.querySelector<HTMLDetailsElement>('details[data-history-disclosure="' + CSS.escape(key) + '"]')
      if (details) details.open = true
    }
    for (const { selector, top, left } of kept.panes) {
      const pane = root.querySelector(selector)
      if (pane) { pane.scrollTop = top; pane.scrollLeft = left }
    }
    root.scrollTop = kept.page
    if (kept.row) {
      const row = this.focusControl(kept.row.key)
      if (row) root.scrollTop += row.getBoundingClientRect().top - root.getBoundingClientRect().top - kept.row.offset
    }
    const key = kept.active?.dataset.opFocus
    const module = kept.active?.closest<HTMLElement>('.op-plan-module')?.dataset.sortId
    const task = kept.active?.closest<HTMLElement>('.op-task-branch')?.dataset.sortId
    const target = root.contains(kept.active) ? kept.active : key && this.planList.findControl(key, module, task)
    if (!target) return
    const doc = root.ownerDocument
    const { selection } = kept
    const focus = () => {
      target.focus({ preventScroll: true })
      // A newly synced minutes value needs a fresh select-all, not the old digit range.
      if (target.instanceOf(HTMLInputElement) && kept.active?.instanceOf(HTMLInputElement)
        && target.matches('.op-plan-minutes input') && target.value !== kept.active.value) return
      if (selection && (target.instanceOf(HTMLInputElement) || target.instanceOf(HTMLTextAreaElement)) && target.selectionStart !== null) {
        target.setSelectionRange(...selection)
      }
    }
    if (doc.hasFocus()) { focus(); return }

    const controller = new AbortController()
    const cancel = () => { controller.abort(); this.deferredFocus = undefined }
    this.deferredFocus = { target, selection, cancel }
    const options = { signal: controller.signal }
    doc.addEventListener('focusin', cancel, options)
    doc.addEventListener('pointerdown', cancel, { ...options, capture: true })
    root.win.addEventListener('focus', () => {
      cancel()
      if (root.ownerDocument === doc && root.contains(target) && doc.activeElement === doc.body) focus()
    }, options)
  }

  private focusControl(key: string) {
    return this.contentEl.querySelector<HTMLElement>('[data-op-focus="' + CSS.escape(key) + '"]')
  }

  private runControlAction(button: HTMLButtonElement, action: (restoreFocus: (...keys: string[]) => void) => Promise<void>) {
    runUiAction(async () => {
      const doc = button.ownerDocument
      let restore = doc.activeElement === button
      // Renders may replace the activating button. A different control taking focus ends the handoff.
      const onFocus = (event: FocusEvent) => {
        if (event.target !== doc.body && event.target !== this.focusControl(button.dataset.opFocus!)) restore = false
      }
      doc.addEventListener('focusin', onFocus)
      try {
        await action((...keys) => {
          if (!restore || !doc.hasFocus()) return
          for (const key of keys) {
            const target = this.focusControl(key)
            if (target) {
              target.focus({ preventScroll: true })
              return
            }
          }
        })
      } finally {
        doc.removeEventListener('focusin', onFocus)
      }
    })
  }

  private renderToolbar(page: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const bar = page.createDiv({ cls: 'op-toolbar' })
    const nav = bar.createDiv({ cls: 'op-date-nav' })
    iconButton(nav, UI_ICONS.previous, t('Previous day', '前一天'), () => this.show(shiftDay(day, -1))).dataset.opFocus = 'previous-day'
    const dateGroup = day < today ? nav.createDiv({ cls: 'op-history-date' }) : nav
    const date = textButton(dateGroup, '', () => openHistoryCalendar(this.app, state, day, today, chosen => {
      const current = this.plugin.store?.state
      if (chosen && current && chosen <= activePlanDay(current, Date.now())) this.show(chosen)
      this.focusControl('date')?.focus({ preventScroll: true })
    }), 'op-date')
    date.setAttribute('aria-haspopup', 'dialog')
    date.createSpan({ cls: 'op-date-long', text: dayText(day, longDay) })
    date.createSpan({ cls: 'op-date-short', text: dayText(day) })
    drawIcon(date.createSpan({ cls: 'op-button-icon' }), UI_ICONS.calendar)
    date.setAttribute('aria-label', t('Choose a day. Showing ', '选择日期 · 当前显示 ') + dayText(day, longDay))
    date.dataset.opFocus = 'date'
    if (day < today) {
      const locked = dayLocked(state, day, now)
      const status = locked ? t('Read-only', '只读') : t('Open for edits', '可补录')
      if (!locked) dateGroup.createSpan({ cls: 'op-history-edit-status', text: status, attr: { 'aria-hidden': 'true' } })
      date.setAttribute('aria-description', status)
    }
    const forward = iconButton(nav, UI_ICONS.next, t('Next day', '后一天'), () => this.show(shiftDay(day, 1)))
    forward.disabled = day >= today
    forward.dataset.opFocus = 'next-day'
    // "Today" appears only while another day is shown.
    if (day !== today) textButton(nav, t('Today', '今天'), () => {
      this.show(null)
      // The button goes away on today, so keyboard focus moves to the date.
      this.focusControl('date')?.focus({ preventScroll: true })
    }, 'op-today').dataset.opFocus = 'today'

    const actions = bar.createDiv({ cls: 'op-toolbar-actions' })
    const waiting = state.later.filter(note => note.state === 'open').length
    const later = actions.createEl('button', { cls: 'op-later-toggle', attr: { type: 'button', 'aria-expanded': String(this.later) } })
    drawIcon(later.createSpan({ cls: 'op-button-icon' }), ...UI_ICONS.later)
    later.createSpan({ text: t('Later', '稍后') })
    if (waiting) later.createSpan({ text: String(waiting), cls: 'op-count' })
    later.setAttribute('aria-label', t('Open Later notes: ', '稍后 · 条目数 ') + waiting)
    later.dataset.opFocus = 'later'
    later.addEventListener('click', () => { if (this.later) this.closeLater(); else this.openLater() })

  }

  private renderTasks(columns: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const showNext = day === today && !state.timer && availableFocusMinutes(dayDeadline(state, day), now).length > 0
    const selected = state.timer?.kind === 'focus' ? state.timer.taskId : showNext ? this.chosen(state, day)?.id : undefined
    return this.planList.render(columns, state, day, today, selected ?? undefined)
  }

  private noteLink(parent: HTMLElement, path: string, key: string, iconOnly = false, title?: string, taskReference = false, heading?: string) {
    const folder = this.app.vault.getAbstractFileByPath(path) instanceof TFolder
    const name = title ?? linkedPathLabel(path, folder)
    const destination = linkText(path, heading)
    const label = t('Open ', '打开 ') + destination
    let link: HTMLElement
    if (!iconOnly && !folder) {
      const href = 'obsidian://open?vault=' + encodeURIComponent(this.app.vault.getName()) + '&file=' + encodeURIComponent(destination)
      link = parent.createEl('a', { cls: 'op-file-link', text: name,
        attr: { href, 'aria-label': label } })
    } else {
      link = parent.createEl('button', { cls: 'op-note-link', attr: { type: 'button', 'aria-label': label } })
      if (iconOnly) drawIcon(link.createSpan({ cls: 'op-button-icon' }), folder ? UI_ICONS.folder : UI_ICONS.file)
      else link.createSpan({ text: name })
    }
    link.dataset.opFocus = key
    const open = (event: MouseEvent) => {
      event.preventDefault()
      if (taskReference) openTaskReference(this.app, path, event, heading)
      else openNote(this.app, path, event)
    }
    link.addEventListener('click', open)
    link.addEventListener('auxclick', event => { if (event.button === 1) open(event) })
    if (!folder) link.addEventListener('mouseenter', event => {
      this.app.workspace.trigger('hover-link', { event, source: VIEW_TYPE, hoverParent: this, targetEl: link, linktext: destination, sourcePath: '' })
    })
    return link
  }

  // --- Now ----------------------------------------------------------------------------------------------------------

  private renderNow(columns: HTMLElement, state: Plan, now: number, today: string) {
    const { settings } = state
    const card = columns.createEl('section', { cls: 'op-panel op-now', attr: { 'aria-label': t('Pomodoro timer', '番茄钟') } })
    const current = phase(state, now)
    const cutoff = dayDeadline(state, today)
    const opens = focusOpensAt(state, today)
    const waiting = current.name === 'idle' && opens !== null && now < opens
    const available = availableFocusMinutes(cutoff, now, opens)
    const rows = dailyPlan(state, today).filter(this.plugin.moduleAvailable)
    const head = this.chosen(state, today)
    const done = rows.length > 0 && !head
    const closed = current.name === 'idle' && cutoff !== null && now >= cutoff
    if (waiting) this.nextDeadlineUpdate = opens
    else if (cutoff !== null && current.name === 'idle') {
      this.nextDeadlineUpdate = available.length ? cutoff - available[available.length - 1] * MINUTE + 1
        : now < cutoff ? Math.min(cutoff, floorMinute(now) + MINUTE) : Infinity
    }
    const resting = current.name === 'break' || current.name === 'break-overtime'
    const task = current.name === 'focus' || current.name === 'overtime'
      ? state.tasks.find(item => item.id === current.timer.taskId) : !closed ? head : undefined
    const nextLabel = task && planTaskLabel(this.app, task)

    const appearance = waiting ? 'waiting' : timerFace(current.name, closed, available.length, done, !!task)
    card.dataset.face = appearance
    const running = current.name === 'focus' || current.name === 'overtime'
    // The pill names the phase and nothing else; warnings sit under the title and times on the dial.
    const phaseName = closed ? 'closed' : waiting ? 'waiting'
      : current.name === 'overtime' || current.name === 'break-overtime' ? 'overtime'
      : current.name === 'focus' ? 'focus' : current.name === 'break' ? 'break' : 'ready'
    const phaseLabels = {
      ready: t('Ready', '准备'), focus: t('Focusing', '专注中'), overtime: t('Overtime', '超时'),
      break: t('On break', '休息中'), closed: t('Closed', '已截止'), waiting: t('Not started', '未开始'),
    }
    const header = card.createDiv({ cls: 'op-now-header' })
    const heading = header.createDiv({ cls: 'op-now-heading' })
    const pill = header.createSpan({ cls: 'op-phase', attr: { 'data-phase': phaseName } })
    pill.createSpan({ cls: 'op-phase-icon op-phase-dot', attr: { 'aria-hidden': 'true' } })
    pill.createSpan({ text: phaseLabels[phaseName] })
    const title = heading.createEl('h2', { cls: 'op-now-title' })
    const titleText = running ? current.timer.activityName || nextLabel || focusCategory(this.app, current.timer.folder)
      : resting ? t('Break', '休息')
      : closed ? t('Done for today', '今日已截止')
      : waiting ? t('Focus opens at ' + dayClock(opens, today, settings), dayClock(opens, today, settings) + ' 开始专注')
      : nextLabel || (done ? queueEnded() : t('Nothing planned yet', '还没有计划'))
    const modules = rows.filter(hasFocusBudget)
    if (current.name === 'idle' && available.length && !waiting && (this.nextModule || modules.some(row => row.id !== head?.id))) {
      const choose = title.createEl('button', { cls: 'op-choose-module', attr: { type: 'button', 'aria-haspopup': 'menu',
        'aria-label': t('Choose module for next focus', '选择下一轮专注模块') + ' · ' + titleText } })
      choose.title = titleText
      choose.dataset.opFocus = 'now-choose'
      choose.createSpan({ cls: 'op-now-label', text: titleText })
      drawIcon(choose.createSpan({ attr: { 'aria-hidden': 'true' } }), 'chevron-down')
      choose.onclick = () => {
        const menu = new Menu().setUseNativeMenu(false)
        const select = (row?: Task) => {
          this.nextModule = row ? { day: today, id: row.id } : undefined
          this.render()
          this.contentEl.querySelector<HTMLElement>('[data-op-focus="now-choose"]')?.focus({ preventScroll: true })
        }
        menu.addItem(item => item.setTitle(t('Follow plan order', '按计划顺序')).setChecked(!this.nextModule).onClick(() => select()))
        menu.addSeparator()
        for (const row of modules) menu.addItem(item => item.setTitle(planTaskLabel(this.app, row))
          .setChecked(row.id === this.nextModule?.id).onClick(() => select(row)))
        const { left, bottom } = choose.getBoundingClientRect()
        menu.showAtPosition({ x: left, y: bottom }, choose.ownerDocument)
      }
    } else if (running || (phaseName === 'ready' && nextLabel)) {
      title.createSpan({ cls: 'op-now-label', text: titleText, attr: { title: titleText } })
    } else title.createSpan({ text: titleText })
    if (running) {
      const timer = current.timer
      const planned = planModuleForFocus(dailyPlan(state, timerDay(state, timer)), timer)?.children ?? []
      const assigned = timer.tasks ?? []
      const first = assigned[0]
      if (first || planned.length) {
        const names = assigned.map(item => (item.parent ? item.parent.title + ' › ' : '') + item.title)
        const label = t('Change focus tasks', '更改本轮任务')
        const change = iconButton(first ? heading : header, 'list-checks', label + (first ? ' · ' + names.join(' · ') : ''),
          () => promptFocusTasks(this.app, planned, assigned, tasks => this.plugin.run({
            type: 'set-focus-tasks', id: timer.id, expected: assigned, tasks,
          })), 'op-focus-items')
        change.dataset.opFocus = 'focus-items'
        if (first) {
          if (first.parent) change.createSpan({ cls: 'op-focus-parent', text: first.parent.title })
          change.createSpan({ cls: 'op-focus-name', text: (first.parent ? '› ' : '') + first.title })
          if (names.length > 1) change.createSpan({ text: '+' + (names.length - 1) })
        }
      }
    }

    // The deadline controls share the reserved thought and action rows to keep the dial steady.
    const range = extensionWindow(state, now)
    const extension = state.extensions?.[today]
    const extend = (row: HTMLElement, primary: boolean) => {
      if (!range) return
      const control = textButton(row, extendLabel, () => runUiAction(async () => {
        if (range.day !== today && (!this.canNavigate(range.day) || (this.editor?.dirty() && !await this.releaseEditor()))) return
        promptDeadline(this.app, range, settings, until => this.plugin.run({ type: 'extend-deadline', day: range.day, until }))
      }), primary ? 'op-now-button op-solid' : 'op-deadline-link')
      control.dataset.opFocus = 'extend-deadline'
    }
    const inactiveRows = () => {
      const hint = card.createDiv({ cls: 'op-now-later op-deadline-links' })
      if (range) hint.setText(waiting ? t('Previous plan · ', '上一份计划 · ') + range.day
        : t('Ended at ', '已截止 ') + dayClock(cutoff!, today, settings))
      extend(card.createDiv({ cls: 'op-now-actions' }), true)
    }
    const dial = card.createDiv({ cls: 'op-clock' })
    const face = dial.createDiv({ cls: 'op-dial' })
    const art = face.createSvg('svg', { cls: 'op-dial-track', attr: { viewBox: '0 0 264 264', 'aria-hidden': 'true' } })
    art.createSvg('circle', { attr: { cx: '132', cy: '132', r: '109' } })
    if (appearance === 'overtime' || appearance === 'break-overtime') {
      art.createSvg('circle', { cls: 'op-overtime-halo', attr: { cx: 132, cy: 132, r: 118 } })
    }
    const fruit = face.createDiv({ cls: 'op-fruit-body' })
    fruit.createEl('img', { cls: 'op-dial-fruit', attr: { src: tomatoArtwork, alt: closed ? t('Sleeping tomato', '休眠中的番茄') : '' } })
    drawTimerFace(fruit, appearance)
    if (closed) {
      card.addClass('op-now-closed')
      const trail = face.createSvg('svg', { cls: 'op-sleep-trail', attr: { viewBox: '0 0 264 264', 'aria-hidden': 'true' } })
      for (let i = 0; i < 3; i++) trail.createSvg('path', { attr: { d: 'M195 81h9l-9 9h9' } })
      inactiveRows()
      return
    }
    this.ring = art.createSvg('circle', { cls: 'op-dial-progress', attr: { cx: '132', cy: '132', r: '109', pathLength: '1' } })
    this.clock = face.createSpan({ cls: 'op-countdown', attr: { role: 'timer' } })
    // The dial only ever shows a length: what is left, what will run, or how far over. Other states show the face alone.
    if (appearance === 'near' && cutoff !== null) {
      const left = Math.ceil((cutoff - now) / MINUTE)
      this.paintClock(t(left + 'm left', '剩 ' + left + 'm'), 0, 'near')
    } else if (appearance === 'done') {
      this.ring.setCssProps({ '--op-progress': '1' })
    }

    // Before a focus starts and while a break runs, a stepper under the dial moves the length five minutes at a time.
    const options = current.name === 'idle' && task && available.length ? available : current.name === 'break' ? BREAK_OPTIONS : null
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
      // Minus and plus flank the tomato on its left and right.
      const shorter = iconButton(dial, UI_ICONS.subtract, t('Shorten the ' + noun + ' by 5m', '缩短 5m'), () => change(-1), 'op-duration op-shorter')
      const longer = iconButton(dial, UI_ICONS.add, t('Lengthen the ' + noun + ' by 5m', '延长 5m'), () => change(1), 'op-duration op-longer')
      shorter.dataset.opFocus = 'shorter'
      longer.dataset.opFocus = 'longer'
      const preview = () => {
        shorter.disabled = options.indexOf(value()) <= 0
        longer.disabled = options.indexOf(value()) >= options.length - 1
        if (current.name !== 'idle') return
        const minutes = value()
        const label = card.querySelector('.op-start-label')
        if (label) label.setText(t(`Start ${minutes}m`, `开始 ${minutes}m`))
        this.paintClock(clockText(minutes * MINUTE), minutes / 60, 'idle', minutes)
        if (this.knob) this.knob.style.transform = 'rotate(' + minutes * 6 + 'deg)'
      }
      if (current.name === 'idle') {
        this.ring.addClass('op-dial-preview')
        this.knob = art.createSvg('circle', { cls: 'op-dial-knob', attr: { cx: '132', cy: '23', r: '6' } })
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
    if (waiting) { inactiveRows(); this.paintTimer(now); return }
    if (extension && !extension.finished) {
      card.createDiv({ cls: 'op-extended-until', text: t('Extended until ', '已延长至 ') + dayClock(extension.until, today, settings) })
    }
    const later = card.createDiv({ cls: 'op-now-later' })
    if (running) this.renderFocusLater(later)
    else if (!resting && extension && !extension.finished) {
      later.addClass('op-deadline-links')
      if (appearance !== 'near') extend(later, false)
      const finish = t('Finish early', '提前收工')
      const control = textButton(later, finish, () => runUiAction(async () => {
        if (!this.canNavigate(today) || (this.editor?.dirty() && !await this.releaseEditor())) return
        if (await confirm(this.app, { title: finish, action: finish, keep: t('Cancel', '取消'),
          message: t('End the extension and lock the plan and records for ', '结束本次延长，锁定计划和记录 · ') + today })) {
          await this.plugin.act({ type: 'finish-day', day: today, expected: extension.until })
        }
      }), 'op-deadline-link')
      control.dataset.opFocus = 'finish-day'
    }
    const actions = card.createDiv({ cls: 'op-now-actions' })
    const press = (label: string, run: () => Promise<unknown>, solid = false) => {
      const control = textButton(actions, label, () => inFlight(control, run), 'op-now-button' + (solid ? ' op-solid' : ''))
      control.dataset.opFocus = solid ? 'now-main' : 'now-other'
      return control
    }
    const startButton = (label: string) => {
      const start = press('', () => this.startFocus(), true)
      start.createSpan({ cls: 'op-start-label', text: label })
      drawIcon(start.createSpan({ cls: 'op-leading-icon' }), UI_ICONS.start)
      return start
    }
    const restButton = (solid = false) => {
      const rest = press(t('Break', '休息'), () => this.plugin.act({ type: 'start-break', id: crypto.randomUUID() }), solid)
      drawIcon(rest.createSpan({ cls: 'op-leading-icon' }), ...CATEGORIES.break.icons)
      return rest
    }
    if (current.name === 'focus') {
      // Recording opens at 15 minutes; until then the round can only be given up.
      const timer = current.timer
      this.stop = press('', () => this.plugin.act({ type: 'stop-focus', id: timer.id, breakId: crypto.randomUUID() }), true)
      this.discard = press(t('Discard', '放弃'), () => this.stopFocus())
      this.discard.addClass('op-now-discard')
    } else if (current.name === 'overtime') {
      const timer = current.timer
      actions.addClass('op-overtime-actions')
      this.stop = press('', () => this.plugin.act({ type: 'add-overtime', id: timer.id, breakId: crypto.randomUUID() }), true)
      const options = iconButton(actions, UI_ICONS.expand, t('More recording options', '更多记录方式'), () => {
        const { left, bottom } = options.getBoundingClientRect()
        new Menu().addItem(item => item.setTitle(t('Record only ', '仅记录原定 ') + timer.planned + t('m & rest', 'm 并休息')).onClick(() => {
          void this.plugin.act({ type: 'start-break', id: crypto.randomUUID(), focusId: timer.id })
        })).showAtPosition({ x: left, y: bottom }, options.ownerDocument)
      }, 'op-record-options')
      options.dataset.opFocus = 'now-options'
      options.setAttribute('aria-haspopup', 'menu')
    } else if (resting) {
      const timer = current.timer
      if (task && available.length) startButton(t('Next Pomodoro', '开始下一个番茄'))
      this.stop = press(t('End break', '结束休息'), () => this.plugin.act({ type: 'end-break', id: timer.id }), !(task && available.length))
    } else if (appearance === 'near') {
      extend(actions, true)
      restButton(!range)
    } else if (task && available.length) {
      startButton(t(`Start ${Math.min(this.nextFocusMinutes ?? settings.focusMinutes, available.at(-1)!)}m`,
        `开始 ${Math.min(this.nextFocusMinutes ?? settings.focusMinutes, available.at(-1)!)}m`))
      restButton()
    } else {
      // Plan met or not yet made: the next step is more plan.
      const add = press('', async () => this.addTask(), true)
      add.disabled = this.planList.editingRow
      add.createSpan({ text: t('Add module', '添加模块') })
      drawIcon(add.createSpan({ cls: 'op-leading-icon' }), UI_ICONS.add)
      restButton()
    }
    // Pressing the tomato does what the main button does, except mid-focus, where a stray click must not end the round.
    const primary = running ? null : actions.querySelector<HTMLButtonElement>('.op-solid')
    if (primary && !primary.disabled) {
      const pressFace = face.createEl('button', { cls: 'op-dial-press', attr: { type: 'button', tabindex: '-1', 'aria-hidden': 'true' } })
      pressFace.onclick = () => primary.click()
    }
    this.paintTimer(now)
  }

  private renderFocusLater(parent: HTMLElement) {
    const form = parent.createEl('form')
    const input = form.createEl('input', { type: 'text', attr: { maxlength: LATER_TEXT_LIMIT, placeholder: t('Save a thought for later', '记下稍后处理的想法'), 'aria-label': t('Later note', '稍后速记') } })
    input.dataset.opFocus = 'focus-later'
    input.value = this.focusThought
    input.oninput = () => { this.focusThought = input.value }
    form.onsubmit = async event => {
      event.preventDefault()
      if (input.disabled || !input.value.trim()) return
      input.disabled = true
      if (await this.plugin.act({ type: 'park', id: crypto.randomUUID(), text: input.value })) {
        this.focusThought = ''
        this.render()
        this.focusControl('focus-later')?.focus({ preventScroll: true })
      } else input.disabled = false
    }
  }

  private moduleMenu: OpenModuleMenu = (anchor, day, selected, choose) => {
    const state = this.plugin.store!.state
    const menu = new Menu().setUseNativeMenu(false)
    const today = activePlanDay(state, Date.now())
    const rows = dailyPlan(state, day)
    for (const task of rows) {
      const title = createFragment()
      const label = planTaskLabel(this.app, task)
      title.createSpan({ cls: 'op-focus-menu-option', text: label, attr: { title: label } })
      menu.addItem(item => item.setSection('open-pomodoro-tasks').setTitle(title).setChecked(task.id === selected).onClick(() => choose(task)))
    }
    if (!rows.length) {
      menu.addItem(item => item.setTitle(t('No modules planned for this date.', '当天尚未安排模块。')).setIsLabel(true))
      if (day <= today && !dayLocked(state, day, Date.now())) menu.addItem(item => item.setTitle(t('Add module', '添加模块')).onClick(async () => {
        if (!this.canNavigate(day === today ? null : day)) return
        if (this.editor?.dirty() && this.editor.day !== day) {
          if (!await this.releaseEditor()) return
          if (!this.canNavigate(day === today ? null : day)) { this.render(); return }
        }
        this.day = day === today ? null : day
        this.addingHistoryModule = day < today
        this.historyDetail = 'plan'
        this.render()
        this.focusControl('plan-add')?.focus()
      }))
    }
    const { left, bottom } = anchor.getBoundingClientRect()
    menu.showAtPosition({ x: left, y: bottom + 4 }, anchor.ownerDocument)
  }

  private paintClock(text: string, progress: number, stage: string, minutes?: number) {
    this.ring?.setCssProps({ '--op-progress': String(Math.max(0, Math.min(1, progress))) })
    this.ring?.toggleAttribute('data-empty', progress <= 0)
    if (this.clock) {
      const reading = { text, stage, minutes }
      drawDialReading(this.clock, reading, this.lastReading)
      this.lastReading = reading
    }
  }

  /** The part of the card that moves with the clock. The plugin calls it every second and redraws on a new phase. */
  paintTimer(now: number) {
    if (now >= this.nextDeadlineUpdate) { this.render(); return }
    this.updateSummary?.(now)
    this.resizeCurve?.()
    const state = this.plugin.store?.state
    if (!state || !this.clock) return
    const current = phase(state, now)
    if (current.name === 'idle') return
    if (this.runningMarker) {
      const label = runningDuration(current.timer, now)
      if (this.runningMarker.textContent !== label) this.runningMarker.setText(label)
    }
    const length = current.endsAt - current.timer.startedAt
    if (current.name === 'focus' || current.name === 'break') {
      this.paintClock(clockText(current.endsAt - now), 1 - (current.endsAt - now) / length, current.name, current.timer.planned)
    } else {
      this.paintClock(overText(now - current.endsAt), current.name === 'overtime' ? 1 : 0, current.name)
    }
    if ((current.name === 'focus' || current.name === 'overtime') && this.stop) {
      const early = current.name === 'focus' && now - current.timer.startedAt < EARLY_FINISH_MS
      const minutes = Math.floor((now - current.timer.startedAt) / MINUTE)
      const label = early ? t('Record after 15m', '满 15m 可记录') : t(`Record ${minutes}m & rest`, `记录 ${minutes}m 并休息`)
      if (this.stop.dataset.early !== String(early)) { this.stop.dataset.early = String(early); this.stop.disabled = early }
      if (this.stop.textContent !== label) this.stop.setText(label)
      // A focus that counts can no longer be given up.
      if (this.discard) this.discard.hidden = !early
    }
    if (current.name === 'break' && this.stop) {
      const label = now - current.timer.startedAt < MINUTE ? t('Cancel break', '取消休息') : t('End break', '结束休息')
      if (this.stop.textContent !== label) this.stop.setText(label)
    }
    if (current.name === 'break-overtime' && this.stop) {
      const minutes = Math.floor((now - current.timer.startedAt) / MINUTE)
      const label = t(`End break · ${minutes}m elapsed`, `结束休息 · 已休 ${minutes}m`)
      if (this.stop.textContent !== label) this.stop.setText(label)
    }
  }

  private renderEmptyHistory(page: HTMLElement, state: Plan, day: string, today: string, now: number, saved: Task[], planned: number, planShown: boolean) {
    const panel = page.createEl('section', { cls: 'op-panel op-empty-history' })
    const previewPlan = saved.length > 0 && !planShown
    panel.createEl('h2', { text: previewPlan ? t('Saved plan', '已保存计划') : t('No records', '暂无记录') })
    if (previewPlan) {
      panel.createEl('p', { cls: 'op-hint', text: t('No records yet.', '尚无记录。') })
      const list = panel.createEl('ul')
      for (const task of saved) {
        const label = planTaskLabel(this.app, task)
        const item = list.createEl('li', { text: label })
        if (task.estimate !== null) item.createSpan({ text: t(' · Target ', ' · 目标 ') + minutesText(task.estimate * MINUTE) })
        if (moduleCompletion(task, new Map()) === 'tasks') item.createSpan({ cls: 'op-plan-reason', text: t('Tasks done', '任务全做完') })
        renderHistoryTasks(item, state, day, task, label)
      }
      if (planned) panel.createEl('p', { text: t('Plan total ', '计划总时长 ') + minutesText(planned) })
    }
    const actions = panel.createDiv({ cls: 'op-empty-history-actions' })
    if (previewPlan && day < today) {
      const open = textButton(actions, t('Open plan', '查看计划'), () => {
        this.historyDetail = 'plan'
        this.render()
        const first = this.focusControl('plan-add') ?? this.contentEl.querySelector<HTMLElement>('.op-plan-expand')
        first?.focus()
      })
      open.dataset.opFocus = 'show-daily-plan'
    }
    const nearest = !saved.length && nearestRecordedDay(state, day, today)
    if (nearest) {
      textButton(actions, t('View nearest day with records', '查看最近有记录的一天'), () => {
        this.show(nearest)
        this.focusControl('date')?.focus()
      }).dataset.opFocus = 'nearest-recorded-day'
    }
    // A timer can still be running on yesterday's plan after midnight.
    if (state.timer && timerDay(state, state.timer) === day) {
      this.renderTimeline(page, state, day, today, now, planned)
      return
    }
    const locked = dayLocked(state, day, now)
    const cutoff = dayDeadline(state, day)
    if (locked && cutoff !== null) panel.createEl('p', { cls: 'op-cutoff', text: t('Ended at ', '已截止 ') + dayClock(cutoff, day, state.settings) })
    if (day < today && locked) panel.createEl('p', { text: t('Sleep not recorded', '未记录睡眠') })
    if (day <= today && !locked) {
      if (!this.editor) {
        const add = textButton(actions, t('Add record', '补录'), () => this.addRecord())
        add.dataset.opFocus = 'add-record'
      }
      textButton(actions, t('Log sleep', '填写睡眠'), () => this.logSleep(state, day)).dataset.opFocus = 'sleep-' + day
      if (this.editor) panel.append(this.editor.element)
    }
  }

  private renderHistory(page: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const cutoff = dayDeadline(state, day)
    if (day < today && cutoff !== null && cutoff > now) this.nextDeadlineUpdate = cutoff
    const records = recordsOn(state, day)
    if (day < today) {
      const end = this.historyWeekEnd
      this.historyWeekEnd = end && day <= end && end < today && day >= shiftDay(end, -6) ? end : day
      renderHistoryWeek(page, state, day, this.historyWeekEnd, today, records, (chosen, rangeEnd) => {
        this.historyWeekEnd = rangeEnd
        this.show(chosen)
      })
    }
    const saved = state.days[day] ? dailyPlan(state, day) : []
    const planned = planDuration(saved)
    const past = day < today
    // Deleting the last row must leave the editor and its undo receipt on this day.
    const keepEditor = this.addingHistoryModule || this.planList.isEditing(day)
    const hasPlan = past && (saved.length > 0 || keepEditor && !dayLocked(state, day, now))
    if (!records.length) {
      const showPlan = hasPlan && this.historyDetail === 'plan'
      if (showPlan) this.renderTasks(page, state, day, today, now)
      this.renderEmptyHistory(page, state, day, today, now, saved, planned, showPlan)
      return
    }
    const sum = totals(records)
    const summary = page.createEl('section', { cls: 'op-panel op-history-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
    if (past) renderHistoryHeadline(summary, state, day, sum, planned)
    const running = state.timer && timerDay(state, state.timer) === day
    const selected = this.historyDetail ?? (running ? 'timeline' : 'plan')
    let stats = summary
    if (hasPlan && selected === 'plan') {
      const details = summary.createEl('details', { cls: 'op-history-stats' })
      details.dataset.historyDisclosure = 'stats-' + day
      details.createEl('summary', { text: t('Stats', '统计') }).dataset.opFocus = 'history-stats'
      stats = details
    }
    const facts = stats.createEl('dl', { cls: past ? 'op-history-secondary' : '' })
    const fact = (name: string, value: string) => {
      const item = facts.createDiv()
      item.createEl('dt', { text: name })
      return item.createEl('dd', { text: value })
    }
    if (!past) {
      fact(t('Focus time', '专注用时'), minutesText(sum.focus))
      fact(t('Pomodoros', '番茄数'), String(sum.pomodoros))
    }
    fact(t('Break time', '休息用时'), minutesText(sum.rest))
    const manual = accountedSpans(records).filter(isManualRecord)
    fact(t('Manual records', '手动记录'), minutesText(manual.reduce((total, row) => total + row.end - row.start, 0)))
      .createEl('small', { text: manual.length + t(manual.length === 1 ? ' record' : ' records', ' 条') })
    const holes = dayGaps(state, day)
    const duration = gapDuration(holes)
    const gapTime = duration > 0 && duration < MINUTE ? intervalText(0, duration) : minutesText(duration)
    const count = t(holes.length === 1 ? '1 gap' : holes.length + ' gaps', holes.length + ' 段')
    const gapSummary = gapTime + ' · ' + count
    const missing = fact(t('Gaps between records', '记录间空档'), holes.length ? '' : gapSummary)
    if (holes.length) {
      const details = missing.createEl('details')
      details.dataset.historyDay = day
      details.dataset.historyDisclosure = day
      const summary = details.createEl('summary', { text: gapSummary })
      const body = details.createDiv()
      expandDetails(summary, body)
      for (const gap of holes) textButton(body, intervalRange(gap.start, gap.end, day, state.settings), () => {
        if (!this.contentEl.querySelector('.op-timeline')) {
          this.historyDetail = 'timeline'
          this.render()
        }
        const link = this.focusControl('timeline-gap-' + gap.start)
        link?.focus({ preventScroll: true })
        link?.scrollIntoView({ block: 'center' })
      })
    }
    if (hasPlan) {
      const controls = page.createDiv({ cls: 'op-history-switch', attr: { role: 'group', 'aria-label': t('Day details', '当日明细') } })
      for (const mode of ['plan', 'timeline'] as const) {
        const label = mode === 'plan' ? t('Plan & tasks', '计划与任务') : t('Timeline', '时间线')
        const button = textButton(controls, label, async () => {
          if (mode === selected) return
          if (mode === 'plan' && this.editor?.dirty() && !await this.releaseEditor()) return
          this.historyDetail = mode
          this.render()
        })
        button.setAttribute('aria-pressed', String(mode === selected))
        button.dataset.opFocus = 'history-' + mode
      }
      if (selected === 'plan') {
        this.renderTasks(page, state, day, today, now)
        return
      }
    }
    this.renderTimeline(page, state, day, today, now, planned, null, holes)
    renderHistoryModules(this.app, page, state, day, records, sum, record => void this.locateRecord(record))
  }

  // --- Later --------------------------------------------------------------------------------------------------------

  openLater() {
    const opening = !this.later
    this.later = true
    this.render()
    this.contentEl.querySelector<HTMLInputElement>('[data-op-focus="later-add"]')?.focus({ preventScroll: true })
    const panel = this.contentEl.querySelector<HTMLElement>('.op-later')
    if (panel && opening) popMotion(panel, true)
  }

  private editLater(note: LaterNote) {
    const element = this.contentEl.doc.createElement('div')
    element.className = 'op-later-editor'
    this.laterEditor = { id: note.id, element }
    const input = element.createEl('textarea', { attr: { rows: 2, 'aria-label': t('Edit Later note', '编辑稍后条目') } })
    if (note.text.length <= LATER_TEXT_LIMIT) input.maxLength = LATER_TEXT_LIMIT
    input.value = note.text
    const editKey = 'later-menu-' + note.id
    const close = () => {
      if (this.laterEditor?.element !== element) return
      element.inert = true
      void closeMotion(element, () => {
        if (this.laterEditor?.element !== element) return
        this.laterEditor = undefined
        this.render()
        this.focusControl(editKey)?.focus({ preventScroll: true })
      })
    }
    const save = textButton(element, t('Save', '保存'), () => this.runControlAction(save, async restoreFocus => {
      if (!element.isConnected || save.disabled) return
      input.readOnly = save.disabled = cancel.disabled = true
      const saved = await this.plugin.act({ type: 'edit-park', id: note.id, expected: note.text, text: input.value })
      if (this.laterEditor?.element !== element) return
      if (saved) close()
      else {
        input.readOnly = save.disabled = cancel.disabled = false
        restoreFocus(save.dataset.opFocus!)
      }
    }), 'mod-cta')
    save.dataset.opFocus = 'later-save-' + note.id
    const cancel = textButton(element, t('Cancel', '取消'), close)
    input.oninput = () => { save.disabled = !input.value.trim() }
    element.onkeydown = event => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        cancel.click()
      }
    }
    this.render()
    input.focus({ preventScroll: true })
    input.select()
    openMotion(element)
  }

  private noteList(parent: HTMLElement, state: Plan) {
    const day = this.day ?? activePlanDay(state, Date.now())
    const modules = dailyPlan(state, day)
    const notes = state.later.filter(note => note.state === 'open')
    const editor = this.laterEditor
    if (editor && !notes.some(note => note.id === editor.id)) this.laterEditor = undefined
    const body = parent.createDiv({ cls: 'op-later-body' })
    if (!notes.length) body.createEl('p', { cls: 'op-hint', text: t('Nothing saved for later.', '稍后清单为空。') })
    const list = notes.length ? body.createEl('ul', { cls: 'op-later-list' }) : undefined
    for (const [index, note] of notes.entries()) {
      const row = list!.createEl('li')
      if (this.laterEditor?.id === note.id) {
        row.appendChild(this.laterEditor.element)
        continue
      }
      const neighbor = notes[index + 1] ?? notes[index - 1]
      const done = iconButton(row, 'circle', t('Mark as done', '标记完成') + ' · ' + note.text, () =>
        this.changeLater(done, { id: note.id, expected: 'done' }, 'done', neighbor ? 'later-done-' + neighbor.id : 'later-undo'), 'op-later-done')
      done.dataset.opFocus = 'later-done-' + note.id
      row.createSpan({ cls: 'op-later-text', text: note.text })
      this.planList.laterItem(row, state, day, modules, note, (menu, trigger) => {
        menu.addItem(item => item.setTitle(t('Edit', '编辑')).setIcon(UI_ICONS.edit).onClick(() => this.editLater(note)))
        menu.addItem(item => item.setTitle(t('Delete', '删除')).setIcon(UI_ICONS.remove).onClick(() => {
          trigger.focus({ preventScroll: true })
          this.changeLater(trigger, { id: note.id, expected: 'dropped' }, 'dropped', neighbor ? 'later-menu-' + neighbor.id : 'later-undo')
        }))
      })
    }
    // Show Undo in the same redraw as the removal, so a scrolled list never briefly shrinks twice.
    const receipt = [...Array.from(this.pendingLater.values()).reverse(), this.undoNote].find(item =>
      item && state.later.some(note => note.id === item.id && note.state === item.expected))
    if (receipt) {
      const undo = textButton(parent, t('Undo', '撤销'), () =>
        this.changeLater(undo, receipt, 'open', (receipt.expected === 'done' ? 'later-done-' : 'later-menu-') + receipt.id))
      undo.dataset.opFocus = 'later-undo'
    }
  }

  private changeLater(button: HTMLButtonElement, receipt: LaterReceipt, value: LaterNote['state'], nextFocus: string) {
    this.runControlAction(button, async restoreFocus => {
      if (this.pendingLater.has(receipt.id)) return
      this.pendingLater.set(receipt.id, value === 'open' ? null : receipt)
      try {
        const expected = value === 'open' ? receipt.expected : 'open'
        if (await this.plugin.act({ type: 'park-state', id: receipt.id, expected, value })) {
          if (value !== 'open') this.undoNote = receipt
          else if (this.undoNote === receipt) this.undoNote = undefined
          restoreFocus(nextFocus, 'later-undo', 'later-add')
        }
      } finally {
        this.pendingLater.delete(receipt.id)
      }
    })
  }

  private renderLater(page: HTMLElement, state: Plan) {
    const panel = page.querySelector<HTMLElement>('.op-toolbar')!.createEl('section', { cls: 'op-panel op-later' })
    const header = panel.createDiv({ cls: 'op-later-header' })
    const title = header.createEl('h2')
    title.id = crypto.randomUUID()
    panel.setAttribute('aria-labelledby', title.id)
    drawIcon(title.createSpan({ cls: 'op-button-icon' }), ...UI_ICONS.later)
    title.createSpan({ text: t('Later', '稍后') })
    title.createSpan({ cls: 'op-count', text: String(state.later.filter(note => note.state === 'open').length) })
    const dismiss = () => this.closeLater(true)
    iconButton(header, UI_ICONS.close, t('Close Later', '关闭稍后'), dismiss).dataset.opFocus = 'later-close'
    this.noteList(panel, state)
    const form = panel.createEl('form', { cls: 'op-later-form' })
    const input = form.createEl('input', { attr: { type: 'text', maxlength: LATER_TEXT_LIMIT, placeholder: t('Jot down a thought…', '记个想法…'), 'aria-label': t('Later note', '稍后速记') } })
    input.dataset.opFocus = 'later-add'
    input.value = this.laterText
    const add = form.createEl('button', { cls: 'mod-cta op-later-add', attr: { type: 'submit', 'aria-label': t('Add', '添加'), title: t('Add', '添加') } })
    drawIcon(add, 'arrow-right')
    add.disabled = !input.value.trim()
    input.oninput = () => {
      this.laterText = input.value
      add.disabled = !input.value.trim()
    }
    form.onsubmit = async event => {
      event.preventDefault()
      if (!input.isConnected || !input.value.trim() || input.disabled) return
      input.disabled = add.disabled = true
      if (await this.plugin.act({ type: 'park', id: crypto.randomUUID(), text: input.value })) {
        this.laterText = ''
        if (this.later) {
          this.render()
          this.focusControl('later-add')?.focus({ preventScroll: true })
        }
      }
      else { input.disabled = false; add.disabled = !input.value.trim() }
    }
    panel.onkeydown = event => { if (event.key === 'Escape' && !event.isComposing) dismiss() }
  }

  // --- Timeline -----------------------------------------------------------------------------------------------------

  private logSleep(state: Plan, day: string) {
    addSleep(this.app, day, state.settings, (start, end) =>
      this.plugin.run({ type: 'add-sleep', id: crypto.randomUUID(), day, start, end }))
  }

  private renderTimeline(page: HTMLElement, state: Plan, day: string, today: string, now: number, planned: number, averages: FocusAverages | null = null, allGaps = dayGaps(state, day)) {
    const { settings } = state
    const records = recordsOn(state, day)
    const panel = page.createEl('section', { cls: 'op-panel op-timeline', attr: { 'aria-label': t('Timeline', '时间线') } })
    const heading = panel.createDiv({ cls: 'op-timeline-heading' })
    heading.createEl('h2', { text: t('Timeline', '时间线') })
    const sleep = sleepOn(state, day)
    const locked = dayLocked(state, day, now)
    const controls = heading.createDiv({ cls: 'op-timeline-controls' })
    const shape = dayShape(state, day, now, records)
    // While a timer from this day is still running (past midnight), the chart follows it over the full day instead.
    const running = !!state.timer && timerDay(state, state.timer) === day
    const period = day < today && !running ? recordedPeriod(shape, records) : null
    if (period) {
      const group = controls.createDiv({ cls: 'op-chart-range', attr: { role: 'group', 'aria-label': t('Chart range', '图表范围') } })
      for (const mode of ['recorded', 'full'] as const) {
        const label = mode === 'recorded' ? t('Recorded period', '记录时段') : t('Full day', '全天')
        const button = textButton(group, label, () => {
          if (this.chartRange === mode) return
          this.chartRange = mode
          this.render()
        })
        button.dataset.opFocus = 'range-' + mode
        button.setAttribute('aria-pressed', String(this.chartRange === mode))
      }
    }
    // The heading carries only the title (and the range switch on past days): no cutoff chip, alignment or stats strip.
    const curve = day <= today || records.length || shape.timer
      ? renderFocusCurve(panel.createDiv(), state, day, shape, day < today, this.chartRange === 'recorded' ? period : null, planned, averages, now)
      : undefined
    if (curve) this.resizeCurve = () => curve.refresh(Date.now())
    if (!records.length && !sleep && day <= today && !shape.timer) panel.createDiv({ cls: 'op-hint', text: t('No records for this day.', '当天无记录。') })
    else if (!shape.focus.length) panel.createDiv({ cls: 'op-hint', text: t('No completed focus for this day.', '这一天还没有已完成的专注记录。') })

    const past = day < today
    const list = panel.createEl('ol', { cls: 'op-records' })
    list.addEventListener('click', event => {
      const target = event.target as Element
      if (event.defaultPrevented || target.closest('summary, button, a, input, select, textarea')) return
      const details = target.closest('.op-record')?.querySelector<HTMLDetailsElement>('.op-record-disclosure')
      if (!details || list.win.getSelection()?.isCollapsed === false) return
      details.querySelector('summary')?.click()
    })
    const appendEditor = (key: string) => {
      if (this.editor?.key === key) list.createEl('li').append(this.editor.element)
    }
    const linkRecord = (record: DailyRecord) => {
      const { row, preview } = this.renderRecord(list, state, record, day, locked, past)
      const title = row.querySelector<HTMLElement>('.op-record-title')!
      curve?.linkRow(record, row, title.dataset.curveLabel ?? title.textContent ?? '', preview)
      appendEditor(record.id)
    }
    if (sleep) linkRecord({ ...sleep, source: sleep })
    else if (day <= today) {
      const slot = list.createEl('li', { cls: 'op-sleep-slot' })
      const missingHistorySleep = day < today ? (locked ? t('Sleep not recorded', '未记录睡眠') : t('Log sleep', '填写睡眠')) : undefined
      const label = missingHistorySleep ?? t('Last night’s sleep · Not filled in', '昨晚睡眠 · 待填写')
      if (locked) slot.setText(label)
      else {
        const button = textButton(slot, label, () => this.logSleep(state, day))
        button.setAttribute('aria-label', t('Log sleep', '填写睡眠'))
        button.dataset.opFocus = 'sleep-' + day
      }
    }
    if (this.expandedGap && (locked || !allGaps.some(gap => gapKey(day, gap) === this.expandedGap?.key))) {
      this.expandedGap = undefined
    }
    const byStart = new Map(records.map(r => [r.source.start, r.source]))
    const byEnd = new Map(records.map(r => [r.source.end, r.source]))
    if (sleep) byEnd.set(sleep.end, sleep)
    const unrecorded = t('Unrecorded', '未记录')
    const rows = [...records.map(record => ({ record, start: record.start })), ...allGaps.map(gap => ({ gap, start: gap.start }))].sort((a, b) => a.start - b.start)
    for (const row of rows) {
      if ('gap' in row) {
        const gapRow = this.renderGap(list, state, row.gap, byEnd.get(row.gap.start), byStart.get(row.gap.end), day, locked, past)
        curve?.linkRow(row.gap, gapRow, unrecorded)
        appendEditor('gap-' + row.start)
      } else if (row.record.id !== sleep?.id && row.record.end > row.record.start) linkRecord(row.record)
    }
    if (day === today && shape.timer) this.renderRunningRecord(list, state, shape.timer, day, now)
    if (curve && shape.timer) {
      const timer = shape.timer
      const label = timer.kind === 'focus' ? t('Focus in progress', '专注进行中') : t('Break in progress', '休息进行中')
      // The timer card lives on today's view. Its owning day still needs a destination after midnight.
      const target = page.querySelector<HTMLElement>('.op-now-actions button') ?? list.createEl('li', {
        cls: 'op-hint', text: dayClock(timer.startedAt, day, settings) + ' · ' + label,
        attr: { tabindex: '-1', 'data-op-focus': 'running-timer-' + timer.id },
      })
      curve.linkTimer(target, label)
    }
    if (day <= today && !locked) {
      const slot = list.createEl('li', { cls: 'op-add-record-slot' })
      if (this.editor?.key === 'new') slot.append(this.editor.element)
      else {
        const add = slot.createEl('button', { cls: 'op-add-record', attr: { type: 'button', 'aria-expanded': 'false' } })
        add.createSpan({ cls: 'op-add-record-time', text: '—', attr: { 'aria-hidden': 'true' } })
        drawIcon(add.createSpan({ cls: 'op-button-icon', attr: { 'aria-hidden': 'true' } }), UI_ICONS.add)
        add.createSpan({ text: t('Add record', '补录记录') })
        add.dataset.opFocus = 'add-record'
        add.onclick = event => this.addRecord(undefined, event.detail ? add : undefined)
      }
    }
    if (this.editor && !panel.contains(this.editor.element)) {
      // A save or sync may replace the edited row before the form closes.
      const neighbor = this.timelineControlAt(this.editor.start)?.closest('li')
      const slot = list.createEl('li', { prepend: true })
      neighbor?.after(slot)
      slot.append(this.editor.element)
    }
    this.stopTimelineTracking = preserveTimelinePosition(this.contentEl, list)
    if (day > today && !rows.length && !shape.timer) {
      panel.createEl('p', { cls: 'op-empty', text: t('Nothing is recorded on a day that has not begun.', '这一天还没有开始。') })
    }
  }

  private recordDisclosure(parent: HTMLElement, id: string, kind: RecordKind, activity: string, note = '') {
    const details = parent.createEl('details', { cls: 'op-record-disclosure' })
    const row = parent.closest('.op-record')!
    row.addClass('op-record-expandable')
    details.open = this.expandedRecords.has(id)
    row.toggleClass('op-record-open', details.open)
    details.ontoggle = () => {
      if (!details.isConnected) return
      row.toggleClass('op-record-open', details.open)
      if (details.open) this.expandedRecords.add(id)
      else this.expandedRecords.delete(id)
    }
    const summary = details.createEl('summary')
    const caption = recordCaption(summary, kind, activity, note)
    summary.dataset.opFocus = 'record-summary-' + id
    const body = details.createDiv({ cls: 'op-record-expanded' })
    expandDetails(summary, body)
    const chevron = summary.createSpan({ cls: 'op-disclosure-chevron', attr: { 'aria-hidden': 'true' } })
    drawIcon(chevron, UI_ICONS.next)
    return { caption, summary, body }
  }

  private showRecordLink(row: HTMLElement, link: RecordLink, key: string) {
    if ('url' in link) {
      row.createEl('a', { cls: 'op-file-link', text: link.url, attr: { href: link.url, target: '_blank', rel: 'noopener noreferrer' } })
    } else {
      if (this.app.vault.getAbstractFileByPath(link.path)) this.noteLink(row, link.path, key)
      else row.createSpan({ text: linkedPathLabel(link.path, false) })
    }
  }

  // Keep the full label for the slider and strip. Only mount links for the inspected record.
  private focusPreview(record: TimeRecord, category: string, items: PreviewItem[]) {
    return {
      category,
      render: (parent: HTMLElement) => {
        for (const [index, { title, path }] of items.entries()) {
          if (!path || !this.app.vault.getFileByPath(path)) {
            parent.createDiv({ cls: 'op-tip-text', text: title })
            continue
          }
          const link = this.noteLink(parent, path, 'curve-' + record.id + '-' + index, false, title)
          link.title = path
          link.empty()
          link.createSpan({ cls: 'op-tip-filename', text: title })
          drawIcon(link.createSpan({ prepend: true, attr: { 'aria-hidden': 'true' } }), UI_ICONS.file)
          drawIcon(link.createSpan({ attr: { 'aria-hidden': 'true' } }), 'arrow-up-right')
        }
      },
    }
  }

  private renderSessionTasks(parent: HTMLElement, state: Plan, record: TimeRecord, category: string) {
    const tasks = record.tasks ?? []
    const day = recordDay(state, record)
    const module = tasks.length ? planModuleForFocus(state.days[day] ?? [], record) : undefined
    const ordered = tasks.length > 1 ? inPlanOrder(tasks, module?.children ?? []) : tasks
    if (!tasks.length && !record.comment && !record.links?.length) {
      recordCaption(parent, 'focus', category)
      return
    }
    const { caption, summary, body } = this.recordDisclosure(parent, record.id, 'focus', category)
    const labels = [CATEGORIES.focus.name, category]
    if (tasks.length) {
      const length = tasks.length
      const unit = t(length + (length === 1 ? ' task' : ' tasks'), length + ' 个任务')
      const count = summary.createSpan({ cls: 'op-record-link-count', text: String(length), attr: { title: unit } })
      count.dataset.unit = t(length === 1 ? ' link' : ' links', ' 项关联')
      caption.after(count)
      summary.setAttribute('aria-label', caption.textContent + ' · ' + unit)
      const list = body.createEl('ul', { attr: { 'aria-label': t('Tasks', '任务') } })
      const show = (row: HTMLElement, task: TaskAssignment, context?: string) => {
        const key = 'task-' + record.id + '-' + (context ?? assignmentKey(task))
        if (task.content) {
          const label = row.createSpan()
          task.content.forEach((part, i) => {
            if (part.type === 'text' || !this.app.vault.getAbstractFileByPath(part.path)) label.appendText(partText(part))
            else this.noteLink(label, part.path, key + '-' + i, false, partText(part), true, part.heading)
          })
        } else if (task.path && this.app.vault.getAbstractFileByPath(task.path)) {
          this.noteLink(row, task.path, key, false, task.title, !task.standalone)
        } else row.createSpan({ text: task.title })
        if (task.comment) row.createDiv({ cls: 'op-record-comment', text: task.comment })
        if (module && hasPlanItem(module, task)) {
          iconButton(row, 'locate', t('Locate in daily plan', '定位当天任务') + ' · ' + task.title,
            () => void this.locateTask(day, module, task), 'op-locate-task')
        }
        labels.push(task.title)
      }
      for (const { heading, linked, lessons } of assignmentGroups(ordered)) {
        const item = list.createEl('li')
        if (!lessons.length) {
          item.addClass('op-record-plan-task')
          show(item, heading)
          continue
        }
        const title = item.createDiv({ cls: linked ? 'op-record-plan-task' : 'op-session-context' })
        show(title, heading, linked ? undefined : 'parent-' + assignmentKey(lessons[0]))
        if (linked) title.createSpan({ cls: 'op-session-status', text: t('Also linked', '已关联父任务') })
        const nested = item.createEl('ul', { cls: 'op-session-lessons', attr: { 'aria-label': heading.title } })
        for (const lesson of lessons) show(nested.createEl('li', { cls: 'op-record-plan-task' }), lesson)
      }
    }
    if (record.comment) {
      body.createDiv({ cls: 'op-record-comment', text: record.comment })
      labels.push(record.comment)
    }
    if (record.links?.length) {
      const list = body.createEl('ul', { attr: { 'aria-label': t('References', '参考资料') } })
      record.links.forEach((link, index) => this.showRecordLink(list.createEl('li'), link, 'linked-' + record.id + '-' + index))
    }
    parent.dataset.curveLabel = labels.join(' · ')
    const items: PreviewItem[] = [...ordered]
    for (const link of record.links ?? []) {
      if ('path' in link && !items.some(item => item.path === link.path) && this.app.vault.getFileByPath(link.path)) {
        items.push({ title: link.path.split('/').at(-1)!, path: link.path })
      }
    }
    if (!items.length) return
    if (record.comment) items.push({ title: record.comment })
    return this.focusPreview(record, category, items)
  }

  private recordSubject(parent: HTMLElement, state: Plan, record: TimeRecord) {
    if (record.kind !== 'focus') {
      const activity = record.activityName || (record.kind === 'other' && record.type !== 'other' ? activityNames(record) : '')
      if (record.links?.length) {
        const { caption, body } = this.recordDisclosure(parent, record.id, record.kind, activity, record.title)
        parent.dataset.curveLabel = caption.textContent ?? ''
        const list = body.createEl('ul', { cls: 'op-linked-items', attr: { 'aria-label': t('Linked items', '关联项目') } })
        record.links.forEach((link, index) => this.showRecordLink(list.createEl('li'), link, 'linked-' + record.id + '-' + index))
      } else recordCaption(parent, record.kind, activity, record.title)
      return
    }
    const { folder } = record
    const legacyType = record.type && record.type !== 'pomodoro' ? typeName(record.type) : ''
    const category = focusCategory(this.app, folder, record.activityName, legacyType)
    if (record.tasks) {
      return this.renderSessionTasks(parent, state, record, !folder && record.taskId && record.title ? record.title : category)
    }
    const items = focusDetails({ ...record, title: sessionTitle(this.app, record) }, category)
    if (!items.length && !(folder && legacyType)) { recordCaption(parent, record.kind, category); return }
    const links = recordLinkedItems(record)
    const heading = focusHeading(record, category, links, path => !!this.app.vault.getFolderByPath(path))
    const { caption, summary, body } = this.recordDisclosure(parent, record.id, record.kind, heading, heading === category ? '' : category)
    // The chart describes the module and its original file, task and remark details.
    const labels = [CATEGORIES.focus.name + ' · ' + category]
    const itemCount = links.size
    if (itemCount) {
      const unit = t(itemCount + (itemCount === 1 ? ' linked item' : ' linked items'), itemCount + ' 个关联项目')
      const count = summary.createSpan({ cls: 'op-record-link-count', text: String(itemCount), attr: { title: unit } })
      caption.after(count)
      summary.setAttribute('aria-label', caption.textContent + ' · ' + unit)
    }
    const files = items.filter((item): item is FocusDetail & { path: string } => 'path' in item && !this.app.vault.getFolderByPath(item.path))
    const fileCount = files.length
    const preview: PreviewItem[] = files.map(({ path }) => ({ title: path.split('/').at(-1)!, path }))
    const describe = (title: string) => {
      labels.push(title)
      preview.push({ title })
    }
    if (fileCount > 1) describe(t(fileCount + ' linked files', fileCount + ' 个关联文件'))
    if (folder && legacyType) body.createDiv({ text: legacyType })
    const singleTaskTitle = heading === category ? '' : heading
    if (items.length) {
      const list = body.createEl('ul')
      for (const [index, detail] of items.entries()) {
        const row = list.createEl('li')
        let linkLabel = ''
        if ('title' in detail) {
          row.createSpan({ text: detail.title })
          if (detail.includeInChart) describe(detail.title)
        } else {
          this.showRecordLink(row, detail, 'linked-' + record.id + '-' + index)
          linkLabel = row.textContent ?? ''
          if (fileCount === 1 && detail === files[0]) labels.push(linkLabel)
        }
        for (const task of detail.tasks) {
          const title = record.additionalTasks?.length ? task.title.trim() : singleTaskTitle
          if (title && 'path' in detail && title !== linkLabel) row.createDiv({ text: title })
          if (task.comment) {
            row.createDiv({ cls: 'op-record-comment', text: task.comment })
            describe(task.comment)
          }
        }
      }
    }
    parent.dataset.curveLabel = labels.join(' · ')
    if (fileCount) return this.focusPreview(record, category, preview)
  }

  private renderRunningRecord(list: HTMLElement, state: Plan, timer: Timer, day: string, now: number) {
    const row = list.createEl('li', { cls: 'op-record op-running-record', attr: { 'data-kind': timer.kind } })
    const meta = row.createDiv({ cls: 'op-record-meta' })
    meta.createSpan({ cls: 'op-record-time' }).createSpan({ cls: 'op-record-clock', text: dayClock(timer.startedAt, day, state.settings) + t('–now', '–现在') })
    // The running length sits in the duration chip, like every other row today.
    this.runningMarker = meta.createSpan({ cls: 'op-record-length op-running-marker', text: runningDuration(timer, now), attr: { title: t('Running', '进行中') } })
    drawIcon(row.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } }), ...CATEGORIES[timer.kind].icons)
    const title = row.createDiv({ cls: 'op-record-title' })
    const category = timer.kind === 'focus' ? focusCategory(this.app, timer.folder, timer.activityName) : ''
    recordCaption(title, timer.kind, category)
    if (timer.kind === 'focus') {
      const session = sessionTitle(this.app, timer)
      const task = timer.tasks?.map(task => task.title).join(' · ') || (timer.note || session !== category ? session : '')
      if (task) title.createDiv({ cls: 'op-running-task', text: task })
    }
  }

  private renderRecord(list: HTMLElement, state: Plan, record: DailyRecord, day: string, locked: boolean, past: boolean) {
    const { settings } = state
    const row = list.createEl('li', { cls: 'op-record', attr: { 'data-kind': record.kind } })
    if (record.kind === 'other' && record.type) row.dataset.activity = record.type
    // Today's records keep the single-line layout with a tinted duration chip; past days stack time and duration.
    row.dataset.opFocus = 'timeline-record-' + record.id
    const edit = () => this.openRecordEditor(this.plugin.store?.state ?? state, record.source, record.id, record.source)
    row.addEventListener('dblclick', event => { if (!locked && !(event.target as Element).closest('details, button')) edit() })
    const meta = row.createSpan({ cls: 'op-record-meta' })
    const time = meta.createSpan({ cls: 'op-record-time' })
    const range = time.createSpan({ cls: 'op-record-clock' })
    meta.createSpan({ cls: 'op-record-length', text: intervalText(record.start, record.end) })
    for (const side of ['start', 'end'] as const) {
      if (side === 'end') range.appendText('–')
      const edge = range.createSpan({ text: dayClock(record[side], day, settings, record.end - record.start < MINUTE) })
      if (!locked && (side === 'start' ? record.start < record.source.start : record.end > record.source.end)) {
        edge.title = t('Includes a short gap. Recorded time: ', '已含短空档。原始时间 ') + wallClock(record.source[side], settings)
      }
    }
    const icon = row.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } })
    drawIcon(icon, ...recordIcons(record))
    const { source } = record
    const longOther = source.kind === 'other' && source.type !== 'sleep'
      && source.end - source.start >= this.plugin.longOtherMinutes * MINUTE
    const subjectTitle = row.createDiv({ cls: 'op-record-title' })
    const preview = this.recordSubject(subjectTitle, state, source)
    if (longOther) {
      // A long non-focus block is flagged by a red outlined alert circle between its time range and its duration, nothing else.
      const why = past ? t('Long activity', '较长活动') : t('Long block', '长空档')
      drawIcon(time.createSpan({ cls: 'op-long-mark', attr: { role: 'img', title: why, 'aria-label': why } }), 'circle-alert', 'alert-circle')
    }
    if (!locked) {
      const button = iconButton(row, UI_ICONS.edit, t('Edit record · ', '编辑记录 · ') + wallClock(record.start, settings) + ' · ' + recordTitle(this.app, record), edit, 'op-row-action')
      button.dataset.opFocus = 'record-' + record.id
      button.dataset.opStart = String(record.start)
    }
    return { row, preview }
  }

  private async mergeGap(adjacent: TimeRecord, side: MergeSide, gap: GapRange, day: string) {
    const range = mergedRange(adjacent, side, gap)
    return range && this.plugin.act({ type: 'edit-record', id: adjacent.id, expected: adjacent, record: { ...adjacent, ...range }, gap: { day, ...gap } })
  }

  private renderGap(list: HTMLElement, state: Plan, gap: GapRange, previous: TimeRecord | undefined, next: TimeRecord | undefined, day: string, locked: boolean, past: boolean) {
    const { settings } = state
    const today = this.day === null
    const row = list.createEl('li', { cls: 'op-record op-record-gap' })
    row.dataset.opFocus = 'timeline-gap-' + gap.start
    const meta = row.createSpan({ cls: 'op-record-meta' })
    const range = intervalRange(gap.start, gap.end, day, settings)
    meta.createSpan({ cls: 'op-record-time' }).createSpan({ cls: 'op-record-clock', text: range })
    drawIcon(row.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } }), ...GAP_ICONS)
    const description = row.createDiv({ cls: 'op-gap-description' })
    const title = description.createSpan({ cls: 'op-record-title', text: t('Unrecorded', '未记录') })
    meta.createSpan({ cls: 'op-record-length', text: intervalText(gap.start, gap.end) })
    row.tabIndex = -1
    if (locked) return row
    const key = gapKey(day, gap)
    const labels = gap.end - gap.start <= MAX_RECORD_MS ? gapLabelDefaults(settings) : []
    const draft = this.expandedGap?.key === key && labels.length ? this.expandedGap : undefined
    // Merge up, merge down and log, as one row of outlined icon squares that match the records' edit button.
    const actions = row.createDiv({ cls: 'op-gap-row-actions' })
    for (const side of ['previous', 'next'] as const) {
      const adjacent = side === 'previous' ? previous : next
      const icons = side === 'previous' ? ['arrow-up-to-line', 'arrow-up'] : ['arrow-down-to-line', 'arrow-down']
      const button = iconButton(actions, icons, mergeLabel(this.app, side, adjacent), () => inFlight(button, async () => {
        if (!adjacent || !await this.mergeGap(adjacent, side, gap, day)) return
        const control = this.focusControl('record-' + adjacent.id)
        control?.closest<HTMLElement>('.op-record')?.createSpan({ cls: 'op-sr-only', attr: { role: 'status' }, text: t('Merged', '已并入') })
        control?.focus({ preventScroll: true })
      }), 'op-row-action')
      button.dataset.opFocus = 'merge-' + side + '-' + gap.start
      button.disabled = !adjacent || this.editor?.key === 'gap-' + gap.start || this.editor?.key === adjacent.id
        || !mergedRange(adjacent, side, gap)
    }
    const trigger = 'gap-actions-' + gap.start
    // With suggested labels the add button opens them first; otherwise it goes straight to the record form.
    const toggleGap = () => {
      if (!labels.length) return this.addRecord({ ...gap, kind: 'other' })
      if (draft) return this.collapseGap(undefined, trigger)
      this.expandedGap = { key, types: [] }
      this.render()
      this.focusControl(trigger)?.focus({ preventScroll: true })
      const panel = this.contentEl.querySelector<HTMLElement>('.op-gap-actions')
      if (panel) openMotion(panel, 0, panel.closest<HTMLElement>('.op-record') ?? panel)
    }
    const toggle = draft
      ? textButton(description, title.textContent ?? '', toggleGap, 'op-record-title op-gap-add op-gap-status')
      : iconButton(actions, UI_ICONS.add, t('Fill gap', '补录空档') + ' · ' + range, toggleGap, 'op-row-action op-gap-add')
    if (draft) {
      title.remove()
      toggle.setAttribute('aria-label', toggle.textContent + ' · ' + t('Close activity choices', '收起活动选项') + ' · ' + range)
    }
    toggle.dataset.opFocus = labels.length ? trigger : 'gap-' + gap.start
    toggle.dataset.opStart = String(gap.start)
    toggle.setAttribute('aria-expanded', String(labels.length ? !!draft : this.editor?.key === 'gap-' + gap.start))
    const fill = (button: HTMLButtonElement, activities?: string[]) => this.runControlAction(button, async restoreFocus => {
      if (this.pendingGapWrites.has(key)) return
      this.pendingGapWrites.add(key)
      row.querySelectorAll('button').forEach(control => { control.disabled = true })
      const id = crypto.randomUUID()
      const selected = { day, start: gap.start, end: gap.end }
      let saved = false
      try {
        saved = await this.plugin.act(activities
          ? { type: 'label-gap', id, labels: activities, gap: selected }
          : { type: 'add-record', id, gap: selected, record: {
              kind: 'break', type: null, title: '', taskId: null, start: gap.start, end: gap.end,
            } })
      } finally {
        this.pendingGapWrites.delete(key)
        if (!saved) this.render()
      }
      if (!saved) return
      if (this.editor?.day === day && this.editor.key === 'gap-' + gap.start) this.editor = undefined
      restoreFocus('record-' + id)
    })
    const timer = state.timer
    const actionPanel = draft ? description.createDiv({ cls: 'op-gap-actions' }) : undefined
    const nextKind = next?.kind ?? (timer && timer.startedAt === gap.end && timerDay(state, timer) === day ? timer.kind : undefined)
    if (previous?.kind === 'focus' && nextKind === 'focus' && gap.end - gap.start <= MAX_RECORD_MS) {
      const button = textButton(actionPanel ?? description, CATEGORIES.break.name, () => fill(button), 'op-gap-break')
      button.dataset.opFocus = 'log-break-' + gap.start
      button.setAttribute('aria-label', t('Log as break', '记为休息') + ' · ' + range)
      button.disabled = this.editor?.key === 'gap-' + gap.start
      const icon = button.createSpan({ attr: { 'aria-hidden': 'true' } })
      drawIcon(icon, ...CATEGORIES.break.icons)
      button.prepend(icon)
    }
    if (!draft || !actionPanel) {
      if (this.pendingGapWrites.has(key)) row.querySelectorAll('button').forEach(control => { control.disabled = true })
      return row
    }
    const choices = actionPanel.createDiv({ cls: 'op-gap-labels', attr: { role: 'group', 'aria-label': t('Activities', '活动') + ' · ' + range } })
    draft.types = draft.types.filter(type => labels.includes(type))
    for (const label of labels) {
      const name = typeName(label)
      const button = textButton(choices, name, () => {
        const index = draft.types.indexOf(label)
        if (index < 0) draft.types.push(label)
        else draft.types.splice(index, 1)
        showSelection()
        save.disabled = !draft.types.length
      })
      const icon = button.createSpan({ attr: { 'aria-hidden': 'true' } })
      button.prepend(icon)
      const showSelection = () => {
        const selected = draft.types.includes(label)
        button.setAttribute('aria-pressed', String(selected))
        drawIcon(icon, ...(selected ? [UI_ICONS.complete] : recordIcons({ kind: 'other', type: label })))
      }
      showSelection()
      button.dataset.opFocus = 'label-' + label + '-' + gap.start
      button.setAttribute('aria-label', t('Label ' + range + ' as ' + name, '将 ' + range + ' 标为' + name))
    }
    const custom = textButton(actionPanel, t('Other…', '其他…'), () => this.addRecord({ ...gap, kind: 'other' }))
    const moreIcon = custom.createSpan({ attr: { 'aria-hidden': 'true' } })
    drawIcon(moreIcon, 'ellipsis', 'more-horizontal')
    custom.prepend(moreIcon)
    custom.dataset.opFocus = 'gap-' + gap.start
    custom.dataset.opStart = String(gap.start)
    custom.setAttribute('aria-expanded', String(this.editor?.key === 'gap-' + gap.start))
    const save = textButton(actionPanel, t('Save', '保存'), () => {
      if (draft.types.length) fill(save, [...draft.types])
    }, 'op-gap-save')
    drawIcon(save.createSpan({ attr: { 'aria-hidden': 'true' } }), 'corner-down-left')
    save.dataset.opFocus = 'apply-labels-' + gap.start
    save.setAttribute('aria-keyshortcuts', 'Enter')
    save.disabled = !draft.types.length
    choices.onkeydown = event => {
      if (event.key !== 'Enter' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (save.disabled) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      save.focus({ preventScroll: true })
      save.click()
    }
    row.onkeydown = event => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      toggle.click()
    }
    if (this.pendingGapWrites.has(key)) row.querySelectorAll('button').forEach(control => { control.disabled = true })
    return row
  }
}
