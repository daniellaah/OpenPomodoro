import { resumeHistory, resumePoint } from './task-resume.ts'
import { compose, contentOf, partsOf } from './task-composer.ts'
import { bindingKey, partText, pathsOf, type TaskLabel } from './task-content.ts'
import { DefaultPlanEditor, renderDefaultPreview } from './default-plan-editor.ts'
import { displayTooltip, Menu, Modal, Notice, type TAbstractFile } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { CategoryPicker } from './module-picker.ts'
import { confirm, openPlanPicker } from './modals.ts'
import { renderEntry, type EntryDraft, type EntryTarget, type Source } from './task-entry.ts'
import { historyPicker } from './task-history-picker.ts'
import { taskHistory, reuseTask, sameHistoryItem } from './task-history.ts'
import { TaskPathPicker } from './task-path-picker.ts'
import { renderMinutes } from './timeline-duration.ts'
import { tomatoCount } from './tomato-count.ts'
import { bindRowSort } from './row-sort.ts'
import { closeMotion, isClosing, openMotion, turnChevron } from './motion.ts'
import { errorText, t } from './locale.ts'
import { moduleTools, planAllocation } from './plan-allocation.ts'
import { PlanDraft } from './plan-draft.ts'
import {
  activePlanDay, hasFocusBudget, dailyPlan, defaultPlanOn, dayDeadline, dayLocked, focusModuleKey, MINUTE, moduleDone,
  moduleStats, planBasis, planModuleKey, planProgress, recentOtherModuleNames, recordsOn, runningModuleId, timerDay, TITLE_LIMIT,
  type Action, type DailyRecord, type LaterNote, type LaterTransfer, type Plan, type Task,
} from './model.ts'
import { assignmentKey, taskSnapshot, type TaskAssignment, groupRows, markPlanTask, moveRow, restoreRow, withSubtasks, withTasks, type PlanTask, type Subtask } from './plan-list.ts'
import { openSubtaskEditor } from './subtask-editor.ts'
import { UndoToast } from './undo-toast.ts'
import { dayClock, drawIcon, iconButton, minutesText, planTaskLabel, runUiAction, textButton } from './ui.ts'

type UndoMove = {
  day: string
  before: Task[]
  after: Task[]
  transfer: LaterTransfer & { restoreAt: number }
  taskId: string
  focusHours: Plan['focusHoursChanges']
  defaults: Plan['defaults']
}

function canUndoMove(undo: UndoMove, state: Plan, day: string, records: DailyRecord[]) {
  return undo.day === day && undo.focusHours === state.focusHoursChanges && undo.defaults === state.defaults
    && undo.after === state.days[day] && !records.some(record => record.tasks?.some(task => (task.parent?.id ?? task.id) === undo.taskId))
}

/** The latest removal from the plan, kept while the undo prompt shows and the day's modules are the same. */
type UndoRemoval = {
  day: string
  /** Puts the removed module or task back into the rows as they are now. */
  restore: (rows: Task[]) => Task[]
  module?: Task
  /** The restored row to focus: a module id, or a module id and task id. */
  focus: { module: string; task?: string }
  days: Plan['days']
  focusHours: Plan['focusHoursChanges']
  defaults: Plan['defaults']
}

function canUndoRemoval(undo: UndoRemoval, state: Plan, day: string) {
  if (undo.day !== day || undo.focusHours !== state.focusHoursChanges || undo.defaults !== state.defaults) return false
  return undo.days === state.days || sameModules(undo.days[day], state.days[day])
}

// Recording a timer can reorder the same modules while a removal is still undoable.
function sameModules(before: Task[] = [], after: Task[] = []) {
  const saved = new Set(before)
  return before.length === after.length && after.every(row => saved.has(row))
}

// In a small split preserve the chapter number and the first word that
// distinguishes siblings with an otherwise identical long prefix.
function compactTitles(items: TaskLabel[]) {
  const words = items.map(item => item.title.split(/[\s_–-]+/u))
  const counts = new Map<string, number>()
  for (const parts of words) for (const token of new Set(parts)) counts.set(token, (counts.get(token) ?? 0) + 1)
  return new Map(items.map((item, i) => {
    const parts = words[i]
    const unique = parts.findIndex((token, j) => j > 0 && token.length > 1 && counts.get(token) === 1)
    const chapter = parts.find(token => /^(?:ch)?\d+/i.test(token))
    const short = (chapter || item.path || /[-_]/.test(item.title)) && item.title.length > 24 && unique > 1
      ? (chapter || parts[0].slice(0, 6)) + '…' + parts.slice(unique, unique + 2).join(' ') : undefined
    return [item, short] as const
  }))
}

function menuAt(button: HTMLElement, fill: (menu: Menu) => void) {
  const menu = new Menu().setUseNativeMenu(false)
  fill(menu)
  const { left, bottom } = button.getBoundingClientRect()
  menu.showAtPosition({ x: left, y: bottom }, button.ownerDocument)
}

function moduleTimeDisplay(amount: HTMLElement, row: Task, today: boolean) {
  const spent = amount.createSpan({ cls: 'op-plan-spent' })
  const number = spent.createSpan({ cls: 'op-plan-spent-number' })
  spent.createSpan({ cls: 'op-plan-slash', text: ' / ' })
  spent.createSpan({ cls: 'op-plan-target-number', text: String(row.estimate ?? 0) })
  spent.appendText('m')
  const target = row.estimate ?? 0
  const fill = target ? amount.createDiv({ cls: 'op-target-track' }).createSpan() : undefined
  const delta = target && today ? amount.createSpan({ cls: 'op-plan-delta' }) : undefined
  return (ms: number) => {
    const minutes = Math.floor(ms / MINUTE)
    number.setText(String(minutes))
    if (fill) fill.style.width = Math.min(100, ms / (target * MINUTE) * 100) + '%'
    if (delta) {
      const diff = minutes - target
      delta.setText(diff < 0 ? t(-diff + 'm left', '还差 ' + -diff + 'm')
        : diff > 0 ? t(diff + 'm over', '超出 ' + diff + 'm') : t('Target met', '时长已达标'))
    }
  }
}

export class DailyPlanList {
  private expanded = new Set<string>()
  private resumeIndex?: { state: Plan; lookup: ReturnType<typeof resumeHistory> }

  private resumeRounds(state: Plan) {
    if (this.resumeIndex?.state !== state) this.resumeIndex = { state, lookup: resumeHistory(state) }
    return this.resumeIndex.lookup
  }

  private openSubtasks = new Set<string>()
  private unfinishedDay?: string
  private showEarlier = new Set<string>()
  private subtaskEditor?: Modal
  private undoMove?: UndoMove
  private undoRemoval?: UndoRemoval
  private toast?: UndoToast
  /** What the plan last drew, so an undo from the prompt or the keyboard restores into the current rows. */
  private drawn?: { state: Plan; day: string; rows: Task[] }
  private defaultTab?: 'preview' | DefaultPlanEditor
  get defaultEditor() { return this.defaultTab === 'preview' ? undefined : this.defaultTab }
  private draft?: PlanDraft
  private folderQuery = ''
  private bindings: ReturnType<OpenPomodoro['planBindings']> = new Map()
  private get editing() { return !!this.draft }
  get dirty() { return this.draft?.dirty || this.editingRow }
  updatePreview?: (rows: Task[]) => void

  prepare(state: Plan, day: string, now: number) {
    if (!this.draft) return
    if (this.draft.day !== day || dayLocked(state, day, now)) this.endEditing()
    else if (this.draft.refresh(state, this.minuteFocus?.typing)) this.minuteFocus = undefined
  }

  previewRows(state: Plan, day: string) {
    return this.draft?.day === day ? this.draft.preview() : dailyPlan(state, day)
  }

  // Vault events are debounced. A new link can already show the right file by the time the event arrives.
  private shownLinks = new Map<string, TAbstractFile | null>()

  draftLinksChanged(paths: ReadonlySet<string>) {
    if (this.defaultTab === 'preview' && this.drawn) {
      const { state, day } = this.drawn
      if (defaultPlanOn(state, day).some(row => row.folder && paths.has(row.folder))) return true
    }
    if (!this.draft) return false
    for (const path of paths) {
      if (this.shownLinks.has(path) && this.shownLinks.get(path) !== this.plugin.app.vault.getAbstractFileByPath(path)) return true
    }
    return false
  }

  private rowsFor(state: Plan, day: string) {
    return this.draft?.day === day ? this.draft.rows : dailyPlan(state, day)
  }

  private moduleDraft?: { row: Task; title: string }
  private entryAfter?: string
  private picker?: CategoryPicker
  private childPicker?: TaskPathPicker
  private history?: Modal
  private sessionEntries = new Set<string>()
  private minuteFocus?: { id: string; before: string; typing?: boolean; press?: Promise<void> }
  private taskDrafts = new Map<string, EntryDraft>()
  private entryParent?: string
  private entryItem?: string
  private editingTask?: string
  dismissTaskEntry?: (after?: Promise<void>) => void
  private closeSuggestions?: () => void
  private cancelSort: (() => void)[] = []
  private moves = new WeakMap<Element, (step: number) => void>()
  private pending = false
  private cancelLaterDrag?: () => void

  constructor(private plugin: OpenPomodoro, private root: HTMLElement, private redraw: () => void, private movedLater: () => void,
    private openNote: (path: string, event: MouseEvent) => void,
    private startItem: (day: string, module: Task, item: TaskAssignment) => void) {}

  updateRunning?: (stamp: number) => void

  get editingRow() { return !!this.moduleDraft || !!this.root.querySelector('.op-entry-cancel') }

  isEditing(day: string) { return this.editing && this.drawn?.day === day }

  endEditing() {
    this.folderQuery = ''
    this.draft = undefined
    this.minuteFocus = undefined
    this.sessionEntries.clear()
    this.bindings = new Map()
    this.forgetRemoval()
    this.editingTask = undefined
    this.moduleDraft = undefined
  }

  reset() {
    // Replacing a focused field during a redraw is not the end of its editing session.
    const field = this.root.querySelector<HTMLInputElement>('.op-plan-minutes input:focus')
    if (field) field.onblur = null
    else this.minuteFocus = undefined
    this.shownLinks.clear()
    this.updatePreview = undefined
    this.updateRunning = undefined
    this.dismissTaskEntry = undefined
    this.closeSuggestions?.()
    this.closeSuggestions = undefined
    for (const cancel of this.cancelSort) cancel()
    this.cancelSort = []
    this.moves = new WeakMap()
    this.cancelLaterDrag?.()
  }

  close() { this.reset(); this.picker?.close(); this.childPicker?.close(); this.history?.close(); this.subtaskEditor?.close(); this.forgetRemoval() }

