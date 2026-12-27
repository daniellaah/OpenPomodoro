import type { Task, Plan } from './model.ts'
import { groupRows, type PlanTask } from './plan-list.ts'

// Re-adding a named module through History gives it a new ID. Prefer exact
// identity, and only fall back to a name when it is unambiguous.
function matchingModule(rows: Task[], module: Task, peers: Task[]) {
  if (module.folder) return rows.find(row => row.folder === module.folder)
  const same = rows.find(row => !row.folder && row.id === module.id)
  if (same) return same
  const sameName = (row: Task) => !row.folder && row.title.trim().toLowerCase() === module.title.trim().toLowerCase()
  if (peers.some(row => row.id !== module.id && sameName(row))) return
  const matches = rows.filter(row => sameName(row) && !peers.some(peer => peer.id === row.id))
  return matches.length === 1 ? matches[0] : undefined
}

/** Merge into today's order and budgets. Reapplying defaults keeps the instances already created today. */
export function mergeChecklists(base: Task[], source: Task[], day: string, from: string): Task[] {
  const rows = base.slice()
  for (const module of source) {
    const open = module.children?.filter(task => !task.done)
    if (!open?.length) continue
    const target = matchingModule(rows, module, source)
    const existing = target?.children ?? []
    const additions: PlanTask[] = []
    for (const task of open) {
      const origin = task.carry?.origin ?? task.id
      if (existing.some(item => (item.carry?.origin ?? item.id) === origin)) continue
      if (task.path && existing.filter(item => item.path === task.path).length === 1
        && open.filter(item => item.path === task.path).length === 1) continue
      if (from === day) additions.push(task)
      else additions.push({
        id: 'carry:' + day + ':' + origin, title: task.title, path: task.path, done: false,
        carry: { origin, first: task.carry?.first ?? from, from },
      })
    }
    if (!additions.length) continue
    if (target) rows[rows.indexOf(target)] = { ...target, children: groupRows([...existing, ...additions], item => item.done) }
    else rows.push({ ...module, day, estimate: 0, completedAt: null, children: additions })
  }
  return rows
}

export function historyKey(task: PlanTask) {
  return task.path ? 'path:' + task.path : 'text:' + task.title.trim()
}

export type HistoryItem = {
  key: string
  task: PlanTask
  day: string
  uses: number
  status?: 'planned' | 'missing'
}

/** One suggestion for each title or full path, newest occurrence first. */
export function taskHistory(days: Plan['days'], today: string, module: Task, exists: (path: string) => boolean) {
  const planned = new Set(module.children?.map(historyKey))
  const results = new Map<string, HistoryItem>()
  for (const day of Object.keys(days).filter(day => day < today).sort().reverse()) {
    const row = matchingModule(days[day], module, days[today] ?? [module])
    for (const task of row?.children ?? []) {
      const key = historyKey(task)
      const prior = results.get(key)
      if (prior) { prior.uses++; continue }
      const path = task.path
      const unavailable = path && (!module.folder || (module.folder !== '/' && !path.startsWith(module.folder + '/')) || !exists(path))
      results.set(key, { key, task, day, uses: 1, status: planned.has(key) ? 'planned' : unavailable ? 'missing' : undefined })
    }
  }
  return [...results.values()]
}

export function searchHistory(items: HistoryItem[], query: string) {
  const needle = query.trim().toLowerCase()
  return items.filter(({ task }) => task.title.toLowerCase().includes(needle) || task.path?.toLowerCase().includes(needle))
}

export function reuseTask({ task }: HistoryItem): PlanTask {
  return { id: crypto.randomUUID(), title: task.title, path: task.path, done: false }
}
