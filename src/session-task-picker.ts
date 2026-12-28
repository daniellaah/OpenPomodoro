import type { App } from 'obsidian'
import { t } from './locale.ts'
import { NOTES_LIMIT } from './model.ts'
import { bindSessionTask, taskSnapshot, type PlanTask, type TaskAssignment } from './plan-list.ts'
import { UI_ICONS } from './catalog.ts'
import { iconButton, textButton } from './ui.ts'

/** Scoped to one module and day. Unlinked notes are recoverable until the editor closes. */
export class SessionTaskDraft {
  selected = new Map<string, TaskAssignment>()
  removed = new Map<string, TaskAssignment>()
  addToPlan = new Set<string>()
  editing = new Set<string>()
  expanded = false
  lastRemoval?: { id: string; index: number; promote: boolean; editing: boolean }

  constructor(assigned: TaskAssignment[] = [], planned: PlanTask[] = []) {
    for (const task of assigned) {
      // Older records captured only the plan ID and title. Resolve their file within this day and module.
      const path = !task.content && !task.path && !task.standalone && planned.find(child => child.id === task.id)?.path
      this.selected.set(task.id, path ? { ...task, path } : task)
    }
  }

  link(task: TaskAssignment) {
    this.lastRemoval = undefined
    const prior = this.removed.get(task.id)
    const restore = prior && (!prior.standalone && !task.standalone || prior.path === task.path)
    bindSessionTask(this.selected, restore && prior.comment !== undefined ? { ...task, comment: prior.comment } : task)
    this.removed.delete(task.id)
    for (const id of this.addToPlan) if (!this.selected.has(id)) this.addToPlan.delete(id)
  }

  unlink(task: TaskAssignment) {
    this.lastRemoval = { id: task.id, index: [...this.selected.keys()].indexOf(task.id),
      promote: this.addToPlan.has(task.id), editing: this.editing.has(task.id) }
    this.removed.set(task.id, this.selected.get(task.id)!)
    this.selected.delete(task.id)
    this.addToPlan.delete(task.id)
    this.editing.delete(task.id)
  }

  undoRemoval() {
    const undo = this.lastRemoval
    if (!undo) return
    const task = this.removed.get(undo.id)
    if (!task) return
    // Reinsert just this row so that edits to the other notes survive.
    const rows = [...this.selected.entries()]
    rows.splice(undo.index, 0, [task.id, task])
    this.selected = new Map(rows)
    if (undo.promote) this.addToPlan.add(task.id)
    if (undo.editing) this.editing.add(task.id)
    this.removed.delete(task.id)
    this.lastRemoval = undefined
  }
}

type Options = {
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

/** Settlement and timeline editing show the same list in plan order. */
export function renderSessionPicker(parent: HTMLElement, draft: SessionTaskDraft, tasks: PlanTask[], options: Options) {
  const { selected, removed, addToPlan } = draft
  const { editor } = options
  const planned = new Map(tasks.map(task => [task.id, task]))
  const detached = [...selected.values(), ...removed.values()].filter(task => !planned.has(task.id))
  const labels = taskLabels([...tasks.map(task => selected.get(task.id) ?? taskSnapshot(task)), ...detached])
  const available = tasks.filter(task => !selected.has(task.id))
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
    const state = !plan && info.createSpan({ cls: 'op-session-status',
      text: task.standalone ? t('Session only', '仅本轮') : t('Removed from plan', '已从计划移除') })

    if (linked && editor) {
      const editing = draft.editing.has(task.id)
      const note = iconButton(line, ['lucide-pencil', UI_ICONS.edit], t('Task note', '任务备注') + ' · ' + name, () => {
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
        const filled = !!input.value.trim()
        const label = !input.hidden ? t('Hide note', '收起备注') : filled ? t('View note', '查看备注') : t('Add note', '写备注')
        note.classList.toggle('op-has-note', filled)
        note.setAttribute('aria-label', label + ' · ' + name)
        note.setAttribute('aria-expanded', String(!input.hidden))
      }
      updateLabel()
      input.oninput = () => {
        selected.set(task.id, { ...task, comment: input.value })
        updateLabel()
      }
      input.onkeydown = event => {
        if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        note.click()
        note.focus()
      }
      if (state && editor.planDay && !(task.standalone && tasks.some(child => child.path === path))) {
        const date = editor.planDay
        const promote = textButton(entry, '', () => {
          if (addToPlan.has(task.id)) addToPlan.delete(task.id)
          else addToPlan.add(task.id)
          updatePlan()
        }, 'op-promote-task')
        const updatePlan = () => {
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
    const label = linked ? t('Remove from session', '从本轮移除') : t('Link to session', '关联到本轮')
    const action = iconButton(line, linked ? UI_ICONS.close : UI_ICONS.add, label + ' · ' + name, () => {
      if (linked) draft.unlink(task)
      else draft.link(task)
      options.changed()
      const next = parent.querySelector<HTMLElement>('[data-task-id="' + CSS.escape(task.id) + '"] .op-task-action')
      if (next && !next.closest('details:not([open])')) next.focus()
      else parent.querySelector<HTMLElement>('.op-undo-unlink, .op-plan-candidates > summary')?.focus()
    }, 'op-task-action')
    action.value = task.id
  }

  for (const task of selected.values()) row(parent, task, true)
  if (editor && draft.lastRemoval) {
    const { id } = draft.lastRemoval
    const notice = parent.createDiv({ cls: 'op-unlink-notice', attr: { role: 'status' } })
    notice.createSpan({ text: t('Removed from session', '已从本轮移除') })
    const undo = textButton(notice, t('Undo', '撤销'), () => {
      draft.undoRemoval()
      options.changed()
      parent.querySelector<HTMLElement>('[data-task-id="' + CSS.escape(id) + '"] .op-task-action')?.focus()
    }, 'op-undo-unlink')
    undo.setAttribute('aria-label', t('Undo removal', '撤销移除') + ' · ' + labels.get(id))
  }
  if (!selected.size && editor) parent.createDiv({ cls: 'op-session-status', text: t('Module only', '仅记录模块') })
  const unlinked = detached.filter(task => removed.has(task.id))
  if (!tasks.length && !unlinked.length) return
  const picker = parent.createEl('details', { cls: 'op-plan-candidates' })
  picker.open = draft.expanded
  picker.createEl('summary', { text: tasks.length ? t('Link from daily plan', '从当天计划关联') : t('Restore unlinked tasks', '恢复本轮已移除的任务') })
  picker.ontoggle = () => { if (picker.isConnected) draft.expanded = picker.open }
  for (const task of available) row(picker, taskSnapshot(task), false)
  if (tasks.length && !available.length) picker.createDiv({ cls: 'op-session-status', text: t('No more planned tasks', '没有其他计划任务') })
  if (unlinked.length) {
    if (tasks.length) picker.createDiv({ cls: 'op-session-status', text: t('Removed from this draft', '本次编辑已移除') })
    for (const task of unlinked) row(picker, task, false)
  }
}
