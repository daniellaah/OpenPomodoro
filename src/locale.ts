import { getLanguage } from 'obsidian'

export const locale = typeof getLanguage === 'function' ? getLanguage() : document.documentElement.lang || navigator.language
export const chinese = /^zh/i.test(locale)
export const t = (english: string, chineseText: string) => chinese ? chineseText : english

export const longDay = new Intl.DateTimeFormat(locale, { year: 'numeric', weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
const shortDay = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
export const dayText = (day: string, format = shortDay) => format.format(new Date(day + 'T00:00:00Z'))

/** Model errors are stable English so stored data and tests are independent of the UI language. */
const errors: Record<string, string> = {
  'Choose a task from the plan for this date.': '请选择当天计划中的任务。',
  'Choose a module from the plan for this date.': '请选择当天计划中的模块。',
  'Enter a specific task for each Other item.': '请为每个「其他」填写具体任务。',
  'This plan day is locked.': '当天计划已截止，记录已锁定。',
  'This record changed. Reopen the editor.': '这条记录已更改，请重新打开编辑器。',
  'This gap has changed. Select it again on the timeline.': '空档已变更，请在时间线上重新选择。',
  'Select a record adjacent to this gap.': '请选择与空档相邻的记录。',
  'Keep the entry within the selected gap.': '请将起止时间设在所选空档内。',
  'The plan changed. Reload the draft.': '计划已变化，请重新载入草稿。',
  'Folder rename conflicts with an existing plan module. Saved paths were kept.': '目录重命名与已有计划模块冲突，已保留原路径。',
  'Choose unique modules and valid minute targets.': '请检查重复的模块目录和目标时长。',
  'Enter a thought of 1–300 characters.': '请填写 1 至 300 字的想法。',
  'Enter a thought.': '请填写稍后处理的想法。',
  'This note has changed.': '这条速记已更改。',
  'Enter both a start and an end time.': '请填写开始和结束时间。',
  'End no later than the next focus start.': '结束时间不能晚于次日的专注开始时间。',
  'Choose a later deadline no later than the next focus start.': '请延长到更晚的时间，最晚可到下次专注开始时。',
  'The deadline changed. Reopen the time picker.': '截止时间或计划已变更，请重新选择时间。',
  'The next focus start overlaps the extended deadline.': '下次专注开始时间与本次延长冲突。',
  'The end time must be later than the start time and before 23:59.': '结束时间必须晚于开始时间, 并且早于 23:59',
  'Enter a time as HH:MM.': '请按 HH:MM 填写时间。',
  'Choose what kind of time this was.': '请选择时间类别。',
  'This break was already started.': '这次休息已经开始。',
  'This focus was already started.': '这次专注已经开始。',
  'This task was already added.': '此任务已添加。',
  'This record was already added.': '此记录已添加。',
  'Sleep is already recorded for this day.': '当天已有睡眠记录。',
  'Choose a wake time on the selected date.': '请选择当天的起床时间。',
  'The end time must be after the start time.': '结束时间须晚于开始时间。',
  'Enter a valid date and time.': '请输入有效的日期和时间。',
  'That local time does not exist on this day. Choose another time.': '当天没有这个本地时间，请另选时间。',
  'A record cannot end in the future.': '结束时间不能晚于现在。',
  'That time overlaps the running timer.': '此时段与正在进行的计时重叠。',
  'End the running timer before changing when a day starts.': '请先结束当前计时，再更改日界或时区。',
  'Say what this time was, or choose a type.': '请填写说明或选择活动类型。',
  'Choose a valid plan date.': '请选择有效的计划日期。',
  'Choose a task that is still open.': '请选择尚未完成的任务。',
  'That task is no longer available.': '此任务已不存在。',
  'This task is no longer available.': '此任务已不存在。',
  'This record is no longer available.': '此记录已不存在。',
  'End the current focus before starting another.': '请先结束当前专注，再开始下一次。',
  'End the current focus before starting a break.': '请先结束当前专注，再开始休息。',
  'There is no extra focus time to add yet.': '本次专注还未超时。',
  'That overtime is no longer available.': '本次超时已处理。',
  'OpenPomodoro could not read the timer saved on this device.': '无法读取保存在此设备上的计时器。',
  'OpenPomodoro data could not be read. Keep a copy of data.json before restoring it.': '无法读取计划数据。请先备份 data.json，再恢复可用版本。',
  'OpenPomodoro data contains two entries with the same ID.': '计划数据中有重复的记录标识，请检查备份。',
  'OpenPomodoro could not read data.json. Keep a copy before restoring it.': '无法读取 data.json。请在恢复前保留一份副本。',
  'OpenPomodoro could not reload data.json. Your current plan is still open. Check the file and retry the reload.': '无法重新读取 data.json。请检查文件并重试，当前已打开的计划仍可查看。',
}

const durationErrors: Record<string, string> = {
  'Choose a break of 5 to 60 minutes in five-minute steps.': t('Choose a break from 5m to 60m in 5m steps.', '休息时长可选 5m 至 60m，每档 5m。'),
  'Choose a focus of 25 to 60 minutes.': t('Choose a focus from 25m to 60m.', '请选择 25m 至 60m 的专注时长。'),
  'Focus for at least 15 minutes before recording. To end earlier, choose Discard.': t('Focus for at least 15m before recording. To end earlier, choose Discard.', '满 15m 即可记录，提前结束可选择「放弃本次」。'),
  'Enter a length of 1 to 1,440 minutes.': t('Enter a length from 1m to 1,440m.', '请输入 1m 至 1440m 之间的整数时长。'),
  'Enter a whole target of 0 to 1,440 minutes.': t('Enter a whole number from 0m to 1,440m.', '目标时长须为 0m 至 1440m 之间的整数。'),
  'A record must last at least one minute.': t('A record must last at least 1m.', '记录至少需要 1m。'),
  'A record can be at most 24 hours long.': t('A record can be at most 24h long.', '单条记录最长 24h。'),
}

export function errorText(message: string) {
  if (durationErrors[message]) return durationErrors[message]
  const focus = /^This focus is long enough to count\. Choose “Record (\d+) min & rest”\.$/.exec(message)
  if (focus) return t(`This focus is long enough to count. Choose “Record ${focus[1]}m & rest”.`,
    `本次专注已满 15m，请选择「记录 ${focus[1]}m 并休息」。`)
  if (!chinese) return message
  if (errors[message]) return errors[message]
  const overlap = /^That time overlaps the record from (.+) to (.+)\.$/.exec(message)
  if (overlap) return '此时段与已有记录 ' + overlap[1] + '–' + overlap[2] + ' 重叠。'
  const limit = message.match(/([0-9]+) characters\.$/)
  if (limit) {
    if (message.startsWith('Keep the task title')) return '任务标题最多 ' + limit[1] + ' 个字符。'
    if (message.startsWith('Keep the notes')) return '备注最多 ' + limit[1] + ' 个字符。'
    if (message.startsWith('Say what this focus')) return '请填写本次专注的内容，最多 ' + limit[1] + ' 个字符。'
  }
  const hour = message.match(/[0-9]{2}:[0-9]{2}/)?.[0]
  if (hour && message.startsWith('Focus starts at')) return '专注时段从 ' + hour + ' 开始。'
  if (hour && message.startsWith('Focus ended at')) return '今日专注已于 ' + hour + ' 截止。'
  if (hour && message.startsWith('Choose a focus that')) return '请选择能在 ' + hour + ' 前完成的专注时长。'
  return message
}
