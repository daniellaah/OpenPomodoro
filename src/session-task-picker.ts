import type { App } from 'obsidian'
import { t } from './locale.ts'
import { NOTES_LIMIT } from './model.ts'
import { bindSessionTask, taskSnapshot, type PlanTask, type TaskAssignment } from './plan-list.ts'
import { textButton } from './ui.ts'

/** Scoped to one module and day. Unlinked notes are recoverable until the editor closes. */
export class SessionTaskDraft {
  selected = new Map<string, TaskAssignment>()
  removed = new Map<string, TaskAssignment>()
  addToPlan = new Set<string>()
  editing = new Set<string>()
  expanded = false
  completedOpen = false

  constructor(assigned: TaskAssignment[] = [], planned: PlanTask[] = []) {
    for (const task of assigned) {
      // Older records captured only the plan ID and title. Resolve their file within this day and module.
      const path = !task.path && !task.standalone && planned.find(child => child.id === task.id)?.path
      this.selected.set(task.id, path ? { ...task, path } : task)
    }
  }

  link(task: TaskAssignment) {
    const prior = this.removed.get(task.id)
    const restore = prior && (!prior.standalone && !task.standalone || prior.path === task.path)
    bindSessionTask(this.selected, restore && prior.comment !== undefined ? { ...task, comment: prior.comment } : task)
    this.removed.delete(task.id)
    for (const id of this.addToPlan) if (!this.selected.has(id)) this.addToPlan.delete(id)
  }

  unlink(task: TaskAssignment) {
    this.removed.set(task.id, this.selected.get(task.id)!)
    this.selected.delete(task.id)
    this.addToPlan.delete(task.id)
    this.editing.delete(task.id)
  }
}

type Options = {
  start: number
  end: number
  changed: () => void
  editor?: {
    app: App
    planDay?: string
    openNote: (path: string, event: MouseEvent) => void
  }
}

function taskLabels(tasks: TaskAssignment[]) {
  const duplicates = (values: string[]) => {
    const seen = new Set<string>(), repeated = new Set<string>()
    for (const value of values) {
      if (seen.has(value)) repeated.add(value)
      seen.add(value)
    }
    return repeated
  }
  const names = tasks.map(task => task.path ? task.title.replace(/\.md$/i, '') : task.title)
  const repeated = duplicates(names)
  const labels = names.map((name, i) => {
    const path = tasks[i].path
    if (!repeated.has(name) || !path) return name
    const parts = path.split('/')
    const filename = parts.pop()!.replace(/\.md$/i, '')
    const context = filename === name ? parts.join('/') : path
    return context ? name + ' · ' + context : name
  })
  const ambiguous = duplicates(labels)
  return new Map(tasks.map((task, i) => [task.id, labels[i] + (ambiguous.has(labels[i]) ? ' · #' + (i + 1) : '')]))
}

