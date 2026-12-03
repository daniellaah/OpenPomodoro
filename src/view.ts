import type { OpenModuleMenu } from './record-fields.ts'
import { CategoryPicker } from './module-picker.ts'
import { TaskPathPicker } from './task-path-picker.ts'
import { carriedLink, recentLinks, type RecentLink } from './recent-links.ts'
import { bindRowSort } from './row-sort.ts'
import { dayText, longDay, locale, t } from './locale.ts'
import { openHistoryCalendar } from './history-calendar.ts'
import { type HoverParent, type HoverPopover, ItemView, Keymap, Menu, Notice, Scope, type TAbstractFile, TFile, TFolder, type WorkspaceLeaf } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { timerFace, drawTimerFace } from './timer-face.ts'
import tomatoArtwork from './tomato.svg'
import { recordedPeriod } from './chart-range.ts'
import { bestAlignment, dayShape } from './day-shape.ts'
import { gapSuggestions } from './gap-suggestions.ts'
import { wakeLabels } from './wake-labels.ts'
import { renderMinutes } from './timeline-duration.ts'
import { renderFocusCurve } from './focus-curve.ts'
import { addSleep, confirm, openPlanPicker, renderRecordForm } from './modals.ts'
import {
  accountedSpans, availableFocusMinutes, BREAK_OPTIONS, EARLY_FINISH_MS, MAX_RECORD_MS, MINUTE, bestDay, suggestRecordRange, dayLocked, floorMinute, dayDeadline, focusOpensAt, dayGaps, phase,
  categoryName, planModuleKey, otherTaskPrefix, TITLE_LIMIT, LATER_TEXT_LIMIT, focusTypePrefix, isManualRecord, namedFocusLabel, recordsOn, shiftDay, sleepOn, specificTask, dailyPlan, planBasis, planProgress, suggestedModule, moduleStats, targetMet, totals, wallClock, activePlanDay, nearestRecordedDay, timerDay,
  recordLinkedItems, type LaterNote, type TimeRecord, type DailyRecord, type Plan, type RecordKind, type RecordLink, type Task,
} from './model.ts'
import { activityNames, CATEGORIES, GAP_ICONS, UI_ICONS, recordIcons, recordTitle, typeName } from './catalog.ts'
import { clockText, dayClock, intervalRange, displayCategory, planTaskLabel, displayFileTitle, drawIcon, iconButton, inFlight, intervalText, minutesText, overText, runUiAction, textButton } from './ui.ts'
import { drawDialReading, type DialReading } from './dial-reading.ts'

export const VIEW_TYPE = 'open-pomodoro-plan'

/** The folder each module's task picker was last left in, for this Obsidian session only. */
const browsedFolders = new Map<string, string>()
/** Each module's latest given-up focus, which leaves no record but is still the task the user last chose. The file,
 *  not its path, is kept: Obsidian renames it in place, as `rename-note` does for the paths in records. */
const abandonedFocus = new Map<string, { day: string; start: number; file: TAbstractFile | null }>()

