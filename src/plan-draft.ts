import { dailyPlan, moduleDone, moduleStats, planBasis, recordsOn, reduce, runningModuleId, type Plan, type Task } from './model.ts'

/** Keep incomplete input separate from the validated rows used by the tree and its pickers. */
export class PlanDraft {
  readonly day: string
  basis: string
  refreshPending = false
  original: Task[]
  private minutes = new Map<string, string>()
  rows: Task[]
  reorderedModules: string[] = []

  constructor(state: Plan, day: string) {
    this.day = day
    this.basis = planBasis(state, day)
    this.original = this.rows = dailyPlan(state, day)
  }

  // Preserve the session identity held by open pickers. A changed draft keeps its original conflict guard.
  refresh(state: Plan, typing = false) {
    const basis = planBasis(state, this.day)
    this.refreshPending = basis !== this.basis && (typing || this.dirty)
    if (basis === this.basis || this.refreshPending) return false
    this.basis = basis
    this.original = this.rows = dailyPlan(state, this.day)
    this.minutes.clear()
    this.reorderedModules = []
    return true
  }

  value(row: Task) { return this.minutes.get(row.id) ?? String(row.estimate ?? 0) }

  set(row: Task, value: string) {
    if (value === String(row.estimate ?? 0)) this.minutes.delete(row.id)
    else this.minutes.set(row.id, value)
  }

  valid(row: Task) {
    // An inherited aggregate may exceed the manual entry limit. Leave it intact until changed.
    const value = this.value(row)
    return value === String(row.estimate ?? 0) || (/^\d{1,4}$/.test(value) && Number(value) <= 1440)
  }

  get invalid() { return this.rows.find(row => !this.valid(row)) }

  effective(row: Task) {
    const value = this.minutes.get(row.id)
    return value !== undefined && this.valid(row) ? { ...row, estimate: Number(value) } : row
  }

  preview() {
    if (this.invalid) return this.original
    return this.rows.map(row => this.effective(row))
  }

  get dirty() {
    return !!this.invalid || JSON.stringify(this.preview()) !== JSON.stringify(this.original)
  }

  // A click or drop can finish before blur has applied a pending sync. Carry forward only
  // budget changes on untouched rows. A changed target, order or checklist still conflicts.
  private syncedBudgets(state: Plan, next: Task[], sorting: boolean) {
    if (!this.refreshPending || this.dirty) return
    const latest = dailyPlan(state, this.day)
    if (latest.length !== this.original.length) return
    const proposed = new Map(next.map(row => [row.id, row]))
    const updates = new Map<string, Task>()
    const stats = sorting ? moduleStats(recordsOn(state, this.day)) : undefined
    const running = runningModuleId(state, this.day)
    for (const [i, before] of this.original.entries()) {
      const after = latest[i]
      if (JSON.stringify(before) === JSON.stringify(after)) continue
      if (JSON.stringify(proposed.get(before.id)) !== JSON.stringify(before)) return
      if (JSON.stringify({ ...before, estimate: after.estimate }) !== JSON.stringify(after)) return
      if (stats && moduleDone(before, stats, running) !== moduleDone(after, stats, running)) return
      updates.set(before.id, after)
    }
    return next.map(row => updates.get(row.id) ?? row)
  }

  /** Check row operations against the same rules as the final write, without touching the store. */
  stage(state: Plan, rows: Task[], now: number, reordered = false) {
    const synced = this.syncedBudgets(state, rows, reordered)
    const basis = synced ? planBasis(state, this.day) : this.basis
    reduce(state, { type: 'save-plan', day: this.day, basis, rows: synced ?? rows, historical: true }, now)
    if (synced) this.refresh(state)
    this.rows = synced ?? rows
    // Snapshot manual placement only at a module sort. Removing and undoing a row, or editing
    // its tasks, must not erase that intent. IDs absent from the final plan have no effect.
    if (reordered) {
      const stats = moduleStats(recordsOn(state, this.day))
      const running = runningModuleId(state, this.day)
      const finished = new Set(this.original.filter(row => moduleDone(row, stats, running)).map(row => row.id))
      this.reorderedModules = this.rows.filter(row => finished.has(row.id) && !moduleDone(this.effective(row), stats, running))
        .map(row => row.id)
    }
  }
}
