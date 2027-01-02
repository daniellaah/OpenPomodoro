import type { App } from 'obsidian'
import { openTaskReference } from './open-reference.ts'
import { linkText, partText, pathsOf } from './task-content.ts'
import { t } from './locale.ts'
import { NOTES_LIMIT } from './model.ts'
import { inPlanOrder, legacyPath, bindSessionTask, assignmentKey, assignmentGroups, completionTimes, sameAssignment, planAssignments, type PlanTask, type ReopenTask, type TaskAssignment } from './plan-list.ts'
import { UI_ICONS } from './catalog.ts'
import { iconButton, textButton } from './ui.ts'

/** Scoped to one module and day. Unlinked notes are recoverable until the editor closes. */
export class SessionTaskDraft {
  selected = new Map<string, TaskAssignment>()
  removed = new Map<string, TaskAssignment>()
  addToPlan = new Set<string>()
  editing = new Set<string>()
  complete = new Map<string, TaskAssignment>()
  reopen = new Map<string, ReopenTask>()
  expanded = false
  branches = new Map<string, boolean>()
  lastRemoval?: { id: string; index: number; promote: boolean; editing: boolean }

  constructor(assigned: TaskAssignment[] = [], planned: PlanTask[] = []) {
    for (const task of assigned) {
      // Older records captured only the plan ID and title. Resolve their file within this day and module.
      const path = legacyPath(task, planned.find(child => child.id === task.id))
      this.selected.set(assignmentKey(task), path ? { ...task, path } : task)
    }
  }

  link(task: TaskAssignment) {
    this.lastRemoval = undefined
    const id = assignmentKey(task)
    const prior = this.removed.get(id)
    const restore = prior && (!prior.standalone && !task.standalone || prior.path === task.path)
    bindSessionTask(this.selected, restore && prior.comment !== undefined ? { ...task, comment: prior.comment } : task)
    this.removed.delete(id)
    for (const id of this.addToPlan) if (!this.selected.has(id)) this.addToPlan.delete(id)
  }

  unlink(task: TaskAssignment) {
    const id = assignmentKey(task)
    this.lastRemoval = { id, index: [...this.selected.keys()].indexOf(id),
      promote: this.addToPlan.has(id), editing: this.editing.has(id) }
    this.removed.set(id, this.selected.get(id)!)
    this.selected.delete(id)
    this.addToPlan.delete(id)
    this.editing.delete(id)
    this.complete.delete(id)
    this.reopen.delete(id)
  }

  undoRemoval() {
    const undo = this.lastRemoval
    if (!undo) return
    const { id } = undo
    const task = this.removed.get(id)
    if (!task) return
    // Reinsert just this row so that edits to the other notes survive.
    const rows = [...this.selected.entries()]
    rows.splice(undo.index, 0, [id, task])
    this.selected = new Map(rows)
    if (undo.promote) this.addToPlan.add(id)
    if (undo.editing) this.editing.add(id)
    this.removed.delete(id)
    this.lastRemoval = undefined
  }
}

