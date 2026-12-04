import { advance, readPlan, reduce, type Action, type Plan, type Task } from './model.ts'

type SavePlan = (state: Plan, previous: Plan, action?: Action) => Promise<void>
type PlanUpdate = (state: Plan, previous: Plan, action?: Action) => void

/** Serialize what time decides and what the user does. A state is published only after its snapshot was saved. */
export class PlanStore {
  private tail: Promise<unknown> = Promise.resolve()
  private current: Plan
  private readonly save: SavePlan
  private readonly onUpdate: PlanUpdate
  private readonly clock: () => number
  private readonly available?: (row: Task, state: Plan) => boolean

  constructor(state: Plan, save: SavePlan, onUpdate: PlanUpdate, clock: () => number = Date.now,
    available?: (row: Task, state: Plan) => boolean) {
    this.available = available
    this.current = state
    this.save = save
    this.onUpdate = onUpdate
    this.clock = clock
  }

  get state(): Plan {
    return this.current
  }

  static restore(value: unknown, save: SavePlan, onUpdate: (state: Plan) => void, clock: () => number = Date.now): PlanStore {
    return new PlanStore(readPlan(value), save, onUpdate, clock)
  }

  /** Without an action, only lets time pass. */
  dispatch(action?: Action, validate?: (state: Plan) => void): Promise<void> {
    return this.queue(async () => {
      const now = this.clock()
      const settled = advance(this.current, now, this.available)
      if (settled !== this.current) await this.publish(settled, true)
      if (action) {
        validate?.(settled)
        const next = reduce(settled, action, now, this.available)
        if (next !== settled) await this.publish(next, true, action)
      }
    })
  }

  /** Take over a file that changed underneath (sync, a restore): what is on disk is the truth, and nothing is written. */
  replace(value: unknown): Promise<void> {
    return this.queue(() => {
      if (value == null) throw new Error('OpenPomodoro could not reload data.json. Your current plan is still open. Check the file and retry the reload.')
      return this.publish(readPlan(value), false)
    })
  }

  reload(load: () => Promise<Plan>): Promise<void> {
    return this.queue(async () => this.publish(await load(), false))
  }

  private queue(step: () => Promise<void>): Promise<void> {
    const pending = this.tail.then(step)
    this.tail = pending.catch(() => undefined)
    return pending
  }

  private async publish(state: Plan, write: boolean, action?: Action): Promise<void> {
    const previous = this.current
    if (write) await this.save(state, previous, action)
    this.current = state
    this.onUpdate(state, previous, action)
  }
}
