/** Stable storage IDs shared by the planner model and the localized activity picker. */
export const ACTIVITY_TYPES: { id: string; name: [string, string]; icons: string[]; offered?: boolean }[] = [
  { id: 'meal', name: ['Meal', '吃饭'], icons: ['utensils'] },
  { id: 'poop', name: ['Restroom', '上厕所'], icons: ['toilet', 'bath'] },
  { id: 'rest', name: ['Rest', '小憩'], icons: ['eye-closed', 'eye-off'] },
  { id: 'distracted', name: ['Distracted', '分心'], icons: ['smartphone'] },
  { id: 'walk', name: ['Walk', '散步'], icons: ['footprints'] },
  { id: 'exercise', name: ['Exercise', '运动'], icons: ['dumbbell'] },
  { id: 'wash-up', name: ['Wash up', '洗漱'], icons: ['droplets'] },
  { id: 'shower', name: ['Shower', '淋浴'], icons: ['shower-head', 'droplet'] },
  { id: 'sleep', name: ['Sleep', '睡眠'], icons: ['moon'] },
  { id: 'nap', name: ['Nap', '午睡'], icons: ['bed-double', 'bed'] },
  { id: 'cooking', name: ['Cooking', '做饭'], icons: ['cooking-pot', 'chef-hat'] },
  { id: 'chores', name: ['Chores', '家务'], icons: ['washing-machine', 'home'] },
  { id: 'errand', name: ['Errand', '办事'], icons: ['shopping-cart'] },
  { id: 'commute', name: ['Commute', '通勤'], icons: ['car'] },
  { id: 'call', name: ['Call', '通话'], icons: ['phone'] },
  { id: 'chat', name: ['Chat', '聊天'], icons: ['messages-square', 'message-circle'] },
  { id: 'family', name: ['Family', '家庭'], icons: ['users'] },
  { id: 'pet', name: ['Pet', '宠物'], icons: ['dog', 'paw-print'] },
  { id: 'health', name: ['Health', '健康'], icons: ['pill', 'heart-pulse'] },
  { id: 'work', name: ['Work', '工作'], icons: ['briefcase'] },
  { id: 'reading', name: ['Reading', '阅读'], icons: ['book-open'] },
  { id: 'music', name: ['Music', '音乐'], icons: ['headphones'] },
  { id: 'video', name: ['Video', '视频'], icons: ['tv'] },
  { id: 'game', name: ['Game', '游戏'], icons: ['gamepad-2', 'gamepad'] },
  { id: 'other', name: ['Other', '其他'], icons: ['shapes', 'circle'] },
]

/** Ordered choices for appending an activity to a multi-activity record. */
export const COMMON_ACTIVITIES = ['wash-up', 'meal', 'poop', 'chores', 'commute', 'exercise', 'rest', 'chat', 'distracted'] as const

const gapLabels = new Set(ACTIVITY_TYPES.filter(type => type.offered !== false && type.id !== 'sleep' && type.id !== 'other').map(type => type.id))

export function isGapLabel(id: unknown): id is string {
  return typeof id === 'string' && gapLabels.has(id)
}

export const MAX_GAP_LABELS = 3
