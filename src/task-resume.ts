import { isTimelineRecord, focusModuleKey, planModuleKey, recordDay, type Plan, type Task, type TimeRecord } from './model.ts'
import type { PlanTask, TaskAssignment } from './plan-list.ts'
import { matchingModule } from './task-history.ts'

function key(day: string, module: string, id: string) {
  return JSON.stringify([day, module, id])
}

type ResumeRound = { day: string; source: TimeRecord; items: TaskAssignment[] }

/** Follow actual carry edges in day order. A reused ID or file name alone is never provenance. */
export function resumeHistory(state: Plan) {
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
  const rounds = new Map<string, ResumeRound[]>()
  for (const source of state.records) {
    if (source.kind !== 'focus' || !source.tasks?.length || !isTimelineRecord(source)) continue
    const module = focusModuleKey(source)
    if (!module) continue
    const day = recordDay(state, source)
    for (const item of source.tasks) {
      if (item.standalone) continue
      const k = root(day, module, item.parent?.id ?? item.id)
      let history = rounds.get(k)
      if (!history) rounds.set(k, history = [])
      const last = history.at(-1)
      if (last?.source === source) last.items.push(item)
      else history.push({ day, source, items: [item] })
    }
  }
  return (day: string, module: Task, task: PlanTask) => {
    const history = rounds.get(root(day, planModuleKey(module), task.id)) ?? []
    return history.filter(round => round.day <= day).sort((a, b) => b.source.end - a.source.end)
  }
}

/** Choose a current, unfinished row. Never transfer a finished or removed lesson's note to a sibling. */
export function resumePoint(task: PlanTask, history: ResumeRound[]) {
  if (!task.carry || task.done) return
  const open = task.subtasks?.filter(lesson => !lesson.completed) ?? []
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
