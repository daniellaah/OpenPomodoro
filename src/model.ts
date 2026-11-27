export type Task = {
  id: string
  title: string
  note: string | null
  day: string | null
  estimate: number | null
  completedAt: number | null
}

type FocusTimer = {
  kind: 'focus'
  id: string
  taskId: string
  title: string
  startedAt: number
  endsAt: number
}

type BreakTimer = {
  kind: 'break'
  id: string
  minutes: number
  startedAt: number
  endsAt: number
}

export type Timer = FocusTimer | BreakTimer
export type Session = (FocusTimer | BreakTimer) & { endedAt: number }

export type Plan = {
  version: 1
  tasks: Task[]
  sessions: Session[]
  timer: Timer | null
  breakReady: number | null
}

export type TaskInput = Pick<Task, 'title' | 'note' | 'day' | 'estimate'>

export type Action =
  | ({ type: 'add'; id: string } & TaskInput)
  | ({ type: 'edit'; id: string } & TaskInput)
  | { type: 'toggle' | 'postpone'; id: string }
  | { type: 'move'; id: string; direction: -1 | 1 }
  | { type: 'rename-note'; from: string; to: string }
  | { type: 'start-focus'; taskId: string; id: string; minutes: number }
  | { type: 'start-break'; id: string }
  | { type: 'skip-break' }
  | { type: 'finish-focus' | 'discard-focus' | 'end-break'; id: string }

const MINUTE = 60_000
export const EARLY_FINISH_MS = 15 * MINUTE
export const FOCUS_DURATIONS = [25, 30, 35, 40, 45, 50, 55, 60] as const

const losAngeles = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23',
})

export function workDay(now: number): string {
  const parts = Object.fromEntries(losAngeles.formatToParts(now).map(({ type, value }) => [type, Number(value)]))
  const offset = parts.hour < 4 ? 1 : 0
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day - offset)).toISOString().slice(0, 10)
}

export function emptyPlan(): Plan {
  return { version: 1, tasks: [], sessions: [], timer: null, breakReady: null }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
}

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

function isEstimate(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1440
}

function isFocusDuration(value: unknown): value is number {
  return FOCUS_DURATIONS.some(minutes => minutes === value)
}

function isBreakDuration(value: unknown): value is number {
  return value === 5 || value === 15
}

function isTimer(value: unknown): value is Timer {
  if (!isObject(value) || !isText(value.id) || !isTime(value.startedAt) || !isTime(value.endsAt)) return false
  const minutes = (value.endsAt - value.startedAt) / MINUTE
  if (value.kind === 'focus') return isText(value.taskId) && isText(value.title) && isFocusDuration(minutes)
  return value.kind === 'break' && isBreakDuration(value.minutes) && minutes === value.minutes
}

function isSession(value: unknown): value is Session {
  if (!isObject(value) || !isTime(value.endedAt)) return false
  const endedAt = value.endedAt
  if (!isTimer(value)) return false
  const elapsed = endedAt - value.startedAt
  return elapsed >= (value.kind === 'focus' ? EARLY_FINISH_MS : 0) && endedAt <= value.endsAt
}

function isTask(value: unknown): value is Task {
  return isObject(value) && isText(value.id) && isText(value.title)
    && (value.note === null || isText(value.note)) && (value.day === null || isDay(value.day))
    && (value.estimate === null || isEstimate(value.estimate))
    && (value.completedAt === null || isTime(value.completedAt))
}

export function readPlan(value: unknown): Plan {
  if (value === null || value === undefined) return emptyPlan()
  if (!isObject(value) || value.version !== 1
      || !Array.isArray(value.tasks) || !value.tasks.every(isTask)
      || !Array.isArray(value.sessions) || !value.sessions.every(isSession)
      || (value.timer !== null && !isTimer(value.timer))
      || (value.breakReady !== null && !isBreakDuration(value.breakReady))) {
    throw new Error('OpenPomodoro data could not be read. Keep a copy of data.json before restoring it.')
  }
  const taskIds = new Set(value.tasks.map(task => task.id))
  const sessionIds = new Set(value.sessions.map(session => session.id))
  if (taskIds.size !== value.tasks.length || sessionIds.size !== value.sessions.length
      || value.sessions.some(item => item.kind === 'focus' && !taskIds.has(item.taskId))
      || (value.timer && (sessionIds.has(value.timer.id) || value.breakReady !== null))
      || (value.timer?.kind === 'focus' && !taskIds.has(value.timer.taskId))) {
    throw new Error('OpenPomodoro data contains conflicting task or timer records.')
  }
  return { version: 1, tasks: value.tasks, sessions: value.sessions, timer: value.timer, breakReady: value.breakReady }
}

export type TaskGroup = 'today' | 'later' | 'done'

export function taskGroup(task: Task, day: string): TaskGroup {
  if (task.completedAt !== null) return 'done'
  return task.day && task.day <= day ? 'today' : 'later'
}

export function focusByTask(sessions: Session[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const session of sessions) {
    if (session.kind !== 'focus') continue
    totals.set(session.taskId, (totals.get(session.taskId) ?? 0) + session.endedAt - session.startedAt)
  }
  return totals
}

