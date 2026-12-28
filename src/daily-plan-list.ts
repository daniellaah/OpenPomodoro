import { recordLookup, resumePoint } from './related-records.ts'
import { showRelated } from './record-review.ts'
import { compose, contentOf, partsOf } from './task-composer.ts'
import { partText, pathsOf, type TaskLabel } from './task-content.ts'
import { DefaultPlanEditor } from './default-plan-editor.ts'
import { displayTooltip, Menu, Modal, Notice } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { CategoryPicker } from './module-picker.ts'
import { openPlanPicker } from './modals.ts'
import { renderEntry, type EntryDraft, type Source } from './task-entry.ts'
import { historyPicker } from './task-history-picker.ts'
import { taskHistory, reuseTask, sameHistoryItem, type HistoryItem } from './task-history.ts'
import { TaskPathPicker } from './task-path-picker.ts'
import { renderMinutes } from './timeline-duration.ts'
import { tomatoCount } from './tomato-count.ts'
import { bindRowSort } from './row-sort.ts'
import { closeMotion, isClosing, openMotion, turnChevron } from './motion.ts'
import { t } from './locale.ts'
import {
  activePlanDay, hasFocusBudget, dailyPlan, dayDeadline, dayLocked, focusModuleKey, MINUTE, moduleDone,
  moduleStats, planBasis, planModuleKey, planProgress, recentOtherModuleNames, recordsOn, runningModuleId, timerDay, TITLE_LIMIT,
  type Action, type DailyRecord, type LaterNote, type LaterTransfer, type Plan, type Task, type TimeRecord,
} from './model.ts'
import { assignmentKey, taskSnapshot, type TaskAssignment, groupRows, markPlanTask, moveRow, restoreRow, withSubtasks, withTasks, type PlanTask, type Subtask } from './plan-list.ts'
import { openSubtaskEditor } from './subtask-editor.ts'
import { UndoToast } from './undo-toast.ts'
import { dayClock, drawIcon, iconButton, minutesText, planTaskLabel, textButton } from './ui.ts'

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
  // Adjacent distinct titles in sorted order share the longest prefixes.
  // Compare code points so shortening continuous text never splits a character.
  const similar = new Map<string, number>()
  const titles = [...new Set(items.map(item => item.title).filter(title => /\p{Script=Han}/u.test(title)))].sort()
  for (let i = 1; i < titles.length; i++) {
    const left = Array.from(titles[i - 1]), right = Array.from(titles[i])
    let offset = 0
    while (offset < left.length && left[offset] === right[offset]) offset++
    if (offset < 8) continue
    for (const title of [titles[i - 1], titles[i]]) similar.set(title, Math.max(offset, similar.get(title) ?? 0))
  }
  const words = items.map(item => item.title.split(/[\s_–-]+/u))
  const counts = new Map<string, number>()
  for (const parts of words) for (const token of new Set(parts)) counts.set(token, (counts.get(token) ?? 0) + 1)
  return new Map(items.map((item, i) => {
    const split = similar.get(item.title)
    if (split) {
      const chars = Array.from(item.title)
      const number = item.title.match(/^(?:第[零一二三四五六七八九十百\d]+[章节课]|(?:ch)?\d+)/i)?.[0]
      const prefix = number?.replace(/^第(.+)[章节课]$/, '$1') ?? chars.slice(0, 2).join('')
      const start = Math.min(split, chars.length - 2)
      return [item, prefix + '…' + chars.slice(start, start + 5).join('')] as const
    }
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
  private historyIndex?: { state: Plan; lookup: ReturnType<typeof recordLookup> }

  private linked(state: Plan) {
    if (this.historyIndex?.state !== state) this.historyIndex = { state, lookup: recordLookup(state) }
    return this.historyIndex.lookup
  }

  private openSubtasks?: string
  dismissSubtasks?: (target: Element, afterPress?: () => Promise<void>) => void
  private showEarlier = new Set<string>()
  private subtaskEditor?: Modal
  private undoMove?: UndoMove
  private undoRemoval?: UndoRemoval
  private toast?: UndoToast
  /** What the plan last drew, so an undo from the prompt or the keyboard restores into the current rows. */
  private drawn?: { state: Plan; day: string; rows: Task[] }
  defaultEditor?: DefaultPlanEditor
  private editing = false
  private picker?: CategoryPicker
  private childPicker?: TaskPathPicker
  private history?: Modal
  private taskDrafts = new Map<string, EntryDraft>()
  private entryParent?: string
  private entryItem?: string
  private editingTask?: string
  dismissTaskEntry?: (after?: Promise<void>) => void
  private cancelSort: (() => void)[] = []
  private moves = new Map<string, (step: number) => void>()
  private pending = false
  private cancelLaterDrag?: () => void

  constructor(private plugin: OpenPomodoro, private root: HTMLElement, private redraw: () => void, private movedLater: () => void,
    private openNote: (path: string, event: MouseEvent) => void,
    private startItem: (day: string, module: Task, item: TaskAssignment) => void,
    private locateRecord: (record: TimeRecord) => void) {}

  updateRunning?: (stamp: number) => void

  reset() {
    this.updateRunning = undefined
    this.dismissSubtasks = undefined
    this.dismissTaskEntry = undefined
    for (const cancel of this.cancelSort) cancel()
    this.cancelSort = []
    this.moves.clear()
    this.cancelLaterDrag?.()
  }

  close() { this.reset(); this.picker?.close(); this.childPicker?.close(); this.history?.close(); this.subtaskEditor?.close(); this.forgetRemoval() }

  /** Undo the latest removal while its prompt shows (Cmd/Ctrl+Z in the planner). */
  undoLatest() { return this.toast?.undo() ?? false }

  private forgetRemoval() {
    this.undoRemoval = undefined
    this.toast?.hide()
  }

  /** Keep a receipt for a removal that just saved and offer to undo it at the bottom of the pane. */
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
    const control = task ? 'remove-' + task : this.editing ? 'delete-' + module : 'expand-' + module
    this.focus(control)
  }

  move(key: string | undefined, step: number) {
    const move = key && this.moves.get(key)
    if (!move) return false
    move(step)
    return true
  }

  /** One module open at a time: opening a module closes the others on that day. */
  private expandOnly(day: string, id: string) {
    for (const key of this.expanded) if (key.startsWith(day + '/')) this.expanded.delete(key)
    this.expanded.add(day + '/' + id)
  }

  reveal(day: string, module: Task, item: TaskAssignment) {
    this.expandOnly(day, module.id)
    const id = item.parent?.id ?? item.id
    if (item.parent) {
      const key = JSON.stringify([day, module.id, id])
      this.openSubtasks = key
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

  private focus(key: string, preventScroll = true) {
    const control = this.root.querySelector<HTMLElement>('[data-op-focus="' + CSS.escape(key) + '"]')
    if (!control) return
    const visible = control.offsetWidth ? control
      : control.parentElement?.querySelector<HTMLElement>('.op-lesson-more, .op-task-options')
    visible?.focus({ preventScroll })
  }

  private async save(state: Plan, day: string, rows: Task[], options: Pick<Extract<Action, { type: 'save-plan' }>,
    'addedTaskModule' | 'restoredModule' | 'laterTransfer' | 'historical'> = {}) {
    if (this.pending) return false
    this.pending = true
    const panel = this.root.querySelector<HTMLElement>('.op-tasks')
    if (panel) panel.inert = true
    try {
      const ok = await this.plugin.act({ type: 'save-plan', day, rows, basis: planBasis(state, day), historical: true, ...options })
      if (ok) this.undoMove = undefined
      return ok
    } finally { this.pending = false; this.redraw() }
  }

  laterItem(element: HTMLElement, state: Plan, day: string, rows: Task[], note: LaterNote,
    noteActions: (menu: Menu, trigger: HTMLButtonElement) => void) {
    const editable = () => day === activePlanDay(state, Date.now()) && !dayLocked(state, day, Date.now())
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
      this.expandOnly(day, row.id)
      this.movedLater()
      this.focus('plan-undo')
    }
  }

  private askName(label: string, choose: (title: string) => void, initial = '') {
    const modal = new Modal(this.plugin.app)
    modal.setTitle(label)
    const input = modal.contentEl.createEl('input', { type: 'text', attr: { 'aria-label': label, maxlength: TITLE_LIMIT, required: '' } })
    input.value = initial
    const submit = () => {
      const title = input.value.trim()
      if (!title) { input.focus(); return }
      modal.close()
      choose(title)
    }
    input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submit() } }
    textButton(modal.contentEl.createDiv({ cls: 'modal-button-container' }), t('Apply', '应用'), submit, 'mod-cta')
    modal.open()
    input.focus()
  }

  addModule(state: Plan, day: string, anchor?: HTMLElement) {
    if (this.picker || dayLocked(state, day, Date.now())) return
    const rows = dailyPlan(state, day)
    // A picker opened today must not silently become a history edit at midnight.
    const today = day === activePlanDay(state, Date.now())
    const planned = new Set(rows.flatMap(row => row.folder ? [row.folder] : []))
    const picker = new CategoryPicker(this.plugin.app, planned, recentOtherModuleNames(state, day), state.settings.focusMinutes,
      (folder, title, estimate) => {
        const row = { id: crypto.randomUUID(), folder, title, day, note: null, estimate, completedAt: null }
        this.expandOnly(day, row.id)
        void this.save(state, day, [...rows, row], { historical: !today })
          .then(ok => { if (ok) this.focus('expand-' + row.id) })
      }, name => this.plugin.act({ type: 'remove-module-suggestion', name }), () => {
        if (this.picker === picker) this.picker = undefined
      })
    this.picker = picker
    openPlanPicker(picker, anchor)
  }

  private beginEntry(day: string, row: Task, parent?: PlanTask, edit?: PlanTask | Subtask, inspect?: number) {
    const moduleKey = day + '/' + row.id
    const key = parent ? JSON.stringify([day, row.id, parent.id]) : moduleKey
    this.expandOnly(day, row.id)
    this.editingTask = moduleKey
    this.entryParent = parent?.id
    if (parent) this.openSubtasks = key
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
    else if (!this.taskDrafts.has(key)) this.taskDrafts.set(key, { text: '' })
    this.redraw()
    const input = this.root.querySelector<HTMLElement>(inspect === undefined ? '.op-plan-task-entry .op-composer' : '.op-inspection input[type=search]')
    input?.focus({ preventScroll: true })
    input?.closest('.op-child-add')?.scrollIntoView({ block: 'nearest' })
  }

  private renderTaskEntry(details: HTMLElement, row: Task, day: string, key: string, parent?: PlanTask, edit?: Subtask | PlanTask) {
    if (edit) key = JSON.stringify([key, edit.id])
    const draft = this.taskDrafts.get(key)
    if (!draft) return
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
    const trigger = edit ? (parent ? 'edit-subtask-' : 'task-options-') + edit.id : parent ? 'add-subtasks-' + parent.id : 'add-task-' + row.id
    const app = this.plugin.app
    const today = day === activePlanDay(this.plugin.store!.state, Date.now())
    const source = parent?.path && app.vault.getAbstractFileByPath(parent.path)
    const folder = source && app.vault.getFolderByPath(source.path) ? source.path
      : (source && source.parent?.path) || row.folder || '/'
    const title = parent?.title ?? planTaskLabel(app, row)
    const history = (module: Task, task?: PlanTask) => {
      const state = this.plugin.store!.state
      return taskHistory(state.days, day, module, dailyPlan(state, day), path => app.vault.getAbstractFileByPath(path), task)
    }
    const current = () => {
      const state = this.plugin.store!.state
      const rows = dailyPlan(state, day)
      const module = rows.find(item => item.id === row.id && item.folder === row.folder)
      const task = parent && module?.children?.find(item => item.id === parent.id)
      return { state, rows, module, task }
    }
    const planned = (module?: Task, task?: PlanTask) => parent
      ? [...(task?.subtasks ?? []), ...(task ? [task] : [])] : module?.children ?? []
    const add = async (items: Subtask[], reuse?: HistoryItem[], typed = false) => {
      const { state, rows, module, task } = current()
      if (!module || (parent && !task) || this.pending || (today && day !== activePlanDay(state, Date.now()))) return false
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
          { historical: !today, addedTaskModule: module.id })
        if (ok) {
          this.taskDrafts.delete(key)
          this.editingTask = undefined
          this.redraw()
          this.focus(trigger, false)
        }
        return ok
      }
      const used = new Set(planned(module, task).flatMap(pathsOf))
      const paths = reuse ? reuse.map(item => item.task.path) : items.map(item => item.path)
      for (const path of typed || reuse ? [] : paths) {
        // Single selection has always allowed independent tasks for the same folder.
        if (!path || (!parent && app.vault.getFolderByPath(path))) continue
        if (used.has(path)) return false
        used.add(path)
      }
      let next: PlanTask[]
      if (task) {
        const additions = reuse ? reuse.map(({ task }) => ({
          id: crypto.randomUUID(), title: task.title, ...(task.content && { content: task.content }), ...(task.path && { path: task.path }), ...(task.customTitle && { customTitle: task.customTitle }),
        })) : items
        const updated = withSubtasks(task, [...(task.subtasks ?? []), ...additions], Date.now())
        next = children.map(child => child === task ? updated : child)
        if (updated.done !== task.done) next = groupRows(next, child => child.done, child => child === updated)
        this.openSubtasks = key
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
      this.expandOnly(day, row.id)
      const original = { ...draft }
      if (typed) { draft.text = ''; draft.atoms = undefined; draft.caret = 0 }
      draft.panel = draft.selected = draft.directory = undefined
      const ok = await this.save(state, day, rows.map(item => item === module ? withTasks(module, next) : item), {
        historical: !today, addedTaskModule: module.id,
      })
      if (this.taskDrafts.get(key) !== draft) return ok
      if (!ok) { Object.assign(draft, original); this.redraw() }
      const doc = this.root.ownerDocument
      if (this.editingTask !== day + '/' + row.id || this.entryParent !== parent?.id || doc.activeElement !== doc.body || this.drawn?.day !== day) return ok
      this.focus('task-name-' + id)
      if (ok && !task && items.length) this.root.querySelector('.op-task-viewport > [data-sort-id="' + CSS.escape(items[0].id) + '"]')?.scrollIntoView({ block: 'nearest' })
      return ok
    }
    const past = today && !edit ? history(row, parent) : []
    const browse = (kind: Source) => {
      draft.panel = undefined
      draft.selected = undefined
      this.dismissTaskEntry?.()
      this.focus(trigger)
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
    renderEntry(this.plugin, line, draft, { id, day, parent, folder, past, browse, add, editing: !!edit,
      paths: new Set(planned(row, parent).flatMap(pathsOf)) })

    // Wait for the next click before shrinking the tree under the pointer.
    const dismiss = async (after?: Promise<void>) => {
      if (this.dismissTaskEntry !== dismiss) return
      this.editingTask = undefined
      this.dismissTaskEntry = undefined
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
      this.taskDrafts.delete(key)
      void dismiss()
      this.focus(trigger)
    })
  }

  private sortable<T extends { id: string }>(parent: HTMLElement, rows: T[], done: (row: T) => boolean,
    save: (rows: T[]) => Promise<boolean>, scroll = this.root) {
    const move = async (id: string, target: string) => {
      const next = moveRow(rows, id, target, done)
      if (next !== rows) await save(next)
    }
    this.cancelSort.push(bindRowSort(parent, scroll, move))
    return (line: HTMLElement, row: T, name: string) => {
      const key = 'grip-' + row.id
      const grip = iconButton(line, 'grip-vertical', t('Reorder · ', '调整顺序 · ') + name, () => {}, 'op-grip')
      grip.dataset.opFocus = key
      grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
      this.moves.set(key, step => {
        const target = rows[rows.indexOf(row) + step]
        if (target) void move(row.id, target.id)
      })
      grip.onkeydown = event => {
        if (!event.defaultPrevented && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
          event.preventDefault(); this.move(key, event.key === 'ArrowUp' ? -1 : 1)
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
      const missing = !vault.getAbstractFileByPath(part.path)
      const position = index
      const open = (event: MouseEvent) => {
        event.preventDefault()
        if (missing && edit) edit(position)
        else this.openNote(part.path, event)
      }
      const button = textButton(host, '', open, 'op-plan-task-link')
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
      if (!target.matches(':focus-visible')) return
      // Tab can leave a link clipped after resizing a previously scrolled row.
      const box = target.getBoundingClientRect(), viewport = host.getBoundingClientRect()
      if (box.left < viewport.left || box.width > viewport.width) host.scrollLeft += box.left - viewport.left
      else if (box.right > viewport.right) host.scrollLeft += box.right - viewport.right
      show(target)
    })
    const check = host.parentElement?.querySelector('input')
    if (check) check.addEventListener('focus', () => {
      if (check.matches(':focus-visible') && (compact || host.scrollWidth > host.clientWidth)) show(check)
    })
    if (edit) host.ondblclick = event => { if (event.target === host) edit() }
  }

  private focusItem(line: HTMLElement, state: Plan, day: string, module: Task, task: PlanTask, lesson?: Subtask) {
    const item = lesson ? { ...taskSnapshot(lesson), parent: taskSnapshot(task) } : taskSnapshot(task)
    if (state.timer?.kind === 'focus') {
      if (timerDay(state, state.timer) === day && focusModuleKey(state.timer) === planModuleKey(module)
        && state.timer.tasks?.some(active => assignmentKey(active) === assignmentKey(item))) line.addClass('op-in-focus')
      return
    }
    if (!hasFocusBudget(module) || !this.plugin.moduleAvailable(module)) return
    const label = (state.timer ? t('End break and focus', '结束休息并专注') : t('Focus on this', '专注此项'))
      + ' · ' + (lesson ? task.title + ' › ' : '') + item.title
    const start = iconButton(line, 'play', label, () => this.startItem(day, module, item), 'op-item-start')
    start.dataset.opFocus = 'focus-item-' + JSON.stringify([module.id, task.id, lesson?.id])
  }

  private renderSubtasks(branch: HTMLElement, line: HTMLElement, scroll: HTMLElement, state: Plan, day: string,
    currentDay: boolean, editable: boolean, module: Task, task: PlanTask, update: (task: PlanTask) => Promise<boolean>) {
    const items = task.subtasks ?? []
    const key = JSON.stringify([day, module.id, task.id])
    const expanded = this.openSubtasks === key
    const name = task.title.replace(/\.md$/i, '')
    const save = (next: Subtask[]) => update(withSubtasks(task, next, Date.now()))
    const entering = this.editingTask === day + '/' + module.id && this.entryParent === task.id
    const review = (lesson?: Subtask) => {
      const item = lesson ? { ...taskSnapshot(lesson), parent: taskSnapshot(task) } : taskSnapshot(task)
      const title = lesson ? task.title + ' › ' + lesson.title : task.title
      const resume = currentDay && editable && !state.timer && !(lesson ? lesson.completed : task.done)
        && hasFocusBudget(module) && this.plugin.moduleAvailable(module)
        ? () => this.startItem(day, module, item) : undefined
      showRelated(this.plugin.app, state, title, this.linked(state)(day, module, task, lesson?.id), this.locateRecord, resume)
    }
    const related = t('Related records', '相关记录')
    const begin = () => this.beginEntry(day, module, task)
    const paste = () => {
      this.subtaskEditor = openSubtaskEditor(this.plugin.app, day, name, async additions => {
        const next = [...items, ...additions]
        this.openSubtasks = key
        const ok = await save(next)
        if (ok) this.root.win.requestAnimationFrame(() => this.focus('subtask-' + additions[0].id, false))
        return ok
      })
    }
    if (items.length) {
      const count = items.filter(item => item.completed).length
      const progress = count + '/' + items.length
      const toggle = textButton(line, progress, () => {
        if (this.openSubtasks === key) {
          this.openSubtasks = undefined
          if (entering) this.editingTask = undefined
        }
        else this.openSubtasks = key
        this.redraw()
        this.focus('subtasks-' + task.id, false)
      }, 'op-subtask-progress')
      toggle.dataset.opFocus = 'subtasks-' + task.id
      toggle.setAttribute('aria-expanded', String(expanded))
      toggle.setAttribute('aria-label', t('Subtasks · ', '子任务 · ') + name + ' · ' + progress)
      drawIcon(toggle.createSpan(), 'chevron-right')
    }
    if (editable) {
      const add = iconButton(line, 'plus', t('Add subtasks · ', '添加子任务 · ') + name, begin, 'op-add-lesson')
      add.dataset.opFocus = 'add-subtasks-' + task.id
      const options = iconButton(line, 'ellipsis', t('Task options · ', '任务选项 · ') + name, () => menuAt(options, menu => {
        menu.addItem(entry => entry.setTitle(t('Edit task', '编辑任务')).setIcon('pencil')
          .onClick(() => this.beginEntry(day, module, undefined, task)))
        menu.addItem(entry => entry.setTitle(t('Add subtasks…', '添加子任务…')).setIcon('list-plus').onClick(begin))
        menu.addItem(entry => entry.setTitle(related).setIcon('history').onClick(() => review()))
        menu.addItem(entry => entry.setTitle(t('Paste checklist…', '粘贴清单…')).setIcon('clipboard-list').onClick(paste))
        if (line.querySelector<HTMLElement>('.op-plan-remove')?.offsetWidth === 0) {
          menu.addItem(entry => entry.setTitle(t('Remove task', '移除任务')).setIcon('trash-2')
            .onClick(() => line.querySelector<HTMLButtonElement>('.op-plan-remove')?.click()))
        }
        if (!currentDay) return
        if (!state.settings.carryDay) {
          menu.addItem(entry => entry.setTitle(t('Enable carry over in Settings → Day', '请在设置 → 计划日开启自动继承')).setDisabled(true))
        } else {
          menu.addItem(entry => entry.setTitle(t('Carry over if unfinished', '未完成时自动继承')).setChecked(!task.skipCarry)
            .onClick(() => {
              const next = { ...task }
              if (next.skipCarry) delete next.skipCarry
              else next.skipCarry = true
              void update(next)
            }))
        }
      }), 'op-task-options')
      options.dataset.opFocus = 'task-options-' + task.id
      options.setAttribute('aria-haspopup', 'menu')
    } else iconButton(line, 'history', related + ' · ' + name, () => review(), 'op-review-task')
    if ((!items.length && !entering) || !expanded) return
    const body = branch.createDiv({ cls: 'op-subtasks' })
    // Forget the expansion before an outside action can redraw the plan. Leave the
    // pressed target in place until its click lands, then fold only this branch.
    this.dismissSubtasks = async (target, afterPress) => {
      if (branch.contains(target)) return
      this.dismissSubtasks = undefined
      this.openSubtasks = undefined
      // Leaving a lesson composer already dismisses it and redraws the branch.
      if (entering) return
      if (afterPress) await afterPress()
      if (!body.isConnected) return
      line.querySelector('.op-subtask-progress')?.setAttribute('aria-expanded', 'false')
      body.inert = true
      void closeMotion(body, () => body.remove())
    }
    const earlier = items.filter(item => item.completed && item.completed.day !== day)
    const hidden = new Set(this.showEarlier.has(key) ? [] : earlier)
    const visible = items.filter(item => !hidden.has(item))
    const list = body.createDiv({ attr: { role: 'list', 'aria-label': t('Subtasks · ', '子任务 · ') + name } })
    if (editable && entering && !this.entryItem) this.renderTaskEntry(list, module, day, key, task)
    // Reorder only visible slots. Older completions stay in place when collapsed.
    const grip = editable && visible.length > 1 && this.sortable(list, visible, () => false, ordered => {
      let index = 0
      return save(items.map(item => hidden.has(item) ? item : ordered[index++]))
    }, scroll)
    const compact = compactTitles(visible)
    for (const item of visible) {
      if (editable && entering && this.entryItem === item.id) this.renderTaskEntry(list, module, day, key, task, item)
      const row = list.createDiv({ cls: 'op-subtask', attr: { role: 'listitem' } })
      row.dataset.sortId = item.id
      if (grip) grip(row, item, item.title)
      const check = row.createEl('input', { type: 'checkbox', attr: { 'aria-label': item.title } })
      check.checked = !!item.completed
      check.disabled = !editable
      check.dataset.opFocus = 'subtask-' + item.id
      const editItem = (index?: number) => this.beginEntry(day, module, task, item, index)
      this.taskLabel(row.createSpan(), item, 'open-subtask-' + item.id, editable ? editItem : undefined, compact.get(item))
      check.onchange = () => {
        const changed: Subtask = { ...item }
        delete changed.completed
        if (check.checked) changed.completed = { day, at: Date.now() }
        const keyboard = check.matches(':focus-visible')
        void save(items.map(entry => entry === item ? changed : entry)).then(ok => {
          if (ok && keyboard && this.root.doc.activeElement === this.root.doc.body) this.focus('subtask-' + item.id, false)
        })
      }
      if (item.completed) {
        const { at, day: marked } = item.completed
        row.createEl('time', { text: dayClock(at, day, state.settings),
          attr: { datetime: new Date(at).toISOString(), title: marked + ' · ' + dayClock(at, marked, state.settings) } })
      }
      if (currentDay && editable) this.focusItem(row, state, day, module, task, item)
      iconButton(row, 'history', related + ' · ' + item.title, () => review(item), editable ? 'op-review-task op-review-wide' : 'op-review-task')
      if (!editable) continue
      iconButton(row, 'pencil', t('Edit subtask · ', '编辑子任务 · ') + item.title, () => editItem()).dataset.opFocus = 'edit-subtask-' + item.id
      const remove = async () => {
        if (!await save(items.filter(entry => entry !== item))) return
        this.offerUndo({ day, focus: { module: module.id, task: task.id },
          restore: rows => rows.map(parent => {
            if (parent.id !== module.id) return parent
            const siblings = (parent.children ?? []).filter(entry => entry.id !== task.id)
            const index = module.children!.filter(entry => entry.done === task.done).indexOf(task)
            return withTasks(parent, restoreRow(siblings, task, index, entry => entry.done))
          }) }, item.title, item.title)
        this.focus(items.length === 1 ? 'task-options-' + task.id : 'subtasks-' + task.id)
      }
      const more = iconButton(row, 'ellipsis', t('Subtask options · ', '子任务选项 · ') + item.title, () => menuAt(more, menu => {
        menu.addItem(entry => entry.setTitle(t('Edit subtask', '编辑子任务')).setIcon('pencil').onClick(() => editItem()))
        menu.addItem(entry => entry.setTitle(related).setIcon('history').onClick(() => review(item)))
        menu.addItem(entry => entry.setTitle(t('Remove subtask', '移除子任务')).setIcon('trash-2').onClick(() => void remove()))
      }), 'op-lesson-more')
      more.setAttribute('aria-haspopup', 'menu')
      iconButton(row, 'trash-2', t('Remove subtask · ', '移除子任务 · ') + item.title, () => void remove(), 'op-plan-remove')
        .dataset.opFocus = 'remove-subtask-' + item.id
    }
    const footer = body.createDiv({ cls: 'op-subtask-footer' })
    if (editable && !entering) textButton(footer, t('+ Add subtasks', '＋ 添加子任务'), begin).dataset.opFocus = 'add-subtasks-footer-' + task.id
    if (earlier.length) {
      const caption = hidden.size ? t(`Show ${earlier.length} completed earlier`, `查看此前完成的 ${earlier.length} 项`)
        : t('Hide earlier completions', '收起此前完成的子任务')
      const toggle = textButton(footer, caption, () => {
        if (hidden.size) this.showEarlier.add(key)
        else this.showEarlier.delete(key)
        this.redraw()
        this.focus('earlier-' + task.id)
      })
      toggle.dataset.opFocus = 'earlier-' + task.id
      toggle.setAttribute('aria-expanded', String(!hidden.size))
    }
  }

  render(parent: HTMLElement, state: Plan, day: string, today: string, selected: string | undefined) {
    if (this.childPicker?.containerEl.isConnected) this.childPicker.updatePlan()
    else this.childPicker = undefined
    const editable = day <= today && !dayLocked(state, day, Date.now())
    const saved = dailyPlan(state, day)
    const records = recordsOn(state, day)
    const stats = moduleStats(records)
    const timer = day === today && state.timer?.kind === 'focus' && timerDay(state, state.timer) === day ? state.timer : null
    const running = runningModuleId(state, day)
    const done = (row: Task) => moduleDone(row, stats, running)
    const rows = groupRows(saved, done)
    if (this.editingTask && (!editable || !this.expanded.has(this.editingTask)
      || !rows.some(row => day + '/' + row.id === this.editingTask))) this.editingTask = undefined
    if (this.undoMove && !canUndoMove(this.undoMove, state, day, records)) this.undoMove = undefined
    if (this.undoRemoval && !canUndoRemoval(this.undoRemoval, state, day)) this.forgetRemoval()
    this.drawn = { state, day, rows }
    const panel = parent.createEl('section', { cls: 'op-panel op-tasks' })
    panel.inert = this.pending
    const header = panel.createDiv({ cls: 'op-plan-header' })
    const heading = header.createDiv({ cls: 'op-plan-heading' })
    if (day === today) {
      const redraw = (key?: string) => {
        this.redraw()
        if (key) this.focus(key, false)
      }
      const current = textButton(heading, t("Today's plan", '今日计划'), () => this.defaultEditor?.cancel(), 'op-plan-tab')
      current.dataset.opFocus = 'today-tab'
      current.setAttribute('aria-pressed', String(!this.defaultEditor))
      const defaults = textButton(heading, t('Default plan', '默认计划'), () => {
        if (this.defaultEditor) return
        this.defaultEditor = new DefaultPlanEditor(this.plugin, today, redraw, () => {
          this.defaultEditor = undefined
          redraw('today-tab')
        })
        redraw('default-tab')
      }, 'op-plan-tab')
      defaults.dataset.opFocus = 'default-tab'
      defaults.setAttribute('aria-pressed', String(!!this.defaultEditor))
      if (this.defaultEditor) {
        this.defaultEditor.render(panel, header, state, today, (list, items, reorder) =>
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
    // Edit mode only turns every module's planned minutes into a field; everything else works the same in both modes.
    if (!editable || !rows.length) this.editing = false
    const editing = this.editing
    panel.toggleClass('op-plan-editing', editing)
    // Adding sits at the top right; the edit toggle sits at the bottom right, in the footer.
    if (editable) {
      const add = addButton(header, 'op-plan-add')
      add.dataset.opFocus = 'plan-add'
      add.title = t('Add module', '添加模块')
    }
    else header.createSpan({ cls: 'op-plan-locked', text: t('Read-only', '只读') })
    const list = panel.createDiv({ cls: 'op-plan-modules', attr: { role: 'list', 'aria-label': t('Modules', '模块') } })
    const targetDigits = rows.reduce((width, row) => Math.max(width, String(row.estimate ?? 0).length), 1)
    list.setCssProps({ '--op-plan-target-width': targetDigits + 'ch' })
    const move = editable && this.sortable(list, rows, done, next => this.save(state, day, next))
    if (!rows.length) {
      const empty = list.createDiv({ cls: 'op-plan-empty' })
      drawIcon(empty.createDiv({ cls: 'op-plan-empty-icon' }), 'list-plus', 'plus')
      empty.createDiv({ cls: 'op-plan-empty-title', text: editable ? t('Nothing planned yet', '还没有安排模块') : t('No modules on this day', '当天没有安排模块') })
      if (editable) {
        empty.createDiv({ cls: 'op-plan-empty-hint', text: t('Pick a folder or name a module, then give it a planned duration.', '选择一个目录或自定义名称，并设定计划时长。') })
        addButton(empty, 'op-plan-empty-add mod-cta')
      }
    }
    for (const row of rows) {
      const name = planTaskLabel(this.plugin.app, row), expandedKey = day + '/' + row.id
      const expanded = this.expanded.has(expandedKey)
      const block = list.createDiv({ cls: 'op-plan-module', attr: { role: 'listitem' } })
      block.dataset.sortId = row.id
      block.dataset.done = String(done(row))
      const line = block.createDiv({ cls: 'op-module-line' })
      line.toggleClass('op-task-done', done(row))
      line.toggleClass('op-task-current', selected === row.id)
      line.toggleClass('op-expanded', expanded)
      // A finished module shows a check where the grip would be.
      if (done(row)) {
        const check = line.createSpan({ cls: 'op-plan-lead op-plan-check', attr: { role: 'img', 'aria-label': t('Finished', '已结束') } })
        drawIcon(check, 'check')
      } else if (move) move(line, row, name)
      else line.createSpan({ cls: 'op-plan-lead', attr: { 'aria-hidden': 'true' } })
      const expand = iconButton(line, 'chevron-right', t('Show tasks · ', '显示任务 · ') + name, () => {
        const own = block.querySelector<HTMLElement>(':scope > .op-child-list')
        if (expanded) {
          if (own && isClosing(own)) return
          this.expanded.delete(expandedKey)
          this.editingTask = undefined
          expand.setAttribute('aria-expanded', 'false')
          line.removeClass('op-expanded')
          if (own) void closeMotion(own, () => { own.remove(); this.redraw() })
          else this.redraw()
          return
        }
        // Only one module shows its tasks at a time: the one that was open folds up as this one unfolds.
        const folding = Array.from(this.root.querySelectorAll<HTMLElement>('.op-plan-module > .op-child-list'))
          .filter(list => list.parentElement !== block && !isClosing(list))
          .map(list => ({ list, id: (list.parentElement as HTMLElement).dataset.sortId ?? '' }))
        this.expandOnly(day, row.id)
        this.redraw()
        const moduleBlock = (id: string) => this.root.querySelector<HTMLElement>('.op-plan-module[data-sort-id="' + CSS.escape(id) + '"]')
        for (const { list, id } of folding) {
          const target = moduleBlock(id)
          if (!target || target.querySelector(':scope > .op-child-list')) continue
          list.inert = true
          target.appendChild(list)
          turnChevron(target.querySelector<HTMLElement>('.op-plan-expand'), false)
          void closeMotion(list, () => list.remove())
        }
        const opened = moduleBlock(row.id)
        const tasks = opened?.querySelector<HTMLElement>(':scope > .op-child-list')
        turnChevron(opened?.querySelector<HTMLElement>('.op-plan-expand'), true)
        if (opened && tasks) openMotion(tasks, 0, opened)
      })
      expand.dataset.opFocus = 'expand-' + row.id
      expand.setAttribute('aria-expanded', String(expanded))
      expand.addClass('op-plan-expand')
      // The whole row toggles its tasks; buttons and fields inside it keep their own clicks.
      line.addEventListener('click', event => {
        if ((event.target as Element).closest('button, input, a, textarea')) return
        expand.click()
      })
      const children = row.children ?? []
      // Title, task tally and status share one line, so rows keep one height with or without tasks.
      const label = line.createDiv({ cls: 'op-plan-label' })
      const titleLine = label.createDiv({ cls: 'op-plan-title-line' })
      titleLine.createSpan({ cls: 'op-task-title', text: name, attr: { title: name } })
      if (!this.plugin.moduleAvailable(row)) {
        titleLine.createSpan({ cls: 'op-folder-missing', text: t('Missing folder', '目录缺失'), attr: { title: row.folder! } })
      }
      const updateRow = (next: Task) => this.save(state, day, rows.map(item => item.id === row.id ? next : item))
      if (editing && !row.folder) {
        // A module typed by name (no folder) can be renamed while editing.
        const rename = iconButton(titleLine, 'pencil', t('Rename · ', '重命名 · ') + name, () =>
          this.askName(t('Other module name', '其他模块名称'), title => void updateRow({ ...row, title }), name), 'op-plan-rename')
        rename.dataset.opFocus = 'rename-' + row.id
      }
      const actual = stats.get(planModuleKey(row))
      const time = actual?.time ?? 0
      // Pomodoros get their own column between the title and the minutes, so the counts line up row to row.
      tomatoCount(line, actual?.pomodoros ?? 0, 'op-plan-poms')
      if (editable) {
        const add = iconButton(line, 'plus', t('Add task · ', '添加任务 · ') + name, () => {
          this.beginEntry(day, row)
        }, 'op-plan-add-task')
        add.dataset.opFocus = 'add-task-' + row.id
      }
      const amount = line.createDiv({ cls: 'op-plan-amount' })
      if (editing) {
        // Planned minutes are typed straight in; the value is saved when the field is left or Enter is pressed.
        const field = amount.createEl('label', { cls: 'op-plan-minutes' })
        const input = field.createEl('input', { type: 'number', attr: {
          min: 0, max: 1440, step: 1, inputmode: 'numeric', 'aria-label': t('Planned minutes · ', '计划分钟 · ') + name,
        } })
        input.value = String(row.estimate ?? 0)
        input.dataset.opFocus = 'minutes-' + row.id
        field.createSpan({ text: 'm' })
        input.onfocus = () => input.select()
        input.onkeydown = event => {
          if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); input.blur(); this.focus('minutes-' + row.id) }
          else if (event.key === 'Escape') { input.value = String(row.estimate ?? 0); input.blur() }
        }
        input.onchange = () => {
          const minutes = input.valueAsNumber
          if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) { input.value = String(row.estimate ?? 0); return }
          if (minutes === (row.estimate ?? 0)) return
          // Let focus settle on whatever was clicked next, so it can be found again after the list redraws.
          window.setTimeout(() => {
            const doc = input.ownerDocument
            const next = (doc.activeElement as HTMLElement | null)?.dataset?.opFocus
            // Put focus back only if the redraw dropped it; if the user has moved on meanwhile, leave it where they are.
            void updateRow({ ...row, estimate: minutes }).then(ok => {
              if (ok && next && (!doc.activeElement || doc.activeElement === doc.body)) this.focus(next)
            })
          })
        }
      }
      if (!editing) {
        const showTime = moduleTimeDisplay(amount, row, day === today)
        showTime(time)
        if (timer && focusModuleKey(timer) === planModuleKey(row)) {
          this.updateRunning = stamp => showTime(time + Math.max(0, stamp - timer.startedAt))
        }
        if (!row.estimate && editable) amount.createSpan({ cls: 'op-plan-over', text: t('No target', '未设时长') })
      }
      const update = (items: PlanTask[]) => updateRow(withTasks(row, items))
      const childDone = (child: PlanTask) => child.done
      if (editing) {
        // In edit mode each module ends with a trash button that removes it from the day.
        // Inside the minutes block, whose width is fixed, so nothing else on the row moves when edit mode toggles.
        const remove = iconButton(amount, 'trash-2', t('Remove module · ', '移除模块 · ') + name, () => {
          const index = rows.filter(item => done(item) === done(row)).indexOf(row)
          void this.save(state, day, rows.filter(item => item !== row)).then(ok => {
            if (!ok) return
            this.offerUndo({ day, module: row, focus: { module: row.id }, restore: current => restoreRow(current, row, index, done) },
              name, children.length ? name + t(' · ', ' · ') + t(`${children.length} ${children.length === 1 ? 'task' : 'tasks'}`, `${children.length} 项任务`) : name)
            this.focus('plan-add')
          })
        }, 'op-plan-delete')
        remove.dataset.opFocus = 'delete-' + row.id
      }
      if (!expanded) continue
      const childList = block.createDiv({ cls: 'op-child-list' })
      const currentDay = day === today
      const details = currentDay ? childList.createDiv({ cls: 'op-task-viewport' }) : childList
      details.setAttribute('role', 'list')
      details.setAttribute('aria-label', name + t(' tasks', '任务'))
      if (currentDay) details.dataset.taskViewport = expandedKey
      if (this.editingTask === expandedKey && !this.entryParent && !this.entryItem) this.renderTaskEntry(details, row, day, expandedKey)
      const ordered = currentDay ? groupRows(children, childDone) : children
      const grip = editable && this.sortable(details, ordered, childDone, update, currentDay ? details : this.root)
      const compact = compactTitles(ordered)
      for (const child of ordered) {
        if (this.editingTask === expandedKey && !this.entryParent && this.entryItem === child.id)
          this.renderTaskEntry(details, row, day, expandedKey, undefined, child)
        const point = currentDay && editable && child.carry && !child.done
          ? resumePoint(day, child, this.linked(state)(day, row, child)) : undefined
        const nested = point || child.subtasks || (this.editingTask === expandedKey && this.entryParent === child.id)
        const branch = details.createDiv({ cls: nested ? 'op-task-branch' : 'op-child-line', attr: { role: 'listitem' } })
        branch.dataset.sortId = child.id
        branch.dataset.done = String(child.done)
        const line = nested ? branch.createDiv({ cls: 'op-child-line' }) : branch
        line.toggleClass('op-task-done', child.done)
        if (grip) grip(line, child, child.title)
        const checkbox = line.createEl('input', { type: 'checkbox', attr: { 'aria-label': child.title } })
        checkbox.checked = child.done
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
            if (ok && focused && this.root.ownerDocument.activeElement === this.root.ownerDocument.body)
              this.focus('done-' + child.id, !keyboard)
          })
        }
        this.taskLabel(line.createDiv({ cls: 'op-plan-label' }), child, 'open-' + child.id,
          editable ? index => this.beginEntry(day, row, undefined, child, index) : undefined, compact.get(child))
        if (currentDay && editable) this.focusItem(line, state, day, row, child)
        if (point) {
          const { lesson, note } = point
          const item = lesson ? { ...taskSnapshot(lesson), parent: taskSnapshot(child) } : taskSnapshot(child)
          const canStart = !state.timer && hasFocusBudget(row) && this.plugin.moduleAvailable(row)
          const action = canStart ? t('Resume focus', '继续专注')
            : lesson ? t('Locate lesson', '定位子任务') : t('Related records', '相关记录')
          const label = action + (lesson ? ' · ' + lesson.title : '')
          const hint = textButton(branch, '', () => {
            if (canStart) this.startItem(day, row, item)
            else if (lesson) this.reveal(day, row, item)
            else showRelated(this.plugin.app, state, child.title, this.linked(state)(day, row, child), this.locateRecord)
          }, 'op-resume-task')
          hint.createSpan({ text: label })
          if (note) hint.createSpan({ text: note })
          hint.title = [label, note].filter(Boolean).join(' · ')
          hint.setAttribute('aria-label', hint.title)
          hint.onfocus = () => {
            if (hint.matches(':focus-visible')) displayTooltip(hint, hint.title, { placement: 'top', classes: ['op-full-title'] })
          }
        }
        this.renderSubtasks(branch, line, currentDay ? details : this.root, state, day, currentDay, editable, row, child, next => {
          const changed = children.map(item => item === child ? next : item)
          const ordered = next.done === child.done ? changed : groupRows(changed, childDone, item => item === next)
          return this.save(state, day, rows.map(item => item === row ? withTasks(row, ordered) : item), { historical: !currentDay })
        })
        if (child.carry) {
          const { first, from } = child.carry
          const hint = t('Carried from ' + from + ' · Created ' + first, '继承自 ' + from + ' · 首次创建于 ' + first)
          drawIcon(line.createSpan({ cls: 'op-task-carry', attr: { title: hint, 'aria-label': hint } }), 'corner-down-right')
        }
        if (child.done && child.completedAt !== undefined) {
          const time = dayClock(child.completedAt, day, state.settings)
          line.createEl('time', { cls: 'op-plan-reason', text: time, attr: {
            datetime: new Date(child.completedAt).toISOString(), title: time, 'aria-label': t('Completed at ', '完成于 ') + time,
          } })
        }
        if (editable) {
          const remove = iconButton(line, 'trash-2', t('Remove task · ', '移除任务 · ') + child.title, () => {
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
    if (day !== today) {
      const { focus, target } = planProgress(saved, stats)
      panel.createEl('footer', { cls: 'op-table-footer' }).createSpan({ cls: 'op-plan-total',
        text: t('Plan progress ', '计划进度 ') + minutesText(focus) + ' / ' + (target ? minutesText(target) : t('No target', '未设目标')) })
      return
    }
    // Today's footer holds undoing a move from Later on the left and the edit toggle on the right.
    const undo = editable ? this.undoMove : undefined
    if (!undo && !rows.length) return
    const footer = panel.createEl('footer', { cls: 'op-plan-footer' })
    if (undo) {
      textButton(footer, t('Undo move', '撤销移动'), () => void this.save(state, day, undo.before, {
        restoredModule: undo.before.find(row => row.id === undo.transfer.moduleId), laterTransfer: undo.transfer,
      })).dataset.opFocus = 'plan-undo'
    }
    if (!rows.length) return
    if (!editable) {
      // After the cutoff the plan is read-only: the edit button stays, disabled, so the plan keeps its height.
      const locked = footer.createEl('button', { cls: 'op-plan-edit', attr: { type: 'button', title: t('Read-only', '只读') } })
      drawIcon(locked.createSpan({ cls: 'op-button-icon' }), 'pencil')
      locked.createSpan({ text: t('Edit plan', '编辑计划') })
      locked.disabled = true
      locked.dataset.opFocus = 'plan-edit'
      return
    }
    if (editing) {
      const doneButton = footer.createEl('button', { cls: 'op-plan-edit op-solid mod-cta', text: t('Done', '完成'), attr: { type: 'button' } })
      doneButton.dataset.opFocus = 'plan-edit'
      doneButton.onclick = () => { this.editing = false; this.redraw(); this.focus('plan-edit') }
    } else {
      const editButton = footer.createEl('button', { cls: 'op-plan-edit', attr: { type: 'button' } })
      drawIcon(editButton.createSpan({ cls: 'op-button-icon' }), 'pencil')
      editButton.createSpan({ text: t('Edit plan', '编辑计划') })
      editButton.dataset.opFocus = 'plan-edit'
      editButton.onclick = () => { this.editing = true; this.redraw(); this.focus('plan-edit') }
    }
  }
}
