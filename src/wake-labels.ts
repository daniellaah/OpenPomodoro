import { t } from './locale.ts'
import { dayClock, minutesText } from './ui.ts'
import type { Settings } from './model.ts'
import { wakeGap, type DayShape } from './day-shape.ts'

export const durationText = (ms: number) => ms === 0 ? t('0m', '0分钟') : minutesText(ms).replace('小时 ', '小时')

export function wakeLabels(shape: DayShape, day: string, settings: Settings, now: number, locked: boolean) {
  const gap = wakeGap(shape, now)
  const clock = (time: number) => dayClock(time, day, settings)
  const range = (from: number, to: number) => t(' (', '（') + clock(from) + '–' + clock(to) + t(')', '）')
  const sleep = shape.sleep
  const sleepText = sleep ? durationText(sleep.end - sleep.start) + range(sleep.start, sleep.end) : ''
  let value: string, description: string
  switch (gap.kind) {
    case 'missing':
      value = locked ? t('Last night’s sleep · Not filled in · Locked', '昨晚睡眠 · 待填写 · 已锁定') : t('Log sleep to view', '填写睡眠后可查看')
      description = locked ? t('Sleep not recorded. Plan locked.', '未记录睡眠，当天计划已锁定') : t('Sleep not recorded', '未记录睡眠')
      break
    case 'before':
      value = t('— (Focused before waking, first at ', '—（起床前已专注，首个 ') + clock(gap.first) + t(')', '）')
      description = t('Wake ', '起床 ') + clock(gap.wake) + ' · ' + value
      break
    case 'none':
      value = t('— (No focus this day)', '—（当天无专注）')
      description = t('Wake ', '起床 ') + clock(gap.wake) + ' · ' + value
      break
    case 'fixed':
      value = gap.duration ? durationText(gap.duration) + range(gap.wake, gap.end)
        : durationText(0) + t(' (Wake and first focus at ', '（起床与首个专注均为 ') + clock(gap.wake) + t(')', '）')
      description = t('Wake ', '起床 ') + clock(gap.wake) + t(', first focus ', '，首个专注 ') + clock(gap.end) + t(', interval ', '，间隔 ') + durationText(gap.duration)
      break
    case 'ongoing':
      value = t('Elapsed ', '已 ') + durationText(gap.duration) + t(' · In progress', ' · 进行中') + range(gap.wake, gap.end)
      description = t('Wake ', '起床 ') + clock(gap.wake) + t(', now ', '，现在 ') + clock(gap.end) + t(', no focus yet · ', '，尚未开始专注 · ') + value
  }
  // Keep the clock ranges in chart descriptions; the legend only needs the duration.
  const detailValue = gap.kind === 'fixed' ? durationText(gap.duration)
    : gap.kind === 'ongoing' ? t('Elapsed ', '已 ') + durationText(gap.duration) + t(' · In progress', ' · 进行中') : value
  return { gap, sleepText, value, detailValue, description }
}
