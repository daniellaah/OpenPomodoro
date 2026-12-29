import { sessionTitle } from './catalog.ts'
import { type App, Modal } from 'obsidian'
import { t } from './locale.ts'
import { MINUTE, planModuleForFocus, type Plan, type TimeRecord } from './model.ts'
import { openTaskReference } from './open-reference.ts'
import { assignmentGroups, inPlanOrder, type TaskAssignment } from './plan-list.ts'
import type { RelatedRecord } from './related-records.ts'
import { partText } from './task-content.ts'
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
    const link = (label: string, path?: string) => {
      if (!path || !app.vault.getAbstractFileByPath(path)) return line.appendText(label)
      textButton(line, label, event => {
        modal.close()
        openTaskReference(app, path, event)
      }, 'op-review-link').title = path
    }
    if (task.content) {
      for (const part of task.content) link(partText(part), part.type === 'text' ? undefined : part.path)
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

export function showRelated(app: App, state: Plan, name: string, records: RelatedRecord[],
  locate: (record: TimeRecord) => void, resume?: () => void) {
  const modal = new Modal(app)
  modal.setTitle(t('Related records', '相关记录'))
  const root = modal.contentEl
  root.createDiv({ cls: 'op-review-subject', text: name })
  const total = focusTime(records.reduce((sum, { duration }) => sum + duration, 0))
  root.createDiv({ cls: 'op-review-caption', text: records.length
    ? t(records.length + (records.length === 1 ? ' record' : ' records') + ' · Linked time ' + total + ' · Each round counted once',
      records.length + ' 条记录 · 涉及 ' + total + ' · 每轮只计一次')
    : t('No focus records linked yet.', '还没有关联的专注记录。') })
  const list = root.createEl('ul', { cls: 'op-review-list' })
  for (const { source, duration, day, items } of records) {
    const module = planModuleForFocus(state.days[day] ?? [], source)
    const ordered = inPlanOrder(items, module?.children ?? [])
    const row = reviewEntry(modal, list, state, day, source, ordered, focusTime(duration), () => locate(source))
    if (duration < source.end - source.start) row.createDiv({ cls: 'op-review-comment', text: t('Overlapping time excluded', '已扣除重叠用时') })
  }
  if (resume) textButton(root, t('Continue focus', '继续专注'), () => { modal.close(); resume() }, 'mod-cta')
  modal.open()
}