function nextBreak(sessions: Session[], focus: FocusTimer): number {
  const day = workDay(focus.startedAt)
  let cursor = focus.startedAt
  let count = 1
  for (let index = sessions.length - 1; index >= 0; index -= 1) {
    const session = sessions[index]
    if (session.kind !== 'focus') continue
    if (workDay(session.startedAt) !== day || cursor - session.endedAt >= 15 * MINUTE) break
    cursor = session.startedAt
    count += 1
    if (count >= 3) return 15
  }
  return 5
}

function settle(state: Plan, timer: Timer, endedAt: number): Plan {
  return {
    ...state,
    timer: null,
    sessions: [...state.sessions, { ...timer, endedAt }],
    breakReady: timer.kind === 'focus' ? nextBreak(state.sessions, timer) : null,
  }
}

export function advance(state: Plan, now: number): Plan {
  const timer = state.timer
  if (!timer || now < timer.endsAt) return state
  return settle(state, timer, timer.endsAt)
}

function taskInput(value: TaskInput): TaskInput {
  const title = value.title.trim()
  if (!title || title.length > 160) throw new Error('Enter a task title of 1 to 160 characters.')
  if (value.estimate !== null && !isEstimate(value.estimate)) throw new Error('Enter a whole estimate of 1 to 1,440 minutes.')
  if (value.day !== null && !isDay(value.day)) throw new Error('Choose a valid plan date.')
  return { title, estimate: value.estimate, day: value.day, note: value.note?.trim() || null }
}

function changeTask(state: Plan, id: string, fn: (task: Task) => Task): Plan {
  if (!state.tasks.some(task => task.id === id)) throw new Error('This task is no longer available.')
  return { ...state, tasks: state.tasks.map(task => task.id === id ? fn(task) : task) }
}

function renameNote(state: Plan, from: string, to: string): Plan {
  const tasks = state.tasks.map(task => {
    if (task.note === from) return { ...task, note: to }
    if (task.note?.startsWith(from + '/')) return { ...task, note: to + task.note.slice(from.length) }
    return task
  })
  return tasks.some((task, index) => task !== state.tasks[index]) ? { ...state, tasks } : state
}

export function reduce(state: Plan, action: Action, now: number): Plan {
  const timer = state.timer
  const today = workDay(now)
  switch (action.type) {
    case 'add':
      if (state.tasks.some(task => task.id === action.id)) throw new Error('This task was already added.')
      return { ...state, tasks: [...state.tasks, { ...taskInput(action), id: action.id, completedAt: null }] }
    case 'edit':
      return changeTask(state, action.id, task => ({ ...task, ...taskInput(action) }))
    case 'toggle':
      return changeTask(state, action.id, task => ({ ...task, completedAt: task.completedAt === null ? now : null }))
    case 'postpone':
      return changeTask(state, action.id, task => ({
        ...task, day: taskGroup(task, today) === 'today' ? null : today,
      }))
    case 'move': {
      const index = state.tasks.findIndex(task => task.id === action.id)
      if (index < 0) throw new Error('This task is no longer available.')
      const group = taskGroup(state.tasks[index], today)
      const positions = state.tasks.flatMap((task, position) => taskGroup(task, today) === group ? [position] : [])
      const other = positions[positions.indexOf(index) + action.direction]
      if (other === undefined) return state
      const tasks = [...state.tasks]
      tasks[index] = state.tasks[other]
      tasks[other] = state.tasks[index]
      return { ...state, tasks }
    }
    case 'rename-note':
      return renameNote(state, action.from, action.to)
    case 'start-focus': {
      if (timer || state.breakReady !== null) throw new Error('Finish the current focus or break first.')
      if (!isFocusDuration(action.minutes)) throw new Error('Choose a focus duration from 25 to 60 minutes.')
      const task = state.tasks.find(item => item.id === action.taskId && taskGroup(item, today) === 'today')
      if (!task) throw new Error('Choose an open task planned for today.')
      return {
        ...state,
        timer: { kind: 'focus', id: action.id, taskId: task.id, title: task.title, startedAt: now, endsAt: now + action.minutes * MINUTE },
      }
    }
    case 'start-break': {
      const minutes = state.breakReady
      if (timer || minutes === null) throw new Error('There is no break ready to start.')
      return { ...state, breakReady: null, timer: { kind: 'break', id: action.id, minutes, startedAt: now, endsAt: now + minutes * MINUTE } }
    }
    case 'skip-break':
      return timer || state.breakReady === null ? state : { ...state, breakReady: null }
    case 'finish-focus':
      if (timer?.kind !== 'focus' || timer.id !== action.id) return state
      if (now - timer.startedAt < EARLY_FINISH_MS) throw new Error('Focus for at least 15 minutes before ending early.')
      return settle(state, timer, now)
    case 'discard-focus':
      if (timer?.kind !== 'focus' || timer.id !== action.id) return state
      if (now - timer.startedAt >= EARLY_FINISH_MS) throw new Error('Use Finish early to record this focus session.')
      return { ...state, timer: null }
    case 'end-break':
      return timer?.kind === 'break' && timer.id === action.id ? settle(state, timer, Math.max(now, timer.startedAt)) : state
  }
}
