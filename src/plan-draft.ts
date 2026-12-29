import { dailyPlan, planBasis, reduce, type Plan, type Task } from './model.ts'

/** Keep incomplete input separate from the validated rows used by the tree and its pickers. */
export class PlanDraft {
  readonly day: string
  basis: string
  original: Task[]
  private minutes = new Map<string, string>()
  rows: Task[]
  manualOrder = false

  constructor(state: Plan, day: string) {
    this.day = day
    this.basis = planBasis(state, day)
    this.original = this.rows = dailyPlan(state, day)
  }

  // Preserve the session identity held by open pickers. A changed draft keeps its original conflict guard.
  refresh(state: Plan) {
    const basis = planBasis(state, this.day)
    if (basis === this.basis || this.dirty) return
    this.basis = basis
    this.original = this.rows = dailyPlan(state, this.day)
    this.minutes.clear()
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
    if (reordered) this.manualOrder = true
  }
}
