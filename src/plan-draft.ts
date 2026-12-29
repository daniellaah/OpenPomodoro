import { dailyPlan, moduleDone, moduleStats, planBasis, recordsOn, reduce, runningModuleId, type Plan, type Task } from './model.ts'

/** Keep incomplete input separate from the validated rows used by the tree and its pickers. */
export class PlanDraft {
  readonly day: string
  basis: string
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
  refresh(state: Plan) {
    const basis = planBasis(state, this.day)
    if (basis === this.basis || this.dirty) return false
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

  preview() {
    if (this.invalid) return this.original
    return this.rows.map(row => this.minutes.has(row.id) ? { ...row, estimate: Number(this.value(row)) } : row)
  }

  get dirty() {
    return !!this.invalid || JSON.stringify(this.preview()) !== JSON.stringify(this.original)
  }

  /** Check row operations against the same rules as the final write, without touching the store. */
  stage(state: Plan, rows: Task[], now: number, reordered = false) {
    reduce(state, { type: 'save-plan', day: this.day, basis: this.basis, rows, historical: true }, now)
    this.rows = rows
    // Protect only modules already reopened at the time the user ordered the runnable group.
    // Later transitions still join the back of their new group.
    if (reordered || this.reorderedModules.length) {
      const stats = moduleStats(recordsOn(state, this.day))
      const running = runningModuleId(state, this.day)
      const finished = new Set(this.original.filter(row => moduleDone(row, stats, running)).map(row => row.id))
      const placed = reordered ? finished : new Set(this.reorderedModules)
      this.reorderedModules = rows.filter(row => placed.has(row.id) && !moduleDone(row, stats, running)).map(row => row.id)
    }
  }
}