/** Both settlement and timeline editing use the full checklist. Completion only affects grouping. */
export function renderSessionPicker(parent: HTMLElement, draft: SessionTaskDraft, tasks: PlanTask[], options: Options) {
  const { selected, removed, addToPlan } = draft
  const { editor } = options
  const planned = new Map(tasks.map(task => [task.id, task]))
  const detached = [...selected.values(), ...removed.values()].filter(task => !planned.has(task.id))
  const labels = taskLabels([...tasks.map(taskSnapshot), ...detached])
  const available = tasks.filter(task => !selected.has(task.id))
  const recent = (task: PlanTask) => task.done && task.completedAt !== undefined &&
    task.completedAt >= options.start && task.completedAt <= options.end
  const earlier = available.filter(task => task.done && !recent(task))
  parent.empty()

  function row(container: HTMLElement, task: TaskAssignment, linked: boolean) {
    const name = labels.get(task.id)!
    const plan = planned.get(task.id)
    const entry = container.createDiv({ cls: linked ? 'op-task-entry' : 'op-task-candidate' })
    entry.dataset.taskId = task.id
    const line = entry.createDiv({ cls: 'op-session-task-line' })
    const info = line.createDiv({ cls: 'op-session-task-info' })
    const path = task.path
    if (linked && path && editor?.app.vault.getAbstractFileByPath(path)) {
      const link = textButton(info, name, event => editor.openNote(path, event), 'op-session-title')
      link.setAttribute('aria-label', t('Open ', '打开 ') + path)
      link.title = path
    } else info.createSpan({ cls: 'op-session-title', text: name, attr: path ? { title: path } : {} })
    const status = plan ? plan.done ? t('Completed', '已完成') : t('To do', '待办')
      : task.standalone ? t('Session only', '仅本轮') : t('Removed from plan', '已从计划移除')
    const state = info.createSpan({ cls: 'op-session-status', text: status })
    state.hidden = !linked && !!plan && !plan.done

    if (linked && editor) {
      const editing = draft.editing.has(task.id)
      const note = textButton(line, '', () => {
        if (input.hidden) draft.editing.add(task.id)
        else draft.editing.delete(task.id)
        input.hidden = !input.hidden
        updateLabel()
        if (!input.hidden) input.focus()
      }, 'op-edit-task-note')
      const input = entry.createEl('input', { cls: 'op-assignment-comment', type: 'text', value: task.comment ?? '',
        attr: { maxlength: NOTES_LIMIT, 'aria-label': t('Task note', '任务备注') + ' · ' + name } })
      input.hidden = !editing
      function updateLabel() {
        const label = !input.hidden ? t('Hide note', '收起备注') : input.value ? t('View note', '查看备注') : t('Add note', '写备注')
        note.setText(label)
        note.setAttribute('aria-label', label + ' · ' + name)
        note.setAttribute('aria-expanded', String(!input.hidden))
      }
      updateLabel()
      input.oninput = () => selected.set(task.id, { ...task, comment: input.value })
      if (!plan && editor.planDay && !(task.standalone && tasks.some(child => child.path === path))) {
        const date = editor.planDay
        const promote = textButton(entry, '', () => {
          if (addToPlan.has(task.id)) addToPlan.delete(task.id)
          else addToPlan.add(task.id)
          updatePlan()
        }, 'op-promote-task')
        function updatePlan() {
          const pending = addToPlan.has(task.id)
          state.hidden = pending
          const label = pending ? t('Will add to ' + date + ' plan · Undo', '保存时加入 ' + date + ' 计划 · 撤销')
            : t('Also add to ' + date + ' plan', '同时加入 ' + date + ' 计划')
          promote.setText(label)
          promote.setAttribute('aria-label', label + ' · ' + name)
          promote.setAttribute('aria-pressed', String(pending))
        }
        updatePlan()
      }
    }
    const action = textButton(line, linked ? t('Remove', '移除') : t('Link', '关联'), () => {
      if (linked) draft.unlink(task)
      else draft.link(task)
      options.changed()
      const next = parent.querySelector<HTMLElement>('[data-task-id="' + CSS.escape(task.id) + '"] .op-task-action')
      if (next && !next.closest('details:not([open])')) next.focus()
      else parent.querySelector<HTMLElement>('.op-plan-candidates > summary')?.focus()
    }, 'op-task-action')
    action.value = task.id
    action.setAttribute('aria-label', (linked ? t('Remove from session', '从本轮移除') : t('Link to session', '关联到本轮')) + ' · ' + name)
  }

  for (const task of selected.values()) row(parent, task, true)
  if (!selected.size && editor) parent.createDiv({ cls: 'op-session-status', text: t('Module only', '仅记录模块') })
  const unlinked = detached.filter(task => removed.has(task.id))
  if (!tasks.length && !unlinked.length) return
  const picker = parent.createEl('details', { cls: 'op-plan-candidates' })
  picker.open = draft.expanded
  picker.createEl('summary', { text: tasks.length ? t('Link from daily plan', '从当天计划关联') : t('Restore unlinked tasks', '恢复本轮已移除的任务') })
  picker.ontoggle = () => { if (picker.isConnected) draft.expanded = picker.open }
  for (const task of available.filter(recent)) row(picker, taskSnapshot(task), false)
  for (const task of available) if (!task.done) row(picker, taskSnapshot(task), false)
  if (earlier.length) {
    const group = picker.createEl('details', { cls: 'op-previous-tasks' })
    group.open = draft.completedOpen
    group.createEl('summary', { text: t('Other completed tasks (' + earlier.length + ')', '其他已完成任务（' + earlier.length + '）') })
    group.ontoggle = () => { if (group.isConnected) draft.completedOpen = group.open }
    for (const task of earlier) row(group, taskSnapshot(task), false)
  }
  if (tasks.length && !available.length) picker.createDiv({ cls: 'op-session-status', text: t('No more planned tasks', '没有其他计划任务') })
  if (unlinked.length) {
    if (tasks.length) picker.createDiv({ cls: 'op-session-status', text: t('Removed from this draft', '本次编辑已移除') })
    for (const task of unlinked) row(picker, task, false)
  }
}