function focusSpent(link: RecentLink) {
  const count = link.pomodoros
  return t(count + (count === 1 ? ' pomodoro' : ' pomodoros'), count + ' 个番茄') + ' · ' + minutesText(link.time)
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

type FocusDetail = (RecordLink | { title: string }) & { comments: string[] }

function focusDetails(record: Pick<TimeRecord, 'title' | 'note' | 'comment' | 'additionalTasks' | 'links'>, category: string) {
  const items: FocusDetail[] = []
  const byPath = new Map<string, FocusDetail>()
  const addPath = (path: string) => {
    let item = byPath.get(path)
    if (!item) {
      item = { path, comments: [] }
      byPath.set(path, item)
      items.push(item)
    }
    return item
  }
  for (const task of [record, ...(record.additionalTasks ?? [])]) {
    if (task.note) {
      const item = addPath(task.note)
      if (task.comment) item.comments.push(task.comment)
    } else if (task.comment || (task.title && task.title !== category)) {
      items.push({ title: task.title || category, comments: task.comment ? [task.comment] : [] })
    }
  }
  for (const link of record.links ?? []) {
    if ('path' in link) addPath(link.path)
    else items.push({ ...link, comments: [] })
  }
  return items
}

function motionAllowed(element: HTMLElement) {
  return !element.doc.body.classList.contains('mod-reduce-motion') && !element.win.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Reveal just this expansion. Restoring an open section on redraw must not move the page. */
function expandInline(element: HTMLElement, from: number, reveal = element) {
  const scroll = () => {
    if (!element.isConnected || element.inert || !element.getClientRects().length) return
    const pane = reveal.closest<HTMLElement>('.op-view')
    const tall = pane && reveal.offsetHeight + 24 > pane.clientHeight
    reveal.scrollIntoView({ block: tall ? 'start' : 'nearest', inline: 'nearest' })
  }
  const height = element.getBoundingClientRect().height
  if (height <= from || !motionAllowed(element)) { scroll(); return }
  const folded: Keyframe = { height: from + 'px', opacity: from ? 1 : 0, overflow: 'clip' }
  if (!from) Object.assign(folded, { paddingBlock: '0px', borderBlockWidth: '0px' })
  const animation = element.animate([folded, { height: height + 'px', opacity: 1, overflow: 'clip' }],
    { duration: 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' })
  const observer = new ResizeObserver(scroll)
  observer.observe(element)
  void animation.finished.then(() => { observer.disconnect(); scroll() }, () => observer.disconnect())
  return animation
}

function expandDetails(summary: HTMLElement, body: HTMLElement) {
  const details = summary.parentElement as HTMLDetailsElement
  let animation: Animation | undefined
  summary.addEventListener('click', () => {
    animation?.cancel()
    if (!details.open) details.addEventListener('toggle', () => {
      if (details.open && details.isConnected) animation = expandInline(body, 0, details)
    }, { once: true })
  })
}

const scrollPanes = ['.op-later', '.op-history-modules']
type Kept = {
  active: HTMLElement | SVGElement | null
  selection?: [start: number, end: number, direction: 'forward' | 'backward' | 'none']
  page: number
  row?: { key: string; offset: number }
  panes: { selector: string; top: number; left: number }[]
  openHistoryDay?: string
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

function mergeLabel(side: MergeSide, record?: TimeRecord) {
  const action = side === 'previous' ? t('Merge into previous', '并入上一段') : t('Merge into next', '并入下一段')
  return record ? action + ' · ' + recordTitle(record) : action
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
  private choice?: string
  /** What the user chose for the next focus on this task; null when they cleared it. Absent, the task carries over. */
  private focusLink?: { taskId: string; file: TAbstractFile | null }
  private nextFocusMinutes?: number
  private nextDeadlineUpdate = Infinity
  private later = false
  private categoryPicker?: CategoryPicker
  private draft?: { day: string; basis: string; rows: Task[]; saving?: boolean }
  private laterText = ''
  private laterEditor?: { id: string; element: HTMLElement }
  private undoNote?: LaterReceipt
  private pendingLater = new Map<string, LaterReceipt | null>()
  private deferredFocus?: { target: HTMLElement | SVGElement; selection: Kept['selection']; cancel: () => void }
  private expandedGap?: string
  private gapSelection?: { key: string; types: string[] }
  private readonly pendingGapLabels = new Set<string>()
  private editor?: { day: string; key: string; start: number; element: HTMLElement; close: () => void }
  private message = ''
  private hidden = new Set<string>()
  private expandedRecords = new Set<string>()
  private chartRange: 'recorded' | 'full' = 'recorded'
  private timelineDetails = false
  private selectionDay = ''
  private resizeCurve?: () => void
  private moveFocusedRow?: (focus: string | undefined, step: number) => boolean
  private cancelRowSort?: () => void
  private ring?: SVGCircleElement
  private knob?: SVGCircleElement
  private clock?: HTMLElement
  private lastReading?: DialReading
  private stop?: HTMLButtonElement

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
  async onClose() {
    this.deferredFocus?.cancel()
    this.cancelRowSort?.()
    this.resizeCurve = undefined
    this.categoryPicker?.close()
    this.contentEl.empty()
  }

  // --- Entry points the plugin's commands share ---------------------------------------------------------------------

  private openDraft(state: Plan, day: string) {
    this.draft = { day, basis: planBasis(state, day), rows: this.plugin.configuredPlan(state, day).map(row => ({ ...row })) }
    this.message = ''
    this.render()
  }

  addTask(anchor?: HTMLElement) {
    const state = this.plugin.store?.state
    if (!state || this.draft?.saving) return
    const day = this.draft?.day ?? activePlanDay(state, Date.now())
    if (dayLocked(state, day, Date.now())) return
    if (!this.draft) { this.day = null; this.openDraft(state, day) }
    const draft = this.draft!
    this.pickCategory(folder => {
      if (this.draft !== draft || draft.saving || (folder !== null && draft.rows.some(row => row.folder === folder))) return
      const id = crypto.randomUUID()
      draft.rows.push({ id, folder, title: '', note: null, estimate: 25, day, completedAt: null })
      this.render()
      const detail = this.focusControl((folder ? 'minutes-' : 'detail-') + id)
      detail?.focus({ preventScroll: true })
      detail?.closest('tr')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }, anchor, draft.rows.map(row => row.folder))
  }

  private pickCategory(choose: (folder: string | null) => void, anchor?: HTMLElement, excluded: (string | null)[] = []) {
    if (this.categoryPicker) { this.categoryPicker.inputEl.focus(); return }
    const options = () => this.plugin.moduleFolders().filter(path => !excluded.includes(path))
    this.categoryPicker = new CategoryPicker(this.app, options, path => { if (path === null || options().includes(path)) choose(path) }, () => { this.categoryPicker = undefined })
    openPlanPicker(this.categoryPicker, anchor?.isConnected ? anchor : undefined)
  }

  /** The task the next focus links to: the user's choice, or else the one this module's latest focus today linked. */
  private focusLinkFor(state: Plan, task: Task, day: string): { file: TAbstractFile | null; carried: boolean } {
    if (this.focusLink?.taskId === task.id) return { file: this.focusLink.file, carried: false }
    if (!task.folder) return { file: null, carried: false }
    const vault = this.app.vault
    const abandoned = abandonedFocus.get(task.folder)
    const unrecorded = abandoned?.day === day ? { start: abandoned.start, note: abandoned.file?.path ?? null } : undefined
    const path = carriedLink(state, day, task.folder, path => !!vault.getAbstractFileByPath(path), unrecorded)
    const file = path ? vault.getAbstractFileByPath(path) : null
    return { file, carried: !!file }
  }

  private timerTaskButton(parent: HTMLElement, state: Plan, task: Task, folder: string, day: string) {
    const { file, carried } = this.focusLinkFor(state, task, day)
    const button = textButton(parent, '', () => {
      const select = (note: string | null) => {
        const state = this.plugin.store?.state
        if (!state || state.timer || activePlanDay(state, Date.now()) !== day || this.chosen(state, day)?.id !== task.id) return
        const selected = note ? this.app.vault.getAbstractFileByPath(note) : null
        this.focusLink = { taskId: task.id, file: selected }
        this.render()
        this.focusControl('now-task')?.focus({ preventScroll: true })
      }
      const vault = this.app.vault
      const latest = this.plugin.store?.state ?? state
      const recent = recentLinks(latest, day, folder, path => !!vault.getAbstractFileByPath(path))
      const picker = new TaskPathPicker(this.app, folder, select, {
        actions: () => file ? [{ label: t('Unlink task', '取消关联'), run: () => select(null) }] : [],
        recent: { today: recent.today.map(link => ({ path: link.path, detail: focusSpent(link) })), earlier: recent.earlier.map(link => ({ path: link.path })) },
        start: browsedFolders.get(folder),
        onNavigate: path => browsedFolders.set(folder, path),
      })
      openPlanPicker(picker, button)
    }, 'op-task-detail')
    button.createSpan({ text: file ? displayFileTitle(file.name.replace(/\.md$/i, '')) : t('Link task', '关联任务') })
    if (carried) button.title = t('Carried over from this module’s latest focus today. Choose another task or unlink it.', '沿用本模块今天最近一次关联的任务，可改选或取消关联。')
    button.dataset.opFocus = 'now-task'
    button.setAttribute('aria-label', [t('Link task', '关联任务'), displayCategory(task), carried ? t('Continuing', '沿用') : '', file?.path].filter(Boolean).join(' · '))
    button.setAttribute('aria-haspopup', 'dialog')
    drawIcon(button.createSpan(), UI_ICONS.expand)
  }

  addRecord(draft?: { start: number; end: number; kind: RecordKind }, trigger?: HTMLButtonElement) {
    const state = this.plugin.store?.state
    if (!state) return
    const now = Date.now()
    const day = this.day ?? activePlanDay(state, now)
    if (dayLocked(state, day, now)) { new Notice(t('This plan day is locked.', '当天计划已截止，记录已锁定。')); return }
    const range = draft ?? suggestRecordRange(state, day, now)
    if (!range) {
      new Notice(t('This day has no free minute for a new record.', '当天没有可供补录的完整一分钟。'))
      return
    }
    this.openRecordEditor(state, { ...range, kind: draft?.kind ?? 'focus' }, draft ? 'gap-' + draft.start : 'new', undefined, trigger)
  }

  private showMergeResult(control: HTMLElement) {
    const row = control.closest('.op-record')
    const title = row?.querySelector<HTMLElement>('.op-record-title')
    title?.createSpan({ cls: 'op-gap-saved', attr: { role: 'status' }, text: t('Merged', '已并入') })
    control.focus({ preventScroll: true })
  }

  private openRecordEditor(state: Plan, draft: { start: number; end: number; kind: RecordKind }, key: string, record?: TimeRecord, addButton?: HTMLButtonElement) {
    if (this.editor?.key === key) { this.editor.close(); return }
    const isGap = key.startsWith('gap-')
    const trigger = record ? 'record-' + record.id : isGap ? key : 'add-record'
    // Build the form detached in its view's document. render() moves it into the correct timeline slot.
    const element = this.contentEl.createDiv()
    element.detach()
    let savedId: string | undefined
    // Editing inserts a form below the record. Adding replaces a button that already occupies space.
    const compactHeight = addButton?.getBoundingClientRect().height ?? 0
    const animates = !!record || isGap || compactHeight > 0
    let opening: Animation | undefined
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
      if (!animates || !motionAllowed(element) || !element.isConnected) { finishClose(); return }
      element.inert = true
      const folded: Keyframe = { height: compactHeight + 'px', opacity: 0, overflow: 'clip' }
      if (!compactHeight) Object.assign(folded, { paddingBlock: '0px', borderBlockWidth: '0px' })
      const closing = element.animate([
        { height: element.getBoundingClientRect().height + 'px', opacity: element.win.getComputedStyle(element).opacity, overflow: 'clip' }, folded,
      ], { duration: 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' })
      opening?.cancel()
      void closing.finished.then(finishClose, finishClose)
    }
    const day = this.day ?? activePlanDay(state, Date.now())
    this.editor = { key, start: draft.start, element, day, close }
    const first = renderRecordForm(this.app, element, {
      state, draft, record, isGap,
      close: () => { if (this.editor?.element === element) close() },
      currentState: () => this.plugin.store!.state,
      currentGap: () => dayGaps(this.plugin.store!.state, day).find(gap => gap.start === draft.start),
      openModuleMenu: this.moduleMenu,
      save: async input => {
        const id = record?.id ?? crypto.randomUUID()
        await this.plugin.run(record ? { type: 'edit-record', id, expected: record, record: input } :
          { type: 'add-record', id, record: input, gap: isGap ? { day, start: draft.start, end: draft.end } : undefined })
        if (isGap && this.editor?.element === element) savedId = id
      },
      remove: record ? () => this.plugin.run({ type: 'delete-record', id: record.id, expected: record }) : undefined,
    })
    element.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); close() } }
    this.render()
    first.focus({ preventScroll: true })
    first.select()
    if (animates) opening = expandInline(element, compactHeight)
    else element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  private timelineControlAt(time: number) {
    const controls = this.contentEl.querySelectorAll<HTMLElement>('[data-op-start]')
    return Array.from(controls).reverse().find(control => Number(control.dataset.opStart) <= time) ?? controls[0]
  }

  /** Start a focus on the chosen task, or ask what it is for when there is none. */
  async startFocus() {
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
    const task = this.chosen(state, today)
    if (!task) {
      this.showFocusMenu(state, today, true)
      return
    }
    const saved = await this.plugin.act({
      type: 'start-focus', id: crypto.randomUUID(), taskId: task.id,
      note: this.selectionDay === today ? this.focusLinkFor(state, task, today).file?.path ?? null : null,
      minutes,
    })
    if (saved) {
      this.choice = undefined
      this.focusLink = undefined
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
      title: t('Discard this focus?', '放弃本次专注？'), message: t('Elapsed: ', '本次已用 ') + clockText(Date.now() - timer.startedAt) + t('. Discarding a focus under 15 minutes leaves no record.', '。放弃不足 15 分钟的专注将不会生成记录。'), action: t('Discard', '放弃本次'), keep: t('Keep focusing', '继续专注'),
    })) return
    // The answer may have taken long enough for the focus to count after all.
    if (counts()) {
      await this.plugin.act({ type: 'stop-focus', id: timer.id, breakId: crypto.randomUUID() })
      return
    }
    // Known before the store redraws, so the card carries over this task rather than an earlier one.
    const state = this.plugin.store?.state
    const folder = timer.folder
    const previous = folder ? abandonedFocus.get(folder) : undefined
    if (folder && state) {
      const file = timer.note ? this.app.vault.getAbstractFileByPath(timer.note) : null
      abandonedFocus.set(folder, { day: timer.planDay ?? activePlanDay(state, timer.startedAt), start: timer.startedAt, file })
    }
    if (!await this.plugin.act({ type: 'discard-focus', id: timer.id }) && folder) {
      if (previous) abandonedFocus.set(folder, previous)
      else abandonedFocus.delete(folder)
    }
  }

  private chosen(state: Plan, today: string): Task | undefined {
    const folders = new Set(this.plugin.moduleFolders())
    return suggestedModule(state, today, this.choice, row => row.folder === null || folders.has(row.folder))
  }

  private show(day: string | null) {
    this.expandedRecords.clear()
    this.expandedGap = undefined
    this.gapSelection = undefined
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
    this.nextDeadlineUpdate = Infinity
    const kept = this.remember()
    root.empty()
    root.addClass('op-view')
    root.lang = locale
    if (!this.clock) this.lastReading = undefined
    this.ring = this.knob = this.clock = this.stop = undefined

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
    if (this.selectionDay !== today) { this.choice = undefined; this.focusLink = undefined; this.selectionDay = today }
    if (this.focusLink && (state.timer || this.chosen(state, today)?.id !== this.focusLink.taskId)) this.focusLink = undefined
    if (this.editor && (this.editor.day !== day || dayLocked(state, day, now))) this.editor = undefined
    if (this.draft && (this.draft.day !== day || dayLocked(state, day, now))) this.draft = undefined
    this.moveFocusedRow = undefined

    const page = root.createDiv({ cls: 'op-page' })
    this.renderToolbar(page, state, day, today)
    if (this.later) this.renderLater(page, state)
    else this.laterEditor = undefined
    if (day === today) {
      const columns = page.createDiv({ cls: 'op-columns' })
      this.renderTasks(columns, state, day, today, now)
      this.renderNow(columns, state, now, today)
      this.renderTimeline(page, state, day, today, now)
      this.renderNotices(page, state, day)
    } else {
      if (this.draft) this.renderTasks(page, state, day, today, now)
      this.renderHistory(page, state, day, today, now)
    }
    root.onpointerdown = this.later ? event => {
      if ((event.target as Element).closest('.op-later,.op-later-toggle')) return
      this.later = false
      this.laterEditor = undefined
      root.querySelector('.op-later')?.remove()
      root.querySelector('.op-later-toggle')?.setAttribute('aria-expanded', 'false')
    } : null
    root.tabIndex = -1
    root.onkeydown = event => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || this.draft || this.editor || this.later || day !== today
        || (event.target as Element).closest('button,input,select,textarea,a,summary,[contenteditable=true],[role=dialog],.op-focus-curve,.op-record')) return
      const selector = event.code === 'Space' ? '.op-dial-press' : event.key === 'ArrowLeft' ? '.op-shorter' : event.key === 'ArrowRight' ? '.op-longer' : ''
      const button = selector && root.querySelector<HTMLButtonElement>(selector)
      if (button && !button.disabled) { event.preventDefault(); button.click() }
    }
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
    const row = root.ownerDocument.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 1)?.closest<HTMLElement>('.op-record')
    const panes = scrollPanes.flatMap(selector => {
      const pane = root.querySelector(selector)
      return pane && (pane.scrollTop || pane.scrollLeft) ? [{ selector, top: pane.scrollTop, left: pane.scrollLeft }] : []
    })
    return {
      active, page: root.scrollTop, panes,
      selection: deferred?.selection ?? (field && field.selectionStart !== null && field.selectionEnd !== null
        ? [field.selectionStart, field.selectionEnd, field.selectionDirection ?? 'none'] : undefined),
      row: row?.dataset.opFocus && root.contains(row) ? { key: row.dataset.opFocus, offset: row.getBoundingClientRect().top - bounds.top } : undefined,
      openHistoryDay: root.querySelector<HTMLElement>('details[data-history-day][open]')?.dataset.historyDay,
    }
  }

  private restore(kept: Kept) {
    const root = this.contentEl
    if (kept.openHistoryDay) {
      const details = root.querySelector<HTMLDetailsElement>('details[data-history-day="' + CSS.escape(kept.openHistoryDay) + '"]')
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
    const target = root.contains(kept.active) ? kept.active : key && this.focusControl(key)
    if (!target) return
    const doc = root.ownerDocument
    const { selection } = kept
    const focus = () => {
      target.focus({ preventScroll: true })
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

  private renderToolbar(page: HTMLElement, state: Plan, day: string, today: string) {
    const bar = page.createDiv({ cls: 'op-toolbar' })
    const nav = bar.createDiv({ cls: 'op-date-nav' })
    iconButton(nav, UI_ICONS.previous, t('Previous day', '前一天'), () => this.show(shiftDay(day, -1))).dataset.opFocus = 'previous-day'
    const date = textButton(nav, '', () => openHistoryCalendar(this.app, state, day, today, chosen => {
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
      if (this.later) this.focusControl('later-add')?.focus({ preventScroll: true })
    })

  }

  private renderTasks(columns: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const past = (day < today && this.draft?.day !== day) || dayLocked(state, day, now)
    const saved = past ? dailyPlan(state, day) : this.plugin.configuredPlan(state, day)
    const draft = !past ? this.draft : undefined
    const available = new Set(this.plugin.moduleFolders())
    const stale = draft && (draft.day !== day || draft.basis !== planBasis(state, day) || draft.rows.some(row => row.folder !== null && !available.has(row.folder)))
    const rows = draft?.rows ?? saved
    const records = recordsOn(state, day)
    const stats = moduleStats(records)
    const time = (row: Task) => stats.get(planModuleKey(row))?.time ?? 0
    const met = (row: Task) => saved.some(original => original.id === row.id && targetMet(original, time(row)))
    const pending = rows.filter(row => !met(row))
    const ordered = [...pending, ...rows.filter(met)]
    const panel = columns.createEl('section', { cls: 'op-panel op-tasks' })
    panel.inert = !!draft?.saving
    columns.toggleClass('op-other-day', past)
    const table = panel.createEl('table', { cls: 'op-table', attr: { 'aria-label': t('Daily plan', '每日计划') } })
    table.toggleClass('op-editing', !!draft)
    const head = table.createEl('thead').createEl('tr')
    for (const [label, cls] of [['#', 'op-order-head'], [t('Module', '模块'), ''], [t('Pomodoros', '番茄数'), 'op-pomodoros-head'],
      [draft ? t('Target minutes', '目标分钟') : t('Completed / target', '已完成 / 目标'), 'op-spent-head']]) head.createEl('th', { text: label, cls, attr: { scope: 'col' } })
    if (draft) {
      const add = iconButton(head.createEl('th', { cls: 'op-menu-head' }), UI_ICONS.add, t('Add module', '添加模块'), () => this.addTask(add), 'op-add-category')
      add.dataset.opFocus = 'plan-add'
      add.disabled = !!stale
    }
    const body = table.createEl('tbody')
    const saveButtons: HTMLButtonElement[] = []
    const valid = () => rows.every(row => (row.folder || specificTask(row).trim()) && row.estimate !== null && Number.isInteger(row.estimate) && row.estimate >= 0 && row.estimate <= 1440)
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
    const display = (row: Task, index: number) => {
      const line = body.createEl('tr', { cls: 'op-task' })
      line.toggleClass('op-task-current', !past && selected?.id === row.id)
      line.toggleClass('op-task-done', met(row))
      const order = line.createEl('td', { cls: 'op-order-cell' }).createSpan({ cls: 'op-order-slot' })
      const sortable = !past && !met(row) && pending.length > 1 && !stale
      if (!(draft && sortable)) {
        const marker = order.createSpan({ cls: 'op-order-number' })
        if (met(row)) { drawIcon(marker, UI_ICONS.complete); marker.setAttribute('role','img'); marker.ariaLabel = t('Time target met', '已达到时间目标') }
        else marker.setText(String(index + 1))
      }
      if (sortable) {
        const grip = iconButton(order, UI_ICONS.reorder, t('Reorder · ', '调整顺序 · ') + planTaskLabel(row), () => {}, 'op-grip')
        line.dataset.sortId = row.id
        grip.dataset.opFocus = 'grip-' + row.id
        grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
        grip.onkeydown = event => {
          const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
          if (step && !event.defaultPrevented && this.moveFocusedRow?.(grip.dataset.opFocus, step)) event.preventDefault()
        }
      }
      const cell = line.createEl('td', { cls: 'op-task-body' })
      const select = () => { this.choice = row.id; this.render() }
      if (canSelect) {
        const title = textButton(cell, planTaskLabel(row), select, 'op-task-title')
        title.title = planTaskLabel(row)
        title.dataset.opFocus = 'select-' + row.id
        title.setAttribute('aria-pressed', String(selected?.id === row.id))
        line.onclick = event => { if (!(event.target as Element).closest('button,a,input')) select() }
      } else if (draft && row.folder === null) {
        const input = cell.createEl('input', { type: 'text', placeholder: t('Specific task', '具体任务'),
          attr: { 'aria-label': t('Other · specific task', '其他 · 具体任务'), maxlength: TITLE_LIMIT, required: '' } })
        input.value = specificTask(row)
        input.dataset.opFocus = 'detail-' + row.id
        input.oninput = () => { row.title = input.value; row.note = null; updateSaveButtons() }
      } else cell.createSpan({ cls: 'op-task-title', text: planTaskLabel(row), attr: { title: row.folder ?? planTaskLabel(row) } })
      const count = stats.get(planModuleKey(row))?.pomodoros ?? 0
      const poms = line.createEl('td', { cls: 'op-pomodoros' })
      if (count) {
        const amount = poms.createSpan({ cls: 'op-tomato-count' })
        amount.createEl('img', { cls: 'op-tomato', attr: { src: tomatoArtwork, alt: t('Pomodoros', '番茄数') } })
        amount.appendText(' × ' + count)
      } else poms.setText('—')
      const spent = line.createEl('td', { cls: 'op-spent' })
      if (draft) {
        const targetLabel = spent.createEl('label', { cls: 'op-plan-target' })
        targetLabel.createSpan({ cls: 'op-metric-label', text: t('Target', '目标') })
        const field = targetLabel.createEl('input', { cls: 'op-target-minutes', attr: { type: 'number', min: 0, max: 1440, step: 1, 'aria-label': t('Target minutes · ', '目标分钟 · ') + planTaskLabel(row) } })
        targetLabel.createSpan({ cls: 'op-metric-label', text: t('min', '分钟') })
        field.defaultValue = row.estimate?.toString() ?? ''
        field.dataset.opFocus = 'minutes-' + row.id
        field.oninput = () => {
          row.estimate = field.value === '' ? null : field.valueAsNumber
          field.setAttribute('aria-invalid', String(!field.validity.valid || row.estimate === null))
          updateSaveButtons()
          refreshTotal()
        }
        const remove = iconButton(line.createEl('td', { cls: 'op-menu-cell' }), UI_ICONS.remove, t('Remove · ', '移除 · ') + planTaskLabel(row), () => {
          const neighbor = ordered[index + 1] ?? ordered[index - 1]
          draft.rows = draft.rows.filter(item => item !== row)
          this.render()
          this.focusControl(neighbor ? 'remove-' + neighbor.id : 'plan-add')?.focus({ preventScroll: true })
        }, 'op-danger')
        remove.dataset.opFocus = 'remove-' + row.id
        remove.disabled = !!stale
      } else {
        spent.createEl('strong', { text: minutesText(time(row)) })
        const target = row.estimate ?? 0
        spent.appendText(' / ' + (target > 0 ? target + t('m', '分') : t('No target', '未设目标')))
        if (target > 0) spent.createDiv({ cls: 'op-target-track' }).createSpan().style.width = Math.min(100, time(row) / (target * MINUTE) * 100) + '%'
      }
    }
    this.cancelRowSort = bindRowSort(body, this.contentEl, move)
    ordered.forEach(display)
    if (!rows.length) body.createEl('tr').createEl('td', { cls: 'op-empty', attr: { colspan: draft ? 5 : 4 }, text: t('No tasks planned.', '尚未安排任务。') })
    const footer = panel.createDiv({ cls: 'op-table-footer' })
    const total = footer.createSpan({ cls: 'op-plan-total' })
    const refreshTotal = () => {
      const { focus, target } = planProgress(rows, stats)
      total.setText(t('Plan progress ', '计划进度 ') + minutesText(focus) + ' / ' + (target ? minutesText(target) : t('No target', '未设目标')))
    }
    refreshTotal()
    const actions = footer.createDiv({ cls: 'op-plan-actions' })
    if (draft) {
      if (stale) textButton(actions, t('Plan changed · reload draft', '计划已变化 · 重新载入草稿'), () => this.openDraft(state, day))
      const closeDraft = () => { this.draft = undefined; this.render() }
      const cancel = () => { closeDraft(); this.focusControl('edit-plan')?.focus({ preventScroll: true }) }
      textButton(actions, t('Cancel', '取消'), cancel)
      panel.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); cancel() } }
      const save = (asDefault: boolean, button: HTMLButtonElement) => this.runControlAction(button, async restoreFocus => {
        if (this.draft !== draft || draft.saving) return
        draft.saving = true
        panel.inert = true
        try {
          const saved = await this.plugin.act({ type: 'save-plan', day, basis: draft.basis, rows: draft.rows, asDefault, historical: day < today })
          if (saved && this.draft === draft) {
            closeDraft()
            restoreFocus('edit-plan')
          }
        } finally {
          draft.saving = false
          if (this.draft === draft) {
            this.render()
            restoreFocus(button.dataset.opFocus!)
          }
        }
      })
      const savePlan = textButton(actions, t('Save plan', '保存计划'), () => save(false, savePlan), 'mod-cta')
      savePlan.dataset.opFocus = 'save-plan'
      saveButtons.push(savePlan)
      if (day === today) {
        const saveDefault = textButton(actions, t('Save as default plan', '保存为默认计划'), () => save(true, saveDefault))
        saveDefault.dataset.opFocus = 'save-default-plan'
        saveButtons.push(saveDefault)
      }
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
    const label = t('Open ', '打开 ') + path
    let link: HTMLElement
    if (text !== undefined && !folder) {
      const href = 'obsidian://open?vault=' + encodeURIComponent(this.app.vault.getName()) + '&file=' + encodeURIComponent(path)
      link = parent.createEl('a', { cls: 'op-file-link', text: text === name ? displayFileTitle(name) : text,
        attr: { href, 'aria-label': label } })
    } else {
      link = parent.createEl('button', { cls: 'op-note-link', attr: { type: 'button', 'aria-label': label } })
      if (!text) drawIcon(link.createSpan({ cls: 'op-button-icon' }), folder ? UI_ICONS.folder : UI_ICONS.file)
      if (!iconOnly) link.createSpan({ text: text || name })
    }
    link.dataset.opFocus = key
    const open = (event: MouseEvent) => {
      event.preventDefault()
      this.openNote(path, event)
    }
    link.addEventListener('click', open)
    link.addEventListener('auxclick', event => { if (event.button === 1) open(event) })
    if (!folder) link.addEventListener('mouseenter', event => {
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
    const card = columns.createEl('section', { cls: 'op-panel op-now', attr: { 'aria-label': t('Pomodoro timer', '番茄钟') } })
    const current = phase(state, now)
    const cutoff = dayDeadline(state, today)
    const opens = focusOpensAt(state, today)
    const waiting = current.name === 'idle' && opens !== null && now < opens
    const available = availableFocusMinutes(cutoff, now, opens)
    const rows = this.plugin.configuredPlan(state, today)
    const done = current.name === 'idle' && rows.some(row => (row.estimate ?? 0) > 0) && this.choice === undefined && !this.chosen(state, today)
    const closed = current.name === 'idle' && cutoff !== null && now >= cutoff
    if (waiting) this.nextDeadlineUpdate = opens
    else if (cutoff !== null && current.name === 'idle') {
      this.nextDeadlineUpdate = available.length ? cutoff - available[available.length - 1] * MINUTE + 1
        : now < cutoff ? Math.min(cutoff, floorMinute(now) + MINUTE) : Infinity
    }
    const resting = current.name === 'break' || current.name === 'break-overtime'
    const task = current.name === 'focus' || current.name === 'overtime'
      ? state.tasks.find(item => item.id === current.timer.taskId) : current.name === 'idle' && !closed && !waiting ? this.chosen(state, today) : undefined

    const appearance = waiting ? 'waiting' : timerFace(current.name, closed, available.length, done, !!task)
    card.dataset.face = appearance
    const header = card.createDiv({ cls: 'op-now-header' })
    const heading = header.createDiv({ cls: 'op-now-heading' })
    const pill = header.createSpan({ cls: 'op-phase' })
    const title = heading.createEl('h2', { cls: 'op-now-title' })
    if (resting) {
      drawIcon(title.createSpan({ cls: 'op-break-icon', attr: { 'aria-hidden': 'true' } }), ...CATEGORIES.break.icons)
      title.createSpan({ text: t(`${current.timer.planned} min break`, `${current.timer.planned} 分钟休息`) })
    } else if (current.name === 'focus' || current.name === 'overtime') {
      title.createSpan({ text: current.timer.activityName || (task ? planTaskLabel(task) : t('Other', '其他')) })
    } else if (waiting) {
      title.createSpan({ text: t('Resting until ', '休眠至 ') + dayClock(opens, today, settings) })
    } else if (closed) {
      title.createSpan({ text: t('Focus ended at ', '今日专注截止于 ') + dayClock(cutoff, today, settings) })
    } else {
      const label = task ? planTaskLabel(task) : done ? t('Focused today', '今日专注') : t('Choose module', '选择模块')
      const choose = title.createEl('button', { cls: 'op-now-choose', attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-label': t('Switch module · ', '切换模块 · ') + label } })
      choose.createSpan({ text: label, cls: task ? undefined : 'op-now-open' })
      drawIcon(choose.createSpan({ cls: 'op-button-icon' }), UI_ICONS.expand)
      choose.dataset.opFocus = 'now-choose'
      choose.addEventListener('click', () => this.showFocusMenu(state, today))
    }
    if (current.name === 'idle' && task?.folder) {
      this.timerTaskButton(heading.createDiv({ cls: 'op-now-detail' }), state, task, task.folder, today)
    } else if (task && (current.name === 'focus' || current.name === 'overtime')) {
      const detail = current.timer.title
      const subtitle = heading.createDiv({ cls: 'op-now-detail' })
      if (detail && detail !== title.textContent && detail !== categoryName(task)) subtitle.createSpan({ text: detail })
      const note = current.timer.note === undefined ? task.note : current.timer.note
      if (note) this.noteLink(subtitle, note, 'now-note', true)
    }
    else if (current.name === 'focus' || current.name === 'overtime') heading.createDiv({ cls: 'op-now-detail', text: current.timer.title })
    else if (current.name === 'idle' && !task && !closed && !waiting && !done) {
      heading.createEl('p', { cls: 'op-hint', text: t('Choose a module for this focus.', '选择本次专注的模块。') })
    }

    if (cutoff !== null && state.stops[today] === undefined && !closed && appearance !== 'near') {
      heading.createEl('p', { cls: 'op-hint', text: t('Until ', '距截止 ') + dayClock(cutoff, today, settings) })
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
    const { icon, label } = drawTimerFace(fruit, appearance)
    drawIcon(pill.createSpan({ cls: 'op-phase-icon', attr: { 'aria-hidden': 'true' } }), icon)
    pill.createSpan({ text: label })
    if (closed) {
      card.addClass('op-now-closed')
      const trail = face.createSvg('svg', { cls: 'op-sleep-trail', attr: { viewBox: '0 0 264 264', 'aria-hidden': 'true' } })
      for (let i = 0; i < 3; i++) trail.createSvg('path', { attr: { d: 'M195 81h9l-9 9h9' } })
      card.createDiv({ cls: 'op-now-actions' })
      return
    }
    this.ring = art.createSvg('circle', { cls: 'op-dial-progress', attr: { cx: '132', cy: '132', r: '109', pathLength: '1' } })
    this.clock = face.createSpan({ cls: 'op-countdown', attr: { role: 'timer' } })

    if (waiting) {
      this.paintClock(dayClock(opens, today, settings), 0, 'idle')
      face.createSpan({ cls: 'op-dial-caption', text: t('Focus starts', '专注开始') })
    } else if (appearance === 'near' && cutoff !== null) {
      this.paintClock(Math.ceil((cutoff - now) / MINUTE) + t(' min', ' 分钟'), 0, 'near')
      face.createSpan({ cls: 'op-dial-caption', text: t('Until ', '距截止 ') + dayClock(cutoff, today, settings) })
    } else if (appearance === 'limited') {
      face.createSpan({ cls: 'op-dial-caption', text: t('Max ', '最长 ') + available.at(-1)! + t(' min', ' 分钟') })
    }

    // Before a focus starts and while a break runs, the dial's length moves five minutes at a time.
    const options = current.name === 'idle' && !done && available.length ? available : current.name === 'break' ? BREAK_OPTIONS : null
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
        this.paintClock(clockText(minutes * MINUTE), minutes / 60, 'idle', minutes)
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
      this.stop = press(t('Discard', '放弃本次'), () => this.stopFocus())
    } else if (current.name === 'overtime') {
      const timer = current.timer
      actions.addClass('op-overtime-actions')
      this.stop = press('', () => this.plugin.act({ type: 'add-overtime', id: timer.id, breakId: crypto.randomUUID() }), true)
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
    } else {
      if (appearance === 'done') this.paintClock(minutesText([...moduleStats(recordsOn(state, today)).values()].reduce((sum, v) => sum + v.time, 0)), 1, 'done')
      const start = press(done ? t('Choose module', '选择模块') : t('Start', '开始'), () => this.startFocus(), true)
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

  private showFocusMenu(state: Plan, today: string, start = false) {
    const anchor = this.contentEl.querySelector<HTMLElement>('.op-now-choose, .op-now-actions button') ?? this.contentEl
    this.moduleMenu(anchor, today, this.chosen(state, today)?.id, task => {
      const current = this.plugin.store!.state
      if (activePlanDay(current, Date.now()) !== today || !this.plugin.configuredPlan(current, today).some(row => row.id === task.id)) return
      this.choice = task.id
      if (start) void this.startFocus()
      else this.render()
    })
  }

  private moduleMenu: OpenModuleMenu = (anchor, day, selected, choose) => {
    const state = this.plugin.store!.state
    const menu = new Menu().setUseNativeMenu(false)
    const today = activePlanDay(state, Date.now())
    const rows = day === today ? this.plugin.configuredPlan(state, day) : dailyPlan(state, day)
    for (const task of rows) {
      const title = createFragment()
      const label = planTaskLabel(task)
      title.createSpan({ cls: 'op-focus-menu-option', text: label, attr: { title: label } })
      menu.addItem(item => item.setSection('open-pomodoro-tasks').setTitle(title).setChecked(task.id === selected).onClick(() => choose(task)))
    }
    if (!rows.length) {
      menu.addItem(item => item.setTitle(t('No modules planned for this date.', '当天尚未安排模块。')).setIsLabel(true))
      if (day <= today && !dayLocked(state, day, Date.now())) menu.addItem(item => item.setTitle(t('Edit plan', '编辑计划')).onClick(() => {
        this.day = day === today ? null : day
        if (this.draft?.day !== day) this.openDraft(this.plugin.store!.state, day)
        this.focusControl('plan-add')?.focus()
      }))
    }
    const { left, bottom } = anchor.getBoundingClientRect()
    menu.showAtPosition({ x: left, y: bottom + 4 }, anchor.ownerDocument)
  }

  private paintClock(text: string, progress: number, stage: string, minutes?: number) {
    this.ring?.style.setProperty('--op-progress', String(Math.max(0, Math.min(1, progress))))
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
    this.resizeCurve?.()
    const state = this.plugin.store?.state
    if (!state || !this.clock) return
    const current = phase(state, now)
    if (current.name === 'idle') return
    const length = current.endsAt - current.timer.startedAt
    if (current.name === 'focus' || current.name === 'break') {
      this.paintClock(clockText(current.endsAt - now), 1 - (current.endsAt - now) / length, current.name, current.timer.planned)
    } else {
      this.paintClock(overText(now - current.endsAt), current.name === 'overtime' ? 1 : 0, current.name)
    }
    if ((current.name === 'focus' || current.name === 'overtime') && this.stop) {
      const discard = current.name === 'focus' && now - current.timer.startedAt < EARLY_FINISH_MS
      const minutes = Math.floor((now - current.timer.startedAt) / MINUTE)
      const label = discard ? t('Discard', '放弃本次') : t(`Record ${minutes} min & rest`, `记录 ${minutes} 分钟并休息`)
      this.stop.toggleClass('op-danger', discard)
      if (this.stop.textContent !== label) this.stop.setText(label)
    }
    if (current.name === 'break' && this.stop) {
      const label = now - current.timer.startedAt < MINUTE ? t('Cancel break', '取消休息') : t('End break', '结束休息')
      if (this.stop.textContent !== label) this.stop.setText(label)
    }
    if (current.name === 'break-overtime' && this.stop) {
      const minutes = Math.floor((now - current.timer.startedAt) / MINUTE)
      const label = t(`End break · ${minutes} min elapsed`, `结束休息 · 已休 ${minutes} 分钟`)
      if (this.stop.textContent !== label) this.stop.setText(label)
    }
  }

  private renderEmptyHistory(page: HTMLElement, state: Plan, day: string, today: string, now: number, saved: Task[]) {
    const panel = page.createEl('section', { cls: 'op-panel op-empty-history' })
    panel.createEl('h2', { text: saved.length ? t('Saved plan', '已保存计划') : t('No records for this day', '这一天没有记录') })
    if (saved.length) {
      panel.createEl('p', { cls: 'op-hint', text: t('No records yet.', '尚无记录。') })
      const list = panel.createEl('ul')
      for (const task of saved) {
        const item = list.createEl('li', { text: planTaskLabel(task) })
        if (task.estimate) item.createSpan({ text: t(' · Target ', ' · 目标 ') + minutesText(task.estimate * MINUTE) })
      }
      const goal = state.goalHoursByDay[day]
      if (goal) panel.createEl('p', { text: t('Daily goal ', '每日目标 ') + minutesText(goal * 60 * MINUTE) })
    }
    const actions = panel.createDiv({ cls: 'op-empty-history-actions' })
    const nearest = !saved.length && nearestRecordedDay(state, day, today)
    if (nearest) {
      textButton(actions, t('View nearest day with records', '查看最近有记录的一天'), () => {
        this.show(nearest)
        this.focusControl('date')?.focus()
      }).dataset.opFocus = 'nearest-recorded-day'
    }
    // A timer can still be running on yesterday's plan after midnight.
    if (state.timer && timerDay(state, state.timer) === day) {
      this.renderTimeline(page, state, day, today, now)
      return
    }
    const locked = dayLocked(state, day, now)
    const cutoff = dayDeadline(state, day)
    if (locked && cutoff !== null) panel.createEl('p', { cls: 'op-cutoff', text: t('Ended at ', '已截止 ') + dayClock(cutoff, day, state.settings) })
    if (day <= today && !locked) {
      if (!this.editor) {
        const add = textButton(actions, t('Add record', '补录记录'), () => this.addRecord())
        add.dataset.opFocus = 'add-record'
      }
      textButton(actions, t('Log sleep', '填写睡眠'), () => this.logSleep(state, day)).dataset.opFocus = 'sleep-' + day
      if (this.editor) panel.append(this.editor.element)
    }
  }

  private renderHistory(page: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const records = recordsOn(state, day)
    const saved = state.days[day] ? dailyPlan(state, day) : undefined
    if (!records.length) {
      this.renderEmptyHistory(page, state, day, today, now, saved ?? [])
      return
    }
    const stats = moduleStats(records)
    const sum = totals(records)
    const summary = page.createEl('section', { cls: 'op-panel op-history-summary', attr: { 'aria-label': t('Daily totals', '当日汇总') } })
    const past = day < today
    if (past) {
      summary.createEl('h2', { text: t('Focus time', '专注用时') })
      const metrics = summary.createDiv({ cls: 'op-history-metrics' })
      metrics.createEl('strong', { text: intervalText(0, sum.focus) })
      metrics.createSpan({ text: sum.pomodoros + t(sum.pomodoros === 1 ? ' pomodoro' : ' pomodoros', ' 个番茄') })
      const hours = state.goalHoursByDay[day]
      if (hours) {
        const goal = hours * 60 * MINUTE
        metrics.createSpan({ text: t('Daily goal ', '每日目标 ') + minutesText(goal) })
        if (sum.focus >= goal) {
          const result = sum.focus === goal ? t('Goal reached', '已达成目标')
            : t('Exceeded goal by ', '超出目标 ') + intervalText(0, sum.focus - goal)
          summary.createDiv({ cls: 'op-history-result', text: result })
        }
      }
    }
    const facts = summary.createEl('dl', { cls: past ? 'op-history-secondary' : '' })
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
    const gapTime = duration > 0 && duration < MINUTE ? intervalText(0, duration) : minutesText(duration, t('', ' '))
    const count = t(holes.length === 1 ? '1 gap' : holes.length + ' gaps', holes.length + ' 段')
    const gapSummary = gapTime + ' · ' + count
    const missing = fact(t('Gaps between records', '记录间空档'), holes.length ? '' : gapSummary)
    if (holes.length) {
      const details = missing.createEl('details')
      details.dataset.historyDay = day
      const summary = details.createEl('summary', { text: gapSummary })
      const body = details.createDiv()
      expandDetails(summary, body)
      for (const gap of holes) textButton(body, intervalRange(gap.start, gap.end, day, state.settings), () => {
        const link = this.focusControl('timeline-gap-' + gap.start)
        link?.focus({ preventScroll: true })
        link?.scrollIntoView({ block: 'center' })
      })
    }
    this.renderTimeline(page, state, day, today, now, holes)
    const breakdown = page.createEl('section', { cls: 'op-panel op-history-modules' })
    breakdown.createEl('h2', { text: t('Module breakdown', '模块明细') })
    breakdown.createEl('p', { cls: 'op-hint', text: (saved ? t('Targets are from the saved plan.', '目标取自当天保存的计划。') : t('No plan was saved for this date.', '这一天没有保存计划。')) })
    const folders = new Set([...(saved ?? []).map(planModuleKey), ...stats.keys()])
    if (!folders.size) return
    const table = breakdown.createEl('table')
    const head = table.createEl('thead').createEl('tr')
    for (const label of [t('Module', '模块'), t('Focus time', '专注用时'), t('Target', '目标'), t('Difference', '差额'), t('Pomodoros', '番茄数')]) head.createEl('th', { text: label, attr: { scope: 'col' } })
    const body = table.createEl('tbody')
    const compact = breakdown.createEl('dl', { cls: 'op-history-list' })
    const report = (parent: HTMLElement, label: string, time: number, target: number | undefined, count: number) => {
      const row = parent.createEl('tr')
      row.createEl('th', { text: label, attr: { scope: 'row' } })
      const delta = time - (target ?? 0)
      const difference = delta ? (delta > 0 ? '+' : '−') + minutesText(Math.abs(delta)) : t('On target', '已达标')
      const comparison = target === undefined ? (saved ? t('Unplanned', '计划外') : '—') : difference
      for (const text of [minutesText(time), target === undefined ? '—' : minutesText(target), comparison, String(count)]) {
        row.createEl('td', { text })
      }
      const item = compact.createDiv()
      item.createEl('dt', { text: label })
      const minutes = Math.floor(time / MINUTE)
      const progress = target === undefined ? String(minutes) : minutes + ' / ' + target / MINUTE
      item.createEl('dd', { cls: 'op-history-progress', text: progress + t(' min', ' 分钟') })
      const countText = count + t(count === 1 ? ' pomodoro' : ' pomodoros', ' 个番茄')
      item.createEl('dd', { cls: 'op-history-detail', text: target === undefined && !saved ? countText : comparison + ' · ' + countText })
    }
    for (const folder of folders) {
      const task = saved?.find(row => planModuleKey(row) === folder)
      let label = namedFocusLabel(folder) ?? displayCategory({ folder })
      if (folder?.startsWith(focusTypePrefix)) label = typeName(folder.slice(focusTypePrefix.length))
      if (folder?.startsWith(otherTaskPrefix)) {
        const detail = task ? specificTask(task) : records.find(row => row.taskId === folder.slice(otherTaskPrefix.length))?.title
        label = [t('Other', '其他'), detail].filter(Boolean).join(' · ')
      }
      report(body, label, stats.get(folder)?.time ?? 0, task ? (task.estimate ?? 0) * MINUTE : undefined, stats.get(folder)?.pomodoros ?? 0)
    }
    const footer = table.createEl('tfoot')
    if (saved) {
      const progress = planProgress(saved, stats)
      report(footer, t('Plan progress', '计划进度'), progress.focus, progress.target, progress.pomodoros)
    } else report(footer, t('Total', '合计'), sum.focus, undefined, sum.pomodoros)
  }

  // --- Later --------------------------------------------------------------------------------------------------------

  openLater() {
    this.later = true
    this.render()
    this.contentEl.querySelector<HTMLInputElement>('[data-op-focus="later-add"]')?.focus()
  }

  private editLater(note: LaterNote) {
    const element = this.contentEl.doc.createElement('div')
    element.className = 'op-later-editor'
    this.laterEditor = { id: note.id, element }
    const input = element.createEl('textarea', { attr: { rows: 2, 'aria-label': t('Edit Later note', '编辑稍后条目') } })
    if (note.text.length <= LATER_TEXT_LIMIT) input.maxLength = LATER_TEXT_LIMIT
    input.value = note.text
    const editKey = 'later-edit-' + note.id
    const close = () => {
      this.laterEditor = undefined
      this.render()
    }
    const save = textButton(element, t('Save', '保存'), () => this.runControlAction(save, async restoreFocus => {
      if (!element.isConnected || save.disabled) return
      input.readOnly = save.disabled = cancel.disabled = true
      const saved = await this.plugin.act({ type: 'edit-park', id: note.id, expected: note.text, text: input.value })
      if (this.laterEditor?.element !== element) return
      if (saved) {
        close()
        restoreFocus(editKey)
      } else {
        input.readOnly = save.disabled = cancel.disabled = false
        restoreFocus(save.dataset.opFocus!)
      }
    }), 'mod-cta')
    save.dataset.opFocus = 'later-save-' + note.id
    const cancel = textButton(element, t('Cancel', '取消'), () => {
      close()
      this.focusControl(editKey)?.focus({ preventScroll: true })
    })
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
  }

  private noteList(parent: HTMLElement, state: Plan) {
    const notes = state.later.filter(note => note.state === 'open')
    const editor = this.laterEditor
    if (editor && !notes.some(note => note.id === editor.id)) this.laterEditor = undefined
    if (!notes.length) parent.createEl('p', { cls: 'op-hint', text: t('Nothing saved for later.', '稍后清单为空。') })
    const list = notes.length ? parent.createEl('ul', { cls: 'op-later-list' }) : undefined
    for (const [index, note] of notes.entries()) {
      const row = list!.createEl('li')
      if (this.laterEditor?.id === note.id) {
        row.appendChild(this.laterEditor.element)
        continue
      }
      row.createSpan({ text: note.text })
      iconButton(row, UI_ICONS.edit, t('Edit Later note', '编辑稍后条目'), () => this.editLater(note)).dataset.opFocus = 'later-edit-' + note.id
      for (const value of ['done', 'dropped'] as const) {
        const neighbor = notes[index + 1] ?? notes[index - 1]
        const button = textButton(row, value === 'done' ? t('Done', '完成') : t('Delete', '删除'), () =>
          this.changeLater(button, { id: note.id, expected: value }, value, neighbor ? 'later-' + value + '-' + neighbor.id : 'later-undo'),
          value === 'dropped' ? 'op-danger' : undefined)
        button.dataset.opFocus = 'later-' + value + '-' + note.id
      }
    }
    // Show Undo in the same redraw as the removal, so a scrolled list never briefly shrinks twice.
    const receipt = [...Array.from(this.pendingLater.values()).reverse(), this.undoNote].find(item =>
      item && state.later.some(note => note.id === item.id && note.state === item.expected))
    if (receipt) {
      const undo = textButton(parent, t('Undo', '撤销'), () =>
        this.changeLater(undo, receipt, 'open', 'later-' + receipt.expected + '-' + receipt.id))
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
    const toggle = page.querySelector<HTMLElement>('.op-later-toggle')!
    toggle.id ||= crypto.randomUUID()
    panel.setAttribute('aria-labelledby', toggle.id)
    const form = panel.createEl('form', { cls: 'op-later-form' })
    const input = form.createEl('input', { attr: { type: 'text', maxlength: LATER_TEXT_LIMIT, placeholder: t('Save a thought for later', '记下稍后处理的想法'), 'aria-label': t('Later note', '稍后速记') } })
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
      if (await this.plugin.act({ type: 'park', id: crypto.randomUUID(), text: input.value })) {
        this.laterText = ''
        if (this.later) {
          this.render()
          this.focusControl('later-add')?.focus({ preventScroll: true })
        }
      }
      else { input.disabled = false; add.disabled = !input.value.trim() }
    }
    const dismiss = () => { this.later = false; this.render(); this.focusControl('later')?.focus({ preventScroll: true }) }
    iconButton(form, UI_ICONS.close, t('Close Later', '关闭稍后'), dismiss)
    panel.onkeydown = event => { if (event.key === 'Escape' && !event.isComposing) dismiss() }
    this.noteList(panel, state)
  }

  private renderNotices(page: HTMLElement, state: Plan, day: string) {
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
      const progress = planProgress(dailyPlan(state, yesterday), moduleStats(prior))
      const sum = totals(prior)
      const facts = [t('Yesterday', '昨天'), t('Plan progress ', '计划进度 ') + minutesText(progress.focus) + ' / ' + minutesText(progress.target),
        sum.pomodoros + t(' pomodoros', ' 个番茄'),
        intervalText(0, gapDuration(dayGaps(state, yesterday))) + t(' unrecorded', ' 未记录'),
        t('Later ', '稍后 ') + state.later.filter(note => note.state === 'open').length]
      notice('recap-' + yesterday, facts.join(' · '), t('Open day review', '查看昨日回顾'), () => this.show(yesterday))
    }
  }

  // --- Timeline -----------------------------------------------------------------------------------------------------

  private logSleep(state: Plan, day: string) {
    addSleep(this.app, day, state.settings, (start, end) =>
      this.plugin.run({ type: 'add-sleep', id: crypto.randomUUID(), day, start, end }))
  }

  private renderTimeline(page: HTMLElement, state: Plan, day: string, today: string, now: number, allGaps = dayGaps(state, day)) {
    const { settings } = state
    const records = recordsOn(state, day)
    const sum = totals(records)
    const panel = page.createEl('section', { cls: 'op-panel op-timeline', attr: { 'aria-label': t('Timeline', '时间线') } })
    const heading = panel.createDiv({ cls: 'op-timeline-heading' })
    heading.createEl('h2', { text: t('Timeline', '时间线') })
    const sleep = sleepOn(state, day)
    const locked = dayLocked(state, day, now)
    const cutoff = dayDeadline(state, day)
    if (cutoff !== null) {
      const clock = dayClock(cutoff, day, settings)
      heading.createSpan({ cls: 'op-cutoff', text: (day < today || locked ? t('Ended at ', '已截止 ') : t('Deadline ', '截止 ')) + clock })
    }
    const best = day === today ? bestDay(state, day) : null
    const alignment = best ? bestAlignment(state, day, best.day) : null
    const controls = heading.createDiv({ cls: 'op-timeline-controls' })
    const shape = dayShape(state, day, now, records)
    const period = day < today ? recordedPeriod(shape, records) : null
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
    const hint = t('Log sleep on both days to align by wake time.', '填写两天的睡眠后可按起床对齐')
    if (alignment) {
      const group = controls.createDiv({ cls: 'op-alignment', attr: { role: 'group', 'aria-label': t('Align personal best', '历史最佳对齐方式') } })
      for (const mode of ['clock', 'wake'] as const) {
        const wake = mode === 'wake'
        const button = textButton(group, wake ? t('By wake time', '按起床') : t('By clock', '按钟点'), () =>
          void this.plugin.act({ type: 'set-best-alignment', value: mode }))
        button.dataset.opFocus = 'align-' + mode
        button.setAttribute('aria-pressed', String(wake === alignment.aligned))
        if (wake && !alignment.available) {
          button.disabled = true
          group.title = hint
          group.setAttribute('aria-description', hint)
        }
      }
    }

    const goalHours = day === today ? settings.goalHours : state.goalHoursByDay[day] ?? 0
    const goal = goalHours * 60 * MINUTE
    let pace: HTMLElement | undefined
    if (day >= today) {
      const summary = panel.createEl('dl', { cls: 'op-focus-summary' })
      const cell = (cls: string, label: string) => {
        const item = summary.createDiv({ cls })
        item.createEl('dt', { text: label })
        return item.createEl('dd')
      }
      const minutes = Math.floor(sum.focus / MINUTE)
      renderMinutes(cell('op-total', t('Cumulative focus', '累计专注')), minutes)
      if (goalHours) {
        const value = cell('op-remaining', t('To ' + goalHours + 'h goal', '距目标 ' + goalHours + ' 小时'))
        const remaining = goalHours * 60 - minutes
        if (remaining > 0) renderMinutes(value, remaining)
        else value.setText(t('Reached', '已达成'))
      }
      if (best) pace = cell('op-pace', t('Vs. best at this time', '比最佳同一时刻'))
    }
    const details = panel.createDiv({ cls: 'op-timeline-details', attr: { id: 'op-timeline-details-' + crypto.randomUUID() } })
    details.hidden = !this.timelineDetails
    const disclosure = textButton(controls, t('More stats', '更多统计'), () => {
      this.timelineDetails = !this.timelineDetails
      details.hidden = !this.timelineDetails
      disclosure.setAttribute('aria-expanded', String(this.timelineDetails))
    }, 'op-timeline-disclosure')
    disclosure.dataset.opFocus = 'timeline-details'
    disclosure.setAttribute('aria-expanded', String(this.timelineDetails))
    disclosure.setAttribute('aria-controls', details.id)
    if (best && alignment) {
      const item = details.createDiv({ cls: 'op-best-details' })
      item.createSpan({ text: t('Personal best ', '历史最佳 ') })
      item.createEl('strong', { text: minutesText(best.focus) })
      item.createSpan({ text: ' · ' + dayText(best.day) })
      if (!alignment.available) item.createDiv({ text: hint })
    }
    const labels = wakeLabels(shape, day, settings, now, locked)
    const wakeItem = details.createSpan({ cls: sleep ? 'op-wake-legend' : 'op-wake-legend op-missing-sleep' })
    wakeItem.createSpan({ text: t('Wake → first focus', '起床→首个专注') + ' ' })
    const logSleep = () => this.logSleep(state, day)
    const wakeValue = !sleep && !locked && day <= today
      ? textButton(wakeItem, labels.detailValue, logSleep, 'op-log-sleep') : wakeItem.createEl('strong', { text: !sleep && day > today ? labels.description : labels.detailValue })
    const awakeEnd = day === today ? now : sleepOn(state, shiftDay(day, 1))?.start
    if (sleep && awakeEnd !== undefined && awakeEnd > sleep.end) {
      const elapsed = awakeEnd - sleep.end
      const focus = accountedSpans(state.records).reduce((sum, record) => record.kind === 'focus'
        ? sum + Math.max(0, Math.min(awakeEnd, record.end) - Math.max(sleep.end, record.start)) : sum, 0)
      details.createSpan({ cls: 'op-hint', text: t('Awake time in focus ', '清醒时段专注占比 ') + Math.round(100 * focus / elapsed) + '%', attr: { 'data-op-awake-focus': '' } })
    }
    const curve = day <= today || records.length || shape.timer
      ? renderFocusCurve(panel.createDiv(), state, day, shape, day < today, this.chartRange === 'recorded' ? period : null, goal, best?.day ?? null, alignment?.offset ?? 0, now,
        current => { if (sleep) wakeValue.setText(current) }, pace)
      : undefined
    if (curve) this.resizeCurve = () => curve.refresh(Date.now())
    if (!records.length && !sleep && day <= today && !shape.timer) panel.createDiv({ cls: 'op-hint', text: t('No records for this day.', '当天无记录。') })
    else if (!sum.focus) panel.createDiv({ cls: 'op-hint', text: t('No completed focus for this day.', '这一天还没有已完成的专注记录。') })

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
      const row = this.renderRecord(list, state, record, day, locked)
      const title = row.querySelector<HTMLElement>('.op-record-title')!
      curve?.linkRow(record, row, title.dataset.curveLabel ?? title.textContent ?? '')
      appendEditor(record.id)
    }
    if (sleep) linkRecord({ ...sleep, source: sleep })
    else if (day <= today) {
      const slot = list.createEl('li', { cls: 'op-sleep-slot' })
      const label = t('Last night’s sleep · Not filled in', '昨晚睡眠 · 待填写')
      if (locked) slot.setText(label)
      else {
        const button = textButton(slot, label, logSleep)
        button.setAttribute('aria-label', t('Log sleep', '填写睡眠'))
        button.dataset.opFocus = 'sleep-' + day
      }
    }
    if (this.expandedGap && (locked || !allGaps.some(gap => gapKey(day, gap) === this.expandedGap))) this.expandedGap = undefined
    if (this.gapSelection && (locked || !allGaps.some(gap => this.gapSelection?.key === gapKey(day, gap)))) {
      this.gapSelection = undefined
    }
    const suggestions = !locked && allGaps.length && (day === today || this.expandedGap) ? gapSuggestions(state, day) : undefined
    const byStart = new Map(records.map(r => [r.source.start, r.source]))
    const byEnd = new Map(records.map(r => [r.source.end, r.source]))
    if (sleep) byEnd.set(sleep.end, sleep)
    const unrecorded = t('Unrecorded', '未记录')
    const rows = [...records.map(record => ({ record, start: record.start })), ...allGaps.map(gap => ({ gap, start: gap.start }))].sort((a, b) => a.start - b.start)
    for (const row of rows) {
      if ('gap' in row) {
        const gapRow = this.renderGap(list, state, row.gap, byEnd.get(row.gap.start), byStart.get(row.gap.end), day, locked, suggestions)
        curve?.linkRow(row.gap, gapRow, unrecorded)
        appendEditor('gap-' + row.start)
      } else if (row.record.id !== sleep?.id && row.record.end > row.record.start) linkRecord(row.record)
    }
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
      const name = link.path.split('/').at(-1)?.replace(/\.md$/i, '') || link.path
      if (this.app.vault.getAbstractFileByPath(link.path)) this.noteLink(row, link.path, key, false, name)
      else row.createSpan({ text: displayFileTitle(name) })
    }
  }

  private recordSubject(parent: HTMLElement,
    record: Pick<TimeRecord, 'id' | 'kind' | 'type' | 'additionalTypes' | 'activityName' | 'title' | 'comment' | 'folder' | 'note' | 'additionalTasks' | 'links'>) {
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
    const category = folder ? displayCategory({ folder }) : record.activityName || legacyType || CATEGORIES.other.name
    const items = focusDetails(record, category)
    if (!items.length && !(folder && legacyType)) { recordCaption(parent, record.kind, category); return }
    const { caption, summary, body } = this.recordDisclosure(parent, record.id, record.kind, category)
    const labels = [caption.textContent ?? '']
    const itemCount = recordLinkedItems(record).size
    if (itemCount) {
      const unit = t(itemCount + (itemCount === 1 ? ' linked item' : ' linked items'), itemCount + ' 个关联项目')
      const count = summary.createSpan({ cls: 'op-record-link-count', text: String(itemCount), attr: { title: unit } })
      caption.after(count)
      summary.setAttribute('aria-label', labels[0] + ' · ' + unit)
    }
    const files = items.filter(item => 'path' in item && !this.app.vault.getFolderByPath(item.path))
    const fileCount = files.length
    if (fileCount > 1) labels.push(t(fileCount + ' linked files', fileCount + ' 个关联文件'))
    if (folder && legacyType) body.createDiv({ text: legacyType })
    if (items.length) {
      const list = body.createEl('ul')
      for (const [index, detail] of items.entries()) {
        const row = list.createEl('li')
        if ('title' in detail) {
          row.createSpan({ text: detail.title })
          labels.push(detail.title)
        } else {
          this.showRecordLink(row, detail, 'linked-' + record.id + '-' + index)
          if (fileCount === 1 && detail === files[0]) labels.push(row.textContent ?? '')
        }
        for (const comment of detail.comments) row.createDiv({ cls: 'op-record-comment', text: comment })
        labels.push(...detail.comments)
      }
    }
    parent.dataset.curveLabel = labels.join(' · ')
  }

  private renderRecord(list: HTMLElement, state: Plan, record: DailyRecord, day: string, locked: boolean) {
    const { settings } = state
    const row = list.createEl('li', { cls: 'op-record', attr: { 'data-kind': record.kind } })
    if (record.kind === 'other' && record.type) row.dataset.activity = record.type
    row.dataset.opFocus = 'timeline-record-' + record.id
    const edit = () => this.openRecordEditor(this.plugin.store?.state ?? state, record.source, record.id, record.source)
    row.addEventListener('dblclick', event => { if (!locked && !(event.target as Element).closest('details, button')) edit() })
    const meta = row.createSpan({ cls: 'op-record-meta' })
    const range = meta.createSpan({ cls: 'op-record-time' })
    const duration = meta.createSpan({ cls: 'op-record-length', text: intervalText(record.start, record.end) })
    for (const side of ['start', 'end'] as const) {
      if (side === 'end') range.appendText('–')
      const edge = range.createSpan({ text: dayClock(record[side], day, settings, record.end - record.start < MINUTE) })
      if (locked) continue
      if (record[side] !== record.source[side]) {
        if (side === 'start' ? record.start < record.source.start : record.end > record.source.end) {
          edge.title = t('Includes a short gap. Recorded time: ', '已含短空档。原始时间 ') + wallClock(record.source[side], settings)
        }
        continue
      }
      edge.addClass('op-scrub')
      edge.title = t('Drag up or down to adjust time', '上下拖动以调整时间')
      const minimumLength = Math.min(MINUTE, record.source.end - record.source.start)
      let drag: { y: number; value: number } | undefined
      let scrubbed = false
      edge.onclick = event => { if (scrubbed) event.stopPropagation() }
      edge.onpointerdown = event => {
        if (event.button !== 0) return
        scrubbed = false
        drag = { y: event.clientY, value: record[side] }; edge.setPointerCapture(event.pointerId)
      }
      edge.onpointermove = event => {
        if (!drag) return
        const offset = Math.round((event.clientY - drag.y) / 6) * MINUTE
        if (offset) scrubbed = true
        const value = record[side] + offset
        const next = side === 'start' ? Math.min(value, record.source.end - minimumLength)
          : Math.max(record.source.start + minimumLength, Math.min(value, Math.max(record.source.end, floorMinute(Date.now()))))
        if (next === drag.value) return
        drag.value = next
        const start = side === 'start' ? next : record.start
        const end = side === 'end' ? next : record.end
        edge.setText(dayClock(next, day, settings, end - start < MINUTE))
        duration.setText(intervalText(start, end))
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
    const { source } = record
    const longOther = source.kind === 'other' && source.type !== 'sleep'
      && source.end - source.start >= this.plugin.longOtherMinutes * MINUTE
    const subject = longOther ? row.createDiv({ cls: 'op-long-other-subject' }) : row
    this.recordSubject(subject.createDiv({ cls: 'op-record-title' }), source)
    if (longOther) {
      row.addClass('op-long-other')
      subject.createSpan({ cls: 'op-long-other-tag', text: t('Long block', '长空档') })
    }
    if (!locked) {
      const button = iconButton(row, UI_ICONS.edit, t('Edit record · ', '编辑记录 · ') + wallClock(record.start, settings) + ' · ' + recordTitle(record), edit)
      button.dataset.opFocus = 'record-' + record.id
      button.dataset.opStart = String(record.start)
    }
    return row
  }

  private async mergeGap(adjacent: TimeRecord, side: MergeSide, gap: GapRange, day: string) {
    const range = mergedRange(adjacent, side, gap)
    return range && this.plugin.act({ type: 'edit-record', id: adjacent.id, expected: adjacent, record: { ...adjacent, ...range }, gap: { day, ...gap } })
  }

  private renderGap(list: HTMLElement, state: Plan, gap: GapRange, previous: TimeRecord | undefined, next: TimeRecord | undefined, day: string, locked: boolean, suggestions?: (gap: GapRange) => string[]) {
    const { settings } = state
    const row = list.createEl('li', { cls: 'op-record op-record-gap' })
    row.dataset.opFocus = 'timeline-gap-' + gap.start
    const meta = row.createSpan({ cls: 'op-record-meta' })
    const range = intervalRange(gap.start, gap.end, day, settings)
    meta.createSpan({ cls: 'op-record-time', text: range })
    meta.createSpan({ cls: 'op-record-length', text: intervalText(gap.start, gap.end) })
    drawIcon(row.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } }), ...GAP_ICONS)
    const description = row.createDiv({ cls: 'op-gap-description' })
    description.createSpan({ cls: 'op-record-title', text: t('Unrecorded', '未记录') })
    row.tabIndex = -1
    if (locked) return row
    const key = gapKey(day, gap)
    let actionPanel: HTMLElement | undefined
    if (this.day !== null) {
      const expanded = this.expandedGap === key
      const trigger = 'gap-actions-' + gap.start
      const toggle = textButton(row, t('Actions', '操作'), () => {
        this.expandedGap = expanded ? undefined : key
        this.gapSelection = undefined
        this.render()
        this.focusControl(trigger)?.focus({ preventScroll: true })
      })
      toggle.dataset.opFocus = trigger
      toggle.dataset.opStart = String(gap.start)
      toggle.setAttribute('aria-label', t('Gap actions', '空档操作') + ' · ' + range)
      toggle.setAttribute('aria-expanded', String(expanded))
      if (!expanded) return row
      actionPanel = row.createDiv({ cls: 'op-history-gap-actions' })
      row.onkeydown = event => {
        if (event.key === 'Escape' && !event.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          toggle.click()
        }
      }
    }
    const labels = suggestions?.(gap) ?? []
    if (this.gapSelection?.key === key && (labels.length < 2 || this.gapSelection.types.some(type => !labels.includes(type)))) {
      this.gapSelection = undefined
    }
    if (labels.length) {
      const choices = (actionPanel ?? description).createDiv({ cls: 'op-gap-labels' })
      const selection = this.gapSelection?.key === key ? this.gapSelection.types : undefined
      const save = (button: HTMLButtonElement, types: string[]) => this.runControlAction(button, async restoreFocus => {
        if (this.pendingGapLabels.has(key)) return
        this.pendingGapLabels.add(key)
        row.querySelectorAll('button').forEach(control => { control.disabled = true })
        const id = crypto.randomUUID()
        let saved = false
        try {
          saved = await this.plugin.act({ type: 'label-gap', id, labels: [...types], gap: { day, ...gap } })
          if (saved) {
            if (this.editor?.day === day && this.editor.key === 'gap-' + gap.start) this.editor = undefined
            restoreFocus('record-' + id)
          }
        } finally {
          this.pendingGapLabels.delete(key)
          if (!saved) this.render()
        }
      })
      let apply: HTMLButtonElement
      for (const label of labels) {
        const name = typeName(label)
        const button = textButton(choices, name, () => {
          if (!selection) return save(button, [label])
          const index = selection.indexOf(label)
          if (index < 0) selection.push(label)
          else selection.splice(index, 1)
          button.setAttribute('aria-pressed', String(index < 0))
          apply.disabled = !selection.length
        })
        button.dataset.opFocus = 'label-' + label + '-' + gap.start
        if (selection) button.setAttribute('aria-pressed', String(selection.includes(label)))
        button.setAttribute('aria-label', selection ? name : t('Label ' + range + ' as ' + name, '将 ' + range + ' 标为' + name))
      }
      if (selection) {
        apply = textButton(choices, t('Apply', '应用'), () => save(apply, selection))
        apply.disabled = !selection.length
        apply.dataset.opFocus = 'apply-labels-' + gap.start
      }
      if (labels.length > 1) {
        const toggle = textButton(choices, selection ? t('Cancel', '取消') : t('Select multiple', '多选'), () => {
          this.gapSelection = selection ? undefined : { key, types: [] }
          this.render()
          this.focusControl('label-' + labels[0] + '-' + gap.start)?.focus({ preventScroll: true })
        })
        toggle.dataset.opFocus = 'multiple-labels-' + gap.start
        toggle.setAttribute('aria-label', toggle.textContent + ' · ' + range)
      }
    }
    const actions = (actionPanel ?? row).createDiv({ cls: 'op-gap-row-actions' })
    for (const side of ['previous', 'next'] as const) {
      const adjacent = side === 'previous' ? previous : next
      const button = iconButton(actions, side === 'previous' ? 'arrow-up' : 'arrow-down', mergeLabel(side, adjacent), () => inFlight(button, async () => {
        if (!adjacent || !await this.mergeGap(adjacent, side, gap, day)) return
        const control = this.contentEl.querySelector<HTMLElement>('[data-op-focus="record-' + CSS.escape(adjacent.id) + '"]')
        if (control) this.showMergeResult(control)
      }))
      button.dataset.opFocus = 'merge-' + side + '-' + gap.start
      button.disabled = !adjacent || this.editor?.key === 'gap-' + gap.start || this.editor?.key === adjacent.id
        || !mergedRange(adjacent, side, gap)
    }
    const add = iconButton(actions, UI_ICONS.add, t('Log time · ', '补录时段 · ') + range,
      () => this.addRecord({ ...gap, kind: 'other' }), 'op-gap-add')
    add.dataset.opFocus = 'gap-' + gap.start
    add.dataset.opStart = String(gap.start)
    add.setAttribute('aria-expanded', String(this.editor?.key === add.dataset.opFocus))
    if (this.pendingGapLabels.has(key)) row.querySelectorAll('button').forEach(control => { control.disabled = true })
    return row
  }
}
