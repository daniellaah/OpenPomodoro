import { inPlanOrder } from './plan-list.ts'
import { focusTime, reviewEntry } from './record-review.ts'
import { type App, Modal } from 'obsidian'
import { typeName } from './catalog.ts'
import { t } from './locale.ts'
import {
  accountedSpans, dailyPlan, focusModuleKey, focusTypePrefix, MINUTE, moduleStats, namedFocusLabel,
  otherTaskPrefix, planModuleKey, planProgress, specificTask, moduleCompletion, type DailyRecord, type Plan, type Task, type TimeRecord, type Totals,
} from './model.ts'
import { dayClock, displayCategory, textButton } from './ui.ts'

function actualTarget(time: number, target: number) {
  const actual = time % MINUTE ? focusTime(time) : String(time / MINUTE)
  return actual + ' / ' + focusTime(target)
}

export function renderHistoryTasks(parent: HTMLElement, state: Plan, day: string, module: Task, label: string) {
  const tasks = module.children
  if (!tasks?.length) return
  const details = parent.createEl('details', { cls: 'op-history-tasks' })
  const key = JSON.stringify([day, module.id])
  details.dataset.historyDisclosure = key
  const done = tasks.filter(task => task.done).length
  const lessons = tasks.flatMap(task => task.subtasks ?? [])
  const progress = (items: typeof lessons) => {
    const total = items.filter(item => item.completed).length + '/' + items.length
    const completed = items.filter(item => item.completed?.day === day).length
    return t('Subtasks ' + total + ' total · ' + completed + ' completed on ' + day,
      '子任务累计 ' + total + ' · ' + day + ' 完成 ' + completed + ' 项')
  }
  const caption = lessons.length ? t(
    'Top-level tasks ' + done + '/' + tasks.length + ' · ' + progress(lessons),
    '顶层任务 ' + done + '/' + tasks.length + ' · ' + progress(lessons))
    : t('Show ' + tasks.length + (tasks.length === 1 ? ' task' : ' tasks') + ' (' + done + ' done)',
      '显示 ' + tasks.length + ' 项任务（已完成 ' + done + ' 项）')
  const summary = details.createEl('summary', { text: caption, attr: { 'aria-label': label + ' · ' + caption } })
  summary.dataset.opFocus = 'history-tasks-' + key
  const list = details.createEl('ul')
  for (const task of tasks) {
    const row = list.createEl('li')
    row.createEl('strong', { text: task.title })
    let status = t('Unfinished', '未完成')
    if (task.done) {
      status = t('Done', '已完成') + ' · ' + (task.completedAt === undefined ? t('time unavailable', '无完成时间')
        : t('marked at ', '标记于 ') + dayClock(task.completedAt, day, state.settings))
    }
    if (task.subtasks) status += ' · ' + progress(task.subtasks)
    row.createSpan({ cls: 'op-history-task-status', text: status })
  }
}

function moduleLabel(app: App, key: string | null, task: Task | undefined, records: DailyRecord[]) {
  if (key?.startsWith(focusTypePrefix)) return typeName(key.slice(focusTypePrefix.length))
  if (key?.startsWith(otherTaskPrefix)) {
    const detail = task ? specificTask(task) : records.find(r => r.kind === 'focus' && focusModuleKey(r.source) === key)?.title
    return [t('Other', '其他'), detail].filter(Boolean).join(' · ')
  }
  return namedFocusLabel(key) ?? displayCategory(app, { folder: key })
}

function openRecords(app: App, label: string, records: DailyRecord[], day: string, state: Plan, onClose: () => void, locate: (record: TimeRecord) => void, module?: Task) {
  const modal = new Modal(app)
  modal.setTitle(label + ' · ' + t('Focus records', '专注记录'))
  const list = modal.contentEl.createEl('ul', { cls: 'op-module-records op-review-list' })
  for (const { source, start, end } of records) {
    const tasks = inPlanOrder(source.tasks ?? [], module?.children ?? [])
    const item = reviewEntry(modal, list, state, day, source, tasks, focusTime(end - start), () => locate(source))
    if (start !== source.start) item.createDiv({ text: t('Overlapping time excluded', '已扣除重叠用时') })
  }
  const back = textButton(modal.contentEl, t('Back to module', '返回模块'), () => modal.close())
  modal.onClose = onClose
  modal.open()
  back.focus()
}

