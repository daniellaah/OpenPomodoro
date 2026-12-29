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

  /** Check row operations against the same rules as the final write, without touching the store. */
  stage(state: Plan, rows: Task[], now: number, reordered = false) {
    reduce(state, { type: 'save-plan', day: this.day, basis: this.basis, rows, historical: true }, now)
    this.rows = rows
    // Snapshot manual placement only at a module sort. Removing and undoing a row, or editing
    // its tasks, must not erase that intent. IDs absent from the final plan have no effect.
    if (reordered) {
      const stats = moduleStats(recordsOn(state, this.day))
      const running = runningModuleId(state, this.day)
      const finished = new Set(this.original.filter(row => moduleDone(row, stats, running)).map(row => row.id))
      this.reorderedModules = rows.filter(row => finished.has(row.id) && !moduleDone(this.effective(row), stats, running))
        .map(row => row.id)
    }
  }
}
