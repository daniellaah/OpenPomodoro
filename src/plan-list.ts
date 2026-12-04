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

export type PlanTask = {
  id: string
  title: string
  path: string | null
  done: boolean
  /** Older plans can have a checked task with no known completion time. */
  completedAt?: number
  /** Legacy child target, retained on upgrade. */
  estimate?: number
}

/** Only an explicit completion action establishes a mark time. */
export function markPlanTask(task: PlanTask, done: boolean, now: number): PlanTask {
  const changed = { ...task, done }
  if (done) changed.completedAt = now
  else delete changed.completedAt
  return changed
}

export type TaskAssignment = Pick<PlanTask, 'id' | 'title'>

export function withTasks<T extends { children?: PlanTask[] }>(row: T, children: PlanTask[]): T {
  return { ...row, children }
}
