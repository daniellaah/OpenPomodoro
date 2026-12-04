import { Menu, Modal } from 'obsidian'
import type OpenPomodoro from './main.ts'
import { CategoryPicker } from './module-picker.ts'
import { openPlanPicker } from './modals.ts'
import { TaskPathPicker } from './task-path-picker.ts'
import { renderMinutes } from './timeline-duration.ts'
import { bindRowSort } from './row-sort.ts'
import { t } from './locale.ts'
import {
  activePlanDay, dailyPlan, dayDeadline, dayLocked, focusOpensAt, focusWindowLeft, MINUTE, moduleDone, moduleCompletion,
  moduleStats, planBasis, planModuleKey, planProgress, plannedTime, recordsOn, runningModuleId, timerDay, TITLE_LIMIT,
  type Action, type DailyRecord, type LaterNote, type LaterTransfer, type Plan, type Task,
} from './model.ts'
import { groupRows, markPlanTask, moveRow, withTasks, type PlanTask } from './plan-list.ts'
import { dayClock, iconButton, minutesText, planTaskLabel, textButton, runUiAction } from './ui.ts'

type UndoMove = {
  day: string
  before: Task[]
  after: Task[]
  transfer: LaterTransfer & { restoreAt: number }
  taskId: string
  focusHours: Plan['focusHoursChanges']
  defaults: Plan['defaults']
}
type TargetEdit = { day: string; id: string; value: string; basis: string; saving: boolean }

function canUndoMove(undo: UndoMove, state: Plan, day: string, records: DailyRecord[]) {
  return undo.day === day && undo.focusHours === state.focusHoursChanges && undo.defaults === state.defaults
    && undo.after === state.days[day] && !records.some(record => record.planTasks?.some(task => task.id === undo.taskId))
}

function menuAt(button: HTMLElement, fill: (menu: Menu) => void) {
  const menu = new Menu().setUseNativeMenu(false)
  fill(menu)
  const { left, bottom } = button.getBoundingClientRect()
  menu.showAtPosition({ x: left, y: bottom }, button.ownerDocument)
}

export class DailyPlanList {
  private expanded = new Set<string>()
  private undoMove?: UndoMove
  private edit?: TargetEdit
  private picker?: CategoryPicker
  private childPicker?: TaskPathPicker
  private cancelSort: (() => void)[] = []
  private moves = new Map<string, (step: number) => void>()
  private pending = false
  private cancelLaterDrag?: () => void

  constructor(private plugin: OpenPomodoro, private root: HTMLElement, private redraw: () => void, private movedLater: () => void) {}

  reset() {
    for (const cancel of this.cancelSort) cancel()
    this.cancelSort = []
    this.moves.clear()
    this.cancelLaterDrag?.()
  }

  close() { this.reset(); this.picker?.close(); this.childPicker?.close() }

  move(key: string | undefined, step: number) {
    const move = key && this.moves.get(key)
    if (!move) return false
    move(step)
    return true
  }

  private focus(key: string) {
    this.root.querySelector<HTMLElement>('[data-op-focus="' + CSS.escape(key) + '"]')?.focus({ preventScroll: true })
  }

  private async save(state: Plan, day: string, rows: Task[], options: Pick<Extract<Action, { type: 'save-plan' }>,
    'addFolder' | 'addedTaskModule' | 'restoredModule' | 'laterTransfer'> = {}) {
    if (this.pending) return false
    this.pending = true
    const panel = this.root.querySelector<HTMLElement>('.op-tasks')
    if (panel) panel.inert = true
    try {
      // A module hidden in Settings still owns its saved day's tasks and records.
      const allRows = rows.slice()
      if (day === activePlanDay(state, Date.now())) {
        dailyPlan(state, day).forEach((row, index) => {
          if (!this.plugin.moduleAvailable(row, state) && !rows.some(next => next.id === row.id)) allRows.splice(index, 0, row)
        })
      }
      const ok = await this.plugin.act({ type: 'save-plan', day, rows: allRows, basis: planBasis(state, day), historical: true, ...options })
      if (ok) this.undoMove = undefined
      return ok
    } finally { this.pending = false; this.redraw() }
  }

