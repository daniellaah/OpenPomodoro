import { advance, readPlan, reduce, type Action, type Plan, type Timer } from './model.ts'

/** Serialize expiry and user actions. Only publish a state after its snapshot was saved. */
export class PlanStore {
  private tail: Promise<unknown> = Promise.resolve()
  private current: Plan
  private readonly save: (state: Plan) => Promise<void>
  private readonly onUpdate: (state: Plan, expired: Timer | null) => void
  private readonly clock: () => number

  constructor(
    state: Plan,
    save: (state: Plan) => Promise<void>,
    onUpdate: (state: Plan, expired: Timer | null) => void,
    clock: () => number = Date.now,
  ) {
    this.current = state
    this.save = save
    this.onUpdate = onUpdate
    this.clock = clock
  }

  get state(): Plan {
    return this.current
  }

  static restore(
    value: unknown,
    save: (state: Plan) => Promise<void>,
    onUpdate: (state: Plan, expired: Timer | null) => void,
    clock: () => number = Date.now,
  ): PlanStore {
    return new PlanStore(readPlan(value), save, onUpdate, clock)
  }

  dispatch(action?: Action): Promise<void> {
    const pending = this.tail.then(async () => {
      const now = this.clock()
      const previous = this.state
      const settled = advance(previous, now)
      if (settled !== previous) await this.publish(settled, previous.timer)
      if (action) {
        const next = reduce(settled, action, now)
        if (next !== settled) await this.publish(next, null)
      }
    })
    this.tail = pending.catch(() => undefined)
    return pending
  }

  private async publish(state: Plan, expired: Timer | null): Promise<void> {
    await this.save(state)
    this.current = state
    this.onUpdate(state, expired)
  }
}
