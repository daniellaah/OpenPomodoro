import { isAssignment, isObject, type TimeRecord } from './model.ts'
import type { ReopenTask, TaskAssignment } from './plan-list.ts'

export type RoundDraft = { tasks: TaskAssignment[]; complete: TaskAssignment[]; reopen?: ReopenTask[]; comment: string }

function isReopenTask(value: unknown): value is ReopenTask {
  return isObject(value) && (value.completedAt === null || Number.isSafeInteger(value.completedAt)) && isAssignment(value)
}

// Only restore edits against the same focus. A sync may have changed the recorded
// links while Obsidian was closed. Never replace another device's new selection.
export function roundBase(record: TimeRecord) {
  return JSON.stringify([record.start, record.end, record.taskId, record.tasks ?? [], record.comment])
}

export function restoreRound(records: TimeRecord[], pending: unknown) {
  if (!isObject(pending)) return
  const record = records.find(item => item.kind === 'focus' && item.id === pending.id && item.start === pending.start)
  if (!record) return
  const draft = pending.draft
  if (pending.base === roundBase(record) && isObject(draft) && typeof draft.comment === 'string'
    && Array.isArray(draft.tasks) && draft.tasks.every(isAssignment)
    && Array.isArray(draft.complete) && draft.complete.every(isAssignment)
    && (draft.reopen === undefined || Array.isArray(draft.reopen) && draft.reopen.every(isReopenTask))) {
    return { record, draft: { tasks: draft.tasks, complete: draft.complete, ...(draft.reopen && { reopen: draft.reopen }), comment: draft.comment } }
  }
  return { record }
}
