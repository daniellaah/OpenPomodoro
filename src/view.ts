import { bindRowSort } from './row-sort.ts'
import { locale, t } from './locale.ts'
import { type HoverParent, type HoverPopover, ItemView, Keymap, Menu, Notice, Scope, TFile, TFolder, type WorkspaceLeaf } from 'obsidian'
import type OpenPomodoro from './main.ts'
import tomatoArtwork from './tomato.svg'
import { renderFocusCurve } from './focus-curve.ts'
import { addSleep, askOffPlanFocus, CategoryPicker, finishShortFocus, createDetailPicker, openPlanPicker, renderRecordForm } from './modals.ts'
import {
  accountedSpans, availableFocusMinutes, BREAK_OPTIONS, EARLY_FINISH_MS, FOCUS_OPTIONS, MINUTE, SHORT_GAP_MS, bestDay, midnight, dayLocked, floorMinute, dayDeadline, dayGaps, phase,
  categoryName, focusTypePrefix, isManualRecord, namedFocusLabel, recordContext, recordsOn, shiftDay, sleepOn, specificTask, planItemKey, planItems, withPlanItems, dailyPlan, planBasis, planProgress, suggestedModule, moduleStats, targetMet, totals, wallClock, activePlanDay,
  type StartFocus, type PlanItem, type LaterNote, type TimeRecord, type DailyRecord, type Plan, type RecordKind, type RecordLink, type Task,
} from './model.ts'
import { CATEGORIES, GAP_ICONS, UI_ICONS, QUICK_TYPES, recordIcons, recordTitle, typeName } from './catalog.ts'
import { clockText, dayClock, displayCategory, displayFileTitle, drawIcon, iconButton, inFlight, intervalText, minutesText, overText, textButton } from './ui.ts'

export const VIEW_TYPE = 'open-pomodoro-plan'

