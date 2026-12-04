import { isObject, isTimer, readPlan, readStoredPlan, restoreSystemFocusHours, type Plan, type Timer } from './model.ts'

type DeviceState = {
  timer: Timer | null
  pending?: { timer: Timer | null; sharedDigest: string }
}

function isDeviceState(value: unknown): value is DeviceState {
  if (!isObject(value) || (value.timer !== null && !isTimer(value.timer))) return false
  const pending = value.pending
  return pending === undefined || (isObject(pending) && (pending.timer === null || isTimer(pending.timer))
    && typeof pending.sharedDigest === 'string' && /^[0-9a-f]{64}$/.test(pending.sharedDigest))
}

async function digest(plan: Plan, version = plan.version as number): Promise<string> {
  const snapshot = readStoredPlan({ ...plan, timer: null })
  // An interrupted version 7 handoff identifies the shared snapshot in its original format.
  const { focusHoursChanges, ...previousFormat } = snapshot
  const data = new TextEncoder().encode(JSON.stringify(version === 7 ? { ...previousFormat, version } : { ...snapshot, version }))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Keep countdowns in vault-scoped device storage. Only the completed history travels with the plan. */
export class DeviceTimerStorage {
  private readonly readLocal: () => unknown
  private readonly writeLocal: (state: DeviceState) => void
  private readonly writeShared: (state: Plan) => Promise<void>

  constructor(readLocal: () => unknown, writeLocal: (state: DeviceState) => void, writeShared: (state: Plan) => Promise<void>) {
    this.readLocal = readLocal
    this.writeLocal = writeLocal
    this.writeShared = writeShared
  }

  async load(raw: unknown, migrateLegacy = false, now = Date.now()): Promise<Plan> {
    const shared = readStoredPlan(raw)
    const local = this.readLocal()
    if (local != null && !isDeviceState(local)) throw new Error('OpenPomodoro could not read the timer saved on this device.')
    let timer = local ? local.timer : migrateLegacy ? shared.timer : null
    if (local?.pending) {
      const completed = timer && shared.records.some(record => record.id === timer!.id)
      if (completed || await digest(shared, isObject(raw) ? Number(raw.version) : shared.version) === local.pending.sharedDigest) timer = local.pending.timer
    }
    if (timer && shared.records.some(record => record.id === timer!.id)) timer = null
    const version = isObject(raw) ? Number(raw.version) : shared.version
    const restored = readPlan({ ...shared, timer }, version < 9)
    const plan = restoreSystemFocusHours(restored, now)
    if (!local || local.pending || local.timer !== plan.timer) this.writeLocal({ timer: plan.timer })
    if (migrateLegacy && (version < plan.version || shared.timer || plan !== restored)) await this.writeShared({ ...plan, timer: null })
    return plan
  }

  async save(next: Plan, previous: Plan): Promise<void> {
    const timerChanged = next.timer !== previous.timer
    const sharedChanged = (Object.keys({ ...previous, ...next }) as (keyof Plan)[])
      .some(key => key !== 'timer' && next[key] !== previous[key])
    if (sharedChanged) {
      const shared = { ...next, timer: null }
      // If the app closes between these two stores, load() can finish the transition.
      if (timerChanged) this.writeLocal({ timer: previous.timer, pending: { timer: next.timer, sharedDigest: await digest(shared) } })
      await this.writeShared(shared)
    }
    if (timerChanged) this.writeLocal({ timer: next.timer })
  }
}