  laterItem(element: HTMLElement, state: Plan, day: string, rows: Task[], note: LaterNote) {
    const editable = () => day === activePlanDay(state, Date.now()) && !dayLocked(state, day, Date.now())
    const menuButton = iconButton(element, 'ellipsis', t('Later note options', '稍后条目选项'), () => menuAt(menuButton, menu => {
      menu.addItem(item => item.setTitle(t('Move to module…', '移至模块…')).setDisabled(!editable() || !rows.length).onClick(() =>
        menuAt(menuButton, choices => {
          for (const row of rows) choices.addItem(item => item.setTitle(planTaskLabel(row)).onClick(() =>
            void this.moveLater(state, day, note, row)))
        })))
    }))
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
      this.expanded.add(day + '/' + row.id)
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
    const options = () => this.plugin.moduleFolders().filter(path => !rows.some(row => row.folder === path))
    const pick = (all: boolean) => {
      const paths = all ? () => this.plugin.app.vault.getAllFolders(true).map(folder => folder.path)
        .filter(path => !rows.some(row => row.folder === path)) : options
      const picker = new CategoryPicker(this.plugin.app, paths, state.settings.focusMinutes, (folder, title, estimate) => {
        if (folder !== null && !paths().includes(folder)) return
        const row = { id: crypto.randomUUID(), folder, title, day, note: null, estimate, completedAt: null }
        this.expanded.add(day + '/' + row.id)
        void this.save(state, day, [...rows, row], { addFolder: folder && all ? folder : undefined })
          .then(ok => { if (ok) this.focus('expand-' + row.id) })
      }, () => { if (this.picker === picker) this.picker = undefined })
      this.picker = picker
      if (!all) textButton(picker.modalEl, t('Browse all vault folders', '浏览仓库中的所有目录'), () => { picker.close(); pick(true) })
      openPlanPicker(picker, anchor)
    }
    pick(false)
  }

  private addChildren(row: Task, day: string) {
    const store = this.plugin.store!
    const currentRow = (rows: Task[]) => rows.find(item => item.id === row.id && item.folder === row.folder)
    const add = (additions: PlanTask[]) => {
      const state = store.state
      const rows = dailyPlan(state, day)
      const current = currentRow(rows)
      if (!current) return
      const children = current.children ?? []
      const paths = new Set(children.map(child => child.path))
      const fresh = additions.filter(child => !child.path?.toLowerCase().endsWith('.md') || this.plugin.app.vault.getFolderByPath(child.path) || !paths.has(child.path))
      if (!fresh.length) return
      const next = withTasks(current, groupRows([...children, ...fresh], task => task.done))
      this.expanded.add(day + '/' + row.id)
      void this.save(state, day, rows.map(item => item === current ? next : item), {
        addedTaskModule: fresh.some(child => child.path) ? current.id : undefined,
      })
    }
    const task = (title: string, path: string | null): PlanTask => ({ id: crypto.randomUUID(), title, path, done: false })
    const typed = () => this.askName(t('Task name', '任务名称'), title => add([task(title, null)]))
    if (!row.folder) { typed(); return }
    const addPaths = (paths: string[]) => add(paths.map(path => task(path.split('/').at(-1)!, path)))
    const folder = row.folder
    const open = (single: boolean) => {
      const picker = new TaskPathPicker(this.plugin.app, folder, path => addPaths([path]), {
        plannedTasks: () => currentRow(dailyPlan(store.state, day))?.children,
        batch: single ? undefined : { module: planTaskLabel(row), submit: addPaths },
        actions: query => single ? [{ label: query ? t('Use text · ', '使用文本 · ') + query : t('Type a task', '输入任务名称'),
          run: () => query && query.length <= TITLE_LIMIT ? add([task(query, null)]) : typed() }]
          : [{ label: t('Add one task…', '单项添加…'), run: () => open(true) }],
      })
      this.childPicker = picker
      picker.open()
    }
    open(false)
  }

