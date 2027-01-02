import { sessionTitle } from './catalog.ts'
import type { Modal } from 'obsidian'
import { t } from './locale.ts'
import { MINUTE, type Plan, type TimeRecord } from './model.ts'
import { openTaskReference } from './open-reference.ts'
import { assignmentGroups, type TaskAssignment } from './plan-list.ts'
import { linkText, partText } from './task-content.ts'
import { dayClock, textButton } from './ui.ts'

// Preserve sub-minute contributions so the displayed records add up even when timers overlap.
export function focusTime(ms: number) {
  const minutes = Math.floor(ms / MINUTE)
  const seconds = (ms % MINUTE) / 1000
  const whole = minutes + 'm'
  if (!seconds) return whole
  return (minutes ? whole + ' ' : '') + seconds + t(' s', ' 秒')
}

export function reviewEntry(modal: Modal, list: HTMLElement, state: Plan, day: string, source: TimeRecord,
  tasks: TaskAssignment[], duration: string, open: () => void) {
  const { app } = modal
  const item = list.createEl('li', { cls: 'op-review-entry' })
  const head = item.createDiv({ cls: 'op-review-heading' })
  const clock = (time: number) => dayClock(time, day, state.settings, !!(source.start % MINUTE || source.end % MINUTE))
  head.createSpan({ text: day })
  head.createSpan({ cls: 'op-review-clock', text: clock(source.start) + '–' + clock(source.end) })
  head.createEl('strong', { text: duration })
  textButton(head, t('View record', '查看原记录'), () => {
    modal.close()
    open()
  }, 'op-review-open')
  function show(parent: HTMLElement, task: TaskAssignment) {
    const line = parent.createDiv({ cls: 'op-review-title' })
    const link = (label: string, path?: string, heading?: string) => {
      if (!path || !app.vault.getAbstractFileByPath(path)) return line.appendText(label)
      textButton(line, label, event => {
        modal.close()
        openTaskReference(app, path, event, heading)
      }, 'op-review-link').title = linkText(path, heading)
    }
    if (task.content) {
      for (const part of task.content) {
        if (part.type === 'text') line.appendText(part.text)
        else link(partText(part), part.path, part.heading)
      }
    } else link(task.title, task.path)
    if (task.comment) parent.createDiv({ cls: 'op-review-comment', text: task.comment })
  }
  for (const { heading, lessons, linked } of assignmentGroups(tasks)) {
    show(item, heading)
    if (lessons.length && linked) item.createSpan({ cls: 'op-review-comment', text: t('Also linked', '已关联父任务') })
    for (const lesson of lessons) show(item.createDiv({ cls: 'op-review-child' }), lesson)
  }
  if (!tasks.length) {
    const title = sessionTitle(app, source) || source.note
    if (title) item.createDiv({ cls: 'op-review-title', text: title })
  }
  if (source.comment) item.createDiv({ cls: 'op-review-note', text: t('Round · ', '本轮 · ') + source.comment })
  return item
}
