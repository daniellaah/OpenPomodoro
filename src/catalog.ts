import { ACTIVITY_TYPES } from './activity-types.ts'
import { t } from './locale.ts'
import type { RecordKind, TimeRecord } from './model.ts'

// Obsidian supplies Lucide SVGs. Application code refers to actions or record semantics.
export const UI_ICONS = {
  expand: 'chevron-down', previous: 'chevron-left', next: 'chevron-right', calendar: 'calendar-days',
  later: ['notebook-pen', 'notebook'], complete: 'check', reorder: 'grip-vertical', remove: 'trash-2',
  folder: 'folder', file: 'file-text', subtract: 'minus', add: 'plus', start: 'play', edit: 'pencil', close: 'x',
}

// Persist only these stable keys. Retired activities stay in the registry with offered=false.
// Labels and Lucide identifiers belong here and can change without rewriting vault data.
export const CATEGORIES: Record<RecordKind, { name: string; icons: string[] }> = {
  focus: { name: t('Focus', '专注'), icons: ['timer', 'clock'] },
  break: { name: t('Break', '休息'), icons: ['coffee'] },
  other: { name: t('Other', '其他'), icons: ['shapes', 'circle'] },
}
export const GAP_ICONS = ['circle-dashed', 'circle']

export const RECORD_TYPES = ACTIVITY_TYPES.map(type => ({ ...type, name: t(...type.name) }))

const byId = new Map(RECORD_TYPES.map(type => [type.id, type]))

export const typeName = (id: string | null) => id === null ? '' : id === 'pomodoro' ? t('Pomodoro', '番茄专注') : byId.get(id)?.name ?? id

export function recordIcons(record: Pick<TimeRecord, 'kind' | 'type'>): string[] {
  const category = CATEGORIES[record.kind]
  return record.kind === 'other' && record.type ? [...(byId.get(record.type)?.icons ?? []), ...category.icons] : category.icons
}

export function activityNames(record: Pick<TimeRecord, 'type' | 'additionalTypes'>) {
  return [record.type, ...(record.additionalTypes ?? [])].map(typeName).join(t(', ', '、'))
}

/** What a record is called: its own words, else its type, else its kind. */
export function recordTitle(record: Pick<TimeRecord, 'kind' | 'type' | 'additionalTypes' | 'title' | 'activityName'>): string {
  if (record.activityName) return record.activityName
  if (record.title) return record.title
  return activityNames(record) || CATEGORIES[record.kind].name
}
