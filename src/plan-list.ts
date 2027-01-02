import { pathsOf, references, type Part } from './task-content.ts'
export function specificTask(task: { title: string; note: string | null }): string {
  return task.title || task.note?.split('/').at(-1)?.replace(/\.md$/i, '') || ''
}

/** Stable order within each completion group. Newly completed/reopened rows follow its existing members. */
export function groupRows<T>(rows: T[], done: (row: T) => boolean, changed: (row: T) => boolean = () => false): T[] {
  const groups: T[][] = [[], [], [], []]
  for (const row of rows) groups[Number(done(row)) * 2 + Number(changed(row))].push(row)
  return groups.flat()
}

export function moveRow<T extends { id: string }>(rows: T[], id: string, target: string, done: (row: T) => boolean) {
  const from = rows.findIndex(row => row.id === id)
  let to = rows.findIndex(row => row.id === target)
  if (from < 0 || to < 0) return rows
  while (done(rows[to]) !== done(rows[from])) to += Math.sign(from - to)
  if (from === to) return rows
  const next = rows.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export function restoreRow<T>(rows: T[], row: T, indexInGroup: number, done: (item: T) => boolean) {
  const group = rows.filter(item => done(item) === done(row))
  group.splice(indexInGroup, 0, row)
  const other = rows.filter(item => done(item) !== done(row))
  return done(row) ? [...other, ...group] : [...group, ...other]
}

/** One level only. Store the planner day separately from the clock for overnight sessions. */
export type Subtask = {
  id: string
  title: string
  path?: string
  content?: Part[]
  customTitle?: true
  completed?: { day: string; at: number }
}

export function noteBase(path: string) {
  return path.split('/').at(-1)!.replace(/\.md$/i, '')
}

export function withSubtaskTitle(item: Subtask, title: string): Subtask {
  const next = { ...item, title }
  if (item.path && title !== noteBase(item.path)) next.customTitle = true
  else delete next.customTitle
  return next
}

export type PlanTask = {
  id: string
  title: string
  path: string | null
  done: boolean
  content?: Part[]
  customTitle?: true
  subtasks?: Subtask[]
  carry?: { origin: string; first: string; from: string }
  /** Older plans can have a checked task with no known completion time. */
  completedAt?: number
  /** Legacy child target, retained on upgrade. */
  estimate?: number
}

/** The last removal returns a task to manual completion without changing its current mark. */
export function withSubtasks(task: PlanTask, subtasks: Subtask[], now: number): PlanTask {
  const next = { ...task }
  if (!subtasks.length) {
    delete next.subtasks
    return next
  }
  next.subtasks = subtasks
  const done = subtasks.every(item => item.completed)
  return done === task.done ? next : markPlanTask(next, done, now)
}

/** Keep course order and duplicate titles. Markdown check marks are explicit completions. */
export function parseSubtasks(text: string, day: string, now: number): Subtask[] {
  return text.split(/\r?\n/).flatMap(line => {
    const match = /^(?:[-*+]\s+)?(?:\[([ xX])\](?:\s+|$))?(.*)$/.exec(line.trim())
    const title = match?.[2].trim()
    if (!match || !title) return []
    return [{ id: crypto.randomUUID(), title, ...(match[1]?.trim() && { completed: { day, at: now } }) }]
  })
}

/** Only an explicit completion action establishes a mark time. */
export function markPlanTask(task: PlanTask, done: boolean, now: number): PlanTask {
  const changed = { ...task, done }
  if (done) changed.completedAt = now
  else delete changed.completedAt
  return changed
}

export function markSubtask(item: Subtask, done: boolean, day: string, now: number): Subtask {
  if (!!item.completed === done) return item
  const next = { ...item }
  if (done) next.completed = { day, at: now }
  else delete next.completed
  return next
}

export function checkPlanTask(task: PlanTask, done: boolean, day: string, now: number): PlanTask {
  if (!task.subtasks) return markPlanTask(task, done, now)
  return withSubtasks(task, task.subtasks.map(item => markSubtask(item, done, day, now)), now)
}

/** A task worked on during a focus, captured independently of the editable daily plan. */
export type TaskSnapshot = Pick<Subtask, 'id' | 'title' | 'customTitle' | 'content' | 'path'>
export type TaskAssignment = TaskSnapshot & { parent?: TaskSnapshot; comment?: string; standalone?: true }

/** Reopen only the completion seen by the user. Legacy checks have no timestamp. */
export type ReopenTask = TaskAssignment & { completedAt: number | null }

export function completionTimes(tasks: PlanTask[]) {
  const done = new Map<string, number | null>()
  for (const task of tasks) {
    if (task.done) done.set(assignmentKey(task), task.completedAt ?? null)
    for (const item of task.subtasks ?? []) {
      if (item.completed) done.set(assignmentKey({ ...item, parent: task }), item.completed.at)
    }
  }
  return done
}

// Lesson IDs are only unique within a chapter. A context snapshot isn't a second link.
export function assignmentKey(task: { id: string; parent?: { id: string } }) {
  return JSON.stringify([task.parent?.id, task.id])
}

// A chapter can be edited between two selections on the same record. Distinguish
// its display and destinations, without letting a session comment split the group.
export function snapshotKey(task: TaskSnapshot) {
  const parts = task.content?.map(part => part.type === 'text' ? part.text : [part.type, part.path, part.alias, part.heading])
  return JSON.stringify([task.id, task.title, task.path, parts, task.customTitle])
}

export function hasPlanItem(module: { children?: PlanTask[] }, item: TaskAssignment) {
  if (item.standalone) return false
  const task = module.children?.find(task => task.id === (item.parent?.id ?? item.id))
  return !!task && (!item.parent || !!task.subtasks?.some(lesson => lesson.id === item.id))
}

export function sameAssignment(a: TaskAssignment, b: TaskAssignment) {
  return snapshotKey(a) === snapshotKey(b) && (a.parent && snapshotKey(a.parent)) === (b.parent && snapshotKey(b.parent))
}

/** Only backfill a legacy snapshot from a matching legacy label. Today's task may have been rewritten. */
export function legacyPath(task: TaskAssignment, child?: PlanTask | TaskSnapshot) {
  return !task.parent && !task.path && !task.content && !task.standalone && child && !child.content && task.title === child.title
    ? child.path : undefined
}

export function taskSnapshot(task: PlanTask | Subtask): TaskSnapshot {
  return { id: task.id, title: task.title, ...(task.content && { content: task.content }), ...(task.path && { path: task.path }), ...(task.customTitle && { customTitle: true }) }
}

// A new label can include different prose or aliases. Changing the destinations
// is a different edit and requires explicitly relinking the recorded work.
function syncLabel(saved: TaskSnapshot, current: PlanTask | Subtask): TaskSnapshot {
  if (saved.path !== (current.path ?? undefined)) return saved
  const next = taskSnapshot(current)
  if (snapshotKey(saved) === snapshotKey(next)) return saved
  if (saved.content && current.content) {
    const before = references(saved.content), after = references(current.content)
    if (before.length !== after.length || before.some((ref, i) =>
      ref.type !== after[i].type || ref.path !== after[i].path || ref.heading !== after[i].heading)) return saved
  } else {
    const content = saved.content ?? current.content
    if (content && (!saved.path || references(content).some(ref => ref.heading))) return saved
  }
  return next
}

export function syncAssignmentTitle(saved: TaskAssignment, children: PlanTask[]): TaskAssignment {
  if (saved.standalone) return saved
  const chapter = children.find(task => task.id === (saved.parent?.id ?? saved.id))
  if (!chapter) return saved
  const item = saved.parent ? chapter.subtasks?.find(lesson => lesson.id === saved.id) : chapter
  if (!item) return saved
  const parent = saved.parent && syncLabel(saved.parent, chapter)
  const label = syncLabel(saved, item)
  if (label === saved && parent === saved.parent) return saved
  return { ...label, ...(parent && { parent }), ...(saved.comment !== undefined && { comment: saved.comment }) }
}

export function planAssignments(children: PlanTask[]): TaskAssignment[] {
  return children.flatMap(task => {
    const parent = taskSnapshot(task)
    return [parent, ...(task.subtasks ?? []).map(item => ({ ...taskSnapshot(item), parent }))]
  })
}

export function inPlanOrder(items: Iterable<TaskAssignment>, children: PlanTask[]) {
  const order = new Map(planAssignments(children).map((item, index) => [assignmentKey(item), index]))
  const rank = (item: TaskAssignment) => order.get(assignmentKey(item)) ?? order.size
  return [...items].sort((a, b) => rank(a) - rank(b))
}

export function assignmentGroups(tasks: Iterable<TaskAssignment>) {
  type Group = { heading: TaskAssignment; linked: boolean; lessons: TaskAssignment[] }
  const groups = new Map<string, Group>()
  for (const task of tasks) {
    const heading = task.parent ?? task
    const key = snapshotKey(heading)
    const group: Group = groups.get(key) ?? { heading, linked: false, lessons: [] }
    if (task.parent) group.lessons.push(task)
    else {
      group.heading = task
      group.linked = true
    }
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function assignmentsForPath(path: string, children: PlanTask[]) {
  return planAssignments(children).filter(task => pathsOf(task).includes(path))
}

export function taskForPath(path: string, children: PlanTask[], selected: Iterable<TaskAssignment>, removed: TaskAssignment[] = []): TaskAssignment {
  const assigned = [...selected]
  const existing = assigned.find(task => task.path === path)
  if (existing) return existing
  const matches = planAssignments(children).filter(task => task.path === path)
  if (matches.length === 1) return matches[0]
  return sessionFile(path, children, assigned, removed)
}

export function sessionFile(path: string, children: PlanTask[], assigned: TaskAssignment[], removed: TaskAssignment[] = []): TaskAssignment {
  // A renamed file keeps its original ID. Reserve it even if the old path is reused.
  const prior = removed.find(task => task.standalone && task.path === path)
  if (prior) return prior
  const used = new Set([...children, ...assigned, ...removed].map(task => task.id))
  const base = 'file:' + path
  let id = base
  for (let n = 2; used.has(id); n++) id = base + ':' + n
  return { id, title: path.split('/').at(-1)!, path, standalone: true }
}

// A file-only binding can acquire a plan ID later. Explicit plan IDs still distinguish tasks sharing a file.
export function bindSessionTask(selected: Map<string, TaskAssignment>, task: TaskAssignment) {
  const key = assignmentKey(task)
  if (task.path) {
    for (const [id, existing] of selected) {
      if (id === key || existing.path !== task.path) continue
      if (task.standalone && !existing.standalone) {
        if (task.comment && !existing.comment) selected.set(id, { ...existing, comment: task.comment })
        return
      }
      if (existing.standalone) {
        selected.delete(id)
        if (existing.comment && !task.comment) task = { ...task, comment: existing.comment }
      }
    }
  }
  selected.set(key, task)
}

/** Promote only explicitly requested bindings. All other snapshots belong to the record alone. */
export function addRecordTasksToPlan(children: PlanTask[], selected: TaskAssignment[], requested: Set<string>) {
  const additions: PlanTask[] = []
  const bindings = new Map<string, TaskAssignment>()
  for (const binding of selected) {
    if (binding.parent || !requested.has(binding.id)) {
      bindSessionTask(bindings, binding)
      continue
    }
    let child = children.find(task => task.id === binding.id)
    if (!child && binding.standalone && binding.path) {
      const matches = planAssignments(children).filter(task => task.path === binding.path)
      if (matches.length > 1 || matches[0]?.parent) {
        // A file-only selection cannot identify which of several planned tasks owns that path.
        throw new Error('Choose a task from the plan for this date.')
      }
      child = children.find(task => task.path === binding.path)
    }
    if (!child) {
      // A standalone ID is local to its record and its path can be reused after a rename.
      const id = binding.standalone ? crypto.randomUUID() : binding.id
      child = { id, title: binding.title, path: binding.path ?? null, done: false, ...(binding.content && { content: binding.content }), ...(binding.customTitle && { customTitle: true }) }
      additions.push(child)
    }
    bindSessionTask(bindings, { ...taskSnapshot(child), ...(binding.comment !== undefined && { comment: binding.comment }) })
  }
  return {
    bindings: [...bindings.values()],
    children: additions.length ? groupRows([...children, ...additions], task => task.done) : children,
  }
}

export function withTasks<T extends { children?: PlanTask[] }>(row: T, children: PlanTask[]): T {
  return { ...row, children }
}
