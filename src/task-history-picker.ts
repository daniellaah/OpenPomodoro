import { clippedTip, pathTip, planTip } from './plan-tooltip.ts'
import { Modal, type App } from 'obsidian'
import { dayText, t } from './locale.ts'
import { shiftDay } from './model.ts'
import { type HistoryItem, searchHistory } from './task-history.ts'
import { textButton } from './ui.ts'

export function dateLabel(day: string, today: string) {
  if (day === shiftDay(today, -1)) return t('Yesterday', '昨天')
  if (day === shiftDay(today, -2)) return t('Two days ago', '前天')
  return day.slice(0, 4) === today.slice(0, 4) ? dayText(day) : day
}

function title(parent: HTMLElement, { task }: HistoryItem) {
  const label = parent.createSpan({ cls: 'op-history-task-title', text: task.title })
  if (task.path) {
    label.createEl('small', { text: task.path })
    pathTip(label, task.path)
  } else clippedTip(label)
}

export function historyPicker(app: App, name: string, day: string, items: HistoryItem[],
  apply: (items: HistoryItem[]) => Promise<boolean>) {
  const modal = new Modal(app)
  modal.setTitle(t('Task history · ', '历史任务 · ') + name)
  const body = modal.contentEl
  body.addClass('op-task-history')
  const placeholder = t('Search all past tasks', '搜索全部历史任务')
  const search = body.createEl('input', { type: 'search', placeholder })
  planTip(search, placeholder)
  const list = body.createDiv({ cls: 'op-history-choices' })
  const error = body.createDiv({ attr: { role: 'alert' } })
  const actions = body.createDiv({ cls: 'modal-button-container' })
  const chosen = new Set<HistoryItem>()
  let all = false, pending = false
  const submit = async () => {
    if (pending || !chosen.size) return
    pending = true
    save.disabled = true
    list.inert = search.disabled = true
    if (await apply(items.filter(item => chosen.has(item)))) { modal.close(); return }
    pending = false
    list.inert = search.disabled = save.disabled = false
    error.setText(t('Could not add tasks. Check the plan and reopen history.', '未能添加任务，请检查计划后重新打开历史任务。'))
  }
  textButton(actions, t('Cancel', '取消'), () => modal.close())
  const save = textButton(actions, '', () => void submit(), 'mod-cta')
  const count = () => {
    save.disabled = !chosen.size
    save.setText(t('Add to today', '添加到今天') + ' (' + chosen.size + ')')
  }
  const render = () => {
    list.empty()
    const cutoff = shiftDay(day, -7)
    const filtered = searchHistory(items, search.value)
    const recent = all || search.value.trim() ? filtered : filtered.filter(item => item.day >= cutoff)
    const groups = new Map<string, HistoryItem[]>()
    for (const item of recent) {
      if (!groups.has(item.day)) groups.set(item.day, [])
      groups.get(item.day)!.push(item)
    }
    for (const [date, group] of groups) {
      const heading = list.createDiv({ cls: 'op-history-day' })
      heading.createEl('strong', { text: dateLabel(date, day) })
      const enabled = group.filter(item => !item.status)
      const boxes = new Map<HistoryItem, HTMLInputElement>()
      const update = () => {
        const full = enabled.every(item => chosen.has(item))
        toggle.setText(full ? t('Deselect all', '取消全选') : t('Select all', '全选'))
        count()
      }
      const toggle = textButton(heading, '', () => {
        const full = enabled.every(item => chosen.has(item))
        for (const item of enabled) {
          if (full) chosen.delete(item)
          else chosen.add(item)
          boxes.get(item)!.checked = !full
        }
        update()
      })
      toggle.hidden = !enabled.length
      for (const item of group) {
        const line = list.createEl('label', { cls: 'op-history-choice' })
        const box = line.createEl('input', { type: 'checkbox' })
        boxes.set(item, box)
        box.checked = item.status === 'planned' || chosen.has(item)
        box.disabled = !!item.status
        box.onchange = () => {
          if (box.checked) chosen.add(item)
          else chosen.delete(item)
          update()
        }
        title(line, item)
        const status = item.status === 'planned' ? t('In today’s plan', '已在今日')
          : item.status === 'missing' ? t('Path unavailable', '路径不可用')
          : item.task.done ? t('Completed', '已完成') : t('Unfinished', '未完成')
        line.createEl('small', { text: status + (item.uses > 1 ? ' · ×' + item.uses : '') })
      }
      update()
    }
    if (!recent.length) list.createEl('p', { text: t('No matching tasks', '没有匹配的任务') })
    if (recent.length < filtered.length)
      textButton(list, t('Show older tasks', '显示更早的任务'), () => { all = true; render() })
    count()
  }
  body.onkeydown = event => {
    if (!event.isComposing && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void submit()
    }
  }
  search.oninput = render
  render()
  modal.open()
  search.focus()
  return modal
}