export function renderHistoryModules(app: App, page: HTMLElement, state: Plan, day: string, records: DailyRecord[], totals: Totals, locate: (record: TimeRecord) => void) {
  const saved = state.days[day] && dailyPlan(state, day)
  const planned = new Map<string | null, Task>(saved?.map(task => [planModuleKey(task), task]))
  const stats = moduleStats(records)
  const keys = new Set([...planned.keys(), ...stats.keys()])
  const root = page.closest<HTMLElement>('.op-view')!
  const section = page.createEl('section', { cls: 'op-panel op-history-modules' })
  section.createEl('h2', { text: t('Module breakdown', '模块明细') })
  section.createEl('p', { cls: 'op-hint', text: saved
    ? t('Actual / planned time for the saved day.', '实际用时 / 当天保存的计划用时。')
    : t('No plan was saved for this date.', '这一天没有保存计划。') })
  if (!keys.size) return

  const table = section.createEl('table')
  const head = table.createEl('thead').createEl('tr')
  for (const label of [t('Module', '模块'), t('Actual / planned', '实际 / 计划'), t('Difference', '差额'), t('Pomodoros', '番茄数')]) {
    head.createEl('th', { text: label, attr: { scope: 'col' } })
  }
  const body = table.createEl('tbody')
  function metrics(row: HTMLElement, time: number, target: number | undefined, count: number, status: string) {
    const pair = target !== undefined ? actualTarget(time, target) : focusTime(time)
    row.createEl('td', { text: pair })
    if (!status && target) {
      const delta = time - target
      status = delta ? (delta > 0 ? '+' : '−') + focusTime(Math.abs(delta)) : t('On target', '已达标')
    }
    row.createEl('td', { text: status })
    row.createEl('td', { text: count + t(count === 1 ? ' pomodoro' : ' pomodoros', ' 个番茄') })
  }
  for (const key of keys) {
    const task = planned.get(key)
    const label = moduleLabel(app, key, task, records)
    const row = body.createEl('tr')
    const name = row.createEl('th', { attr: { scope: 'row' } })
    const stat = stats.get(key)
    if (stat) {
      const focusKey = 'history-module-' + JSON.stringify([day, key])
      const button = textButton(name, label, () => {
        const contributing = accountedSpans(records).filter(r => r.kind === 'focus' && focusModuleKey(r.source) === key)
        openRecords(app, label, contributing, day, state, () => {
          root.querySelector<HTMLElement>('[data-op-focus="' + CSS.escape(focusKey) + '"]')?.focus()
        }, locate, task)
      }, 'op-module-link')
      button.dataset.opFocus = focusKey
      button.setAttribute('aria-haspopup', 'dialog')
    } else name.setText(label)
    const reason = task && moduleCompletion(task, stats)
    if (reason) name.createSpan({ cls: 'op-plan-reason', text: reason === 'tasks' ? t('Tasks done', '任务全做完') : t('Budget used', '预算用完') })
    let status = ''
    if (!saved) status = t('No saved plan', '未保存计划')
    else if (!task) status = t('Unplanned', '计划外')
    else {
      const notes = []
      if (!stat) notes.push(t('No focus records', '暂无专注记录'))
      if (task.estimate === null) notes.push(t('No target', '未设目标'))
      status = notes.join(' · ')
    }
    metrics(row, stat?.time ?? 0, task?.estimate != null ? task.estimate * MINUTE : undefined, stat?.pomodoros ?? 0, status)
    if (task?.children?.length) {
      const cell = body.createEl('tr', { cls: 'op-history-task-details' }).createEl('td', { attr: { colspan: 4 } })
      renderHistoryTasks(cell, state, day, task, label)
    }
  }
  const footer = table.createEl('tfoot').createEl('tr')
  footer.createEl('th', { text: saved ? t('Module plan total', '模块计划合计') : t('Total', '合计'), attr: { scope: 'row' } })
  if (saved) {
    const { focus, target, pomodoros } = planProgress(saved, stats)
    metrics(footer, focus, target, pomodoros, target ? '' : t('No target', '未设目标'))
  } else {
    metrics(footer, totals.focus, undefined, totals.pomodoros, t('No saved plan', '未保存计划'))
  }
}
