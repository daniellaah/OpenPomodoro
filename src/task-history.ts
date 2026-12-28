import { pathsOf, type TaskLabel } from './task-content.ts'
import type { Task, Plan } from './model.ts'
import { specificTask, groupRows, type PlanTask } from './plan-list.ts'

// Re-adding a named module through History gives it a new ID. Prefer exact
// identity, and only fall back to a name when it is unambiguous.
export function matchingModule(rows: Task[], module: Task, peers: Task[]) {
  if (module.folder) return rows.find(row => row.folder === module.folder)
  const same = rows.find(row => !row.folder && row.id === module.id)
  if (same) return same
  const sameName = (row: Task) => !row.folder && specificTask(row).trim().toLowerCase() === specificTask(module).trim().toLowerCase()
  if (peers.some(row => row.id !== module.id && sameName(row))) return
  const matches = rows.filter(row => sameName(row) && !peers.some(peer => peer.id === row.id))
  return matches.length === 1 ? matches[0] : undefined
}

// Legacy snapshots only require IDs to be unique within a single plan.
function availableId(id: string, taken: Set<string>) {
  let candidate = id
  for (let n = 2; taken.has(candidate); n++) candidate = id + ':' + n
  taken.add(candidate)
  return candidate
}

/** Merge into today's order and budgets. Reapplying defaults keeps the instances already created today. */
export function mergeChecklists(state: Plan, base: Task[], source: Task[], day: string, from: string, skip?: Set<string>): Task[] {
  const rows = base.slice()
  const catalog = new Map(state.tasks.map(row => [row.id, row.folder]))
  const blocked = new Set(rows.map(row => row.id))
  if (state.timer) blocked.add(state.timer.id)
  for (const record of state.records) blocked.add(record.id)
  // A removed checklist entry can still own session notes under its ID.
  const assigned = new Set<string>()
  for (const record of state.records) {
    if (record.planDay === day) for (const task of record.tasks ?? []) assigned.add(task.parent?.id ?? task.id)
  }
  if (state.timer?.kind === 'focus') for (const task of state.timer.tasks ?? []) assigned.add(task.parent?.id ?? task.id)
  const reserved = new Set([...blocked, ...catalog.keys(), ...source.map(row => row.id)])
  for (const module of source) {
    const open = module.children?.filter(task => !task.done && (from === day || !task.skipCarry)
      && !skip?.has(JSON.stringify([module.id, task.id])))
    if (!open?.length) continue
    const target = matchingModule(rows, module, source)
    const existing = target?.children ?? []
    const additions: PlanTask[] = []
    const ids = new Set([...assigned, ...existing.map(task => task.id)])
    // Migrated checklists may reuse the same child ID on different dates.
    const origins = new Set(existing.map(task => (task.carry?.first ?? day) + ':' + (task.carry?.origin ?? task.id)))
    for (const task of open) {
      const origin = task.carry?.origin ?? task.id
      const first = task.carry?.first ?? from
      if (origins.has(first + ':' + origin)) continue
      if (task.path && existing.filter(item => historyKey(item) === historyKey(task)).length === 1
        && module.children?.filter(item => item.path === task.path).length === 1) continue
      if (from === day) additions.push(task)
      else additions.push({
        id: availableId('carry:' + day + ':' + first + ':' + origin, ids), title: task.title, path: task.path, done: false,
        carry: { origin, first, from },
        ...(task.content && { content: task.content }),
        ...(task.customTitle && { customTitle: true }),
        // Preserve the cumulative checklist. Only open items appear by default on the next day.
        ...(task.subtasks && { subtasks: task.subtasks.map(item => ({ ...item })) }),
      })
    }
    if (!additions.length) continue
    if (target) rows[rows.indexOf(target)] = { ...target, children: groupRows([...existing, ...additions], item => item.done) }
    else {
      const conflict = blocked.has(module.id) || (catalog.has(module.id) && catalog.get(module.id) !== module.folder)
      const id = conflict ? availableId(module.id, reserved) : module.id
      rows.push({ ...module, id, day, estimate: 0, completedAt: null, children: additions })
    }
  }
  return rows
}

export function historyKey(task: TaskLabel) {
  if (task.content && (task.content.length > 1 || task.customTitle)) return 'content:' + JSON.stringify(task.content)
  return task.path ? 'path:' + task.path : 'text:' + task.title.trim()
}

export type HistoryItem = {
  key: string
  task: PlanTask
  day: string
  uses: number
  status?: 'planned' | 'missing'
  /** Transient vault object, only for detecting replacement while a picker is open. */
  target?: unknown
  lessonTargets?: unknown[]
}

/** One suggestion for each title or full path, newest occurrence first. */
export function taskHistory(days: Plan['days'], today: string, module: Task, peers: Task[], resolve: (path: string) => unknown, parent?: PlanTask) {
  const planned = new Set(parent ? parent.subtasks?.map(historyKey) : module.children?.map(historyKey))
  if (parent?.path) planned.add(historyKey(parent))
  const results = new Map<string, HistoryItem>()
  for (const day of Object.keys(days).filter(day => day < today).sort().reverse()) {
    const row = matchingModule(days[day], module, peers)
    const tasks = row?.children ?? []
    // A lesson belongs to its chapter. Never mix identically titled chapters with different paths.
    const matches = parent ? tasks.filter(item => historyKey(item) === historyKey(parent)) : []
    const chapter = matches.length === 1 ? matches[0] : matches.find(item => (item.carry?.origin ?? item.id) === (parent?.carry?.origin ?? parent?.id))
    const candidates: PlanTask[] = parent ? (chapter?.subtasks ?? []).map(item => ({
      id: item.id, title: item.title, ...(item.content && { content: item.content }), path: item.path ?? null, done: !!item.completed, ...(item.customTitle && { customTitle: true }),
    })) : tasks
    for (const task of candidates) {
      const key = historyKey(task)
      const prior = results.get(key)
      if (prior) { prior.uses++; continue }
      const path = task.path
      const target = path ? resolve(path) : undefined
      const lessonTargets = [...(path ? [] : pathsOf(task)), ...(task.subtasks ?? []).flatMap(pathsOf)].map(resolve)
      const unavailable = (path && !target) || lessonTargets?.some(file => !file)
      results.set(key, { key, task, day, target, lessonTargets, uses: 1, status: planned.has(key) ? 'planned' : unavailable ? 'missing' : undefined })
    }
  }
  return [...results.values()]
}

export function sameHistoryItem(a: HistoryItem, b: HistoryItem) {
  return a.key === b.key && a.target === b.target && a.task.title === b.task.title && a.task.customTitle === b.task.customTitle
    && a.lessonTargets?.length === b.lessonTargets?.length
    && !a.lessonTargets?.some((file, i) => file !== b.lessonTargets?.[i])
    && JSON.stringify(a.task.subtasks) === JSON.stringify(b.task.subtasks)
}

export function searchHistory(items: HistoryItem[], query: string) {
  const needle = query.trim().toLowerCase()
  return items.filter(({ task }) => task.title.toLowerCase().includes(needle) || pathsOf(task).some(path => path.toLowerCase().includes(needle)))
}

export function reuseTask({ task }: HistoryItem): PlanTask {
  return { id: crypto.randomUUID(), title: task.title, path: task.path, done: false,
    ...(task.customTitle && { customTitle: true }),
    ...(task.content && { content: task.content }),
    ...(task.subtasks && { subtasks: task.subtasks.map(({ title, path, customTitle, content }) => ({
      id: crypto.randomUUID(), title, ...(content && { content }), ...(path && { path }), ...(customTitle && { customTitle }),
    })) }) }
}