type Options = {
  changed: () => void
  app: App
  search?: string
  draftChanged?: () => void
  settlement?: boolean
  editor?: {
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
  return new Map(tasks.map((task, i) => [assignmentKey(task), labels[i] + (ambiguous.has(labels[i]) ? ' · #' + (i + 1) : '')]))
}

/** Settlement and timeline editing show the same list in plan order. */
export function renderSessionPicker(parent: HTMLElement, draft: SessionTaskDraft, tasks: PlanTask[], options: Options) {
  const { selected, removed, addToPlan } = draft
  const { app, editor } = options
  const all = planAssignments(tasks)
  const planned = new Set(all.map(assignmentKey))
  const detached = [...selected.values(), ...removed.values()].filter(task => !planned.has(assignmentKey(task)))
  const labels = taskLabels([...all.map(task => selected.get(assignmentKey(task)) ?? task), ...detached])
  const query = options.search?.trim().toLowerCase() ?? ''
  const live = new Map(all.map(item => [assignmentKey(item), item]))
  const done = completionTimes(tasks)
  // A search or a collapsed branch can hide rows, but the checkbox represents the full plan group.
  const children = new Map<string, TaskAssignment[]>()
  if (options.settlement) {
    for (const { heading, lessons } of assignmentGroups(all)) {
      if (lessons.length) children.set(assignmentKey(heading), lessons)
    }
  }
  const checked = (item: TaskAssignment) => {
    const key = assignmentKey(item)
    return done.has(key) ? !draft.reopen.has(key) : draft.complete.has(key)
  }
  const setChecked = (item: TaskAssignment, value: boolean) => {
    if (checked(item) === value) return
    const key = assignmentKey(item)
    if (!selected.has(key)) draft.link(item)
    const completedAt = done.get(key)
    if (completedAt !== undefined) {
      if (value) draft.reopen.delete(key)
      else draft.reopen.set(key, { ...item, completedAt })
    } else if (value) draft.complete.set(key, item)
    else draft.complete.delete(key)
  }
  parent.empty()

  function title(info: HTMLElement, task: TaskAssignment, name: string) {
    const reference = (host: HTMLElement, path: string, text: string, heading?: string) => {
      const link = textButton(host, text, event => {
        if (editor && task.standalone) editor.openNote(path, event)
        else openTaskReference(app, path, event, heading)
      }, 'op-session-title')
      link.title = linkText(path, heading)
      link.setAttribute('aria-label', t('Open ', '打开 ') + link.title)
    }
    if (task.content) {
      const sentence = info.createSpan({ cls: 'op-session-sentence' })
      for (const part of task.content) {
        if (part.type === 'text' || !app.vault.getAbstractFileByPath(part.path)) sentence.appendText(partText(part))
        else reference(sentence, part.path, partText(part), part.heading)
      }
      if (name.startsWith(task.title)) sentence.appendText(name.slice(task.title.length))
    } else if (task.path && app.vault.getAbstractFileByPath(task.path)) reference(info, task.path, name)
    else info.createSpan({ cls: 'op-session-title', text: name, attr: task.path ? { title: task.path } : {} })
  }

  function row(container: HTMLElement, task: TaskAssignment, linked: boolean, lessons: TaskAssignment[] = [], total = lessons.length) {
    const key = assignmentKey(task)
    const saved = selected.get(key)
    const revised = !linked && saved && !sameAssignment(task, saved)
    const name = revised ? task.title : labels.get(key)!
    const plan = planned.has(key)
    const entry = container.createDiv({ cls: linked ? 'op-task-entry' : 'op-task-candidate' })
    entry.dataset.taskId = task.id
    entry.dataset.assignment = key
    const line = entry.createDiv({ cls: 'op-session-task-line' })
    const info = line.createDiv({ cls: 'op-session-task-info' })
    const path = task.path
    title(info, task, name)
    if (!editor && !(linked && options.settlement) && done.has(key)) {
      line.addClass('op-task-done')
      info.setAttribute('aria-label', t('Completed', '已完成') + ' · ' + name)
    }
    if (lessons.length) {
      const nested = entry.createDiv({ cls: 'op-session-lessons', attr: { role: 'group', 'aria-label': name } })
      const count = lessons.length
      const toggle = iconButton(line, UI_ICONS.next, t('Subtasks · ', '子任务 · ') + name, () => {
        draft.branches.set(key, nested.hidden)
        display(true)
      }, 'op-session-toggle')
      line.prepend(toggle)
      const display = (manual = false) => {
        const expand = tasks.length === 1 || selected.has(key) || count < total || lessons.some(item => selected.has(assignmentKey(item)))
        nested.hidden = (manual || !query) && !(draft.branches.get(key) ?? expand)
        toggle.setAttribute('aria-expanded', String(!nested.hidden))
        if (!nested.hidden && !nested.childElementCount) for (const lesson of lessons) row(nested, lesson, !editor && selected.has(assignmentKey(lesson)))
      }
      display()
      const amount = query && count < total ? t(count + ' of ' + total + ' subtasks', '子任务 ' + count + '/' + total)
        : count < total ? t(count + ' more', '另有 ' + count + ' 个子任务') : t(count + (count === 1 ? ' subtask' : ' subtasks'), count + ' 个子任务')
      info.createSpan({ cls: 'op-session-status', text: amount })
      if (editor && selected.has(key)) {
        if (!revised) line.createSpan({ cls: 'op-session-status', text: t('Linked', '已关联') })
        return
      }
    }
    const state = !plan && info.createSpan({ cls: 'op-session-status',
      text: task.standalone ? t('Session only', '仅本轮') : t('Removed from plan', '已从计划移除') })

    if (linked && (editor || options.settlement)) {
      const editing = draft.editing.has(key)
      const note = iconButton(line, ['lucide-pencil', UI_ICONS.edit], t('Task note', '任务备注') + ' · ' + name, () => {
        if (input.hidden) draft.editing.add(key)
        else draft.editing.delete(key)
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
        selected.set(key, { ...task, comment: input.value })
        updateLabel()
        options.draftChanged?.()
      }
      input.onkeydown = event => {
        if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        note.click()
        note.focus()
      }
      const current = live.get(key)
      if (options.settlement) {
        const label = line.createEl('label', { cls: 'op-complete-choice' })
        line.insertBefore(label, info)
        const check = label.createEl('input', { type: 'checkbox' })
        const group = children.get(key)
        const targets = group ?? [task]
        const matches = current && sameAssignment(current, task) && !task.standalone && targets.every(item => {
          const saved = selected.get(assignmentKey(item))
          return !saved || !saved.standalone && sameAssignment(item, saved)
        })
        check.disabled = !matches
        check.checked = !!matches && targets.every(checked)
        check.indeterminate = !!matches && !check.checked && targets.some(checked)
        const action = !matches ? t('No matching plan task', '没有对应的计划任务')
          : group ? check.checked ? t('Reopen all subtasks', '取消完成所有子任务') : t('Complete all subtasks', '完成所有子任务')
          : check.checked ? t('Reopen task', '取消完成') : t('Mark complete', '标记完成')
        check.setAttribute('aria-label', action + ' · ' + name)
        label.title = action
        check.onchange = () => {
          for (const item of targets) setChecked(item, check.checked)
          options.changed()
          parent.querySelector<HTMLInputElement>('[data-assignment="' + CSS.escape(key) + '"] > .op-session-task-line .op-complete-choice input')
            ?.focus({ preventScroll: true })
        }
      }
      if (state && !task.parent && editor?.planDay && !(task.standalone && all.some(child => child.path === path))) {
        const date = editor.planDay
        const promote = textButton(entry, '', () => {
          if (addToPlan.has(key)) addToPlan.delete(key)
          else addToPlan.add(key)
          updatePlan()
        }, 'op-promote-task')
        const updatePlan = () => {
          const pending = addToPlan.has(key)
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
    if (!editor && lessons.length > 0 && linked) {
      // Notes belong to the heading, before the checklist it owns.
      entry.appendChild(entry.querySelector('.op-session-lessons')!)
    }
    const label = linked ? t('Remove from session', '从本轮移除')
      : lessons.length ? t('Link parent only', '仅关联父任务') : t('Link to session', '关联到本轮')
    const action = iconButton(line, linked ? UI_ICONS.close : UI_ICONS.add, label + ' · ' + (task.parent ? task.parent.title + ' › ' : '') + name, () => {
      // Continue down the chapter when adding several lessons with the keyboard.
      const sibling = entry.nextElementSibling ?? entry.previousElementSibling
      const focus = !linked && task.parent ? sibling?.getAttribute('data-assignment') : undefined
      if (linked) draft.unlink(task)
      else draft.link(task)
      options.changed()
      const next = parent.querySelector<HTMLElement>('[data-assignment="' + CSS.escape(focus ?? key) + '"] > .op-session-task-line .op-task-action')
      if (next && !next.closest('details:not([open]), [hidden]')) next.focus()
      else parent.querySelector<HTMLElement>('.op-undo-unlink, .op-plan-candidates > summary')?.focus()
    }, 'op-task-action')
    action.value = task.id
  }

  function renderGroups(host: HTMLElement, items: Iterable<TaskAssignment>, linked: boolean) {
    for (const { heading, linked: includeParent, lessons } of assignmentGroups(items)) {
      if (includeParent) row(host, heading, linked)
      if (!lessons.length) continue
      if (!includeParent) title(host.createDiv({ cls: 'op-session-context' }), heading, heading.title)
      const group = host.createDiv({ cls: 'op-session-lessons', attr: { role: 'group', 'aria-label': heading.title } })
      for (const lesson of lessons) row(group, lesson, linked)
    }
  }
  if (!editor) {
    // Render each assignment in place. Keep snapshots of removed or renamed
    // tasks even if the plan changes between starting and finishing a round.
    const tree = parent.createDiv({ cls: 'op-round-tree' })
    const items = all.map(item => selected.get(assignmentKey(item)) ?? item)
    items.push(...detached)
    const match = (item: TaskAssignment) => [item.title, ...pathsOf(item)].some(text => text.toLowerCase().includes(query))
    for (const { heading, linked, lessons } of assignmentGroups(items)) {
      const visible = match(heading) ? lessons : lessons.filter(match)
      if (!match(heading) && !visible.length) continue
      if (!linked) {
        title(tree.createDiv({ cls: 'op-session-context' }), heading, heading.title)
        for (const item of visible) row(tree, item, selected.has(assignmentKey(item)))
      } else row(tree, heading, selected.has(assignmentKey(heading)), visible, lessons.length)
    }
    if (!tree.childElementCount) tree.createDiv({ cls: 'op-session-status',
      text: options.settlement && !query ? t('No tasks in this module', '此模块暂无任务') : t('No matching tasks', '没有匹配的任务') })
    return
  }
  renderGroups(parent, inPlanOrder(selected.values(), tasks), true)
  if (editor && draft.lastRemoval) {
    const { id } = draft.lastRemoval
    const notice = parent.createDiv({ cls: 'op-unlink-notice', attr: { role: 'status' } })
    notice.createSpan({ text: t('Removed from session', '已从本轮移除') })
    const undo = textButton(notice, t('Undo', '撤销'), () => {
      draft.undoRemoval()
      options.changed()
      parent.querySelector<HTMLElement>('[data-assignment="' + CSS.escape(id) + '"] .op-task-action')?.focus()
    }, 'op-undo-unlink')
    undo.setAttribute('aria-label', t('Undo removal', '撤销移除') + ' · ' + labels.get(id))
  }
  if (!selected.size && editor) parent.createDiv({ cls: 'op-session-status', text: t('Module only', '仅记录模块') })
  const unlinked = detached.filter(task => removed.has(assignmentKey(task)))
  if (!tasks.length && !unlinked.length) return
  const picker = parent.createEl('details', { cls: 'op-plan-candidates' })
  picker.open = draft.expanded
  picker.createEl('summary', { text: tasks.length ? t('Link from daily plan', '从当天计划关联') : t('Restore unlinked tasks', '恢复本轮已移除的任务') })
  picker.ontoggle = () => { if (picker.isConnected) draft.expanded = picker.open }
  for (const { heading, lessons } of assignmentGroups(all)) {
    const remaining = lessons.filter(item => !selected.has(assignmentKey(item)))
    if (remaining.length || !selected.has(assignmentKey(heading))) row(picker, heading, false, remaining, lessons.length)
  }
  if (tasks.length && !picker.querySelector('.op-task-candidate')) picker.createDiv({ cls: 'op-session-status', text: t('No more planned tasks', '没有其他计划任务') })
  if (unlinked.length) {
    if (tasks.length) picker.createDiv({ cls: 'op-session-status', text: t('Removed from this draft', '本次编辑已移除') })
    renderGroups(picker, unlinked, false)
  }
}
