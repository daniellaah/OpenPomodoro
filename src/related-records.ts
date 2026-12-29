import { accountedSpans, focusModuleKey, planModuleKey, recordDay, type Plan, type Task, type TimeRecord } from './model.ts'
import type { PlanTask, TaskAssignment } from './plan-list.ts'
import { matchingModule } from './task-history.ts'

function key(day: string, module: string, id: string) {
  return JSON.stringify([day, module, id])
}

export function hasPlanItem(module: Task, item: TaskAssignment) {
  if (item.standalone) return false
  const task = module.children?.find(task => task.id === (item.parent?.id ?? item.id))
  return !!task && (!item.parent || !!task.subtasks?.some(lesson => lesson.id === item.id))
}

export type RelatedRecord = { source: TimeRecord; duration: number; day: string; items: TaskAssignment[] }

// Reducers replace these snapshots on edits. Legacy records without a saved
// plan day additionally depend on the local time zone and overnight stops.
export function createRecordLookupCache() {
  let cached: { days: Plan['days']; records: Plan['records']; stops: Plan['stops']
    timeZone: string; lookup: ReturnType<typeof recordLookup> } | undefined
  return (state: Plan) => {
    const { days, records, stops, settings: { timeZone } } = state
    if (!cached || cached.days !== days || cached.records !== records || cached.stops !== stops || cached.timeZone !== timeZone)
      cached = { days, records, stops, timeZone, lookup: recordLookup(state) }
    return cached.lookup
  }
}

/** Follow actual carry edges in day order. A reused ID or file name alone is never provenance. */
export function recordLookup(state: Plan) {
  const roots = new Map<string, string>()
  const root = (day: string, module: string, id: string) => {
    const own = key(day, module, id)
    return roots.get(own) ?? own
  }
  for (const day of Object.keys(state.days).sort()) {
    const peers = state.days[day]
    for (const module of peers) {
      for (const task of module.children ?? []) {
        const carry = task.carry
        if (!carry || carry.from >= day) continue
        const rows = state.days[carry.from]
        const prior = rows && matchingModule(rows, module, peers)
        if (!prior || matchingModule(peers, prior, rows) !== module) continue
        const matches = prior.children?.filter(old => (old.carry?.first ?? carry.from) === carry.first
          && (old.carry?.origin ?? old.id) === carry.origin)
        if (matches?.length === 1) {
          roots.set(key(day, planModuleKey(module), task.id), root(carry.from, planModuleKey(prior), matches[0].id))
        }
      }
    }
  }
  const links = new Map<string, Map<string, RelatedRecord>>()
  // Subtract overlaps before filtering, even when the earlier interval has no task links.
  const durations = new Map(accountedSpans(state.records).map(span => [span.id, span.end - span.start]))
  for (const source of state.records) {
    const duration = durations.get(source.id)
    if (duration === undefined || source.kind !== 'focus' || !source.tasks?.length) continue
    const module = focusModuleKey(source)
    if (!module) continue
    const day = recordDay(state, source)
    for (const item of source.tasks) {
      if (item.standalone) continue
      const k = root(day, module, item.parent?.id ?? item.id)
      let group = links.get(k)
      if (!group) links.set(k, group = new Map())
      let entry = group.get(source.id)
      if (!entry) group.set(source.id, entry = { source, duration, day, items: [] })
      entry.items.push(item)
    }
  }
  return (day: string, module: Task, task: PlanTask, lessonId?: string) => {
    const records = links.get(root(day, planModuleKey(module), task.id))
    return [...(records?.values() ?? [])].filter(record => lessonId === undefined ||
      record.items.some(item => item.parent && item.id === lessonId)).sort((a, b) => b.source.end - a.source.end)
  }
}

/** Choose a current, unfinished row. Never transfer a finished or removed lesson's note to a sibling. */
export function resumePoint(day: string, task: PlanTask, records: RelatedRecord[]) {
  if (!task.carry || task.done) return
  const open = task.subtasks?.filter(lesson => !lesson.completed) ?? []
  const history = records.filter(record => record.day <= day)
  // Choose by recency, breaking ties within one round by current plan order.
  let lesson: typeof open[number] | undefined
  if (open.length) {
    const openIds = new Set(open.map(item => item.id))
    for (const { items } of history) {
      const matches = new Set(items.filter(item => item.parent && openIds.has(item.id)).map(item => item.id))
      if (!matches.size) continue
      lesson = open.find(entry => matches.has(entry.id))
      break
    }
    if (!lesson) return { lesson: open[0], note: undefined }
  }
  // A more recent round with an empty note should not hide the last useful one.
  let linked = false
  for (const { items, source } of history) {
    const match = items.find(item => lesson ? item.parent && item.id === lesson.id : !item.parent)
    if (!match) continue
    linked = true
    const note = match.comment?.trim() || source.comment?.trim()
    if (note) return { lesson, note }
  }
  if (linked) return { lesson, note: undefined }
}
