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

export const RECORD_TYPES: { id: string; name: string; icons: string[]; offered?: boolean; quick?: boolean }[] = [
  { id: 'meal', quick: true, name: t('Meal', '吃饭'), icons: ['utensils'] },
  { id: 'poop', quick: true, name: t('Poop', '如厕'), icons: ['toilet', 'bath'] },
  { id: 'rest', quick: true, name: t('Rest', '小憩'), icons: ['eye-closed', 'eye-off'] },
  { id: 'distracted', quick: true, name: t('Distracted', '分心'), icons: ['smartphone'] },
  { id: 'walk', name: t('Walk', '散步'), icons: ['footprints'] },
  { id: 'exercise', name: t('Exercise', '运动'), icons: ['dumbbell'] },
  { id: 'wash-up', quick: true, name: t('Wash up', '洗漱'), icons: ['droplets'] },
  { id: 'shower', name: t('Shower', '淋浴'), icons: ['shower-head', 'droplet'] },
  { id: 'sleep', name: t('Sleep', '睡眠'), icons: ['moon'] },
  { id: 'nap', name: t('Nap', '午睡'), icons: ['bed-double', 'bed'] },
  { id: 'cooking', name: t('Cooking', '做饭'), icons: ['cooking-pot', 'chef-hat'] },
  { id: 'chores', name: t('Chores', '家务'), icons: ['washing-machine', 'home'] },
  { id: 'errand', name: t('Errand', '办事'), icons: ['shopping-cart'] },
  { id: 'commute', name: t('Commute', '通勤'), icons: ['car'] },
  { id: 'call', name: t('Call', '通话'), icons: ['phone'] },
  { id: 'chat', name: t('Chat', '聊天'), icons: ['messages-square', 'message-circle'] },
  { id: 'family', name: t('Family', '家庭'), icons: ['users'] },
  { id: 'pet', name: t('Pet', '宠物'), icons: ['dog', 'paw-print'] },
  { id: 'health', name: t('Health', '健康'), icons: ['pill', 'heart-pulse'] },
  { id: 'work', name: t('Work', '工作'), icons: ['briefcase'] },
  { id: 'reading', name: t('Reading', '阅读'), icons: ['book-open'] },
  { id: 'music', name: t('Music', '音乐'), icons: ['headphones'] },
  { id: 'video', name: t('Video', '视频'), icons: ['tv'] },
  { id: 'game', name: t('Game', '游戏'), icons: ['gamepad-2', 'gamepad'] },
  { id: 'other', name: CATEGORIES.other.name, icons: CATEGORIES.other.icons },
]

export const QUICK_TYPES = RECORD_TYPES.filter(type => type.quick && type.offered !== false).map(type => type.id)

const byId = new Map(RECORD_TYPES.map(type => [type.id, type]))

export const typeName = (id: string | null) => id === null ? '' : id === 'pomodoro' ? t('Pomodoro', '番茄专注') : byId.get(id)?.name ?? id

export function recordIcons(record: Pick<TimeRecord, 'kind' | 'type'>): string[] {
  const category = CATEGORIES[record.kind]
  return record.kind === 'other' && record.type ? [...(byId.get(record.type)?.icons ?? []), ...category.icons] : category.icons
}

/** What a record is called: its own words, else its type, else its kind. */
export function recordTitle(record: Pick<TimeRecord, 'kind' | 'type' | 'title' | 'activityName'>): string {
  if (record.activityName) return record.activityName
  if (record.title) return record.title
  return typeName(record.type) || CATEGORIES[record.kind].name
}