  private target(parent: HTMLElement, day: string, basis: string, id: string, label: string, minutes: number, recorded: number,
    change?: (minutes: number) => Promise<boolean>) {
    parent.createSpan({ text: Math.floor(recorded / MINUTE) + ' / ' })
    const text = minutes + t(' min', ' 分钟')
    if (!change) { parent.createSpan({ text }); return }
    const fieldLabel = t('Budget minutes · ', '预算分钟 · ') + label
    const edit = this.edit
    if (edit?.day !== day || edit.id !== id) {
      const button = textButton(parent, text, () => {
        this.edit = { day, id, value: String(minutes), basis, saving: false }
        this.redraw()
        this.focus('minutes-' + id)
        this.root.querySelector<HTMLInputElement>('.op-target-minutes')?.select()
      }, 'op-inline-target')
      button.ariaLabel = fieldLabel
      button.dataset.opFocus = 'target-' + id
      return
    }
    const input = parent.createEl('input', { cls: 'op-target-minutes', type: 'number',
      attr: { min: 0, max: 1440, step: 1, required: '', 'aria-label': fieldLabel } })
    input.dataset.opFocus = 'minutes-' + id
    input.value = edit.value
    input.disabled = edit.saving
    input.oninput = () => { edit.value = input.value }
    const finish = (commit: boolean, focus: boolean) => runUiAction(async () => {
      if (this.edit !== edit || edit.saving) return
      if (commit && (!input.validity.valid || !Number.isInteger(input.valueAsNumber))) { input.reportValidity(); return }
      if (commit && input.valueAsNumber !== minutes) {
        edit.saving = true
        try { if (!await change(input.valueAsNumber)) return }
        finally { edit.saving = false; this.redraw() }
      }
      this.edit = undefined
      this.redraw()
      const active = this.root.ownerDocument.activeElement
      if (focus && this.root.ownerDocument.hasFocus() && (!active || active === this.root.ownerDocument.body || active === input)) this.focus('target-' + id)
    })
    input.onblur = () => { if (input.isConnected) finish(true, false) }
    input.onkeydown = event => {
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault(); finish(event.key === 'Enter', true)
      }
    }
  }

  private sortable<T extends { id: string }>(parent: HTMLElement, rows: T[], done: (row: T) => boolean,
    save: (rows: T[]) => Promise<boolean>) {
    const move = async (id: string, target: string) => {
      const next = moveRow(rows, id, target, done)
      if (next !== rows) await save(next)
    }
    this.cancelSort.push(bindRowSort(parent, this.root, move))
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

  render(parent: HTMLElement, state: Plan, day: string, today: string, selected: string | undefined) {
    if (this.childPicker?.containerEl.isConnected) this.childPicker.updatePlan()
    else this.childPicker = undefined
    const editable = day <= today && !dayLocked(state, day, Date.now())
    const saved = day === today ? this.plugin.configuredPlan(state, day) : dailyPlan(state, day)
    const records = recordsOn(state, day)
    const stats = moduleStats(records)
    const running = runningModuleId(state, day)
    const done = (row: Task) => moduleDone(row, stats, running)
    const rows = groupRows(saved, done)
    const basis = planBasis(state, day)
    if (this.edit && (!editable || this.edit.day !== day || this.edit.basis !== basis)) this.edit = undefined
    if (this.undoMove && !canUndoMove(this.undoMove, state, day, records)) this.undoMove = undefined
    const panel = parent.createEl('section', { cls: 'op-panel op-tasks' })
    panel.inert = this.pending
    const header = panel.createDiv({ cls: 'op-plan-header' })
    header.createEl('h2', { text: day === today ? t("Today's plan", '今日计划') : t('Daily plan', '每日计划') })
    if (editable) {
      const add = iconButton(header, 'plus', t('Add module', '添加模块'), () => this.addModule(state, day, add), 'op-add-category')
      add.dataset.opFocus = 'plan-add'
    } else {
      header.createSpan({ cls: 'op-plan-locked', text: t('Read-only', '只读') })
    }
    const list = panel.createDiv({ cls: 'op-plan-modules', attr: { role: 'list', 'aria-label': t('Modules', '模块') } })
    const move = editable && this.sortable(list, rows, done, next => this.save(state, day, next))
    const firstEnded = rows.find(done)
    for (const row of rows) {
      if (row === firstEnded) list.createEl('h3', { cls: 'op-plan-ended', text: t('Finished modules', '已结束模块') })
      const name = planTaskLabel(row), expandedKey = day + '/' + row.id
      const expanded = this.expanded.has(expandedKey)
      const block = list.createDiv({ cls: 'op-plan-module', attr: { role: 'listitem' } })
      block.dataset.sortId = row.id
      block.dataset.done = String(done(row))
      const line = block.createDiv({ cls: 'op-module-line' })
      line.toggleClass('op-task-done', done(row))
      line.toggleClass('op-task-current', selected === row.id)
      if (move) move(line, row, name)
      const expand = iconButton(line, expanded ? 'chevron-down' : 'chevron-right', t('Show tasks · ', '显示任务 · ') + name, () => {
        if (expanded) this.expanded.delete(expandedKey); else this.expanded.add(expandedKey)
        this.redraw()
      })
      expand.dataset.opFocus = 'expand-' + row.id
      expand.setAttribute('aria-expanded', String(expanded))
      const label = line.createDiv({ cls: 'op-plan-label' })
      label.createSpan({ cls: 'op-task-title', text: name })
      const reason = moduleCompletion(row, stats, running)
      if (reason) label.createSpan({ cls: 'op-plan-reason', text: reason === 'budget' ? t('Budget used', '预算用完') : t('Tasks done', '任务全做完') })
      const actual = stats.get(planModuleKey(row))
      const time = actual?.time ?? 0
      const dots = label.createDiv({ cls: 'op-plan-dots', attr: { 'aria-label': (actual?.pomodoros ?? 0) + t(' Pomodoros', ' 个番茄') } })
      dots.setText('●'.repeat(actual?.pomodoros ?? 0))
      const amount = line.createDiv({ cls: 'op-plan-amount' })
      const updateRow = (next: Task) => this.save(state, day, rows.map(item => item.id === row.id ? next : item))
      const children = row.children ?? []
      this.target(amount, day, basis, row.id, name, row.estimate ?? 0, time,
        editable ? estimate => updateRow({ ...row, estimate }) : undefined)
      if (row.estimate) {
        const target = row.estimate * MINUTE
        amount.createDiv({ cls: 'op-target-track' }).createSpan().style.width = Math.min(100, time / target * 100) + '%'
        if (time > target) {
          amount.createSpan({ cls: 'op-plan-over', text: '+' + minutesText(time - target) + t(' over target', ' 超出目标') })
        }
      }
      const update = (items: PlanTask[]) => updateRow(withTasks(row, items))
      const childDone = (child: PlanTask) => child.done
      if (editable) {
        const menu = iconButton(line, 'ellipsis', t('Module options · ', '模块选项 · ') + name, () => menuAt(menu, menu => {
          menu.addItem(item => item.setTitle(t('Add task', '添加任务')).onClick(() => this.addChildren(row, day)))
          if (!row.folder) menu.addItem(item => item.setTitle(t('Rename', '重命名')).onClick(() =>
            this.askName(t('Other module name', '其他模块名称'), title => void updateRow({ ...row, title }), name)))
          menu.addItem(item => item.setTitle(t('Remove module', '移除模块')).onClick(() => {
            void this.save(state, day, rows.filter(item => item !== row)).then(ok => { if (ok) this.focus('plan-add') })
          }))
        }))
        menu.dataset.opFocus = 'menu-' + row.id
      }
      if (!expanded) continue
      const childList = block.createDiv({ cls: 'op-child-list', attr: { role: 'list', 'aria-label': name + t(' tasks', '任务') } })
      const grip = editable && this.sortable(childList, children, childDone, update)
      for (const child of children) {
        const line = childList.createDiv({ cls: 'op-child-line', attr: { role: 'listitem' } })
        line.dataset.sortId = child.id
        line.dataset.done = String(child.done)
        line.toggleClass('op-task-done', child.done)
        if (grip) grip(line, child, child.title)
        const checkbox = line.createEl('input', { type: 'checkbox', attr: { 'aria-label': child.title } })
        checkbox.checked = child.done; checkbox.disabled = !editable
        checkbox.dataset.opFocus = 'done-' + child.id
        checkbox.onchange = () => {
          const changed = children.map(item => item === child ? markPlanTask(item, checkbox.checked, Date.now()) : item)
          void update(groupRows(changed, childDone, item => item.id === child.id))
        }
        const name = line.createSpan({ cls: 'op-plan-label', attr: { title: child.path ?? child.title } })
        name.setText(child.title)
        if (child.done && child.completedAt !== undefined)
          line.createEl('time', { cls: 'op-plan-reason', text: dayClock(child.completedAt, day, state.settings),
            attr: { datetime: new Date(child.completedAt).toISOString(), 'aria-label': t('Completed at ', '完成于 ') + dayClock(child.completedAt, day, state.settings) } })
        if (editable) {
          const remove = iconButton(line, 'trash-2', t('Remove task · ', '移除任务 · ') + child.title, () => {
            void update(children.filter(item => item !== child)).then(ok => { if (ok) this.focus('menu-' + row.id) })
          })
          remove.dataset.opFocus = 'remove-' + child.id
        }
      }
    }
    const { focus, target } = planProgress(saved, stats)
    const footer = panel.createEl('footer', { cls: day === today ? 'op-plan-footer' : 'op-table-footer' })
    if (day !== today) {
      footer.createSpan({ cls: 'op-plan-total', text: t('Plan progress ', '计划进度 ') + minutesText(focus) + ' / ' + (target ? minutesText(target) : t('No target', '未设目标')) })
      return
    }

    const metrics = footer.createEl('dl', { cls: 'op-plan-metrics' })
    const metric = (cls: string, label: string) => {
      const item = metrics.createDiv({ cls })
      item.createEl('dt', { text: label })
      return item.createEl('dd')
    }
    const budget = metric('op-plan-budget', t('Planned', '计划总时长'))
    renderMinutes(budget, target / MINUTE)
    const input = panel.querySelector<HTMLInputElement>('.op-target-minutes')
    if (this.edit && input) {
      const original = saved.find(item => item.id === this.edit?.id)?.estimate ?? 0
      const preview = () => renderMinutes(budget, target / MINUTE + (input.valueAsNumber || 0) - original)
      input.addEventListener('input', preview)
      preview()
    }
    const workLeft = metric('op-plan-remaining', t('Plan remaining', '待投入'))
    const warning = footer.createSpan({ cls: 'op-plan-warning' })
    const undo = editable ? this.undoMove : undefined
    if (undo) {
      textButton(footer, t('Undo move', '撤销移动'), () => void this.save(state, day, undo.before, {
        restoredModule: undo.before.find(row => row.id === undo.transfer.moduleId), laterTransfer: undo.transfer,
      })).dataset.opFocus = 'plan-undo'
    }
    const timer = state.timer?.kind === 'focus' && timerDay(state, state.timer) === day ? state.timer : null
    const remaining = plannedTime(saved, stats, timer)
    const opens = focusOpensAt(state, day), cutoff = dayDeadline(state, day)
    let lastMinutes: number
    const update = (now: number) => {
      const minutes = Math.ceil(remaining(now) / MINUTE)
      if (minutes !== lastMinutes) {
        renderMinutes(workLeft, minutes)
        lastMinutes = minutes
      }
      const left = focusWindowLeft(opens, cutoff, now)
      const over = left === null ? 0 : minutes * MINUTE - left
      const label = over > 0 ? t('Over by ', '超出可用时间 ') + minutesText(over) : ''
      if (warning.textContent !== label) warning.setText(label)
    }
    update(Date.now())
    return update
  }
}