  /** Undo the latest removal while its prompt shows (Cmd/Ctrl+Z in the planner). */
  undoLatest() { return this.toast?.undo() ?? false }

  private forgetRemoval() {
    this.undoRemoval = undefined
    this.toast?.hide()
  }

  /** Keep a receipt for a staged removal and offer to undo it at the bottom of the pane. */
  private offerUndo(removal: Omit<UndoRemoval, 'days' | 'focusHours' | 'defaults'>, name: string, detail: string) {
    const saved = this.plugin.store!.state
    const receipt: UndoRemoval = { ...removal, days: saved.days, focusHours: saved.focusHoursChanges, defaults: saved.defaults }
    this.undoRemoval = receipt
    const host = this.root.parentElement ?? this.root
    if (!this.toast) this.toast = new UndoToast(host)
    this.toast.show(name, detail, () => void this.restoreRemoval(receipt), () => {
      if (this.undoRemoval === receipt) this.undoRemoval = undefined
    })
  }

  private async restoreRemoval(receipt: UndoRemoval) {
    const drawn = this.drawn
    if (this.undoRemoval !== receipt || !drawn || !canUndoRemoval(receipt, drawn.state, drawn.day)) return
    this.undoRemoval = undefined
    const ok = await this.save(drawn.state, drawn.day, receipt.restore(drawn.rows), { restoredModule: receipt.module })
    if (!ok) return
    const { module, task } = receipt.focus
    const block = this.root.querySelector<HTMLElement>('.op-plan-module[data-sort-id="' + CSS.escape(module) + '"]')
    const row = task ? block?.querySelector<HTMLElement>(':is(.op-child-line, .op-task-branch)[data-sort-id="' + CSS.escape(task) + '"]') : block?.querySelector<HTMLElement>(':scope > .op-module-line')
    if (row) {
      // The restored row lights up once where it went back, so the eye finds it.
      row.removeClass('op-restored')
      void row.offsetWidth
      row.addClass('op-restored')
    }
    const control = task ? (this.editing ? 'remove-' : 'done-') + task : this.editing ? 'delete-' + module : 'expand-' + module
    this.focus(control, true, module)
  }

  move(grip: Element, step: number) {
    const move = this.moves.get(grip)
    if (!move) return false
    move(step)
    return true
  }

  private expandModule(day: string, id: string) {
    this.expanded.add(day + '/' + id)
  }