const longDay = new Intl.DateTimeFormat(locale, { year: 'numeric', weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
const shortDay = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
const dayText = (day: string, format = shortDay) => format.format(new Date(day + 'T00:00:00Z'))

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

const scrollPanes = ['.op-table-scroll', '.op-later', '.op-now-header', '.op-chart-readout', '.op-history-modules']
type Kept = {
  active: HTMLElement | SVGElement | null
  page: number
  hostScroll: { element: HTMLElement; top: number }[]
  row?: { key: string; offset: number }
  panes: { selector: string; top: number; left: number }[]
  openHistoryDay?: string
}
type GapRange = { start: number; end: number }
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
  if ((side === 'previous' ? record.end !== gap.start : record.start !== gap.end) || end - start > 1440 * MINUTE) return
  return { start, end }
}

export class PlannerView extends ItemView implements HoverParent {
  hoverPopover: HoverPopover | null = null
  private readonly plugin: OpenPomodoro
  /** The day on show; null follows today. */
  private day: string | null = null
  /** Selected folder task. Without an override the planner suggests one. */
  private choice?: string
  private nextFocusMinutes?: number
  private nextDeadlineUpdate = Infinity
  private later = false
  private categoryPicker?: CategoryPicker
  private draft?: { day: string; basis: string; rows: Task[]; focus?: { rowId: string; index: number } }
  private laterText = ''
  private undoNote?: LaterReceipt
  private pendingUndo: LaterReceipt[] = []
  private editor?: { day: string; key: string; start: number; element: HTMLElement }
  private shortGaps = false
  private message = ''
  private hidden = new Set<string>()
  private expandedRecords = new Set<string>()
  private selectionDay = ''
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
  onResize() { this.orderPanels(); this.resizeCurve?.() }

  private orderPanels() {
    const columns = this.contentEl.querySelector<HTMLElement>('.op-columns')
    if (!columns) return
    const timer = columns.querySelector<HTMLElement>('.op-now')
    if (!timer) return
    const first = getComputedStyle(timer).order === '-1' ? timer : columns.querySelector('.op-tasks')
    if (first && first !== columns.firstElementChild) {
      const previous = columns.firstElementChild!
      if (first.contains(columns.ownerDocument.activeElement)) columns.append(previous)
      else columns.prepend(first)
    }
  }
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
    const day = activePlanDay(state, Date.now())
    if (dayLocked(state, day, Date.now())) return
    if (!this.draft) { this.day = null; this.openDraft(state, day) }
    const draft = this.draft!
    this.pickCategory(folder => {
      if (this.draft !== draft || draft.rows.some(row => row.folder === folder)) return
      draft.rows.push({ id: crypto.randomUUID(), folder, title: '', note: null, estimate: 25, day, completedAt: null })
      this.render()
    }, anchor, draft.rows.map(row => row.folder))
  }

  private pickCategory(choose: (folder: string) => void, anchor?: HTMLElement, excluded: (string | null)[] = []) {
    if (this.categoryPicker) { this.categoryPicker.inputEl.focus(); return }
    this.categoryPicker = new CategoryPicker(this.app, choose, () => { this.categoryPicker = undefined }, excluded)
    openPlanPicker(this.categoryPicker, anchor?.isConnected ? anchor : undefined)
  }

  private categoryLabel(task: Pick<Task, 'folder'>) {
    const name = displayCategory(task)
    return task.folder && (this.categoryPaths.get(name)?.size ?? 0) > 1 ? task.folder : name
  }

  private detailButton(parent: HTMLElement, row: Task, index: number) {
    const items = planItems(row)
    const item = items[index]
    const add = !item && items.length > 0
    const label = add ? t('＋ Add task', '＋ 添加任务') : item ? specificTask(item) : t('+ Add specific task', '＋ 补充具体任务')
    const button = textButton(parent, label, () => {
      const task = { ...row, title: item?.title ?? '', note: item?.note ?? null }
      const others = this.draft!.rows.flatMap(r => planItems(r).filter((_, i) => r !== row || i !== index).map(entry => ({ folder: r.folder, entry })))
      const picker = createDetailPicker(this.app, task, this.plugin.notes, detail => {
        if (!this.draft?.rows.includes(row)) return
        const next = { ...item, title: detail.title ?? task.title, note: detail.note === undefined ? task.note : detail.note }
        if (specificTask(next) && others.some(({ folder, entry }) => planItemKey(folder, entry) === planItemKey(row.folder, next))) {
          new Notice(t('Already in today’s plan.', '这项任务已在今天的计划中。'))
          return
        }
        const entries = items.slice()
        if (specificTask(next)) entries.splice(index, item ? 1 : 0, next)
        else entries.splice(index, 1)
        Object.assign(row, withPlanItems(row, entries))
        this.draft.focus = specificTask(next) && !next.done && !next.movedTo ? { rowId: row.id, index } : undefined
        this.render()
      }, others.flatMap(({ entry }) => entry.note ? [entry.note] : []))
      openPlanPicker(picker, button)
    }, 'op-task-detail')
    button.dataset.opFocus = 'detail-' + row.id + '-' + index
    button.setAttribute('aria-label', (add ? t('Add task · ', '添加任务 · ') : t('Choose specific task for ', '补充具体任务 · ')) + this.categoryLabel(row))
  }

  private displayItems(parent: HTMLElement, state: Plan, day: string, row: Task, historical: boolean) {
    const today = activePlanDay(state, Date.now())
    const items = planItems(row)
    const saveItems = (entries: PlanItem[]) => this.plugin.act({ type: 'save-plan', day, basis: planBasis(state, day),
      rows: dailyPlan(state, day).map(r => r.id === row.id ? withPlanItems(r, entries) : r) })
    for (const [index, item] of items.entries()) {
      const line = parent.createDiv({ cls: 'op-deliverable' })
      const title = item.title || displayFileTitle(specificTask(item))
      line.toggleClass('op-pinned', !!item.pinned && !item.done)
      if (!item.movedTo) {
        const check = line.createEl('input', { type: 'checkbox', attr: { 'aria-label': t('Task complete · ', '任务完成 · ') + title } })
        check.checked = !!item.done
        check.disabled = historical
        check.dataset.opFocus = 'done-' + row.id + '-' + index
        check.onchange = async () => {
          check.disabled = true
          if (!await saveItems(items.map((entry, i) => i === index ? { ...entry, done: check.checked, pinned: undefined } : entry))) this.render()
        }
      }
      if (item.note) this.noteLink(line, item.note, 'note-' + row.id + '-' + index, false, title)
      else line.createSpan({ text: title })
      line.toggleClass('op-deliverable-done', !!item.done || !!item.movedTo)
      if (item.movedTo) line.createEl('small', { text: '→ ' + item.movedTo })
      if (item.done || item.movedTo) continue
      if (day < today) {
        const transfer = () => this.plugin.act({ type: 'append-plan-item', day: today, folder: row.folder!, moduleId: crypto.randomUUID(),
          item, estimate: row.estimate ?? 25, source: { day, rowId: row.id, index } })
        const key = planItemKey(row.folder, item)
        const already = dailyPlan(state, today).some(r => planItems(r).some(e => planItemKey(r.folder, e) === key))
        const carry = textButton(line, already ? t('In today’s plan', '已加入今天') : t('Bring to today', '带到今天'), () => inFlight(carry, transfer))
        carry.disabled = already || dayLocked(state, today, Date.now())
      } else {
        const pin = iconButton(line, 'pin', (item.pinned ? t('Unpin', '取消置顶') : t('Pin to top', '置顶')) + ' · ' + title, async () => {
          pin.disabled = true
          const rows = dailyPlan(state, day)
          const others = rows.filter(r => r.id !== row.id).map(r => r.items?.some(e => e.pinned)
            ? withPlanItems(r, r.items.map(e => ({ ...e, pinned: undefined }))) : r)
          const rest = items.filter((_, i) => i !== index).map(e => ({ ...e, pinned: undefined }))
          const changed = withPlanItems(row, [{ ...item, pinned: item.pinned ? undefined : true }, ...rest])
          this.choice = undefined
          if (!await this.plugin.act({ type: 'save-plan', day, basis: planBasis(state, day), rows: [changed, ...others] })) this.render()
        }, 'op-pin')
        pin.disabled = historical
        pin.setAttribute('aria-pressed', String(!!item.pinned))
        pin.dataset.opFocus = 'pin-' + row.id + '-' + planItemKey(row.folder, item)

      }
    }
  }

  addRecord(draft?: { start: number; end: number; kind: RecordKind }) {
    const state = this.plugin.store?.state
    if (!state) return
    const now = Date.now()
    const day = this.day ?? activePlanDay(state, now)
    if (dayLocked(state, day, now)) { new Notice(t('This plan day is locked.', '当天计划已截止，记录已锁定。')); return }
    const range = draft ?? this.suggestRecord(state, day, now)
    if (!range) { new Notice(t('No free minutes on this day.', '当天没有可补录的空闲分钟。')); return }
    this.openRecordEditor(state, range, draft ? 'gap-' + draft.start : 'new')
  }

  private showGapResult(control: HTMLElement, merged: boolean) {
    const row = control.closest('.op-record')
    const title = row?.querySelector<HTMLElement>('.op-record-title')
    title?.createSpan({ cls: 'op-gap-saved', attr: { role: 'status' }, text: merged ? t('Merged', '已并入') : t('Logged', '已补录') })
    control.focus({ preventScroll: true })
  }

  private openRecordEditor(state: Plan, draft: { start: number; end: number; kind: RecordKind }, key: string, record?: TimeRecord) {
    const isGap = key.startsWith('gap-')
    const trigger = record ? 'record-' + record.id : isGap ? key : 'add-record'
    const element = this.contentEl.ownerDocument.createElement('div')
    let saved: { id: string; merged: boolean } | undefined
    const close = () => {
      this.editor = undefined
      this.render()
      const focusKey = saved ? 'record-' + saved.id : trigger
      const origin = this.focusControl(focusKey)
      if (origin && saved) {
        this.showGapResult(origin, saved.merged)
        return
      }
      // Deletion can replace several adjacent rows with one gap, or leave no rows at all.
      const next = origin ?? this.timelineControlAt(draft.start) ?? this.contentEl.querySelector<HTMLElement>('.op-add-record')
      next?.focus({ preventScroll: true })
    }
    if (this.editor?.key === key) { close(); return }
    this.editor = { key, start: draft.start, element, day: this.day ?? activePlanDay(state, Date.now()) }
    const markSaved = (id: string, merged: boolean, range: { start: number; end: number }) => {
      saved = { id, merged }
      // A partial fill can leave a short gap on either side of the new record.
      if ([range.start - draft.start, draft.end - range.end].some(ms => ms >= MINUTE && ms < SHORT_GAP_MS)) this.shortGaps = true
    }
    const finishQuick = (id: string, merged: boolean, range: { start: number; end: number }) => {
      if (this.editor?.element !== element) return
      markSaved(id, merged, range)
      close()
    }
    const fullForm = () => {
      element.empty()
      const field = renderRecordForm(this.app, element, {
        state, draft, record, close: () => { if (this.editor?.element === element) close() },
        isGap,
        save: async input => {
          const id = record?.id ?? crypto.randomUUID()
          await this.plugin.run(record ? { type: 'edit-record', id, expected: record, record: input } :
            { type: 'add-record', id, record: input })
          if (isGap && this.editor?.element === element) markSaved(id, false, input)
        },
        remove: record ? () => this.plugin.run({ type: 'delete-record', id: record.id, expected: record }) : undefined,
      })
      return field
    }
    if (isGap) {
      element.addClass('op-form', 'op-gap-panel')
      const heading = element.createDiv({ cls: 'op-gap-heading' })
      heading.createSpan({ cls: 'op-gap-range', text: wallClock(draft.start, state.settings) + '–' +
        wallClock(draft.end, state.settings) + ' · ' + intervalText(draft.start, draft.end) })
      iconButton(heading, 'x', t('Close', '关闭'), close)
      const picks = element.createDiv({ cls: 'op-gap-picks' })
      this.renderGapActions(picks, state, draft, finishQuick)
      textButton(element, t('Custom entry', '自定义补录'), () => this.focusEditorField(fullForm()), 'op-gap-custom')
    }
    const first = isGap ? element.querySelector<HTMLButtonElement>('.op-gap-picks button')! : fullForm()
    element.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); close() } }
    this.render()
    this.focusEditorField(first)
  }

  private focusEditorField(field: HTMLInputElement | HTMLButtonElement) {
    field.focus({ preventScroll: true })
    if (field.tagName === 'INPUT') (field as HTMLInputElement).select()
    field.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  private timelineControlAt(time: number) {
    const controls = this.contentEl.querySelectorAll<HTMLElement>('[data-op-start]')
    return Array.from(controls).reverse().find(control => Number(control.dataset.opStart) <= time) ?? controls[0]
  }

  /** Where a new record most likely belongs: right after the day's last one, half an hour long. */
  private suggestRecord(state: Plan, day: string, now: number) {
    const { settings } = state
    const gap = dayGaps(state, day, false, MINUTE).at(-1)
    if (gap) return { start: gap.start, end: gap.end, kind: 'focus' as const }
    const begin = midnight(day, settings)
    const today = day === activePlanDay(state, now)
    const limit = today ? Math.min(now, state.timer?.startedAt ?? now) : midnight(shiftDay(day, 1), settings)
    let end = limit
    const occupied = state.records.filter(r => r.start < limit && r.end > begin).sort((a, b) => b.end - a.end)
    for (const record of occupied) {
      if (end - record.end >= MINUTE) {
        return { start: record.end, end: Math.min(end, record.end + 30 * MINUTE), kind: 'focus' as const }
      }
      end = Math.min(end, record.start)
    }
    if (end - begin < MINUTE) return
    const start = Math.max(begin, end - 30 * MINUTE)
    return { start, end, kind: 'focus' as const }
  }

  /** Start a focus on the chosen task, or ask what it is for when there is none. */
  async startFocus(taskId?: string | null) {
    const store = this.plugin.store
    if (!store) return
    const state = store.state
    const draft = this.draft
    const now = Date.now()
    const choices = availableFocusMinutes(dayDeadline(state, activePlanDay(state, now)), now)
    const minutes = Math.min(this.nextFocusMinutes ?? state.settings.focusMinutes, choices.at(-1) ?? 0)
    if (!choices.includes(minutes)) {
      new Notice(t('Too little time before today’s focus cutoff.', '距离今日专注截止时间不足一个番茄。'))
      return
    }
    const task = taskId === undefined ? this.chosen(state, activePlanDay(state, Date.now())) : state.tasks.find(item => item.id === taskId)
    const subject = task ? {} : await askOffPlanFocus(this.app)
    if (!subject) return
    const focus: StartFocus = { type: 'start-focus', id: crypto.randomUUID(),
      taskId: task?.id ?? null, ...subject, minutes }
    const saved = draft ? await this.plugin.act({ type: 'save-and-start', plan: { type: 'save-plan', day: draft.day,
      basis: draft.basis, rows: draft.rows.map(row => row.id === task?.id ? task : row) }, focus }) : await this.plugin.act(focus)
    if (saved) {
      if (this.draft === draft) this.draft = undefined
      this.choice = undefined
      this.nextFocusMinutes = undefined
      if (this.day) this.show(null)
      else if (draft) this.render()
    }
  }

  /** Short sessions can be kept without earning a pomodoro. */
  async stopFocus() {
    const timer = this.plugin.store?.state.timer
    if (timer?.kind !== 'focus') return
    const elapsed = Date.now() - timer.startedAt
    if (elapsed < EARLY_FINISH_MS) {
      const answer = await finishShortFocus(this.app, clockText(elapsed))
      if (!answer) return
      if (answer === 'discard' && Date.now() - timer.startedAt < EARLY_FINISH_MS) {
        await this.plugin.act({ type: 'discard-focus', id: timer.id })
        return
      }
      await this.plugin.act({ type: 'keep-short-focus', id: timer.id, breakId: crypto.randomUUID() })
      return
    }
    await this.plugin.act({ type: 'stop-focus', id: timer.id, breakId: crypto.randomUUID() })
  }

  private chosen(state: Plan, today: string): Task | undefined {
    if (this.draft && this.draft.day === today) {
      const pinned = this.draft.rows.find(r => r.items?.some(e => e.pinned && !e.done && !e.movedTo))
      if (pinned && !this.choice) return pinned
      const selection = this.draft.focus
      const row = selection && this.draft.rows.find(r => r.id === selection.rowId)
      if (row && selection) {
        const items = planItems(row)
        const item = items[selection.index]
        if (item && !item.done && !item.movedTo) return withPlanItems(row, [item, ...items.filter((_, i) => i !== selection.index)])
      }
      const preview = { ...state, days: { ...state.days, [today]: this.draft.rows } }
      return suggestedModule(preview, today, this.draft.rows.some(row => row.id === this.choice) ? this.choice : undefined)
    }
    return suggestedModule(state, today, this.choice)
  }

  private show(day: string | null) {
    this.expandedRecords.clear()
    this.editor = undefined
    this.day = day
    this.render()
  }

  /** Snapshot editable values before detaching a form at a deadline or day change. */
  private retainClosingDrafts(state: Plan, now: number) {
    const today = activePlanDay(state, now)
    const closed = (day: string) => dayLocked(state, day, now) || day < today
    const save = (day: string, section: string, value: string) => {
      const key = 'open-pomodoro:recovery:' + day
      const existing: string[] = this.app.loadLocalStorage(key) ?? []
      const text = section + '\n' + value
      if (!existing.includes(text)) this.app.saveLocalStorage(key, [...existing, text])
    }
    if (this.draft && closed(this.draft.day)) {
      save(this.draft.day, t('Plan draft', '计划草稿'), this.draft.rows.map(row =>
        [row.folder, String(row.estimate ?? '') + t(' min', ' 分钟'), ...planItems(row).map(item =>
          [item.done ? '✓' : '', item.title, item.note, item.movedTo].filter(Boolean).join(' '))].join(' · ')).join('\n'))
      this.draft = undefined
    }
    if (this.editor && (dayLocked(state, this.editor.day, now) || (this.day === null && this.editor.day !== today))) {
      const editor = this.editor
      const fields = Array.from(editor.element.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select'))
        .filter(field => field.getClientRects().length && (!(field instanceof HTMLInputElement) || field.type !== 'radio' || field.checked))
      const values = fields.map(field => [field.getAttribute('aria-label') || field.closest('.setting-item')?.querySelector('.setting-item-name')?.textContent, field.value].filter(Boolean).join(' · '))
      save(editor.day, t('Record draft', '补录草稿'), [editor.element.innerText, ...values].join('\n'))
      this.editor = undefined
    }
  }

  private renderRecoveredDrafts(page: HTMLElement, day: string) {
    const key = 'open-pomodoro:recovery:' + day
    const saved: string[] | null = this.app.loadLocalStorage(key)
    if (!saved?.length) return
    const details = page.createEl('details', { cls: 'op-panel op-recovery' })
    details.createEl('summary', { text: t('Unsaved drafts · ', '未保存的草稿 · ') + day })
    const field = details.createEl('textarea', { attr: { readonly: '', 'aria-label': t('Draft contents', '草稿内容') } })
    field.value = saved.join('\n\n')
    textButton(details, t('Select draft text', '选中草稿以复制'), () => { field.focus(); field.select() })
  }

  // --- Rendering ----------------------------------------------------------------------------------------------------

  render() {
    const root = this.contentEl
    this.cancelRowSort?.()
    this.cancelRowSort = undefined
    this.resizeCurve = undefined
    this.nextDeadlineUpdate = Infinity
    const kept = this.remember()
    if (this.plugin.store) this.retainClosingDrafts(this.plugin.store.state, Date.now())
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
    const today = activePlanDay(state, now)
    if (this.day === today) this.day = null
    const day = this.day ?? today
    if (this.selectionDay !== today) { this.choice = undefined; this.selectionDay = today }
    if (this.editor && (this.editor.day !== day || dayLocked(state, day, now))) this.editor = undefined
    if (this.draft && (this.draft.day !== today || dayLocked(state, today, now))) this.draft = undefined
    this.moveFocusedRow = undefined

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
    this.renderRecoveredDrafts(page, day)
    if (day === today) this.renderRecoveredDrafts(page, shiftDay(day, -1))
    if (this.later) this.renderLater(page, state)
    if (day === today) {
      const columns = page.createDiv({ cls: 'op-columns' })
      this.renderTasks(columns, state, day, today, now)
      this.renderNow(columns, state, now, today)
      this.orderPanels()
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
    const active = root.ownerDocument.activeElement as HTMLElement | SVGElement | null
    const bounds = root.getBoundingClientRect()
    const row = root.ownerDocument.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 1)?.closest<HTMLElement>('.op-record')
    const panes = scrollPanes.flatMap(selector => {
      const pane = root.querySelector(selector)
      return pane && (pane.scrollTop || pane.scrollLeft) ? [{ selector, top: pane.scrollTop, left: pane.scrollLeft }] : []
    })
    const hostScroll: Kept['hostScroll'] = []
    for (let node = root.parentElement; node; node = node.parentElement) {
      if (node.scrollTop) hostScroll.push({ element: node, top: node.scrollTop })
    }
    return {
      active: root.contains(active) ? active : null, page: root.scrollTop, panes, hostScroll,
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
    for (const pane of kept.hostScroll) pane.element.scrollTop = pane.top
    root.scrollTop = kept.page
    if (kept.row) {
      const row = this.focusControl(kept.row.key)
      if (row) root.scrollTop += row.getBoundingClientRect().top - root.getBoundingClientRect().top - kept.row.offset
    }
    const key = kept.active?.dataset.opFocus
    const target = root.contains(kept.active) ? kept.active : key && this.focusControl(key)
    if (target) target.focus({ preventScroll: true })
  }

  private focusControl(key: string) {
    return this.contentEl.querySelector<HTMLElement>('[data-op-focus="' + CSS.escape(key) + '"]')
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
      if (this.later) this.focusControl('later-add')?.focus({ preventScroll: true })
    })

  }

  private renderTasks(columns: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const past = day < today || dayLocked(state, day, now)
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
    const pinIndex = ordered.findIndex(r => r.items?.some(e => e.pinned && !e.done && !e.movedTo))
    if (!draft && pinIndex > 0) ordered.unshift(...ordered.splice(pinIndex, 1))
    const panel = columns.createEl('section', { cls: 'op-panel op-tasks' })
    columns.toggleClass('op-other-day', past)
    const heading = panel.createDiv({ cls: 'op-plan-heading' })
    heading.createEl('h2', { text: t('Today’s tasks', '今日任务') })
    const allItems = rows.flatMap(planItems)
    if (allItems.length) heading.createSpan({ text: allItems.filter(e => e.done).length + ' / ' + allItems.length + t(' complete', ' 已完成') })
    const scroll = panel.createDiv({ cls: 'op-table-scroll' })
    const table = scroll.createEl('table', { cls: 'op-table', attr: { 'aria-label': t('Daily plan', '每日计划') } })
    table.toggleClass('op-editing', !!draft)
    const head = table.createEl('thead').createEl('tr')
    for (const [label, cls] of [['#', 'op-order-head'], [t('Module', '模块'), ''], [t('Pomodoros', '番茄数'), 'op-pomodoros-head'],
      [draft ? t('Target minutes', '目标分钟') : t('Focus / target', '专注用时 / 目标'), 'op-spent-head']]) head.createEl('th', { text: label, cls, attr: { scope: 'col' } })
    if (draft) {
      const add = iconButton(head.createEl('th', { cls: 'op-menu-head' }), UI_ICONS.add, t('Add module', '添加模块'), () => this.addTask(add), 'op-add-category')
      add.dataset.opFocus = 'plan-add'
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
    const activeFolder = selected?.folder
    const display = (row: Task, index: number) => {
      const line = body.createEl('tr', { cls: 'op-task' })
      line.toggleClass('op-task-current', !past && activeFolder === row.folder)
      line.toggleClass('op-task-done', met(row))
      const order = line.createEl('td', { cls: 'op-order-cell' }).createSpan({ cls: 'op-order-slot' })
      const sortable = !past && !met(row) && pending.length > 1 && !stale
      if (!(draft && sortable)) {
        const marker = order.createSpan({ cls: 'op-order-number' })
        if (met(row)) { drawIcon(marker, 'timer'); marker.setAttribute('role','img'); marker.ariaLabel = t('Time target met', '已达到时间目标') }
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
      const select = () => { this.choice = row.id; this.render() }
      if (canSelect) {
        const title = textButton(cell, this.categoryLabel(row), select, 'op-task-title')
        title.dataset.opFocus = 'select-' + row.id
        title.setAttribute('aria-pressed', String(activeFolder === row.folder))
        line.onclick = event => { if (!(event.target as Element).closest('button,a,input')) select() }
      } else cell.createSpan({ cls: 'op-task-title', text: this.categoryLabel(row) })
      if (draft) {
        const entries = planItems(row)
        entries.forEach((item, index) => {
          const entry = cell.createDiv({ cls: 'op-deliverable' })
          this.detailButton(entry, row, index)
          iconButton(entry, 'x', t('Remove task · ', '移除任务 · ') + specificTask(item), () => {
            Object.assign(row, withPlanItems(row, entries.filter((_, i) => i !== index)))
            if (this.draft) this.draft.focus = undefined
            this.render()
          })
        })
        this.detailButton(cell, row, entries.length)
      } else if (planItems(row).length) this.displayItems(cell.createDiv({ cls: 'op-task-list' }), state, day, row, past)
      else cell.createDiv({ cls: 'op-task-detail', text: t('No linked task', '未关联任务') })
      const count = stats.get(row.folder)?.pomodoros ?? 0
      const poms = line.createEl('td', { cls: 'op-pomodoros' })
      if (count) {
        const amount = poms.createSpan({ cls: 'op-tomato-count' })
        amount.createEl('img', { cls: 'op-tomato', attr: { src: tomatoArtwork, alt: t('Pomodoros', '番茄数') } })
        amount.appendText(' × ' + count)
      } else {
        const amount = poms.createSpan({ cls: 'op-tomato-count op-zero' })
        drawIcon(amount.createSpan({ attr: { 'aria-hidden': 'true' } }), 'timer')
        amount.appendText('0')
      }
      poms.setAttribute('aria-label', t('Pomodoros', '番茄数') + ' · ' + count)
      const spent = line.createEl('td', { cls: 'op-spent' })
      if (draft) {
        const targetLabel = spent.createEl('label', { cls: 'op-plan-target' })
        targetLabel.createSpan({ cls: 'op-metric-label', text: t('Target', '目标') })
        const field = targetLabel.createEl('input', { cls: 'op-target-minutes', attr: { type: 'number', min: 0, max: 1440, step: 1, 'aria-label': t('Target minutes · ', '目标分钟 · ') + this.categoryLabel(row) } })
        targetLabel.createSpan({ cls: 'op-metric-label', text: t('min', '分钟') })
        field.defaultValue = row.estimate?.toString() ?? ''
        field.dataset.opFocus = 'minutes-' + row.id
        field.oninput = () => {
          row.estimate = field.value === '' ? null : field.valueAsNumber
          field.setAttribute('aria-invalid', String(!field.validity.valid || row.estimate === null))
          updateSaveButtons()
          refreshTotal()
        }
        const remove = iconButton(line.createEl('td', { cls: 'op-menu-cell' }), UI_ICONS.remove, t('Remove · ', '移除 · ') + this.categoryLabel(row), () => {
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
    this.cancelRowSort = bindRowSort(body, scroll, move)
    ordered.forEach(display)
    if (!rows.length) {
      const empty = body.createEl('tr').createEl('td', { cls: 'op-empty', attr: { colspan: draft ? 5 : 4 } })
      if (past) empty.setText(t('No modules planned.', '尚未安排模块。'))
      else textButton(empty, t('Add your first task', '添加第一个任务'), () => this.addTask())
    }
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
      const cancel = () => { this.draft = undefined; this.render(); this.focusControl('edit-plan')?.focus({ preventScroll: true }) }
      textButton(actions, t('Cancel', '取消'), cancel)
      panel.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); cancel() } }
      const save = async (asDefault: boolean) => {
        if (await this.plugin.act({ type: 'save-plan', day, basis: draft.basis, rows: draft.rows, asDefault })) cancel()
      }
      saveButtons.push(textButton(actions, t('Save plan', '保存计划'), () => save(false), 'mod-cta'))
      saveButtons.push(textButton(actions, t('Save as default plan', '保存为默认计划'), () => save(true)))
      updateSaveButtons()
      panel.createSpan({ cls: 'op-sr-only', text: this.message, attr: { role: 'status' } })
    } else {
      const edit = textButton(heading, t('Edit plan', '编辑计划'), () => this.openDraft(state, day))
      edit.disabled = past
      if (past) edit.title = t('This plan day is locked.', '当天计划已截止。')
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
    link.title = path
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
    const card = columns.createEl('section', { cls: 'op-panel op-now', attr: { 'aria-label': t('Now', '当前专注') } })
    const current = phase(state, now)
    const cutoff = dayDeadline(state, today)
    const available = availableFocusMinutes(cutoff, now)
    const rows = this.draft?.rows ?? dailyPlan(state, today)
    const done = current.name === 'idle' && rows.some(row => (row.estimate ?? 0) > 0) && !this.chosen(state, today)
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
      title.createSpan({ text: current.timer.activityName || (task ? this.categoryLabel(task) : t('Other', '其他')) })
      pill.setText(current.name === 'focus' ? t('Focus', '专注') : t('Overtime', '超时'))
      pill.dataset.tone = 'focus'
    } else if (closed) {
      title.createSpan({ text: t('Focus ended at ', '今日专注截止于 ') + dayClock(cutoff, today, settings) })
      pill.setText(t('Closed', '已截止'))
      pill.dataset.tone = 'ready'
    } else {
      const choose = title.createEl('button', { cls: 'op-now-choose', attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-label': t('Switch focus target · ', '切换专注对象 · ') + (task ? this.categoryLabel(task) : t('Other', '其他')) } })
      choose.createSpan({ text: task ? this.categoryLabel(task) : done ? t('Focused today', '今日专注') : t('Off-plan focus', '临时专注'), cls: task ? undefined : 'op-now-open' })
      drawIcon(choose.createSpan({ cls: 'op-button-icon' }), UI_ICONS.expand)
      choose.dataset.opFocus = 'now-choose'
      choose.addEventListener('click', event => this.nowMenu(state, today).showAtMouseEvent(event))
      if (done) {
        const stats = moduleStats(state, recordsOn(state, today))
        const targetsMet = rows.every(row => !row.estimate || targetMet(row, stats.get(row.folder)?.time ?? 0))
        pill.setText(targetsMet ? t('Targets met', '已达标') : t('Tasks cleared', '任务已处理'))
      } else pill.setText(task ? t('Practice', '练习') : t('Other', '其他'))
      pill.dataset.tone = 'ready'
    }
    pill.toggleClass('op-phase-live', current.name === 'focus' || current.name === 'break')
    if (task) {
      const detail = current.name === 'focus' || current.name === 'overtime' ? current.timer.title : specificTask(task)
      const subtitle = heading.createDiv({ cls: 'op-now-detail' })
      const running = current.name === 'focus' || current.name === 'overtime'
      const note = running && current.timer.note !== undefined ? current.timer.note : task.note
      const name = note && (!task.title || detail === specificTask({ title: '', note })) ? displayFileTitle(detail) : detail
      if (note) this.noteLink(subtitle, note, 'now-note', false, name || undefined)
      else if (detail && detail !== this.categoryLabel(task)) subtitle.createSpan({ text: detail })
      subtitle.title = name

    }
    else if (current.name === 'focus' || current.name === 'overtime') heading.createDiv({ cls: 'op-now-detail', text: current.timer.title })
    else if (current.name === 'idle' && !closed && !done) heading.createEl('p', { cls: 'op-hint', text: t('Start an off-plan focus.', '开始一次计划外专注。') })

    if (current.name === 'idle' && !closed && !available.length) {
      heading.createEl('p', { cls: 'op-hint', text: t('Less than 25 minutes before the deadline at ', '距截止时间不足 25 分钟 · ') + dayClock(cutoff!, today, settings) })
    } else if (current.name === 'idle' && !closed && available.length < FOCUS_OPTIONS.length) {
      heading.createEl('p', { cls: 'op-hint', text: t('Longest focus before cutoff: ', '截止前最长可专注 ') + minutesText((available.at(-1) ?? 0) * MINUTE) })
    }
    const dial = card.createDiv({ cls: 'op-clock' })
    const face = dial.createDiv({ cls: 'op-dial' })
    const art = face.createSvg('svg', { cls: 'op-dial-track', attr: { viewBox: '0 0 264 264', 'aria-hidden': 'true' } })
    art.createSvg('circle', { attr: { cx: '132', cy: '132', r: '109' } })
    const fruit = closed ? face.createDiv({ cls: 'op-sleep-body' }) : face
    fruit.createEl('img', { cls: 'op-dial-fruit', attr: { src: tomatoArtwork, alt: closed ? t('Sleeping tomato', '休眠中的番茄') : '' } })
    if (closed) {
      card.addClass('op-now-closed')
      const expression = fruit.createSvg('svg', { cls: 'op-sleep-face', attr: { viewBox: '0 0 264 264', 'aria-hidden': 'true' } })
      expression.createSvg('path', { attr: { d: 'M83 133q13 14 26 0m46 0q13 14 26 0' } })
      expression.createSvg('ellipse', { attr: { cx: 132, cy: 155, rx: 4, ry: 5 } })
      const trail = face.createSvg('svg', { cls: 'op-sleep-trail', attr: { viewBox: '0 0 264 264', 'aria-hidden': 'true' } })
      for (let i = 0; i < 3; i++) trail.createSvg('path', { attr: { d: 'M195 81h9l-9 9h9' } })
      card.createDiv({ cls: 'op-now-actions' })
      return
    }
    this.ring = art.createSvg('circle', { cls: 'op-dial-progress', attr: { cx: '132', cy: '132', r: '109', pathLength: '1' } })
    this.clock = face.createSpan({ cls: 'op-countdown', attr: { role: 'timer' } })

    if (current.name === 'idle' && !available.length) this.paintClock(clockText(settings.focusMinutes * MINUTE), 0)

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
      this.stop = press(t('End focus', '结束专注'), () => this.stopFocus())
    } else if (current.name === 'overtime') {
      const timer = current.timer
      actions.addClass('op-overtime-actions')
      const actual = press(t('Record & rest', '记录并休息'), () => this.stopFocus(), true)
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
    } else if (done) {
      this.paintClock(minutesText([...moduleStats(state, recordsOn(state, today)).values()].reduce((sum, v) => sum + v.time, 0)), 1, true)
      const start = press(this.draft ? t('Save & start', '保存并开始') : t('Off-plan focus', '临时专注'), () => this.startFocus(null), true)
      start.disabled = !available.length
    } else {
      const label = this.draft ? t('Save & start', '保存并开始') : t('Start', '开始')
      const start = press(label, () => this.startFocus(), true)
      if (this.draft && task) start.title = label + ' · ' + (specificTask(task) || this.categoryLabel(task))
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
    menu.addItem(item => item.setTitle(t('Other…', '其他…')).setIcon(UI_ICONS.edit).onClick(() => { void this.startFocus(null) }))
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
    this.resizeCurve?.()
    const state = this.plugin.store?.state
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
      const label = now - current.timer.startedAt >= EARLY_FINISH_MS ? t('Finish & record', '结束并记录') : t('End focus', '结束专注')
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
    const records = recordsOn(state, day, !this.shortGaps)
    const stats = moduleStats(state, records)
    const sum = totals(records)
    const saved = state.days[day] ? dailyPlan(state, day) : undefined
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
    const manual = accountedSpans(records).filter(isManualRecord)
    fact(t('Manual records', '手动记录'), minutesText(manual.reduce((total, row) => total + row.end - row.start, 0)))
      .createEl('small', { text: String(manual.length) + t(' records', ' 条') })
    const holes = dayGaps(state, day, !this.shortGaps, this.shortGaps ? MINUTE : SHORT_GAP_MS)
    const gapTime = minutesText(holes.reduce((total, gap) => total + gap.end - gap.start, 0))
    const missing = fact(t('Unrecorded', '未记录'), holes.length ? '' : records.length ? gapTime : '—')
    if (holes.length) {
      const details = missing.createEl('details')
      details.dataset.historyDay = day
      details.createEl('summary', { text: gapTime })
      for (const gap of holes) textButton(details, dayClock(gap.start, day, state.settings) + '–' + dayClock(gap.end, day, state.settings), () => {
        const link = page.querySelector<HTMLElement>('[data-op-focus="gap-' + gap.start + '"]')
        link?.focus({ preventScroll: true })
        link?.scrollIntoView({ block: 'center' })
      })
    }
    const absorbed = records.reduce((sum, r) => sum + Math.max(0, r.source.start - r.start) + Math.max(0, r.end - r.source.end), 0)
    if (absorbed) summary.createEl('small', { text: t('Includes automatically assigned gaps · ', '含自动并入的短空档 · ') + minutesText(absorbed) })
    this.renderTimeline(page, state, day, today, now)
    const details = saved?.filter(row => planItems(row).length)
    if (details?.length) {
      const tasks = page.createEl('section', { cls: 'op-panel op-history-items' })
      tasks.createEl('h2', { text: t('Planned tasks', '当日任务') })
      for (const row of details) {
        tasks.createEl('h3', { text: this.categoryLabel(row) })
        this.displayItems(tasks, state, day, row, true)
      }
    }
    const breakdown = page.createEl('section', { cls: 'op-panel op-history-modules' })
    breakdown.createEl('h2', { text: t('Module breakdown', '模块明细') })
    breakdown.createEl('p', { cls: 'op-hint', text: (saved ? t('Targets are from the saved plan.', '目标取自当天保存的计划。') : t('No plan was saved for this date.', '这一天没有保存计划。')) })
    const folders = new Set([...(saved ?? []).map(row => row.folder), ...stats.keys()])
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
      const task = saved?.find(row => row.folder === folder)
      const label = folder?.startsWith(focusTypePrefix) ? typeName(folder.slice(focusTypePrefix.length))
        : namedFocusLabel(folder) ?? this.categoryLabel({ folder })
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

  private noteList(parent: HTMLElement, state: Plan) {
    const notes = state.later.filter(note => note.state === 'open')
    if (!notes.length) parent.createEl('p', { cls: 'op-hint', text: t('Nothing saved for later.', '稍后清单为空。') })
    const list = notes.length ? parent.createEl('ul', { cls: 'op-later-list' }) : undefined
    for (const [index, note] of notes.entries()) {
      const row = list!.createEl('li')
      row.createSpan({ text: note.text })
      const today = activePlanDay(state, Date.now())
      const add = textButton(row, t('Add to today', '加入今天'), () => this.pickCategory(async folder => {
        if (await this.plugin.act({ type: 'append-plan-item', day: today, folder, moduleId: crypto.randomUUID(),
          item: { title: note.text, note: null }, laterId: note.id })) new Notice(t('Added to today’s plan.', '已加入今天的计划。'))
      }, add))
      add.disabled = dayLocked(state, today, Date.now())
      for (const value of ['done', 'dropped'] as const) {
        const button = textButton(row, value === 'done' ? t('Done', '完成') : t('Delete', '删除'), async () => {
          const receipt = { id: note.id, expected: value }
          this.pendingUndo.unshift(receipt)
          const saved = await this.plugin.act({ type: 'park-state', id: note.id, expected: 'open', value })
          this.pendingUndo = this.pendingUndo.filter(item => item !== receipt)
          if (saved) {
            this.undoNote = receipt
            const neighbor = notes[index + 1] ?? notes[index - 1]
            this.focusControl(neighbor ? 'later-' + value + '-' + neighbor.id : 'later-undo')?.focus({ preventScroll: true })
          }
        }, value === 'dropped' ? 'op-danger' : undefined)
        button.dataset.opFocus = 'later-' + value + '-' + note.id
      }
    }
    // Show Undo in the same redraw as the removal, so a scrolled list never briefly shrinks twice.
    const receipt = [...this.pendingUndo, this.undoNote].find(item =>
      item && state.later.some(note => note.id === item.id && note.state === item.expected))
    if (receipt) {
      const undo = textButton(parent, t('Undo', '撤销'), async () => {
        if (await this.plugin.act({ type: 'park-state', ...receipt, value: 'open' })) {
          this.undoNote = undefined
          this.focusControl('later-' + receipt.expected + '-' + receipt.id)?.focus({ preventScroll: true })
        }
      })
      undo.dataset.opFocus = 'later-undo'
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
    if (!records.some(record => record.kind === 'focus') && !state.timer && (totals(prior).focus || state.days[yesterday]?.some(row => planItems(row).some(item => !item.done && !item.movedTo)))) {
      const progress = planProgress(dailyPlan(state, yesterday), moduleStats(state, prior))
      const sum = totals(prior)
      const facts = [t('Yesterday', '昨天'), t('Plan progress ', '计划进度 ') + minutesText(progress.focus) + ' / ' + minutesText(progress.target),
        sum.pomodoros + t(' pomodoros', ' 个番茄'),
        minutesText(dayGaps(state, yesterday).reduce((sum, gap) => sum + gap.end - gap.start, 0)) + t(' unrecorded', ' 未记录'),
        t('Later ', '稍后 ') + state.later.filter(note => note.state === 'open').length]
      notice('recap-' + yesterday, facts.join(' · '), t('Open day review', '查看昨日回顾'), () => this.show(yesterday))
    }
    const gap = dayGaps(state, day).reverse().find(gap => gap.end - gap.start > 15 * MINUTE && now - gap.end <= 180 * MINUTE)
    if (gap && now < (dayDeadline(state, day) ?? Infinity)) {
      notice('gap-' + gap.start, dayClock(gap.start, day, state.settings) + '–' + dayClock(gap.end, day, state.settings) + t(' unrecorded', ' 未记录'), t('View gap', '查看空档'), () => {
        const button = page.querySelector<HTMLElement>('[data-op-focus="gap-' + gap.start + '"]')
        button?.focus({ preventScroll: true })
        button?.scrollIntoView({ block: 'center' })
      })
    }
  }

  // --- Timeline -----------------------------------------------------------------------------------------------------

  private renderTimeline(page: HTMLElement, state: Plan, day: string, today: string, now: number) {
    const { settings } = state
    const accounted = recordsOn(state, day)
    const records = this.shortGaps ? recordsOn(state, day, false) : accounted
    const sum = totals(records)
    const panel = page.createEl('section', { cls: 'op-panel op-timeline', attr: { 'aria-label': t('Timeline', '时间线') } })
    const heading = panel.createDiv({ cls: 'op-timeline-heading' })
    heading.createEl('h2', { text: t('Timeline', '时间线') })
    const sleep = sleepOn(state, day)
    const locked = dayLocked(state, day, now)
    if (day <= today && !locked) {
      const add = heading.createEl('button', { cls: 'op-add-record', attr: { type: 'button' } })
      drawIcon(add.createSpan({ cls: 'op-button-icon' }), UI_ICONS.add)
      add.createSpan({ text: t('Add record', '补录记录') })
      add.dataset.opFocus = 'add-record'
      add.addEventListener('click', () => this.addRecord())
      add.setAttribute('aria-expanded', String(this.editor?.key === 'new'))
    }
    const cutoff = dayDeadline(state, day)
    if (cutoff !== null) {
      const clock = dayClock(cutoff, day, settings)
      heading.createSpan({ cls: 'op-hint', text: t('Deadline ', '截止 ') + clock + (locked ? t(' · Locked', ' · 已锁定') : '') })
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
    const plannedFolders = new Set(dailyPlan(state, day).map(row => row.folder))
    const offPlan = [...moduleStats(state, records)].filter(([folder, stats]) => !plannedFolders.has(folder) && stats.time > 0)
    if (offPlan.length) {
      const breakdown = offPlan.map(([folder, stats]) => {
        const label = folder?.startsWith(focusTypePrefix) ? typeName(folder.slice(focusTypePrefix.length))
          : namedFocusLabel(folder) ?? this.categoryLabel({ folder })
        return label + ' ' + minutesText(stats.time)
      })
      legend.createSpan({ cls: 'op-hint', text: t('Off-plan · ', '计划外 · ') + breakdown.join(' · ') })
    }
    const awakeEnd = day === today ? now : sleepOn(state, shiftDay(day, 1))?.start
    if (sleep && awakeEnd !== undefined && awakeEnd > sleep.end) {
      const elapsed = awakeEnd - sleep.end
      const focus = accountedSpans(state.records).reduce((sum, record) => record.kind === 'focus'
        ? sum + Math.max(0, Math.min(awakeEnd, record.end) - Math.max(sleep.end, record.start)) : sum, 0)
      legend.createSpan({ cls: 'op-hint', text: t('Awake time in focus ', '清醒时段专注占比 ') + Math.round(100 * focus / elapsed) + '%' })
    }
    const best = day === today ? bestDay(state, day) : null
    if (best && day <= today) entry('op-legend-best', t('Personal best', '历史最佳'), minutesText(best.focus), '· ' + dayText(best.day))
    const goal = (day === today ? settings.goalHours : state.goalHoursByDay[day] ?? 0) * 60 * MINUTE
    if (goal) {
      entry('op-legend-goal', t('Daily focus goal', '每日专注目标'), minutesText(goal), sum.focus >= goal ? t('· reached', '· 已达成') : day === today ? '· ' + minutesText(goal - sum.focus) + t(' left', ' 剩余') : undefined)
    }
    const revealRow = (start: number, recordId?: string) => {
      this.shortGaps = true
      this.render()
      return this.contentEl.querySelector<HTMLElement>(`[data-op-focus="${recordId ? CSS.escape('record-' + recordId) : 'gap-' + start}"]`)?.closest<HTMLElement>('.op-record') ?? null
    }
    const curve = day === today || records.length
      ? renderFocusCurve(panel.createDiv(), state, day, records, goal, best?.day ?? null, day === today ? now : null, revealRow)
      : undefined
    if (curve) this.resizeCurve = () => curve.refresh(day === today ? Date.now() : null)
    if (!records.length && !sleep && day <= today && !(day === today && state.timer)) panel.createDiv({ cls: 'op-hint', text: t('No records for this day.', '当天无记录。') })
    else if (!sum.focus) panel.createDiv({ cls: 'op-hint', text: t('No completed focus for this day.', '这一天还没有已完成的专注记录。') })

    const list = panel.createEl('ol', { cls: 'op-records' })
    list.addEventListener('click', event => {
      const target = event.target as Element
      if (event.defaultPrevented || target.closest('summary, button, a, input, select, textarea')) return
      const details = target.closest('.op-record')?.querySelector<HTMLDetailsElement>('.op-record-disclosure')
      if (!details || list.win.getSelection()?.isCollapsed === false) return
      details.open = !details.open
    })
    const shortTimer = (r: TimeRecord) => r.planned !== null && r.end - r.start < MINUTE
    const hasShortTimer = records.some(r => shortTimer(r.source))
    const appendEditor = (key: string) => {
      if (this.editor?.key === key) list.createEl('li').append(this.editor.element)
    }
    const linkRecord = (record: DailyRecord) => {
      if (!this.shortGaps && shortTimer(record.source)) {
        curve?.linkRow(record, null, recordTitle(record.source), record.id)
        return
      }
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
        const button = textButton(slot, label, () => addSleep(this.app, day, settings, (start, end) =>
          this.plugin.run({ type: 'add-sleep', id: crypto.randomUUID(), day, start, end })))
        button.setAttribute('aria-label', t('Log sleep', '填写睡眠'))
        button.dataset.opFocus = 'sleep-' + day
      }
    }
    const allGaps = dayGaps(state, day, !this.shortGaps, MINUTE)
    const byStart = new Map(records.map(r => [r.source.start, r.source]))
    const byEnd = new Map(records.map(r => [r.source.end, r.source]))
    if (sleep) byEnd.set(sleep.end, sleep)
    const unrecorded = t('Unrecorded', '未记录')
    const rows = [...records.map(record => ({ record, start: record.start })), ...allGaps.map(gap => ({ gap, start: gap.start }))].sort((a, b) => a.start - b.start)
    for (const row of rows) {
      if ('gap' in row) {
        if (!this.shortGaps && row.gap.short) {
          curve?.linkRow(row.gap, null, t('Unrecorded · short gap', '未记录 · 短空档'))
          continue
        }
        const gapRow = this.renderGap(list, state, row.gap, byEnd.get(row.gap.start), byStart.get(row.gap.end), day, locked)
        curve?.linkRow(row.gap, gapRow, unrecorded)
        appendEditor('gap-' + row.start)
      } else if (row.record.id !== sleep?.id && row.record.end > row.record.start) linkRecord(row.record)
    }
    const hasMerged = accounted.some(r => r.start < r.source.start || r.end > r.source.end)
    const shortInside = hasMerged || allGaps.some(gap => gap.short)
    const toggleRow = list.createEl('li')
    const label = hasShortTimer
      ? (this.shortGaps ? t('Hide short records and gaps', '隐藏短记录和空档') : t('Show short records and gaps', '显示短记录和空档'))
      : (this.shortGaps ? t('Hide short gaps', '隐藏短空档') : t('Show short gaps', '显示短空档'))
    const toggle = textButton(toggleRow, label, () => { this.shortGaps = !this.shortGaps; this.render() })
    toggle.setAttribute('aria-pressed', String(this.shortGaps))
    toggle.dataset.opFocus = 'short-gaps'
    toggleRow.hidden = !shortInside && !hasShortTimer
    if (this.editor && !panel.contains(this.editor.element)) {
      // A save or sync may replace the edited row before the form closes.
      const neighbor = this.timelineControlAt(this.editor.start)?.closest('li')
      const slot = list.ownerDocument.createElement('li')
      list.insertBefore(slot, neighbor ? neighbor.nextSibling : list.firstChild)
      slot.append(this.editor.element)
    }
    if (day > today && !rows.length) {
      panel.createEl('p', { cls: 'op-empty', text: t('Nothing is recorded on a day that has not begun.', '这一天还没有开始。') })
    }
  }

  private recordDisclosure(parent: HTMLElement, id: string, kind: RecordKind, activity: string, note = '') {
    const details = parent.createEl('details', { cls: 'op-record-disclosure' })
    details.open = this.expandedRecords.has(id)
    details.ontoggle = () => {
      if (!details.isConnected) return
      if (details.open) this.expandedRecords.add(id)
      else this.expandedRecords.delete(id)
    }
    const summary = details.createEl('summary')
    const caption = recordCaption(summary, kind, activity, note)
    summary.dataset.opFocus = 'record-summary-' + id
    const body = details.createDiv({ cls: 'op-record-expanded' })
    const chevron = summary.createSpan({ cls: 'op-disclosure-chevron', attr: { 'aria-hidden': 'true' } })
    drawIcon(chevron, UI_ICONS.next)
    return { caption, body }
  }

  private showRecordLinks(parent: HTMLElement, links: RecordLink[], id: string) {
    const list = parent.createEl('ul', { cls: 'op-linked-items', attr: { 'aria-label': t('Linked items', '关联项目') } })
    links.forEach((link, index) => {
      const row = list.createEl('li')
      if ('url' in link) {
        row.createEl('a', { cls: 'op-file-link', text: link.url, attr: { href: link.url, target: '_blank', rel: 'noopener noreferrer' } })
      } else {
        const title = link.path.split('/').at(-1)?.replace(/\.md$/i, '') || link.path
        if (this.app.vault.getAbstractFileByPath(link.path)) this.noteLink(row, link.path, 'linked-' + id + '-' + index, false, title)
        else row.setText(title)
      }
    })
  }

  private recordSubject(parent: HTMLElement, state: Plan,
    record: Pick<TimeRecord, 'id' | 'kind' | 'type' | 'activityName' | 'title' | 'comment' | 'folder' | 'taskId' | 'note' | 'start' | 'additionalTasks' | 'links'>) {
    if (record.kind !== 'focus') {
      const activity = record.activityName || (record.kind === 'other' && record.type !== 'other' ? typeName(record.type) : '')
      if (record.links?.length) {
        const { caption, body } = this.recordDisclosure(parent, record.id, record.kind, activity, record.title)
        parent.dataset.curveLabel = caption.textContent ?? ''
        this.showRecordLinks(body, record.links, record.id)
      } else recordCaption(parent, record.kind, activity, record.title)
      return
    }
    const { folder, note } = recordContext(state, record)
    const legacyType = record.type && record.type !== 'pomodoro' ? typeName(record.type) : ''
    const category = folder ? displayCategory({ folder }) : record.activityName || legacyType || CATEGORIES.other.name
    const tasks = [{ title: record.title || note?.split('/').at(-1)?.replace(/\.md$/i, '') || '', note, comment: record.comment },
      ...(record.additionalTasks ?? [])].filter(task => task.comment || (task.title && (task.note || task.title !== category)))
    if (!tasks.length && !record.links?.length && !(folder && legacyType)) { recordCaption(parent, record.kind, category); return }
    const { caption, body } = this.recordDisclosure(parent, record.id, record.kind, category)
    if (folder && legacyType) body.createDiv({ text: legacyType })
    if (tasks.length) {
      const list = body.createEl('ul')
      for (const [index, task] of tasks.entries()) {
        const item = list.createEl('li')
        if (task.note && this.app.vault.getAbstractFileByPath(task.note)) this.noteLink(item, task.note, 'record-note-' + record.id + '-' + index, false, task.title)
        else item.createSpan({ text: task.title || category })
        if (task.comment) item.createDiv({ cls: 'op-record-comment', text: task.comment })
      }
    }
    if (record.links?.length) this.showRecordLinks(body, record.links, record.id)
    parent.dataset.curveLabel = [caption.textContent, ...tasks.flatMap(task => [task.title, task.comment])].filter(Boolean).join(' · ')
  }

  private renderRecord(list: HTMLElement, state: Plan, record: DailyRecord, day: string, locked: boolean) {
    const { settings } = state
    const row = list.createEl('li', { cls: 'op-record', attr: { 'data-kind': record.kind } })
    row.dataset.opFocus = 'timeline-record-' + record.id
    const edit = () => this.openRecordEditor(this.plugin.store?.state ?? state, record.source, record.id, record.source)
    row.addEventListener('dblclick', event => { if (!locked && !(event.target as Element).closest('details, button')) edit() })
    const meta = row.createSpan({ cls: 'op-record-meta' })
    const range = meta.createSpan({ cls: 'op-record-time' })
    const duration = meta.createSpan({ cls: 'op-record-length', text: intervalText(record.start, record.end) })
    for (const side of ['start', 'end'] as const) {
      if (side === 'end') range.appendText('–')
      const edge = range.createSpan({ text: dayClock(record[side], day, settings) })
      if (locked) continue
      if (record[side] !== record.source[side]) {
        if (side === 'start' ? record.start < record.source.start : record.end > record.source.end) {
          edge.title = t('Includes a short gap. Recorded time: ', '已含短空档。原始时间 ') + wallClock(record.source[side], settings)
        }
        continue
      }
      edge.addClass('op-scrub')
      edge.title = t('Drag up or down to adjust time', '上下拖动以调整时间')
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
        drag.value = side === 'start' ? Math.min(value, record.end - MINUTE) : Math.max(record.start + MINUTE, Math.min(value, floorMinute(Date.now())))
        edge.setText(dayClock(drag.value, day, settings))
        duration.setText(intervalText(side === 'start' ? drag.value : record.start, side === 'end' ? drag.value : record.end))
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
    this.recordSubject(row.createDiv({ cls: 'op-record-title' }), state, record.source)
    if (!locked) {
      const button = iconButton(row, UI_ICONS.edit, t('Edit record · ', '编辑记录 · ') + wallClock(record.start, settings) + ' · ' + recordTitle(record), edit)
      button.dataset.opFocus = 'record-' + record.id
      button.dataset.opStart = String(record.start)
    }
    return row
  }

  private renderGapActions(parent: HTMLElement, state: Plan, gap: { start: number; end: number },
    done: (id: string, merged: boolean, range: typeof gap) => void) {
    const picks = parent.createDiv({ cls: 'op-gap-options', attr: { role: 'group', 'aria-label': t('Log directly as', '直接记为') } })
    picks.createSpan({ cls: 'op-hint', text: t('Log directly as', '直接记为') })
    for (const type of QUICK_TYPES) {
      const button = textButton(picks, typeName(type), () => inFlight(button, async () => {
        const id = crypto.randomUUID()
        if (await this.plugin.act({ type: 'add-record', id,
          record: { start: gap.start, end: gap.end, kind: 'other', type, title: '', taskId: null } })) done(id, false, gap)
      }))
    }
    for (const side of ['previous', 'next'] as const) {
      const adjacent = state.records.find(r => side === 'previous' ? r.end === gap.start : r.start === gap.end)
      if (!adjacent || !mergedRange(adjacent, side, gap)) continue
      const button = textButton(parent, mergeLabel(side, adjacent), () => inFlight(button, async () => {
        if (await this.mergeGap(adjacent, side, gap)) done(adjacent.id, true, gap)
      }), 'op-gap-merge')
    }
  }

  private async mergeGap(adjacent: TimeRecord, side: MergeSide, gap: GapRange) {
    const range = mergedRange(adjacent, side, gap)
    return range && this.plugin.act({ type: 'edit-record', id: adjacent.id, expected: adjacent, record: { ...adjacent, ...range } })
  }

  private renderGap(list: HTMLElement, state: Plan, gap: GapRange, previous: TimeRecord | undefined, next: TimeRecord | undefined, day: string, locked: boolean) {
    const { settings } = state
    const row = list.createEl('li', { cls: 'op-record op-record-gap' })
    row.dataset.opFocus = 'timeline-gap-' + gap.start
    const meta = row.createSpan({ cls: 'op-record-meta' })
    const range = dayClock(gap.start, day, settings) + '–' + dayClock(gap.end, day, settings)
    meta.createSpan({ cls: 'op-record-time', text: range })
    meta.createSpan({ cls: 'op-record-length', text: intervalText(gap.start, gap.end) })
    drawIcon(row.createSpan({ cls: 'op-record-icon', attr: { 'aria-hidden': 'true' } }), ...GAP_ICONS)
    row.createSpan({ cls: 'op-record-title', text: t('Unrecorded', '未记录') })
    if (locked) { row.tabIndex = -1; row.dataset.opFocus = 'gap-' + gap.start; return row }
    const actions = row.createDiv({ cls: 'op-gap-row-actions' })
    for (const side of ['previous', 'next'] as const) {
      const adjacent = side === 'previous' ? previous : next
      const button = iconButton(actions, side === 'previous' ? 'arrow-up' : 'arrow-down', mergeLabel(side, adjacent), () => inFlight(button, async () => {
        if (!adjacent || !await this.mergeGap(adjacent, side, gap)) return
        const control = this.contentEl.querySelector<HTMLElement>('[data-op-focus="record-' + CSS.escape(adjacent.id) + '"]')
        if (control) this.showGapResult(control, true)
      }))
      button.dataset.opFocus = 'merge-' + side + '-' + gap.start
      button.disabled = !adjacent || this.editor?.key === 'gap-' + gap.start || this.editor?.key === adjacent.id
        || !mergedRange(adjacent, side, gap)
    }
    const add = textButton(actions, t('Log time', '补录'), () => this.addRecord({ ...gap, kind: 'other' }), 'op-gap-add')
    add.setAttribute('aria-label', t('Log time · ', '补录时段 · ') + range)
    add.dataset.opFocus = 'gap-' + gap.start
    add.dataset.opStart = String(gap.start)
    add.setAttribute('aria-expanded', String(this.editor?.key === add.dataset.opFocus))
    return row
  }
}