  reveal(day: string, module: Task, item: TaskAssignment) {
    if (this.defaultTab === 'preview') this.defaultTab = undefined
    this.unfinishedDay = undefined
    this.expandModule(day, module.id)
    const id = item.parent?.id ?? item.id
    if (item.parent) {
      const key = JSON.stringify([day, module.id, id])
      this.openSubtasks.add(key)
      if (module.children?.find(task => task.id === id)?.subtasks?.find(lesson => lesson.id === item.id)?.completed)
        this.showEarlier.add(key)
    }
    this.redraw()
    const row = (id: string) => '[data-sort-id="' + CSS.escape(id) + '"]'
    const selector = '.op-plan-module' + row(module.id) + ' :is(.op-task-branch,.op-child-line)' + row(id)
      + (item.parent ? ' .op-subtask' + row(item.id) : '')
    const target = this.root.querySelector<HTMLElement>(selector)
    if (!target) return
    target.tabIndex = -1
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'center' })
  }

  // Task IDs are local to a module, and lesson IDs are local to a task.
  findControl(key: string, module?: string, task?: string) {
    const owner = module === undefined ? '' : '.op-plan-module[data-sort-id="' + CSS.escape(module) + '"] '
    const branch = task === undefined ? '' : ':is(.op-task-branch,.op-child-line)[data-sort-id="' + CSS.escape(task) + '"] '
    return this.root.querySelector<HTMLElement>(owner + branch + '[data-op-focus="' + CSS.escape(key) + '"]')
  }

  private focus(key: string, preventScroll = true, module?: string, task?: string) {
    this.findControl(key, module, task)?.focus({ preventScroll })
  }

  private async save(state: Plan, day: string, rows: Task[], options: Pick<Extract<Action, { type: 'save-plan' }>,
    'restoredModule' | 'laterTransfer' | 'historical'> & { manualOrder?: boolean } = {}) {
    if (this.pending) return false
    const draft = this.draft
    if (draft) {
      if (draft.day !== day || options.laterTransfer) return false
      try {
        draft.stage(this.plugin.store!.state, rows, Date.now(), options.manualOrder)
        this.bindings = this.plugin.planBindings(draft.rows, draft.original, this.bindings)
        this.forgetRemoval()
        this.redraw()
        return true
      } catch (error) {
        new Notice(error instanceof Error ? errorText(error.message) : t('Could not edit plan.', '无法编辑计划。'))
        return false
      }
    }
    if (options.manualOrder) return false
    return this.write({ type: 'save-plan', day, rows, basis: planBasis(state, day), historical: true, ...options })
  }

  private async regenerate(state: Plan, day: string) {
    if (this.dirty) {
      new Notice(t('Save or cancel your changes before regenerating.', '请先保存或取消修改，再重新生成。'))
      return
    }
    const draft = this.draft
    const basis = planBasis(state, day)
    if (!await confirm(this.plugin.app, {
      title: t('Regenerate today’s plan?', '重新生成今日计划？'),
      message: t('Apply the default modules, order and minutes now. Today’s tasks and focus records will be kept. Extra modules with tasks or focus stay at zero minutes. Empty extras will be removed.',
        '将立即按默认计划重新设置模块、顺序和时长，保留今日任务和专注记录。默认计划外有任务或专注的模块将保留，时长设为 0 分钟，其余空模块将移除。'),
      action: t('Regenerate', '确认重新生成'), keep: t('Cancel', '取消'),
    })) return
    if (this.pending || this.drawn?.day !== day || this.draft !== draft || this.defaultTab || this.dirty) return
    if (await this.write({ type: 'regenerate-plan', day, basis }, draft))
      new Notice(t('Today’s plan regenerated.', '已按默认计划重新生成今日计划。'))
  }

  private async write(action: Extract<Action, { type: 'save-plan' | 'regenerate-plan' }>, draft?: PlanDraft) {
    this.pending = true
    const panel = this.root.querySelector<HTMLElement>('.op-tasks')
    if (panel) panel.inert = true
    try {
      const ok = await this.plugin.act(action, draft ? this.bindings : undefined)
      if (ok) {
        this.undoMove = undefined
        if (draft && this.draft === draft) this.endEditing()
      }
      return ok
    } finally { this.pending = false; this.redraw() }
  }

  private async finish(keep: boolean) {
    const draft = this.draft
    if (!draft || this.pending || (keep && this.editingRow)) return
    if (keep && draft.invalid) {
      this.focus('minutes-' + draft.invalid.id, false)
      return
    }
    if (keep && draft.dirty) {
      const { day, basis, reorderedModules } = draft
      if (!await this.write({ type: 'save-plan', day, rows: draft.preview(), basis, historical: true, reorderedModules }, draft)) return
    } else {
      if (!keep) for (const key of this.sessionEntries) this.taskDrafts.delete(key)
      this.endEditing()
      this.redraw()
    }
    if (this.root.doc.activeElement === this.root.doc.body) this.focus('plan-edit')
  }

  laterItem(element: HTMLElement, state: Plan, day: string, rows: Task[], note: LaterNote,
    noteActions: (menu: Menu, trigger: HTMLButtonElement) => void) {
    const editable = () => !this.editing && day === activePlanDay(state, Date.now()) && !dayLocked(state, day, Date.now())
    const menuButton = iconButton(element, 'ellipsis', t('Later note options', '稍后条目选项'), () => menuAt(menuButton, menu => {
      menu.addItem(item => item.setTitle(t('Move to module…', '移至模块…')).setDisabled(!editable() || !rows.length).onClick(() =>
        menuAt(menuButton, choices => {
          for (const row of rows) choices.addItem(item => item.setTitle(planTaskLabel(this.plugin.app, row)).onClick(() =>
            void this.moveLater(state, day, note, row)))
        })))
      noteActions(menu, menuButton)
    }))
    menuButton.setAttribute('aria-haspopup', 'menu')
    menuButton.dataset.opFocus = 'later-menu-' + note.id
    if (!editable() || !rows.length) return
    element.addClass('op-later-movable')
    element.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest('button,input,textarea')) return
      this.cancelLaterDrag?.()
      const win = element.ownerDocument.defaultView!
      const pointer = event.pointerId
      let x = event.clientX, y = event.clientY, dragging = false, frame = 0
      let target: HTMLElement | null = null
      const highlight = () => {
        const block = element.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>('.op-plan-module')
        const next = block && this.root.contains(block) && editable() ? block : null
        if (next === target) return
        target?.removeClass('op-drop-module')
        target = next
        target?.addClass('op-drop-module')
      }
      const scroll = () => {
        frame = 0
        const bounds = this.root.getBoundingClientRect()
        const step = y < bounds.top + 32 ? -8 : y > bounds.bottom - 32 ? 8 : 0
        const before = this.root.scrollTop
        this.root.scrollTop += step
        highlight()
        if (this.root.scrollTop !== before) frame = win.requestAnimationFrame(scroll)
      }
      const move = (e: PointerEvent) => {
        if (e.pointerId !== pointer) return
        x = e.clientX; y = e.clientY
        if (!dragging && Math.hypot(x - event.clientX, y - event.clientY) < 4) return
        dragging = true
        this.root.addClass('op-moving-later')
        highlight()
        if (!frame) frame = win.requestAnimationFrame(scroll)
      }
      const cancel = () => {
        element.onpointermove = element.onpointerup = element.onpointercancel = element.onlostpointercapture = null
        win.removeEventListener('blur', cancel)
        win.removeEventListener('keydown', escape, true)
        win.cancelAnimationFrame(frame)
        if (element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer)
        this.root.removeClass('op-moving-later')
        target?.removeClass('op-drop-module')
        this.cancelLaterDrag = undefined
      }
      const escape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
      }
      element.setPointerCapture(pointer)
      element.onpointermove = move
      element.onpointerup = e => {
        if (e.pointerId !== pointer) return
        x = e.clientX; y = e.clientY
        if (dragging) highlight()
        const row = dragging && rows.find(row => row.id === target?.dataset.sortId)
        cancel()
        if (row) void this.moveLater(state, day, note, row)
      }
      element.onpointercancel = element.onlostpointercapture = cancel
      win.addEventListener('blur', cancel)
      win.addEventListener('keydown', escape, true)
      this.cancelLaterDrag = cancel
    }
  }

  private async moveLater(state: Plan, day: string, note: LaterNote, row: Task) {
    const rows = dailyPlan(state, day)
    const child = { id: crypto.randomUUID(), title: note.text, path: null, done: false }
    const next = withTasks(row, groupRows([...(row.children ?? []), child], task => task.done))
    const transfer = { note, moduleId: row.id }
    const ok = await this.save(state, day, rows.map(item => item.id === row.id ? next : item), {
      laterTransfer: transfer,
    })
    if (ok) {
      const saved = this.plugin.store!.state
      this.undoMove = {
        day, before: rows, after: saved.days[day], taskId: child.id,
        transfer: { ...transfer, restoreAt: state.later.findIndex(item => item.id === note.id) },
        defaults: saved.defaults, focusHours: saved.focusHoursChanges,
      }
      this.expandModule(day, row.id)
      this.movedLater()
      this.focus('plan-undo')
    }
  }

  holdMinuteRefresh(event: PointerEvent, afterClick: () => Promise<void>) {
    if (!this.minuteFocus || !this.draft?.refreshPending) return
    const target = event.target as Node | null
    // A field accepts typing as soon as the pointer goes down. Switch it to the latest plan first.
    if (event.button === 0 && target?.instanceOf(HTMLInputElement) && this.root.contains(target)
      && target.matches('.op-plan-minutes input:not(:focus)') && !this.draft.dirty) {
      event.preventDefault()
      // The destination may have disappeared. Never restore focus to the old field in its place.
      this.root.querySelector<HTMLInputElement>('.op-plan-minutes input:focus')?.blur()
      this.minuteFocus = undefined
      this.redraw()
      this.focus(target.dataset.opFocus!, false)
      return
    }
    this.minuteFocus.press = afterClick()
  }

  private minuteField(line: HTMLElement, row: Task, name: string, refreshGroup: () => void, slider?: HTMLInputElement) {
    const draft = this.draft!
    const group = line.createDiv({ cls: 'op-budget' })
    const field = group.createEl('label', { cls: 'op-plan-minutes' })
    const input = field.createEl('input', { type: 'text', attr: {
      inputmode: 'numeric', autocomplete: 'off', 'aria-label': t('Planned minutes · ', '计划分钟 · ') + name,
    } })
    input.dataset.opFocus = 'minutes-' + row.id
    input.value = draft.value(row)
    field.createSpan({ text: t('min', '分钟') })
    const error = group.createEl('small', { attr: { role: 'alert', id: crypto.randomUUID() } })
    const validate = () => {
      const valid = draft.valid(row)
      input.setAttribute('aria-invalid', String(!valid))
      error.hidden = valid
      if (valid) input.removeAttribute('aria-describedby')
      else {
        error.setText(t('Enter a whole number from 0 to 1440', '请输入 0–1440 的整数'))
        input.setAttribute('aria-describedby', error.id)
      }
    }
    validate()
    input.onblur = async () => {
      const press = this.minuteFocus?.press
      this.minuteFocus = undefined
      if (!draft.refreshPending || draft.dirty) return
      // A pressed button or grip needs to stay mounted until the click or drop lands.
      if (press) await press
      if (this.draft !== draft || !this.root.isConnected) return
      this.root.win.requestAnimationFrame(() => {
        if (this.draft === draft && draft.refreshPending && !draft.dirty && !this.minuteFocus?.typing) this.redraw()
      })
    }
    input.onfocus = () => {
      if (this.minuteFocus?.id !== row.id)
        this.minuteFocus = { id: row.id, before: draft.valid(row) ? draft.value(row) : String(row.estimate ?? 0) }
      input.select()
    }
    const change = (revert: boolean) => {
      draft.set(row, input.value)
      // A matching prefix while typing (5 on the way to 50) is not an explicit revert.
      if (this.minuteFocus) this.minuteFocus.typing = !revert
      if (revert && draft.refreshPending && !draft.dirty) {
        this.redraw()
        return
      }
      refreshGroup()
      validate()
      this.updateTotal?.()
      this.updatePreview?.(draft.preview())
    }
    if (slider) slider.oninput = () => {
      input.value = slider.value
      change(false)
    }
    input.oninput = event => change((event as InputEvent).inputType === 'historyUndo')
    input.onkeydown = event => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        input.value = this.minuteFocus?.before ?? String(row.estimate ?? 0)
        input.blur()
        change(true)
      } else if (event.key === 'Enter') {
        const fields = Array.from(this.root.querySelectorAll<HTMLInputElement>('.op-plan-minutes input'))
        const next = fields[fields.indexOf(input) + (event.shiftKey ? -1 : 1)]
        event.preventDefault()
        if (!draft.valid(row)) input.select()
        else if (draft.refreshPending && !draft.dirty) {
          // Select the destination's new value, even if it has a different number of digits.
          input.blur()
          this.redraw()
          if (next) this.focus(next.dataset.opFocus!, false)
        } else if (next) next.focus()
        else input.blur()
      }
    }
  }

  private updateTotal?: () => void

  private editModule(line: HTMLElement, row: Task, refreshGroup: () => void, update: (next: Task) => Promise<boolean>) {
    const draft = this.moduleDraft!
    const name = planTaskLabel(this.plugin.app, row)
    line.addClass('op-module-editor')
    if (row.folder) line.createSpan({ cls: 'op-task-title', text: name, attr: { title: row.folder } })
    else {
      const title = line.createEl('input', { type: 'text', cls: 'op-module-name', attr: {
        'aria-label': t('Custom module name', '自定义模块名称'), maxlength: TITLE_LIMIT,
      } })
      title.dataset.opFocus = 'module-name-' + row.id
      title.placeholder = name
      title.required = !!row.title
      title.value = draft.title
      title.oninput = () => { draft.title = title.value }
    }
    this.minuteField(line, row, name, refreshGroup)
    const close = () => {
      const doc = this.root.doc
      const focus = doc.activeElement === doc.body || !!doc.activeElement?.closest('.op-module-editor')
      this.moduleDraft = undefined
      this.redraw()
      if (focus) this.focus('edit-module-' + row.id)
    }
    const save = async () => {
      if (this.pending) return
      const title = row.folder ? row.title : draft.title.trim()
      if (!row.folder && !title && row.title) { this.focus('module-name-' + row.id); return }
      if (row.title !== draft.row.title || row.estimate !== draft.row.estimate || row.folder !== draft.row.folder) {
        new Notice(t('Module changed elsewhere. Cancel and reopen it.', '模块已在其他位置更改，请取消后重新打开。'))
        return
      }
      if (title === row.title) return close()
      if (await update({ ...row, title }) && draft === this.moduleDraft) close()
    }
    const buttons = line.createDiv({ cls: 'op-plan-actions' })
    textButton(buttons, t('Cancel', '取消'), close).dataset.opFocus = 'cancel-module-' + row.id
    textButton(buttons, t('Apply', '确认'), () => void save(), 'mod-cta').dataset.opFocus = 'save-module-' + row.id
    line.onkeydown = event => {
      if (event.isComposing || event.defaultPrevented || (event.target as Element).closest('.op-plan-minutes')) return
      if (event.key === 'Escape') { event.preventDefault(); close() }
      else if (event.key === 'Enter' && (event.target as Element).matches('input')) { event.preventDefault(); void save() }
    }
  }

  addModule(state: Plan, day: string, anchor?: HTMLElement, custom = false) {
    if (this.picker || dayLocked(state, day, Date.now())) return
    if (this.editingRow) {
      new Notice(t('Save or cancel the current row first.', '请先保存或取消当前行的修改。'))
      return
    }
    const rows = this.rowsFor(state, day)
    const session = this.draft
    // A picker opened today must not silently become a history edit at midnight.
    const today = day === activePlanDay(state, Date.now())
    const planned = new Set(rows.flatMap(row => row.folder ? [row.folder] : []))
    const picker = new CategoryPicker(this.plugin.app, planned, recentOtherModuleNames(state, day, rows), state.settings.focusMinutes,
      (folder, title, estimate) => {
        if (session !== this.draft) return
        const row = { id: crypto.randomUUID(), folder, title, day, note: null, estimate, completedAt: null }
        this.expandModule(day, row.id)
        void this.save(state, day, [...(session?.rows ?? rows), row], { historical: !today })
          .then(ok => { if (ok) this.focus('expand-' + row.id, false) })
      }, name => this.plugin.act({ type: 'remove-module-suggestion', name }), () => {
        if (this.picker === picker) this.picker = undefined
      })
    this.picker = picker
    openPlanPicker(picker, anchor)
    if (custom) picker.onChooseItem({ folder: null })
  }

  private beginEntry(day: string, row: Task, parent?: PlanTask, edit?: PlanTask | Subtask, inspect?: number, after?: string) {
    if (!this.editing || this.moduleDraft) return
    this.entryAfter = after
    const moduleKey = day + '/' + row.id
    const key = parent ? JSON.stringify([day, row.id, parent.id]) : moduleKey
    this.expandModule(day, row.id)
    this.editingTask = moduleKey
    this.entryParent = parent?.id
    if (parent) this.openSubtasks.add(key)
    this.entryItem = edit?.id
    if (edit && this.taskDrafts.has(JSON.stringify([key, edit.id]))) {
      const saved = this.taskDrafts.get(JSON.stringify([key, edit.id]))!
      saved.restored = true
      inspect = saved.inspection?.index
    } else if (edit) {
      const baseline = compose(edit, this.plugin.app.vault)
      const inspection = inspect === undefined ? undefined : { index: inspect, alias: baseline.atoms?.[inspect].ref.alias ?? '', search: '' }
      this.taskDrafts.set(JSON.stringify([key, edit.id]), { ...baseline, atoms: baseline.atoms?.slice(), baseline, inspection })
    }
    else {
      const draftKey = after ? JSON.stringify([key, 'after', after]) : key
      if (!this.taskDrafts.has(draftKey)) this.taskDrafts.set(draftKey, { text: '' })
    }
    this.redraw()
    const input = this.root.querySelector<HTMLElement>(inspect === undefined ? '.op-plan-task-entry .op-composer' : '.op-inspection input[type=search]')
    input?.focus({ preventScroll: true })
    input?.closest('.op-child-add')?.scrollIntoView({ block: 'nearest' })
  }

  private renderTaskEntry(details: HTMLElement, row: Task, day: string, key: string, parent?: PlanTask, edit?: Subtask | PlanTask, pasteChecklist?: () => void) {
    const session = this.draft
    const branchKey = key
    const after = this.entryAfter
    if (edit) key = JSON.stringify([key, edit.id])
    else if (after) key = JSON.stringify([key, 'after', after])
    const draft = this.taskDrafts.get(key)
    if (!draft) return
    this.sessionEntries.add(key)
    const line = details.createDiv({ cls: 'op-child-line op-child-add', attr: { role: 'listitem' } })
    if (edit && draft.restored) {
      const notice = line.createDiv({ cls: 'op-draft-restored', attr: { role: 'status' } })
      notice.createSpan({ text: t('Draft restored', '已恢复草稿') })
      textButton(notice, t('Discard draft', '放弃草稿'), () => {
        this.taskDrafts.delete(key)
        this.beginEntry(day, row, parent, edit)
      })
    }
    const id = parent ? 'sub-' + parent.id : row.id
    const trigger = edit ? (parent ? 'edit-subtask-' : 'edit-task-') + edit.id
      : after ? 'add-after-' + after
      : parent ? 'add-subtasks-' + parent.id : 'add-task-' + row.id
    const app = this.plugin.app
    const today = day === activePlanDay(this.plugin.store!.state, Date.now())
    const source = parent?.path && app.vault.getAbstractFileByPath(parent.path)
    const folder = source && app.vault.getFolderByPath(source.path) ? source.path
      : (source && source.parent?.path) || row.folder || '/'
    const title = parent?.title ?? planTaskLabel(app, row)
    const history = (module: Task, task?: PlanTask) => {
      const state = this.plugin.store!.state
      return taskHistory(state.days, day, module, this.rowsFor(state, day), path => app.vault.getAbstractFileByPath(path), task)
    }
    const current = () => {
      const state = this.plugin.store!.state
      const rows = this.rowsFor(state, day)
      const module = rows.find(item => item.id === row.id && item.folder === row.folder)
      const task = parent && module?.children?.find(item => item.id === parent.id)
      return { state, rows, module, task }
    }
    const planned = (module?: Task, task?: PlanTask) => parent
      ? [...(task?.subtasks ?? []), ...(task ? [task] : [])] : module?.children ?? []
    const add: EntryTarget['add'] = async (items, reuse, entry) => {
      const { state, rows, module, task } = current()
      if (!session || session !== this.draft || !module || (parent && !task) || this.pending || (today && day !== activePlanDay(state, Date.now()))) return false
      if (reuse) {
        const offered = new Map(history(module, task).map(item => [item.key, item]))
        for (const item of reuse) {
          const fresh = offered.get(item.key)
          if (!fresh || fresh.status || !sameHistoryItem(fresh, item)) {
            new Notice(t('History changed. Choose again.', '历史记录已变更，请重新选择。'))
            return false
          }
        }
      }
      const children = module.children ?? []
      if (edit) {
        const latest = (task ? task.subtasks : children)?.find(item => item.id === edit.id)
        // Compare the original sentence with live file names, independently of completion and timer changes.
        if (!latest || !draft.baseline ||
          JSON.stringify(contentOf(draft.baseline)) !== JSON.stringify(contentOf(compose(latest, app.vault)))) {
          new Notice(t('Task changed elsewhere. Copy your changes before discarding this draft.', '任务已在其他位置更改，请先复制修改内容，再放弃草稿。'))
          return false
        }
        // Validate each occurrence before changing any binding. A second link to the same path
        // cannot implicitly approve a replaced file for the first link.
        const replacements = new Map<string, { path: string; file: TAbstractFile }>()
        for (const atom of draft.atoms ?? []) {
          const path = atom.file?.path ?? atom.ref.path
          const id = bindingKey(module.id, task?.id ?? edit.id, task && edit.id, path)
          const bound = this.bindings.get(id)
          if (!bound || bound.file === atom.file) continue
          if (!atom.selected || !atom.file) {
            new Notice(t('A linked file changed. Choose it again for each reference.', '引用文件已变更，请重新选择每一处对应的引用。'))
            return false
          }
          replacements.set(id, { path, file: atom.file })
        }
        const updated = (old: PlanTask | Subtask) => {
          const { path, content, customTitle, ...kept } = old
          const { id, ...label } = items[0]
          return { ...kept, ...label }
        }
        const next = children.map(child => {
          if (!task && child.id === edit.id) return { ...child, path: null, content: undefined, customTitle: undefined, ...updated(child) }
          if (task === child) return { ...child, subtasks: child.subtasks?.map(item => item.id === edit.id ? updated(item) : item) }
          return child
        })
        const ok = await this.save(state, day, rows.map(item => item === module ? withTasks(module, next) : item),
          { historical: !today })
        if (ok) {
          for (const [id, binding] of replacements) this.bindings.set(id, binding)
          this.taskDrafts.delete(key)
          this.editingTask = undefined
          this.redraw()
          this.focus(trigger, false, row.id, parent?.id)
        }
        return ok
      }
      const used = new Set(planned(module, task).flatMap(pathsOf))
      const paths = reuse ? reuse.map(item => item.task.path) : items.map(item => item.path)
      for (const path of entry || reuse ? [] : paths) {
        // Single selection has always allowed independent tasks for the same folder.
        if (!path || (!parent && app.vault.getFolderByPath(path))) continue
        if (used.has(path)) return false
        used.add(path)
      }
      const original = { insertAfter: draft.insertAfter, ...draft }
      let next: PlanTask[]
      if (task) {
        const additions = reuse ? reuse.map(({ task }) => ({
          id: crypto.randomUUID(), title: task.title, ...(task.content && { content: task.content }), ...(task.path && { path: task.path }), ...(task.customTitle && { customTitle: task.customTitle }),
        })) : items
        const siblings = [...(task.subtasks ?? [])]
        const anchor = draft.insertAfter ?? after
        const index = anchor ? siblings.findIndex(item => item.id === anchor) : siblings.length - 1
        if (anchor && index < 0) {
          new Notice(t('Subtask changed elsewhere. Reopen the list.', '子任务已在其他位置更改，请重新打开列表。'))
          return false
        }
        siblings.splice(index + 1, 0, ...additions)
        if (after && entry === 'continue') draft.insertAfter = additions.at(-1)?.id
        const updated = withSubtasks(task, siblings, Date.now())
        next = children.map(child => child === task ? updated : child)
        if (updated.done !== task.done) next = groupRows(next, child => child.done, child => child === updated)
        this.openSubtasks.add(branchKey)
      } else {
        const additions = reuse ? reuse.map(reuseTask) : items.map(({ id, path, title, content, customTitle }) => {
          if (content) return { id, path: path ?? null, title, content, ...(customTitle && { customTitle }), done: false }
          const file = path && app.vault.getFileByPath(path)
          const custom = file && file.basename !== title
          return { id, path: path ?? null, title: file && !custom ? file.name : title, done: false,
            ...(custom && { customTitle: true as const }) }
        })
        next = groupRows([...children, ...additions], child => child.done)
      }
      this.expandModule(day, row.id)
      if (entry) { draft.text = ''; draft.atoms = undefined; draft.caret = 0 }
      // Leave the new row uncovered until the next search.
      draft.suggestionsClosed = !draft.text
      draft.panel = draft.selected = draft.directory = undefined
      const ok = await this.save(state, day, rows.map(item => item === module ? withTasks(module, next) : item), {
        historical: !today,
      })
      if (this.taskDrafts.get(key) !== draft) return ok
      if (!ok) { Object.assign(draft, original); this.redraw() }
      if (this.editingTask !== day + '/' + row.id || this.entryParent !== parent?.id || this.entryAfter !== after || this.entryItem || this.drawn?.day !== day) return ok
      // Folder and history batches leave the typed draft untouched. Close the
      // subtask editor after confirmation unless the user is entering more.
      const close = ok && (parent ? entry !== 'continue' : entry === 'close')
      if (close) this.dismissTaskEntry?.()
      const doc = this.root.ownerDocument
      if (ok && after && entry === 'continue') {
        // The editor moves down after every insert, even if redraw restored focus.
        const input = this.root.querySelector<HTMLElement>('.op-child-add .op-composer')
        if (input && (doc.activeElement === doc.body || doc.activeElement === input)) {
          input.focus({ preventScroll: true })
          input.closest('.op-child-add')?.scrollIntoView({ block: 'nearest' })
        }
        return ok
      }
      if (doc.activeElement !== doc.body) return ok
      this.focus(close ? trigger : 'task-name-' + id, true, row.id, parent?.id)
      if (ok && after && close && items.length) this.root.querySelector('.op-subtask[data-sort-id="' + CSS.escape(items[0].id) + '"]')?.scrollIntoView({ block: 'nearest' })
      if (ok && !task && items.length) this.root.querySelector('.op-task-viewport > [data-sort-id="' + CSS.escape(items[0].id) + '"]')?.scrollIntoView({ block: 'nearest' })
      return ok
    }
    const past = today && !edit ? history(row, parent) : []
    const browse = (kind: Source) => {
      draft.panel = undefined
      draft.selected = undefined
      this.dismissTaskEntry?.()
      this.focus(trigger, true, row.id, parent?.id)
      if (kind === 'history') {
        this.history = historyPicker(app, title, day, past, items => add([], items))
        return
      }
      const addPaths = (paths: string[]) => void add(paths.map(path => ({
        id: crypto.randomUUID(), title: app.vault.getFileByPath(path)?.basename ?? path.split('/').at(-1)!, path,
      })))
      const root = row.folder && (folder === row.folder || folder.startsWith(row.folder + '/')) ? row.folder : '/'
      const open = (single: boolean) => {
        const picker = new TaskPathPicker(app, root, path => addPaths([path]), {
          start: folder,
          plannedTasks: () => {
            const { module, task } = current()
            return planned(module, task).flatMap(item => pathsOf(item).map(path => ({ path })))
          },
          batch: single ? undefined : { module: title, submit: addPaths, single: () => open(true) },
        })
        this.childPicker = picker
        picker.open()
      }
      open(false)
    }
    // Wait for the next click before shrinking the tree under the pointer.
    const dismiss = async (after?: Promise<void>) => {
      if (this.dismissTaskEntry !== dismiss) return
      this.editingTask = undefined
      this.dismissTaskEntry = undefined
      this.closeSuggestions?.()
      this.closeSuggestions = undefined
      line.removeEventListener('focusout', leave)
      const unchanged = draft.baseline
        ? (!draft.inspection || draft.inspection.alias === (draft.atoms?.[draft.inspection.index]?.ref.alias ?? ''))
          && JSON.stringify(contentOf(draft)) === JSON.stringify(contentOf(draft.baseline))
        : !draft.text.trim() && !draft.selected?.size && !draft.directory?.picks.size && !this.pending
      if (unchanged) this.taskDrafts.delete(key)
      if (after) await after
      if (!line.isConnected || line.closest('[inert]')) return
      if (parent || edit) this.redraw()
      else line.remove()
    }
    this.dismissTaskEntry = dismiss
    const discard = () => {
      this.taskDrafts.delete(key)
      void dismiss()
      this.focus(trigger, true, row.id, parent?.id)
    }
    this.closeSuggestions = renderEntry(this.plugin, line, draft, {
      id, day, parent, folder, past, browse, add, pasteChecklist, cancelEdit: edit ? discard : undefined,
      paths: new Set(planned(row, parent).flatMap(pathsOf)),
    })
    const leave = (event: FocusEvent) => {
      if (this.pending || line.contains(event.relatedTarget as Node | null)) return
      line.win.setTimeout(() => {
        if (line.isConnected && !line.contains(line.doc.activeElement)) void dismiss()
      }, 0)
    }
    line.addEventListener('focusout', leave)
    line.addEventListener('keydown', event => {
      if (event.isComposing || event.defaultPrevented || event.key !== 'Escape') return
      event.preventDefault()
      discard()
    })
  }

  private sortable<T extends { id: string }>(parent: HTMLElement, rows: T[], done: (row: T) => boolean,
    save: (rows: T[]) => Promise<boolean>, scroll = this.root, ancestors: string[] = []) {
    const move = async (id: string, target: string) => {
      const next = moveRow(rows, id, target, done)
      if (next !== rows) await save(next)
    }
    this.cancelSort.push(bindRowSort(parent, scroll, move))
    return (line: HTMLElement, row: T, name: string) => {
      const key = ancestors.length ? 'item-grip-' + JSON.stringify([...ancestors, row.id]) : 'grip-' + row.id
      const grip = iconButton(line, 'grip-vertical', t('Reorder · ', '调整顺序 · ') + name, () => {}, 'op-grip')
      grip.dataset.opFocus = key
      grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
      this.moves.set(grip, step => {
        const target = rows[rows.indexOf(row) + step]
        if (target) void move(row.id, target.id)
      })
      grip.onkeydown = event => {
        if (!event.defaultPrevented && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
          event.preventDefault(); this.move(grip, event.key === 'ArrowUp' ? -1 : 1)
        }
      }
    }
  }

  private taskLabel(host: HTMLElement, item: TaskLabel, key: string, edit?: (index?: number) => void, compact?: string) {
    host.addClass('op-rich-label')
    const { vault } = this.plugin.app
    let index = 0
    for (const part of partsOf(item, vault)) {
      if (part.type === 'text') { host.appendText(part.text); continue }
      const name = partText(part)
      const file = vault.getAbstractFileByPath(part.path)
      if (this.draft) this.shownLinks.set(part.path, file)
      const missing = !file
      const position = index
      const open = (event: MouseEvent) => {
        event.preventDefault()
        if (missing && edit) edit(position)
        else this.openNote(part.path, event)
      }
      const button = textButton(host, '', open, 'op-plan-task-link')
      const previous = button.previousSibling
      if (previous && /\S$/.test(previous.textContent ?? '')) button.addClass('op-spaced-link')
      button.dataset.opFocus = key + (index ? '-' + index : '')
      index++
      button.toggleClass('is-missing', missing)
      button.title = (missing ? t('Missing · ', '已失效 · ') : '') + part.path
      button.setAttribute('aria-label', (missing && edit ? t('Repair ', '重新关联 ') : t('Open ', '打开 ')) + part.path)
      drawIcon(button.createSpan(), missing ? 'alert-triangle' : part.type === 'folder' ? 'folder' : 'file-text')
      button.appendText(name)
      button.addEventListener('auxclick', event => { if (event.button === 1) open(event) })
    }
    host.title = host.textContent ?? item.title
    const path = pathsOf(item)
    if (compact && path.length <= 1) {
      const link = host.querySelector('button')
      if (!link || host.textContent === link.textContent) {
        const target = link ?? host
        target.dataset.compact = compact
        const full = target.createSpan({ cls: 'op-original-title' })
        for (const node of Array.from(target.childNodes)) if (node.nodeType === 3) full.appendChild(node)
      }
    }
    const hint = [host.title, ...path].join('\n')
    const show = (target: HTMLElement) => displayTooltip(target, hint, { placement: 'top', classes: ['op-full-title'] })
    host.addEventListener('mouseenter', () => {
      if (host.scrollWidth > host.clientWidth || compact) show(host)
    })
    host.addEventListener('focusin', event => {
      const target = event.target as HTMLElement
      if (target.matches(':focus-visible')) show(target)
    })
    const check = host.parentElement?.querySelector('input')
    if (check) check.addEventListener('focus', () => {
      if (check.matches(':focus-visible') && (compact || host.scrollWidth > host.clientWidth)) show(check)
    })
  }

  private focusItem(actions: HTMLElement, state: Plan, day: string, module: Task, task: PlanTask, lesson?: Subtask) {
    const item = lesson ? { ...taskSnapshot(lesson), parent: taskSnapshot(task) } : taskSnapshot(task)
    if (state.timer?.kind === 'focus') {
      if (timerDay(state, state.timer) === day && focusModuleKey(state.timer) === planModuleKey(module)
        && state.timer.tasks?.some(active => assignmentKey(active) === assignmentKey(item))) actions.parentElement!.addClass('op-in-focus')
      return
    }
    if ((lesson ? lesson.completed : task.done) || !hasFocusBudget(module) || !this.plugin.moduleAvailable(module)) return
    const label = (state.timer ? t('End break and focus', '结束休息并专注') : t('Focus on this', '专注此项'))
      + ' · ' + (lesson ? task.title + ' › ' : '') + item.title
    const start = iconButton(actions, 'play', label, () => this.startItem(day, module, item), 'op-item-start')
    start.dataset.opFocus = 'focus-item-' + JSON.stringify([module.id, task.id, lesson?.id])
  }

  private renderSubtasks(branch: HTMLElement, line: HTMLElement, actions: HTMLElement, scroll: HTMLElement, state: Plan, day: string,
    currentDay: boolean, editable: boolean, module: Task, task: PlanTask, update: (task: PlanTask) => Promise<boolean>) {
    const editing = this.editing
    const items = task.subtasks ?? []
    const key = JSON.stringify([day, module.id, task.id])
    const expanded = this.openSubtasks.has(key)
    const name = task.title.replace(/\.md$/i, '')
    const save = (next: Subtask[]) => update(withSubtasks(task, next, Date.now()))
    const entering = this.editingTask === day + '/' + module.id && this.entryParent === task.id
    const paste = () => {
      const snapshot = this.draft?.rows
      void this.dismissTaskEntry?.()
      this.subtaskEditor = openSubtaskEditor(this.plugin.app, day, name, async additions => {
        if (!snapshot || snapshot !== this.draft?.rows) {
          new Notice(t('The plan changed. Reopen the editor.', '计划已更改，请重新打开编辑器。'))
          return false
        }
        const next = [...items, ...additions]
        this.openSubtasks.add(key)
        const ok = await save(next)
        if (ok) this.root.win.requestAnimationFrame(() => this.focus('edit-subtask-' + additions[0].id, false, module.id, task.id))
        return ok
      })
    }
    const itemActions = (host: HTMLElement, edit: () => void, lesson?: Subtask) => {
      const item = lesson ?? task
      if (editing) {
        const add = lesson ? t('Insert subtask below', '在下方添加同级子任务') : t('Add subtasks', '添加子任务')
        iconButton(host, 'plus', add + ' · ' + item.title, () =>
          this.beginEntry(day, module, task, undefined, undefined, lesson?.id), 'op-add-lesson', { placement: 'top' })
          .dataset.opFocus = (lesson ? 'add-after-' : 'add-subtasks-') + item.id
        const label = lesson ? t('Edit subtask', '编辑子任务') : t('Edit task', '编辑任务')
        iconButton(host, 'pencil', label + ' · ' + item.title, edit, 'op-edit-item')
          .dataset.opFocus = (lesson ? 'edit-subtask-' : 'edit-task-') + item.id
        return
      }
      if (currentDay && editable) this.focusItem(host, state, day, module, task, lesson)
    }
    const controls = line.createSpan({ cls: 'op-subtask-controls' })
    if (items.length) {
      const count = items.filter(item => item.completed).length
      const progress = count + '/' + items.length
      const toggle = textButton(controls, progress, () => {
        if (expanded) {
          this.openSubtasks.delete(key)
          if (entering) this.editingTask = undefined
        }
        else this.openSubtasks.add(key)
        this.redraw()
        this.focus('subtasks-' + task.id, false, module.id)
      }, 'op-subtask-progress')
      toggle.dataset.opFocus = 'subtasks-' + task.id
      toggle.setAttribute('aria-expanded', String(expanded))
      toggle.setAttribute('aria-label', t('Subtasks · ', '子任务 · ') + name + ' · ' + progress)
      drawIcon(toggle.createSpan(), 'chevron-right')
    }
    itemActions(actions, () => this.beginEntry(day, module, undefined, task))
    if ((!items.length && !entering) || !expanded) return
    const body = branch.createDiv({ cls: 'op-subtasks' })
    const unfinished = this.unfinishedDay === day
    const earlier = unfinished ? [] : items.filter(item => item.completed && item.completed.day !== day)
    const hidden = new Set(this.showEarlier.has(key) ? [] : earlier)
    const visible = items.filter(item => !hidden.has(item) && (!unfinished || !item.completed))
    const list = body.createDiv({ attr: { role: 'list', 'aria-label': t('Subtasks · ', '子任务 · ') + name } })
    if (editing && entering && !this.entryItem && !this.entryAfter) {
      this.renderTaskEntry(list, module, day, key, task, undefined, paste)
    }
    const anchor = entering && this.entryAfter
    const insertion = anchor ? this.taskDrafts.get(JSON.stringify([key, 'after', anchor])) : undefined
    // A previous Enter insertion may have been deleted since this draft was last open.
    const continued = insertion?.insertAfter && visible.some(item => item.id === insertion.insertAfter)
    // A redraw during a write still sees the old list. Keep the new anchor until the write settles.
    if (!this.pending && insertion && !continued) delete insertion.insertAfter
    const insertAt = continued ? insertion.insertAfter : anchor
    // Reorder only visible slots. Older completions stay in place when collapsed.
    const grip = editing && visible.length > 1 && this.sortable(list, visible, () => false, ordered => {
      let index = 0
      return save(items.map(item => hidden.has(item) ? item : ordered[index++]))
    }, scroll, [module.id, task.id])
    const compact = compactTitles(visible)
    for (const item of visible) {
      if (editing && entering && this.entryItem === item.id) {
        this.renderTaskEntry(list, module, day, key, task, item)
        continue
      }
      const row = list.createDiv({ cls: 'op-subtask', attr: { role: 'listitem' } })
      row.dataset.sortId = item.id
      const main = row.createDiv({ cls: 'op-item-main' })
      if (grip) grip(main, item, item.title)
      const check = main.createEl('input', { type: 'checkbox', attr: { 'aria-label': item.title } })
      check.checked = !!item.completed
      check.hidden = editing
      check.disabled = !editable
      check.dataset.opFocus = 'subtask-' + item.id
      const editItem = (index?: number) => this.beginEntry(day, module, task, item, index)
      this.taskLabel(main.createSpan(), item, 'open-subtask-' + item.id, editing ? editItem : undefined, compact.get(item))
      check.onchange = () => {
        const changed: Subtask = { ...item }
        delete changed.completed
        if (check.checked) changed.completed = { day, at: Date.now() }
        const keyboard = check.matches(':focus-visible')
        void save(items.map(entry => entry === item ? changed : entry)).then(ok => {
          if (!ok || !keyboard || this.root.doc.activeElement !== this.root.doc.body) return
          if (unfinished) this.focus('unfinished-only', false)
          else this.focus('subtask-' + item.id, false, module.id, task.id)
        })
      }
      const tools = row.createDiv({ cls: 'op-item-actions' })
      itemActions(tools, () => editItem(), item)
      if (item.completed) {
        const { at, day: marked } = item.completed
        tools.createEl('time', { text: dayClock(at, day, state.settings),
          attr: { datetime: new Date(at).toISOString(), title: marked + ' · ' + dayClock(at, marked, state.settings) } })
      }
      if (!editing) continue
      const remove = async () => {
        if (!await save(items.filter(entry => entry !== item))) return
        this.offerUndo({ day, focus: { module: module.id, task: task.id },
          restore: rows => rows.map(parent => {
            if (parent.id !== module.id) return parent
            const siblings = (parent.children ?? []).filter(entry => entry.id !== task.id)
            const index = module.children!.filter(entry => entry.done === task.done).indexOf(task)
            return withTasks(parent, restoreRow(siblings, task, index, entry => entry.done))
          }) }, item.title, item.title)
        this.focus((items.length === 1 ? 'add-subtasks-' : 'subtasks-') + task.id, true, module.id)
      }
      iconButton(tools, 'trash-2', t('Remove subtask · ', '移除子任务 · ') + item.title, () => void remove(), 'op-plan-remove')
        .dataset.opFocus = 'remove-subtask-' + item.id
      if (insertAt === item.id) this.renderTaskEntry(list, module, day, key, task)
    }
    if (earlier.length) {
      const footer = body.createDiv({ cls: 'op-subtask-footer' })
      const caption = hidden.size ? t(`Show ${earlier.length} completed earlier`, `查看此前完成的 ${earlier.length} 项`)
        : t('Hide earlier completions', '收起此前完成的子任务')
      const toggle = textButton(footer, caption, () => {
        const keyboard = toggle.matches(':focus-visible')
        if (hidden.size) this.showEarlier.add(key)
        else this.showEarlier.delete(key)
        this.redraw()
        const restored = this.findControl('earlier-' + task.id, module.id)
        restored?.focus({ preventScroll: true })
        if (keyboard && restored) {
          restored.scrollIntoView({ block: 'nearest' })
          // In an editable history view the sticky plan header covers the top of the pane.
          const header = editing && restored.closest('.op-tasks')?.querySelector('.op-plan-header')
          if (header) {
            const covered = header.getBoundingClientRect().bottom - restored.getBoundingClientRect().top
            if (covered > 0) this.root.scrollTop -= Math.ceil(covered)
          }
        }
      })
      toggle.dataset.opFocus = 'earlier-' + task.id
      toggle.setAttribute('aria-expanded', String(!hidden.size))
    }
  }

  private renderOverview(panel: HTMLElement, rows: Task[], day: string) {
    const modules = rows.filter(row => row.children?.length)
    if (!modules.length) return
    const tasks = modules.flatMap(row => row.children!)
    const subtasks = tasks.flatMap(task => task.subtasks ?? [])
    const overview = panel.createDiv({ cls: 'op-plan-overview' })
    const tally = (label: string, completed: number, total: number) => {
      const group = overview.createSpan({ text: label + ' ' })
      group.createEl('strong', { text: completed + '/' + total })
      const left = total - completed
      group.appendText(t(` · ${left} left`, ` · 剩余 ${left}`))
    }
    tally(t('Tasks', '任务'), tasks.filter(task => task.done).length, tasks.length)
    if (subtasks.length) tally(t('Subtasks', '子任务'), subtasks.filter(item => item.completed).length, subtasks.length)

    const controls = overview.createDiv({ cls: 'op-plan-filters' })
    const label = controls.createEl('label')
    const filter = label.createEl('input', { type: 'checkbox' })
    filter.dataset.opFocus = 'unfinished-only'
    filter.checked = this.unfinishedDay === day
    label.appendText(t('Unfinished only', '只看未完成'))
    filter.onchange = () => {
      this.unfinishedDay = filter.checked ? day : undefined
      this.redraw()
      this.focus('unfinished-only', false)
    }

    const visible = filter.checked ? modules.filter(row => row.children!.some(task => !task.done)) : modules
    if (!visible.length) return
    const branches = visible.flatMap(row => row.children!.filter(task => task.subtasks?.length && (!filter.checked || !task.done))
      .map(task => ({
        key: JSON.stringify([day, row.id, task.id]),
        earlier: !filter.checked && task.subtasks!.some(item => item.completed && item.completed.day !== day),
      })))
    const allOpen = visible.every(row => this.expanded.has(day + '/' + row.id))
      && branches.every(({ key, earlier }) => this.openSubtasks.has(key) && (!earlier || this.showEarlier.has(key)))
    const toggle = textButton(controls, allOpen ? t('Collapse all', '全部收起') : t('Expand all', '全部展开'), () => {
      for (const row of filter.checked ? visible : rows) {
        if (allOpen) this.expanded.delete(day + '/' + row.id)
        else if (row.children?.length) this.expandModule(day, row.id)
      }
      for (const { key, earlier } of branches) {
        if (allOpen) {
          this.openSubtasks.delete(key)
          this.showEarlier.delete(key)
        } else {
          this.openSubtasks.add(key)
          if (earlier) this.showEarlier.add(key)
        }
      }
      this.redraw()
      this.focus('expand-all', false)
    }, 'op-expand-all')
    toggle.dataset.opFocus = 'expand-all'
  }

  render(parent: HTMLElement, state: Plan, day: string, today: string, selected: string | undefined) {
    if (this.childPicker?.containerEl.isConnected) this.childPicker.updatePlan()
    else this.childPicker = undefined
    const editable = day <= today && !dayLocked(state, day, Date.now())
    if (!editable || this.drawn?.day !== day) this.endEditing()
    this.updateTotal = undefined
    const saved = this.rowsFor(state, day)
    const records = recordsOn(state, day)
    const stats = moduleStats(records)
    const timer = day === today && state.timer?.kind === 'focus' && timerDay(state, state.timer) === day ? state.timer : null
    const running = runningModuleId(state, day)
    const done = (row: Task) => moduleDone(this.draft?.effective(row) ?? row, stats, running)
    const rows = groupRows(saved, done)
    if (this.moduleDraft && !rows.some(row => row.id === this.moduleDraft?.row.id)) this.moduleDraft = undefined
    if (this.editingTask && (!this.editing || !this.expanded.has(this.editingTask)
      || !rows.some(row => day + '/' + row.id === this.editingTask))) this.editingTask = undefined
    if (this.undoMove && !canUndoMove(this.undoMove, state, day, records)) this.undoMove = undefined
    if (this.undoRemoval && !canUndoRemoval(this.undoRemoval, state, day)) this.forgetRemoval()
    // Completion groups are a display order. Only a module sort should change the draft order.
    const underlying = this.editing ? saved : rows
    // A new module can come from the picker, a file menu or a note command.
    // Clear the filter before rendering so the new empty checklist is visible.
    if (this.unfinishedDay === day && this.drawn?.day === day) {
      const previous = new Set(this.drawn.rows.map(row => row.id))
      if (rows.some(row => !previous.has(row.id))) this.unfinishedDay = undefined
    }
    this.drawn = { state, day, rows: underlying }
    const panel = parent.createEl('section', { cls: 'op-panel op-tasks' })
    panel.inert = this.pending
    const header = panel.createDiv({ cls: 'op-plan-header' })
    const heading = header.createDiv({ cls: 'op-plan-heading' })
    const editingToday = this.editing && day === today
    if (this.editing && !editingToday) {
      heading.createEl('h2', { text: t('Daily plan', '每日计划') })
      const status = heading.createSpan({ cls: 'op-plan-status', attr: { role: 'status' } })
      drawIcon(status.createSpan(), 'pencil')
      status.createSpan({ text: t('Editing', '编辑中') })
    } else if (day === today) {
      const redraw = (key?: string) => {
        this.redraw()
        if (key) this.focus(key, false)
      }
      const showToday = () => {
        this.defaultTab = undefined
        redraw('today-tab')
      }
      const editDefault = () => {
        this.defaultTab = new DefaultPlanEditor(this.plugin, today, redraw, () => {
          this.defaultTab = 'preview'
          redraw('default-edit')
        })
        redraw('default-tab')
      }
      const current = textButton(heading, t("Today's plan", '今日计划'), () => {
        if (this.defaultTab === 'preview') showToday()
        else this.defaultTab?.cancel(showToday)
      }, 'op-plan-tab')
      current.dataset.opFocus = 'today-tab'
      current.setAttribute('aria-pressed', String(!this.defaultTab))
      const defaults = textButton(heading, t('Default plan', '默认计划'), () => {
        if (this.defaultTab) return
        if (this.dirty) {
          new Notice(t('Save or cancel today’s changes first.', '请先保存或取消今日计划的修改。'))
          return
        }
        this.endEditing()
        if (!defaultPlanOn(state, today).length) return editDefault()
        this.defaultTab = 'preview'
        redraw('default-tab')
      }, 'op-plan-tab')
      defaults.dataset.opFocus = 'default-tab'
      defaults.setAttribute('aria-pressed', String(!!this.defaultTab))
      if (this.defaultTab === 'preview') {
        renderDefaultPreview(this.plugin, panel, header, defaultPlanOn(state, today), editDefault)
        return
      }
      if (this.defaultTab) {
        this.defaultTab.render(panel, header, state, today, (list, items, reorder) =>
          this.sortable(list, items, () => false, async next => { reorder(next); return true }))
        return
      }
    } else heading.createEl('h2', { text: t('Daily plan', '每日计划') })
    const addButton = (parent: HTMLElement, cls: string) => {
      const button = parent.createEl('button', { cls: 'op-add-category ' + cls, attr: { type: 'button', 'aria-label': t('Add module', '添加模块') } })
      drawIcon(button.createSpan({ cls: 'op-button-icon' }), 'plus')
      button.createSpan({ cls: 'op-add-label', text: t('Add module', '添加模块') })
      button.onclick = () => this.addModule(state, day, button)
      return button
    }
    const editing = this.editing
    panel.toggleClass('op-plan-editing', editing)
    const actions = header.createDiv({ cls: 'op-plan-actions' })
    if (editingToday) {
      const regenerate = textButton(actions, '', () => runUiAction(() => this.regenerate(state, day)), 'op-plan-regenerate')
      regenerate.dataset.opFocus = 'regenerate-plan'
      drawIcon(regenerate.createSpan(), 'refresh-cw')
      regenerate.createSpan({ text: t('Regenerate from default', '按默认计划重新生成') })
      regenerate.disabled = !defaultPlanOn(state, day).length
      if (regenerate.disabled) regenerate.title = t('Save a default plan first.', '请先保存默认计划。')
    }
    const controls = editingToday ? panel.createDiv({ cls: 'op-plan-actions' }) : actions
    // An explicitly empty plan can still be restored from a saved default in the editor.
    if (rows.length || editing || (editable && day === today && defaultPlanOn(state, day).length)) {
      if (editing) {
        const cancel = textButton(controls, t('Cancel', '取消'), () => void this.finish(false), 'op-plan-cancel')
        cancel.dataset.opFocus = 'plan-cancel'
      }
      const toggle = textButton(controls, '', () => {
        if (editing) return void this.finish(true)
        this.draft = new PlanDraft(state, day)
        this.redraw()
        this.focus(day === today ? 'today-tab' : 'plan-edit')
      }, editing ? 'op-plan-edit mod-cta' : 'op-plan-edit')
      if (!editingToday) drawIcon(toggle.createSpan({ cls: 'op-button-icon' }), editing ? 'check' : 'pencil')
      toggle.createSpan({ text: editingToday ? t('Save today’s plan', '保存今日计划') : editing ? t('Save & exit', '保存并退出') : t('Edit plan', '编辑计划') })
      toggle.dataset.opFocus = 'plan-edit'
      toggle.setAttribute('aria-pressed', String(editing))
      toggle.disabled = !editable
      if (!editable) toggle.title = t('Read-only', '只读')
    } else if (!editable) header.createSpan({ cls: 'op-plan-locked', text: t('Read-only', '只读') })
    let allocation: ReturnType<typeof planAllocation> | undefined
    if (day === today && (rows.length || editing)) {
      const body = panel.createDiv({ cls: 'op-default-body' })
      const draft = this.draft
      allocation = planAllocation(body, rows, row => (draft?.effective(row) ?? row).estimate ?? 0)
      if (draft) {
        const search = moduleTools(this.plugin.app, body, rows, this.folderQuery, value => { this.folderQuery = value },
          async folder => {
            if (draft !== this.draft || this.editingRow) return
            const id = crypto.randomUUID()
            this.folderQuery = ''
            const row = { id, folder, title: '', day, note: null, estimate: state.settings.focusMinutes, completedAt: null }
            if (await this.save(state, day, [...draft.rows, row])) this.focus('minutes-' + id, false)
          }, () => this.addModule(state, day, undefined, true))
        search.dataset.opFocus = 'plan-search'
      }
    }
    if (editing || day !== today || !rows.some(row => row.children?.length)) this.unfinishedDay = undefined
    if (!editing && day === today) this.renderOverview(panel, rows, day)
    const unfinished = this.unfinishedDay === day
    const list = panel.createDiv({ cls: 'op-plan-modules', attr: { role: 'list', 'aria-label': t('Modules', '模块') } })
    const targetDigits = rows.reduce((width, row) => Math.max(width, String(row.estimate ?? 0).length), 1)
    list.setCssProps({ '--op-plan-target-width': targetDigits + 'ch' })
    const move = editing && this.sortable(list, rows, done, next => this.save(state, day, next, { manualOrder: true }))
    if (!rows.length) {
      const empty = list.createDiv({ cls: 'op-plan-empty' })
      drawIcon(empty.createDiv({ cls: 'op-plan-empty-icon' }), 'list-plus', 'plus')
      empty.createDiv({ cls: 'op-plan-empty-title', text: editable ? t('Nothing planned yet', '还没有安排模块') : t('No modules on this day', '当天没有安排模块') })
      if (editable) {
        empty.createDiv({ cls: 'op-plan-empty-hint', text: t('Pick a folder or name a module, then give it a planned duration.', '选择一个目录或自定义名称，并设定计划时长。') })
        addButton(empty, 'op-plan-empty-add mod-cta').dataset.opFocus = 'plan-add'
      }
    }
    if (unfinished && rows.every(row => !row.children?.some(task => !task.done))) {
      list.createDiv({ cls: 'op-plan-empty', text: t('All tasks completed', '全部任务已完成') })
    }
    for (const row of rows) {
      if (unfinished && !row.children?.some(task => !task.done)) continue
      const name = planTaskLabel(this.plugin.app, row), expandedKey = day + '/' + row.id
      const expanded = this.expanded.has(expandedKey)
      const block = list.createDiv({ cls: 'op-plan-module', attr: { role: 'listitem' } })
      block.dataset.sortId = row.id
      block.dataset.done = String(done(row))
      const line = block.createDiv({ cls: 'op-module-line' })
      line.toggleClass('op-task-done', done(row))
      line.toggleClass('op-task-current', selected === row.id)
      line.toggleClass('op-expanded', expanded)
      const updateRow = (next: Task) => this.save(state, day, underlying.map(item => item.id === row.id ? next : item))
      const renderLead = () => {
        if (done(row)) {
          const check = line.createSpan({ cls: 'op-plan-lead op-plan-check', attr: { role: 'img', 'aria-label': t('Finished', '已结束') } })
          drawIcon(check, 'check')
        } else if (move) move(line, row, name)
        else line.createSpan({ cls: 'op-plan-lead', attr: { 'aria-hidden': 'true' } })
      }
      const refreshGroup = () => {
        const finished = done(row)
        if (block.dataset.done === String(finished)) return
        block.dataset.done = String(finished)
        line.toggleClass('op-task-done', finished)
        if (!line.hasClass('op-module-editor')) {
          line.firstElementChild?.remove()
          renderLead()
          line.prepend(line.lastElementChild!)
          const grip = line.querySelector<HTMLButtonElement>('.op-grip')
          if (grip) grip.disabled = this.editingRow
        }
        // Move the crossed siblings, keeping the live minutes input and its native undo history.
        const next = groupRows(underlying, done)
        const distance = next.indexOf(row) - rows.indexOf(row)
        for (let i = 0; i < distance; i++) block.before(block.nextElementSibling!)
        for (let i = 0; i > distance; i--) block.after(block.previousElementSibling!)
        rows.splice(0, rows.length, ...next)
        line.querySelector(':focus')?.scrollIntoView({ block: 'nearest' })
      }
      if (this.moduleDraft?.row.id === row.id) this.editModule(line, row, refreshGroup, updateRow)
      else {
        renderLead()
        const expand = iconButton(line, 'chevron-right', t('Show tasks · ', '显示任务 · ') + name, () => {
          const own = block.querySelector<HTMLElement>(':scope > .op-child-list')
          if (expanded) {
            if (own && isClosing(own)) return
            this.expanded.delete(expandedKey)
            if (this.editingTask === expandedKey) this.editingTask = undefined
            expand.setAttribute('aria-expanded', 'false')
            line.removeClass('op-expanded')
            if (own) void closeMotion(own, () => { own.remove(); this.redraw() })
            else this.redraw()
            return
          }
          this.expandModule(day, row.id)
          this.redraw()
          const opened = this.root.querySelector<HTMLElement>('.op-plan-module[data-sort-id="' + CSS.escape(row.id) + '"]')
          const tasks = opened?.querySelector<HTMLElement>(':scope > .op-child-list')
          turnChevron(opened?.querySelector<HTMLElement>('.op-plan-expand'), true)
          // Keep the clicked heading still even when the checklist is taller than the pane.
          if (opened && tasks) openMotion(tasks, 0, opened.querySelector<HTMLElement>('.op-module-line') ?? opened)
        })
        expand.dataset.opFocus = 'expand-' + row.id
        expand.setAttribute('aria-expanded', String(expanded))
        expand.addClass('op-plan-expand')
        // The whole row toggles its tasks; buttons and fields inside it keep their own clicks.
        line.addEventListener('click', event => {
          if ((event.target as Element).closest('button, input, a, textarea, .op-budget')) return
          expand.click()
        })
        const children = row.children ?? []
        // Title, task tally and status share one line, so rows keep one height with or without tasks.
        const label = line.createDiv({ cls: 'op-plan-label' })
        const titleLine = label.createDiv({ cls: 'op-plan-title-line' })
        allocation?.identify(titleLine, row)
        titleLine.createSpan({ cls: 'op-task-title', text: name, attr: { title: name } })
        if (editingToday) {
          const path = row.folder ? row.folder.split('/').slice(0, -1).join('/') : t('Custom module', '自定义模块')
          if (path) label.createEl('small', { cls: 'op-plan-path', text: path, attr: { title: path } })
        }
        if (editing && row.folder) this.shownLinks.set(row.folder, this.plugin.app.vault.getAbstractFileByPath(row.folder))
        if (!this.plugin.moduleAvailable(row)) {
          titleLine.createSpan({ cls: 'op-folder-missing', text: t('Missing folder', '目录缺失'), attr: { title: row.folder! } })
        }
        if (!editing) {
          const actual = stats.get(planModuleKey(row))
          const time = actual?.time ?? 0
          // Pomodoros get their own column between the title and the minutes, so the counts line up row to row.
          tomatoCount(line, actual?.pomodoros ?? 0, 'op-plan-poms')
          const amount = line.createDiv({ cls: 'op-plan-amount' })
          const showTime = moduleTimeDisplay(amount, row, day === today)
          showTime(time)
          if (timer && focusModuleKey(timer) === planModuleKey(row)) {
            this.updateRunning = stamp => showTime(time + Math.max(0, stamp - timer.startedAt))
          }
          if (!row.estimate && editable) amount.createSpan({ cls: 'op-plan-over', text: t('No target', '未设时长') })
        } else {
          const slider = allocation?.controls(line, row, name, 'slider-' + row.id)
          this.minuteField(line, row, name, refreshGroup, slider)
          const actions = line.createDiv({ cls: 'op-item-actions' })
          iconButton(actions, 'plus', t('Add task · ', '添加任务 · ') + name, () => this.beginEntry(day, row),
            'op-plan-add-task', { placement: 'top' }).dataset.opFocus = 'add-task-' + row.id
          const rename = iconButton(actions, 'pencil', row.folder ? t('Rename the folder in File explorer', '请在文件列表中重命名目录')
            : t('Rename module · ', '重命名模块 · ') + name, () => {
            this.editingTask = undefined
            this.moduleDraft = { row, title: row.title }
            this.redraw()
            this.focus('module-name-' + row.id, false)
          }, 'op-edit-item')
          rename.dataset.opFocus = 'edit-module-' + row.id
          rename.disabled = !!row.folder
          const remove = iconButton(actions, 'trash-2', t('Remove module · ', '移除模块 · ') + name, () => {
            const positionInPlan = underlying.indexOf(row)
            void this.save(state, day, underlying.filter(item => item !== row)).then(ok => {
              if (!ok) return
              this.offerUndo({ day, module: row, focus: { module: row.id }, restore: current => {
                const restored = current.slice()
                restored.splice(positionInPlan, 0, row)
                return restored
              } },
                name, children.length ? name + t(' · ', ' · ') + t(`${children.length} ${children.length === 1 ? 'task' : 'tasks'}`, `${children.length} 项任务`) : name)
              const position = rows.indexOf(row)
              const neighbor = rows[position + 1] ?? rows[position - 1]
              this.focus(neighbor ? 'expand-' + neighbor.id : 'plan-add', false)
            })
          }, 'op-plan-delete')
          remove.dataset.opFocus = 'delete-' + row.id
        }
      }
      if (!expanded) continue
      const children = row.children ?? []
      const update = (items: PlanTask[]) => updateRow(withTasks(row, items))
      const childDone = (child: PlanTask) => child.done
      const childList = block.createDiv({ cls: 'op-child-list' })
      const currentDay = day === today
      const details = currentDay ? childList.createDiv({ cls: 'op-task-viewport' }) : childList
      details.setAttribute('role', 'list')
      details.setAttribute('aria-label', name + t(' tasks', '任务'))
      if (currentDay) details.dataset.taskViewport = expandedKey
      if (this.editingTask === expandedKey && !this.entryParent && !this.entryItem) this.renderTaskEntry(details, row, day, expandedKey)
      const ordered = currentDay ? groupRows(children, childDone) : children
      const grip = editing && this.sortable(details, ordered, childDone, update, currentDay ? details : this.root, [row.id])
      const compact = compactTitles(ordered)
      for (const child of ordered) {
        if (unfinished && child.done) continue
        if (this.editingTask === expandedKey && !this.entryParent && this.entryItem === child.id) {
          this.renderTaskEntry(details, row, day, expandedKey, undefined, child)
          continue
        }
        const point = !editing && currentDay && editable && child.carry && !child.done
          ? resumePoint(child, this.resumeRounds(state)(day, row, child)) : undefined
        const canResume = point && !state.timer && hasFocusBudget(row) && this.plugin.moduleAvailable(row)
        const nested = canResume || child.subtasks || (this.editingTask === expandedKey && this.entryParent === child.id)
        const branch = details.createDiv({ cls: nested ? 'op-task-branch' : 'op-child-line', attr: { role: 'listitem' } })
        branch.dataset.sortId = child.id
        branch.dataset.done = String(child.done)
        const line = nested ? branch.createDiv({ cls: 'op-child-line' }) : branch
        line.toggleClass('op-task-done', child.done)
        const main = line.createDiv({ cls: 'op-item-main' })
        if (grip) grip(main, child, child.title)
        const checkbox = main.createEl('input', { type: 'checkbox', attr: { 'aria-label': child.title } })
        checkbox.checked = child.done
        checkbox.hidden = editing
        checkbox.disabled = !editable || !!child.subtasks
        if (child.subtasks) {
          checkbox.indeterminate = !child.done && child.subtasks.some(item => item.completed)
          checkbox.title = t('Complete all subtasks to finish this task', '完成所有子任务后自动勾选')
        }
        checkbox.dataset.opFocus = 'done-' + child.id
        checkbox.onchange = () => {
          const changed = children.map(item => item === child ? markPlanTask(item, checkbox.checked, Date.now()) : item)
          // Follow keyboard focus to the moved task without scrolling away from a pointer click.
          const focused = checkbox.matches(':focus')
          const keyboard = checkbox.matches(':focus-visible')
          void update(groupRows(changed, childDone, item => item.id === child.id)).then(ok => {
            if (!ok || !focused || this.root.doc.activeElement !== this.root.doc.body) return
            if (unfinished) this.focus('unfinished-only', !keyboard)
            else this.focus('done-' + child.id, !keyboard, row.id)
          })
        }
        this.taskLabel(main.createDiv({ cls: 'op-plan-label' }), child, 'open-' + child.id,
          editing ? index => this.beginEntry(day, row, undefined, child, index) : undefined, compact.get(child))
        const actions = line.createDiv({ cls: 'op-item-actions' })
        if (point && (canResume || point.lesson)) {
          const { lesson, note } = point
          const item = lesson ? { ...taskSnapshot(lesson), parent: taskSnapshot(child) } : taskSnapshot(child)
          const action = canResume ? t('Resume focus', '继续专注') : t('Locate lesson', '定位子任务')
          const label = action + (lesson ? ' · ' + lesson.title : '')
          const hint = textButton(branch, '', () => {
            if (canResume) this.startItem(day, row, item)
            else this.reveal(day, row, item)
          }, 'op-resume-task')
          hint.createSpan({ text: label })
          if (note) hint.createSpan({ text: note })
          hint.title = [label, note].filter(Boolean).join(' · ')
          hint.setAttribute('aria-label', hint.title)
          hint.onfocus = () => {
            if (hint.matches(':focus-visible')) displayTooltip(hint, hint.title, { placement: 'top', classes: ['op-full-title'] })
          }
        }
        this.renderSubtasks(branch, main, actions, currentDay ? details : this.root, state, day, currentDay, editable, row, child, next => {
          const changed = children.map(item => item === child ? next : item)
          const ordered = next.done === child.done ? changed : groupRows(changed, childDone, item => item === next)
          return this.save(state, day, underlying.map(item => item === row ? withTasks(row, ordered) : item), { historical: !currentDay })
        })
        if (child.done) {
          const status = actions.createSpan({ cls: 'op-plan-reason', text: t('Done', '已完成') })
          if (child.completedAt !== undefined) {
            const time = dayClock(child.completedAt, day, state.settings)
            status.appendText(' · ')
            status.createEl('time', { text: time, attr: {
              datetime: new Date(child.completedAt).toISOString(), title: time, 'aria-label': t('Completed at ', '完成于 ') + time,
            } })
          }
        }
        if (editing) {
          const remove = iconButton(actions, 'trash-2', t('Remove task · ', '移除任务 · ') + child.title, () => {
            const index = children.filter(item => childDone(item) === childDone(child)).indexOf(child)
            const title = child.title.replace(/\.md$/i, '')
            void update(children.filter(item => item !== child)).then(ok => {
              if (!ok) return
              this.offerUndo({ day, focus: { module: row.id, task: child.id }, restore: current => current.map(item => item.id === row.id
                ? withTasks(item, restoreRow(item.children ?? [], child, index, childDone)) : item) }, title, t('task “', '任务「') + title + t('”', '」'))
              this.focus('add-task-' + row.id)
            })
          }, 'op-plan-remove')
          remove.dataset.opFocus = 'remove-' + child.id
        }
      }
      if (!children.length) childList.createDiv({ cls: 'op-plan-no-tasks', text: t('No tasks', '没有任务') })
    }
    if (!editing) allocation?.update()
    const editingRow = this.editingRow
    if (editingRow) {
      panel.querySelectorAll<HTMLInputElement | HTMLButtonElement>('.op-default-tools input, .op-default-tools button').forEach(control => { control.disabled = true })
      const blocked = this.moduleDraft ? '.op-item-actions button' : '.op-item-actions button:not(.op-edit-item)'
      panel.querySelectorAll<HTMLButtonElement>(blocked + ', .op-grip, .op-plan-edit').forEach(button => { button.disabled = true })
    }
    if (day !== today && !editing) {
      const { focus, target } = planProgress(saved, stats)
      panel.createEl('footer', { cls: 'op-table-footer' }).createSpan({ cls: 'op-plan-total',
        text: t('Plan progress ', '计划进度 ') + minutesText(focus) + ' / ' + (target ? minutesText(target) : t('No target', '未设目标')) })
      return
    }
    const undo = editable && !editing ? this.undoMove : undefined
    if (!undo && !rows.length && !editing) return
    const footer = panel.createEl('footer', { cls: 'op-plan-footer' })
    if (undo) {
      textButton(footer, t('Undo move', '撤销移动'), () => void this.save(state, day, undo.before, {
        restoredModule: undo.before.find(row => row.id === undo.transfer.moduleId), laterTransfer: undo.transfer,
      })).dataset.opFocus = 'plan-undo'
    }
    if (!undo) {
      const tasks = rows.flatMap(row => row.children ?? [])
      const count = tasks.filter(task => task.done).length + '/' + tasks.length
      const duration = (items: Task[]) => minutesText(items.reduce((sum, row) => sum + (row.estimate ?? 0), 0) * MINUTE)
      const total = footer.createSpan({ cls: 'op-plan-total' })
      const draft = this.draft
      if (!draft) total.setText(count + t(' tasks', ' 任务') + ' · ' + duration(rows))
      else {
        const original = duration(draft.original)
        if (!editingToday) {
          drawIcon(total.createSpan(), 'list-checks')
          total.createSpan({ text: count + t(' tasks', ' 任务') })
          drawIcon(total.createSpan({ cls: 'op-budget-icon' }), 'clock')
        }
        const delta = total.createSpan({ attr: { 'aria-live': 'polite' } })
        this.updateTotal = () => {
          allocation?.update()
          if (draft.invalid) return delta.setText(t('Check minutes', '时长待修改'))
          const current = duration(draft.preview())
          if (editingToday && current === original)
            return delta.setText(t('Regeneration keeps today’s tasks and focus records.', '重新生成将保留今日任务和专注记录。'))
          delta.setText(original)
          if (current !== original) delta.createEl('strong', { text: ' → ' + current })
        }
        this.updateTotal()
      }
    }
    if (editing && rows.length && !editingRow) {
      const browse = editingToday
        ? iconButton(footer, 'folder-plus', t('Browse modules', '浏览并添加模块'), () => this.addModule(state, day, browse), 'op-plan-browse')
        : addButton(footer, 'op-plan-add')
      browse.dataset.opFocus = 'plan-add'
    }
    if (editingToday) {
      footer.addClass('op-today-footer')
      footer.append(controls)
    }
  }
}
