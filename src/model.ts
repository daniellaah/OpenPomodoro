import { moveContent, validContent } from './task-content.ts'
/** The planner's rules, with no Obsidian in them: what a day is, what a timer means at a moment, and every change
 *  a user can make. `reduce` answers with the next state or throws the sentence the user is shown. */

import { completionTimes, type ReopenTask, withSubtasks, legacyPath, noteBase, specificTask, groupRows, markPlanTask, restoreRow, bindSessionTask, addRecordTasksToPlan, assignmentKey, sameAssignment, syncAssignmentTitle, planAssignments, taskForPath, sessionFile, type PlanTask, type TaskAssignment } from './plan-list.ts'
import { matchingModule, mergeChecklists } from './task-history.ts'
import { isGapLabel } from './activity-types.ts'

export const MINUTE = 60_000
export const SHORT_GAP_MS = 5 * MINUTE
export const HOUR = 60 * MINUTE
export const MAX_RECORD_MS = 24 * HOUR
/** A focus shorter than this is given up and leaves no record; from here on it can be stopped and counts. */
export const EARLY_FINISH_MS = 15 * MINUTE
/** A break nobody ended keeps counting this long past its deadline, then stands as ended there. */
export const BREAK_GRACE_MS = 15 * MINUTE
/** This much time away from focus begins a fresh cycle of short breaks. */
export const CYCLE_RESET_MS = 10 * MINUTE
export const FOCUS_OPTIONS = [25, 30, 35, 40, 45, 50, 55, 60]
export const BREAK_OPTIONS = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]
export const TITLE_LIMIT = 160
export const NOTES_LIMIT = 500
export const LATER_TEXT_LIMIT = 300

export type Settings = {
  /** Last processed plan day. Absent when automatic carry is disabled. */
  carryDay?: string
  autoBreakShortGaps?: boolean
  reflectionPrompt?: string
  gapLabelDefaults?: string[]
  hiddenModuleNames?: string[]
  /** Minutes the dial offers first. */
  focusMinutes: number
  shortBreak: number
  longBreak: number
  /** The break after every this many pomodoros in a row is the long one. */
  longBreakEvery: number
  /** Retained to interpret older settings during migration. */
  dayStartHour: number
  /** An IANA time zone, or '' for the computer's own. */
  timeZone: string
  bestAlignment: 'clock' | 'wake'
  notifications: boolean
}

export function gapLabelDefaults(settings: Settings): string[] {
  return settings.gapLabelDefaults ?? ['wash-up', 'meal', 'commute']
}

export const DEFAULT_SETTINGS: Settings = {
  focusMinutes: 25, shortBreak: 5, longBreak: 15, longBreakEvery: 3, dayStartHour: 4,
  timeZone: '', notifications: true, bestAlignment: 'clock',
}

export type Task = {
  children?: PlanTask[]
  id: string
  title: string
  /** Vault folder used as the category, independent of the optional concrete task. */
  folder: string | null
  /** Vault path of a linked note or folder. */
  note: string | null
  /** The planner day it is planned for; null keeps it in Later. */
  day: string | null
  /** Target minutes. */
  estimate: number | null
  completedAt: number | null
}

export function categoryName(task: Pick<Task, 'folder'>): string {
  if (task.folder === '/') return 'Vault root'
  return task.folder?.split('/').at(-1) || 'Other'
}

export { specificTask }

export function taskName(task: Pick<Task, 'title' | 'note' | 'folder'>): string {
  return specificTask(task) || categoryName(task)
}

export type RecordLink = { path: string } | { url: string }
export type RecordKind = 'focus' | 'break' | 'other'
export type RecordTask = { title: string; note: string | null; comment?: string }

export const recordLinkValue = (link: RecordLink) => 'path' in link ? link.path : link.url

export function recordLinkedItems(record: Pick<TimeRecord, 'note' | 'additionalTasks' | 'links'>) {
  const items = new Map<string, RecordLink>()
  if (record.note) items.set(record.note, { path: record.note })
  for (const task of record.additionalTasks ?? []) {
    if (task.note) items.set(task.note, { path: task.note })
  }
  for (const link of record.links ?? []) items.set(recordLinkValue(link), link)
  return items
}

/** A completed interval. Timer and imported endpoints can include milliseconds. */
export type TimeRecord = {
  /** Legacy marker on automatically recorded breaks. Cleared when editing an older record. */
  autoGapBreak?: true
  /** Tasks worked on in this focus. A unique matching file and plan task share a single entry. */
  tasks?: TaskAssignment[]
  /** Persisted owner. Legacy imports acquire it when loaded. */
  planDay?: string
  id: string
  kind: RecordKind
  /** What was done, from RECORD_TYPES; null when the words or the task say it. */
  type: string | null
  /** Other-time activities following the first one in type, in selection order. */
  additionalTypes?: string[]
  /** Named, folderless focus category. Older Other-time records can also have a display name. */
  activityName?: string
  title: string
  /** Owning daily module row. Individual task identities live in tasks. */
  taskId: string | null
  /** Historical primary task file. Current file bindings live in tasks. */
  note?: string | null
  /** Focus attribution at capture. Absent on older records, null means Other. */
  folder?: string | null
  /** Remark for the session. Per-task notes live on the individual assignments. */
  comment?: string
  /** Historical extra task rows. Current focus sessions write only tasks. */
  additionalTasks?: RecordTask[]
  links?: RecordLink[]
  start: number
  end: number
  /** A deadline shortened this focus before the early-finish threshold. */
  partial?: true
  /** Minutes the timer was set to; null for a record the user wrote. */
  planned: number | null
}

export type FocusTimer = { tasks?: TaskAssignment[]; turnId?: string; links?: RecordLink[]; planDay?: string; activityName?: string; folder?: string | null; kind: 'focus'; id: string; taskId: string | null; note?: string | null; title: string; startedAt: number; planned: number }
export type BreakTimer = { planDay?: string; kind: 'break'; id: string; startedAt: number; planned: number }
export type Timer = FocusTimer | BreakTimer

export type LaterNote = { id: string; text: string; state: 'open' | 'done' | 'dropped' }
export type LaterTransfer = { note: LaterNote; moduleId: string; restoreAt?: number }
type DayPlans = Record<string, Task[]>
export type FocusHours = { start: string; end: string; nextDay?: true }
type Extension = { until: number; finished?: true }
type FocusHoursChange = { from: string; hours: FocusHours | null; timeZone: string }
export type Plan = {
  version: 11
  turn?: { day: string; holder: string; id: string; elapsed: number; rotatedFrom?: string }
  unavailableModules?: { day: string; ids: string[] }
  /** Most recent first. Each setting applies until the next change, including days the vault was closed. */
  focusHoursChanges: FocusHoursChange[]
  /** Untouched rollovers still follow defaults, including dates ahead after travel. */
  automaticDays?: string[]
  /** Checklist IDs already present before editing an earlier day after travelling west. */
  carryBaseline?: Record<string, string[]>
  days: DayPlans
  stops: Record<string, number>
  /** One-off decisions are absolute instants. Keep them for historical locks and day ownership. */
  extensions?: Record<string, Extension>
  defaults: DayPlans
  later: LaterNote[]
  tasks: Task[]
  records: TimeRecord[]
  /** Missing dates offer the prompt. An empty string is an intentionally blank reflection. */
  reflections?: Record<string, string>
  timer: Timer | null
  settings: Settings
}

/** Keep old snapshot fields intact until the device has checked its pending handoff digest. */
type StoredPlan = Plan & { pendingTarget?: string; turn?: NonNullable<Plan['turn']> & { unavailable?: string[] } }

export type TaskInput = Pick<Task, 'title' | 'note' | 'day' | 'estimate'>
export type RecordInput = Pick<TimeRecord, 'tasks' | 'kind' | 'type' | 'additionalTypes' | 'activityName' | 'title' | 'taskId' | 'start' | 'end' | 'folder' | 'note' | 'comment' | 'links'> & {
  /** One-save opt-in by assignment ID. Never persisted on TimeRecord. */
  addToPlan?: string[]
  complete?: TaskAssignment[]
  reopen?: ReopenTask[]
}

type SelectedGap = { day: string; start: number; end: number }

export type Action =
  | { type: 'save-reflection'; day: string; expected: string | undefined; text: string }
  | { type: 'remove-module-suggestion'; name: string }
  | { type: 'set-focus-hours'; day: string; hours: FocusHours | null }
  | { type: 'extend-deadline'; day: string; until: number }
  | { type: 'finish-day'; day: string; expected: number }
  | { type: 'save-plan'; day: string; basis: string; rows: Task[]; asDefault?: boolean; historical?: boolean; restoredModule?: Task; reorderedModules?: string[]; restoreModulePosition?: { id: string; indexInGroup: number }; laterTransfer?: LaterTransfer }
  | { type: 'save-default-plan'; day: string; basis: string; rows: Task[]; fromPlan?: string }
  | { type: 'regenerate-plan'; day: string; basis: string }
  | { type: 'park'; id: string; text: string }
  | { type: 'edit-park'; id: string; expected: string; text: string }
  | { type: 'park-state'; id: string; expected: LaterNote['state']; value: LaterNote['state'] }
  | ({ type: 'add-task'; id: string; folder?: string | null } & TaskInput)
  | ({ type: 'edit-task'; id: string } & TaskInput)
  | { type: 'toggle-task' | 'delete-task'; id: string }
  | { type: 'set-task-detail'; id: string; title?: string; note?: string | null }
  | { type: 'set-estimate'; id: string; estimate: number | null }
  | { type: 'set-task-folder'; id: string; folder: string | null }
  | { type: 'plan-task'; id: string; day: string | null }
  | { type: 'move-task'; id: string; target: string; after: boolean }
  | { type: 'refresh-module-availability' }
  | { type: 'rename-note'; from: string; to: string }
  | { type: 'start-focus'; manualDay?: string; tasks?: TaskAssignment[]; links?: RecordLink[]; id: string; taskId: string | null; activityName?: string; title?: string; note?: string | null; minutes: number }
  | { type: 'set-focus-tasks'; id: string; expected: TaskAssignment[]; tasks: TaskAssignment[] }
  | { type: 'stop-focus' | 'add-overtime'; id: string; breakId: string }
  | { type: 'discard-focus' | 'end-break'; id: string }
  | { type: 'start-break'; id: string; minutes?: number; focusId?: string }
  | { type: 'set-break'; minutes: number }
  /** `record` is apart from the action: a record has a `type` of its own. */
  | { type: 'add-record' | 'edit-record'; id: string; expected?: TimeRecord; record: RecordInput; gap?: SelectedGap }
  | { type: 'label-gap'; id: string; labels: readonly string[]; gap: SelectedGap }
  | { type: 'add-sleep'; id: string; day: string; start: number; end: number }
  | { type: 'delete-record'; id: string; expected?: TimeRecord }
  | { type: 'set-best-alignment'; value: Settings['bestAlignment'] }
  | { type: 'settings'; value: Partial<Settings> }

// --- Days and wall clocks -------------------------------------------------------------------------------------------

type Wall = { year: number; month: number; day: number; hour: number; minute: number }
const formats = new Map<string, Intl.DateTimeFormat>()

function wall(time: number, zone: string): Wall {
  let format = formats.get(zone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone || undefined, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    })
    formats.set(zone, format)
  }
  const out: Record<string, number> = {}
  for (const { type, value } of format.formatToParts(time)) if (type !== 'literal') out[type] = Number(value)
  return out as Wall
}

const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
const two = (value: number) => String(value).padStart(2, '0')

export function isZone(zone: string): boolean {
  if (!zone) return true
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

export function wallStamp(time: number, zone: string): number {
  const at = wall(time, zone)
  return Date.UTC(at.year, at.month - 1, at.day, at.hour, at.minute)
}

/** The instant a wall time on a calendar date names in the zone. */
function instant(date: string, hour: number, minute: number, zone: string): number {
  const [year, month, day] = date.split('-').map(Number)
  const target = Date.UTC(year, month - 1, day, hour, minute)
  let guess = target
  for (let pass = 0; pass < 2; pass += 1) {
    guess += target - wallStamp(guess, zone)
  }
  return guess
}

export function shiftDay(day: string, days: number): string {
  return iso(Date.parse(day + 'T00:00:00Z') + days * 24 * HOUR)
}

/** Legacy fixed-boundary dates, needed when restoring a pre-v6 timer. New activities use activePlanDay. */
export function workDay(now: number, settings: Settings): string {
  const at = wall(now, settings.timeZone)
  return iso(Date.UTC(at.year, at.month - 1, at.day - (at.hour < settings.dayStartHour ? 1 : 0)))
}

export function dayStart(day: string, settings: Settings): number {
  const start = instant(day, settings.dayStartHour, 0, settings.timeZone)
  if (workDay(start, settings) === day && workDay(start - MINUTE, settings) < day) return start
  // A skipped or repeated hour begins at the first actual minute belonging to this planner day.
  let low = start / MINUTE - 1440, high = start / MINUTE + 1440
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2)
    if (workDay(mid * MINUTE, settings) < day) low = mid
    else high = mid
  }
  return high * MINUTE
}

export function dayEnd(day: string, settings: Settings): number {
  return dayStart(shiftDay(day, 1), settings)
}

/** When focus ends on a day, or null when the day has no limit. */
function deadlineAt(date: string, minute: number, settings: Pick<Settings, 'timeZone'>): number {
  const target = Date.parse(date + 'T00:00:00Z') + minute * MINUTE
  return resolveWallMinute(target, settings.timeZone)
}

/** First occurrence of a wall minute, or the first valid minute after a clock gap. */
export function resolveWallMinute(target: number, zone: string): number {
  // Try yesterday's offset first so a repeated clock time closes on its first occurrence.
  const before = target - 24 * HOUR
  const first = before + target - wallStamp(before, zone)
  const correction = target - wallStamp(first, zone)
  if (!correction) return first
  const second = first + correction
  if (wallStamp(second, zone) === target) return second
  // The deadline fell in a skipped hour. Close at the first minute after the jump.
  let low = Math.min(first, second) / MINUTE, high = Math.max(first, second) / MINUTE
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2)
    if (wallStamp(mid * MINUTE, zone) < target) low = mid
    else high = mid
  }
  return high * MINUTE
}

function hoursChangeOn(state: Plan, day: string) {
  return state.focusHoursChanges.find(change => change.from <= day)
}

export function focusHoursOn(state: Plan, day: string): FocusHours | null {
  return hoursChangeOn(state, day)?.hours ?? null
}

function focusBoundary(state: Plan, day: string, boundary: 'start' | 'end'): number | null {
  const change = hoursChangeOn(state, day)
  if (!change?.hours) return null
  const date = boundary === 'end' && change.hours.nextDay ? shiftDay(day, 1) : day
  return focusTimeOnDate(date, change.hours[boundary], change)
}

export function focusOpensAt(state: Plan, day: string) {
  return state.stops[day] === undefined ? focusBoundary(state, day, 'start') : null
}

export function dayDeadline(state: Plan, day: string): number | null {
  return state.extensions?.[day]?.until ?? state.stops[day] ?? focusBoundary(state, day, 'end')
}

export function nextOpenFocusHoursDay(state: Plan, day: string, now: number) {
  let from = state.stops[day] === undefined ? day : shiftDay(day, 1)
  // After westward travel, dates ahead of the active day may already have reached their original cutoffs.
  // No time zone can have reached a local date beyond tomorrow's UTC date.
  const latestPossibleDate = shiftDay(iso(now), 1)
  for (let date = from; date <= latestPossibleDate; date = shiftDay(date, 1)) {
    if (dayLocked(state, date, now)) from = shiftDay(date, 1)
  }
  return from
}

function changeFocusHours(state: Plan, from: string, hours: FocusHours | null, timeZone: string): Plan {
  const history = state.focusHoursChanges.filter(change => change.from < from)
  // Keep the zone that assigned these dates, even when the planner follows the system.
  const zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone
  return { ...state, focusHoursChanges: [{ from, hours, timeZone: zone }, ...history] }
}

function setDailyFocusHours(state: Plan, today: string, hours: FocusHours | null, now: number): Plan {
  const zone = state.settings.timeZone
  const firstOpen = nextOpenFocusHoursDay(state, today, now)
  if (state.stops[today] !== undefined) return changeFocusHours(state, firstOpen, hours, zone)

  let next = changeFocusHours(state, today, hours, zone)
  // After westward travel, a later date can already be closed in its original zone.
  // Restore only that date, leaving the new hours in effect on either side.
  for (let date = shiftDay(today, 1); date < firstOpen; date = shiftDay(date, 1)) {
    if (!dayLocked(state, date, now)) continue
    const prior = hoursChangeOn(state, date)
    next = changeFocusHours(next, date, prior?.hours ?? null, prior?.timeZone ?? zone)
    next = changeFocusHours(next, shiftDay(date, 1), hours, zone)
  }
  return next
}

/** On a zone change, retain the instants of closed days and follow the new clock from the first editable day. */
function changeFocusHoursZone(state: Plan, now: number, zone: string): Plan {
  const calendar = { ...state, settings: { ...state.settings, timeZone: zone } }
  const from = nextOpenFocusHoursDay(state, activePlanDay(calendar, now), now)
  const current = hoursChangeOn(state, from)
  let next = state
  if (current?.hours && current.timeZone !== zone) {
    next = changeFocusHours(state, from, current.hours, zone)
  }
  // Moving across the date line can put a previously scheduled Save or Clear ahead of the active date.
  const scheduled = state.focusHoursChanges.filter(change => change.from > from)
  if (!scheduled.length) return next
  if (next === state && scheduled.every(change => !change.hours || change.timeZone === zone)) return state
  return { ...next, focusHoursChanges: [
    ...scheduled.map(change => ({ ...change, timeZone: zone })),
    ...next.focusHoursChanges.filter(change => change.from <= from),
  ] }
}

export function restoreSystemFocusHours(state: Plan, now: number): Plan {
  if (state.settings.timeZone) return state
  // A restored vault can be in a new system zone even if the renderer remained open.
  formats.delete('')
  if (!state.focusHoursChanges.length) return state
  return changeFocusHoursZone(state, now, Intl.DateTimeFormat().resolvedOptions().timeZone)
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

export function focusHoursIssue({ start, end, nextDay }: FocusHours) {
  if (!CLOCK.test(start) || !CLOCK.test(end)) return 'Enter both a start and an end time.'
  if (nextDay) return end > start ? 'End no later than the next focus start.' : null
  if (end <= start || end >= '23:59') return 'The end time must be later than the start time and before 23:59.'
  return null
}

export function validateFocusHours(hours: FocusHours) {
  const issue = focusHoursIssue(hours)
  if (issue) throw new Error(issue)
}

/** Resolve a clock on the specified calendar date in the planner's zone. */
export function focusTimeOnDate(day: string, clock: string, zone: Pick<Settings, 'timeZone'>): number {
  if (!CLOCK.test(clock)) throw new Error('Enter a time as HH:MM.')
  const [hour, minute] = clock.split(':').map(Number)
  return deadlineAt(day, hour * 60 + minute, zone)
}

/** A saved next-day deadline keeps yesterday's plan active up to, but excluding, that instant. */
export function activePlanDay(state: Plan, time: number): string {
  const date = localDateTime(time, state.settings).slice(0, 10)
  const previous = shiftDay(date, -1)
  const until = state.extensions?.[previous]?.until ?? state.stops[previous]
    ?? (focusHoursOn(state, previous)?.nextDay ? focusBoundary(state, previous, 'end') : null)
  return until !== null && time < until ? previous : date
}

/** One picker serves the current day and, before opening, an untouched morning after a same-day cutoff. */
export function extensionWindow(state: Plan, now: number) {
  if (state.timer) return null
  const today = activePlanDay(state, now)
  const waiting = now < (focusOpensAt(state, today) ?? -Infinity)
  const day = waiting ? shiftDay(today, -1) : today
  const next = shiftDay(day, 1)
  const cutoff = dayDeadline(state, day)
  const latest = focusOpensAt(state, next)
  if (cutoff === null || latest === null || state.stops[day] !== undefined || state.extensions?.[day]?.finished
    || latest <= Math.max(now, cutoff)) return null
  if (waiting) {
    if (cutoff >= midnight(today, state.settings) || state.extensions?.[today]
      || state.records.some(record => recordDay(state, record) === today)) return null
    // A skipped day or travel can bring in tasks from a different source. Never discard those.
    if (state.days[today] && (!state.automaticDays?.includes(today) || state.settings.carryDay !== today
      || state.days[today].some(row => row.children?.some(task => task.carry && task.carry.from !== day)))) return null
  }
  return { day, after: Math.max(now, cutoff), latest }
}

export type ExtensionWindow = NonNullable<ReturnType<typeof extensionWindow>>

export function extensionTime(range: ExtensionWindow, clock: string, settings: Settings) {
  let until = focusTimeOnDate(range.day, clock, settings)
  if (until <= range.after) until = focusTimeOnDate(shiftDay(range.day, 1), clock, settings)
  if (wallClock(until, settings) !== clock) throw new Error('That local time does not exist on this day. Choose another time.')
  if (until <= range.after || until > range.latest) throw new Error('Choose a later deadline no later than the next focus start.')
  return until
}

function extendDeadline(state: Plan, day: string, until: number, now: number): Plan {
  const range = extensionWindow(state, now)
  if (!range || day !== range.day || !isTime(until) || until <= range.after || until > range.latest)
    throw new Error('The deadline changed. Reopen the time picker.')
  const result = { ...state, extensions: { ...state.extensions, [day]: { until } } }
  const today = activePlanDay(state, now)
  if (day !== today && state.settings.carryDay === today) {
    // Undo only the untouched automatic copy. Carry the final checklist once when the new deadline arrives.
    result.settings = { ...state.settings, carryDay: day }
    if (state.automaticDays?.includes(today)) {
      result.days = { ...state.days }
      delete result.days[today]
      freezePlan(result, today)
    }
  }
  return result
}

export function recordDay(state: Plan, record: Pick<TimeRecord, 'planDay' | 'kind' | 'type' | 'start' | 'end'>): string {
  if (record.planDay) return record.planDay
  return record.kind === 'other' && record.type === 'sleep'
    ? localDateTime(record.end, state.settings).slice(0, 10) : activePlanDay(state, record.start)
}

export function timerDay(state: Plan, timer: Timer) {
  return timer.planDay ?? activePlanDay(state, timer.startedAt)
}

export function dayLocked(state: Plan, day: string, now: number) {
  return now >= (dayDeadline(state, day) ?? Infinity)
}

function requireOpenDay(state: Plan, day: string, now: number) {
  if (dayLocked(state, day, now)) throw new Error('This plan day is locked.')
}

export function midnight(day: string, settings: Settings) {
  return deadlineAt(day, 0, settings)
}

/** `HH:MM` as a clock in the planner's zone shows it. */
export function wallClock(time: number, settings: Settings): string {
  const at = wall(time, settings.timeZone)
  return two(at.hour) + ':' + two(at.minute)
}

/** Calendar date and time as used by the record editor in the planner's zone. */
export function localDateTime(time: number, settings: Settings): string {
  const at = wall(time, settings.timeZone)
  return [String(at.year).padStart(4, '0'), two(at.month), two(at.day)].join('-') + 'T' + two(at.hour) + ':' + two(at.minute)
}

export function parseLocalDateTime(value: string, settings: Settings, previous: number): number {
  // Keep the exact occurrence of a repeated hour when editing an existing timestamp.
  if (localDateTime(previous, settings) === value) return previous
  const [date, clock] = value.split('T')
  if (!isDay(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) throw new Error('Enter a valid date and time.')
  const [hour, minute] = clock.split(':').map(Number)
  const time = instant(date, hour, minute, settings.timeZone)
  if (localDateTime(time, settings) !== value) throw new Error('That local time does not exist on this day. Choose another time.')
  return time
}

/** The instant of a wall time within a planner day: hours before the day's start belong to the next calendar date. */
export function timeOnDay(day: string, clock: string, settings: Settings): number {
  const match = /^(\d\d):(\d\d)$/.exec(clock)
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error('Enter a time as HH:MM.')
  const hour = Number(match[1])
  const time = instant(hour < settings.dayStartHour ? shiftDay(day, 1) : day, hour, Number(match[2]), settings.timeZone)
  if (wallClock(time, settings) !== clock) throw new Error('That local time does not exist on this day. Choose another time.')
  return time
}

export const floorMinute = (time: number) => Math.floor(time / MINUTE) * MINUTE

// --- Reading saved data ---------------------------------------------------------------------------------------------

export function emptyPlan(): Plan {
  return { version: 11, focusHoursChanges: [], days: {}, stops: {}, defaults: {}, later: [], tasks: [], records: [], timer: null, settings: { ...DEFAULT_SETTINGS } }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
const isWhole = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high
const isKind = (value: unknown): value is RecordKind => value === 'focus' || value === 'break' || value === 'other'
const isType = (value: unknown): value is string | null => value === null || (typeof value === 'string' && /^[a-z0-9-]{1,32}$/.test(value))

export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && iso(time) === value
}

function isLaterNote(value: unknown): value is LaterNote {
  return isObject(value) && isText(value.id) && isText(value.text)
    && (value.state === 'open' || value.state === 'done' || value.state === 'dropped')
}

function validSnapshot(value: unknown): value is TaskAssignment {
  return isObject(value) && isText(value.id) && isText(value.title) && (value.path === undefined || isText(value.path))
    && validContent(value)
    && (value.customTitle === undefined || (value.customTitle === true && isText(value.path)))
}

export function isAssignment(value: unknown): value is TaskAssignment {
  return validSnapshot(value)
    && (value.parent === undefined || (!value.standalone && validSnapshot(value.parent)
      && value.parent.parent === undefined && value.parent.standalone === undefined && value.parent.comment === undefined))
    && (value.comment === undefined || typeof value.comment === 'string')
    && (value.standalone === undefined || value.standalone === true)
}

function validSubtasks(value: unknown, done: unknown) {
  if (value === undefined) return true
  if (!Array.isArray(value) || !value.length) return false
  return value.every(item => isObject(item) && isText(item.id) && isText(item.title)
    && validContent(item)
    && (item.content !== undefined || item.title.length <= TITLE_LIMIT || (isText(item.path) && item.title === noteBase(item.path)))
    && (item.path === undefined || isText(item.path))
    && (item.customTitle === undefined || (item.customTitle === true && isText(item.path)))
    && item.subtasks === undefined
    && (item.completed === undefined || (isObject(item.completed) && isDay(item.completed.day) && isTime(item.completed.at))))
    && new Set(value.map(item => item.id)).size === value.length
    && done === value.every(item => item.completed)
}

function isPlanTask(value: unknown): value is PlanTask {
  return isObject(value) && isText(value.id) && isText(value.title) && (value.path === null || isText(value.path))
    && validContent(value)
    && (value.customTitle === undefined || (value.customTitle === true && isText(value.path)))
    // Validate legacy snapshots without rewriting them. Only the Day setting controls rollover.
    && (value.skipCarry === undefined || value.skipCarry === true)
    && validSubtasks(value.subtasks, value.done)
    && (value.estimate === undefined || isWhole(value.estimate, 0, 1440))
    && (value.carry === undefined || (isObject(value.carry) && isText(value.carry.origin)
      && isDay(value.carry.first) && isDay(value.carry.from)))
    && typeof value.done === 'boolean' && (value.completedAt === undefined || (value.done && isTime(value.completedAt)))
}

function isTask(value: unknown): value is Task {
  return isObject(value) && isText(value.id) && typeof value.title === 'string'
    && (value.folder === null || isText(value.folder))
    && (value.note === null || isText(value.note)) && (value.day === null || isDay(value.day))
    && (value.children === undefined || (Array.isArray(value.children) && value.children.every(isPlanTask)
      && new Set(value.children.map(task => task.id)).size === value.children.length))
    && (value.estimate === null || isWhole(value.estimate, 0, Number.MAX_SAFE_INTEGER))
    && (value.completedAt === null || isTime(value.completedAt))
}

export function webAddress(input: string): URL | null {
  try {
    const url = new URL(input)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
  } catch { return null }
}

function isRecordLink(value: unknown): value is RecordLink {
  if (!isObject(value)) return false
  return 'url' in value ? !('path' in value) && typeof value.url === 'string' && !!webAddress(value.url) : isText(value.path)
}

// Stored types may outlive their catalog entry. Only newly chosen types need to be offered.
function validAdditionalTypes(kind: unknown, first: unknown, rest: unknown): rest is string[] {
  const activity = (id: unknown) => typeof id === 'string' && isType(id) && id !== 'other' && id !== 'sleep'
  return kind === 'other' && activity(first) && Array.isArray(rest) && rest.length > 0
    && rest.every(activity) && new Set([first, ...rest]).size === rest.length + 1
}

function isRecord(value: unknown): value is TimeRecord {
  return isObject(value) && isText(value.id) && (value.planDay === undefined || isDay(value.planDay)) && isKind(value.kind) && isType(value.type) && typeof value.title === 'string'
    && (value.planTask === undefined || (value.kind === 'focus' && value.tasks === undefined && isAssignment(value.planTask)))
    && (value.tasks === undefined || (value.kind === 'focus' && Array.isArray(value.tasks) && value.tasks.every(isAssignment)
      && new Set(value.tasks.map(assignmentKey)).size === value.tasks.length))
    && (value.additionalTypes === undefined || validAdditionalTypes(value.kind, value.type, value.additionalTypes))
    && (value.activityName === undefined || (isText(value.activityName) && value.activityName.length <= NOTES_LIMIT))
    && (value.note == null || isText(value.note)) && (value.taskId === null || isText(value.taskId)) && isTime(value.start) && isTime(value.end) && value.end > value.start
    && (value.folder == null || isText(value.folder)) && (value.comment === undefined || typeof value.comment === 'string')
    && (value.links === undefined || (Array.isArray(value.links) && value.links.every(isRecordLink)))
    && (value.additionalTasks === undefined || (Array.isArray(value.additionalTasks) && value.additionalTasks.every(task =>
      isObject(task) && isText(task.title) && (task.note === null || isText(task.note))
      && (task.comment === undefined || typeof task.comment === 'string'))))
    && (value.partial === undefined || value.partial === true)
    && (value.planned === null || isWhole(value.planned, 1, 1440))
}

export function isTimer(value: unknown): value is Timer {
  if (!isObject(value) || (value.planDay !== undefined && !isDay(value.planDay)) || !isText(value.id) || !isTime(value.startedAt) || !isWhole(value.planned, 1, 1440)) return false
  if (value.kind === 'break') return true
  return value.kind === 'focus' && (value.turnId === undefined || isText(value.turnId))
    && (value.links === undefined || (Array.isArray(value.links) && value.links.every(isRecordLink)))
    && (value.tasks === undefined || (Array.isArray(value.tasks) && value.tasks.every(isAssignment) && new Set(value.tasks.map(assignmentKey)).size === value.tasks.length))
    && (value.planTask === undefined || isAssignment(value.planTask)) && (value.activityName === undefined || (isText(value.activityName) && value.activityName.length <= NOTES_LIMIT))
    && (value.folder == null || isText(value.folder)) && (value.note == null || isText(value.note)) && typeof value.title === 'string' && (value.taskId === null || isText(value.taskId))
}

export function readSettings(value: unknown): Settings {
  const saved = isObject(value) ? value : {}
  const whole = (name: 'dayStartHour' | 'longBreakEvery', low: number, high: number) => {
    const value = saved[name]
    return isWhole(value, low, high) ? value : DEFAULT_SETTINGS[name]
  }
  const dayStartHour = whole('dayStartHour', 0, 12)
  return {
    ...(isDay(saved.carryDay) ? { carryDay: saved.carryDay } : {}),
    ...(typeof saved.reflectionPrompt === 'string' ? { reflectionPrompt: saved.reflectionPrompt } : {}),
    ...(saved.autoBreakShortGaps === true ? { autoBreakShortGaps: true } : {}),
    ...(Array.isArray(saved.gapLabelDefaults) ? {
      gapLabelDefaults: [...new Set(saved.gapLabelDefaults.filter(isGapLabel))],
    } : {}),
    ...(Array.isArray(saved.hiddenModuleNames) ? {
      hiddenModuleNames: [...new Set(saved.hiddenModuleNames.filter(isText).map(moduleNameKey))],
    } : {}),
    focusMinutes: FOCUS_OPTIONS.includes(saved.focusMinutes as number) ? saved.focusMinutes as number : DEFAULT_SETTINGS.focusMinutes,
    shortBreak: BREAK_OPTIONS.includes(saved.shortBreak as number) ? saved.shortBreak as number : DEFAULT_SETTINGS.shortBreak,
    longBreak: BREAK_OPTIONS.includes(saved.longBreak as number) ? saved.longBreak as number : DEFAULT_SETTINGS.longBreak,
    longBreakEvery: whole('longBreakEvery', 2, 12),
    dayStartHour,
    timeZone: typeof saved.timeZone === 'string' && isZone(saved.timeZone) ? saved.timeZone : '',
    bestAlignment: saved.bestAlignment === 'wake' ? 'wake' : 'clock',
    notifications: typeof saved.notifications === 'boolean' ? saved.notifications : DEFAULT_SETTINGS.notifications,
  }
}

const UNREADABLE = 'OpenPomodoro data could not be read. Keep a copy of data.json before restoring it.'

/** The first layout: sessions carried their deadline, and a finished focus waited in `breakReady` for its break. */
function fromFirstLayout(value: Record<string, unknown>): unknown {
  if (!Array.isArray(value.sessions)) throw new Error(UNREADABLE)
  const planned = (item: Record<string, unknown>) => Math.round((Number(item.endsAt) - Number(item.startedAt)) / MINUTE)
  const records = value.sessions.map((item: unknown) => {
    if (!isObject(item)) throw new Error(UNREADABLE)
    return {
      id: item.id, kind: item.kind, type: null, title: item.kind === 'focus' ? item.title : '', taskId: item.kind === 'focus' ? item.taskId : null,
      start: Number(item.startedAt), end: Number(item.endedAt), planned: planned(item),
    }
  }).filter(item => item.end > item.start)
  const old = value.timer
  const timer = !isObject(old) ? null : old.kind === 'focus'
    ? { kind: 'focus', id: old.id, taskId: old.taskId, title: old.title, startedAt: old.startedAt, planned: planned(old) }
    : { kind: 'break', id: old.id, startedAt: old.startedAt, planned: planned(old) }
  return { version: 2, tasks: value.tasks, records, timer, settings: {} }
}

function uniquePlanRows(rows: Task[]): boolean {
  const folders = rows.flatMap(row => row.folder === null ? [] : [row.folder])
  return new Set(folders).size === folders.length && new Set(rows.map(row => row.id)).size === rows.length
}

export function defaultRows(rows: Task[]): Task[] {
  return rows.map(({ children, ...row }) => ({ ...row, title: row.folder ? '' : specificTask(row), note: null, completedAt: null }))
}

/** Saved data as a plan. Anything it cannot vouch for is refused, so a damaged file is never written over. */
export function readPlan(value: unknown, migrateTasks = isObject(value) && Number(value.version) < 9): Plan {
  const { pendingTarget: _legacyTarget, ...state } = readStoredPlan(value)
  if (state.turn?.unavailable) {
    const { unavailable, ...turn } = state.turn
    state.turn = turn
    state.unavailableModules = { day: turn.day, ids: unavailable }
  }
  // Resolve legacy paths after the owning day and device timer are known.
  function restorePaths<T extends TimeRecord | FocusTimer>(entry: T, day: string): T {
    if (entry.tasks || (entry.folder !== undefined && entry.note !== undefined)) return entry
    const task = entry.taskId === null ? undefined : storedPlanOn(state, day).find(row => row.id === entry.taskId)
      ?? state.tasks.find(row => row.id === entry.taskId)
    return { ...entry, folder: entry.folder === undefined ? task?.folder ?? null : entry.folder,
      note: entry.note === undefined ? task?.note ?? null : entry.note }
  }
  function restoreFocus<T extends TimeRecord | FocusTimer>(entry: T, day: string) {
    const restored = restorePaths(entry, day)
    if (!('planTask' in restored) || !isAssignment(restored.planTask)) return restored
    const { planTask, ...rest } = restored
    return { ...rest, tasks: [planTask] }
  }
  const records = state.records.map(record => record.kind === 'focus' ? restoreFocus(record, recordDay(state, record)) : record)
  const timer = state.timer?.kind === 'focus' ? restoreFocus(state.timer, timerDay(state, state.timer)) : state.timer
  const restored = syncPlanTitles({ ...state, records, timer })
  return migrateTasks ? migrateDailyTasks(restored) : restored
}

function migrateDailyTasks(state: Plan): Plan {
  const days: DayPlans = {}
  for (const [day, rows] of Object.entries(state.days)) {
    const records = recordsOn(state, day)
    const stats = moduleStats(records)
    const done = (row: Task) => targetMet(row, stats.get(planModuleKey(row))?.time ?? 0)
    days[day] = groupRows(rows, done).map(row => {
      if (!row.folder || (!row.note && !row.title.trim())) return row
      const child = { id: 'legacy-' + row.id, path: row.note, title: row.note?.split('/').at(-1) || row.title,
        estimate: row.estimate ?? 0, done: done(row) }
      return { ...row, title: '', note: null, estimate: child.estimate, children: [child] }
    })
  }
  return { ...state, days }
}

/** Validate the persisted snapshot before comparing it to a pending device write. */
export function readStoredPlan(value: unknown): StoredPlan {
  const state = readSnapshot(value)
  if (state.records.some(r => !r.planDay)) {
    state.records = state.records.map(r => r.planDay ? r : { ...r, planDay: recordDay(state, r) })
  }
  return state
}

function syncPlanTitles(state: Plan, editedDay?: string): Plan {
  function sync<T extends TimeRecord | FocusTimer>(entry: T, day: string): T {
    if (editedDay && editedDay !== day) return entry
    if (entry.tasks?.length) {
      const children = planModuleForFocus(state.days[day] ?? [], entry)?.children
      if (!children?.length) return entry
      const tasks = entry.tasks.map(item => syncAssignmentTitle(item, children))
      return tasks.some((item, i) => item !== entry.tasks![i]) ? { ...entry, tasks } : entry
    }
    if (!entry.taskId || entry.activityName) return entry
    const task = state.days[day]?.find(row => row.id === entry.taskId)
    // Folder modules capture their own task per session. Other tasks are named by the plan.
    if (!task || task.folder || (entry.note !== undefined && entry.note !== task.note)
      || (entry.folder !== undefined && entry.folder !== task.folder)) return entry
    const title = taskName(task)
    return title === entry.title ? entry : { ...entry, title }
  }
  const records = state.records.map(record => record.kind === 'focus' ? sync(record, recordDay(state, record)) : record)
  const timer = state.timer?.kind === 'focus' ? sync(state.timer, timerDay(state, state.timer)) : state.timer
  return { ...state, records, timer }
}

function readSnapshot(value: unknown): StoredPlan {
  if (value === null || value === undefined) return emptyPlan()
  if (isObject(value) && value.version === 1) value = fromFirstLayout(value)
  if (isObject(value) && value.version === 2 && Array.isArray(value.tasks)) {
    const tasks = value.tasks.map(task => {
      if (!isObject(task) || !isText(task.title)) throw new Error(UNREADABLE)
      return { ...task, folder: null }
    })
    value = { ...value, version: 3, tasks }
  }
  const version = isObject(value) ? value.version : undefined
  if (isObject(value) && version === 10 && Array.isArray(value.records) && value.records.some(record => isObject(record) && record.kind === 'focus')) {
    throw new Error('Convert this vault with scripts/repair-focus-tasks.mjs before opening it with this version.')
  }
  const validRow = (row: unknown): row is Task => {
    if (!isTask(row)) return false
    if (version === 10 || version === 11) return true
    if (row.children?.length && row.estimate !== row.children.reduce((sum, child) => sum + (child.estimate ?? NaN), 0)) return false
    return version === 9 || (row.estimate ?? 0) <= 1440
  }
  if (!isObject(value) || (value.version !== 3 && value.version !== 4 && value.version !== 5 && value.version !== 6 && value.version !== 7 && value.version !== 8 && value.version !== 9 && value.version !== 10 && value.version !== 11)
      || !Array.isArray(value.tasks) || !value.tasks.every(validRow)
      || !Array.isArray(value.records) || !value.records.every(isRecord)
      || (value.timer !== null && !isTimer(value.timer))) {
    throw new Error(UNREADABLE)
  }
  const ids = new Set([...value.tasks, ...value.records].map(item => item.id))
  if (ids.size !== value.tasks.length + value.records.length || (value.timer && ids.has(value.timer.id))) {
    throw new Error('OpenPomodoro data contains two entries with the same ID.')
  }
  const state: StoredPlan = { ...emptyPlan(), tasks: value.tasks, records: value.records, timer: value.timer, settings: readSettings(value.settings) }
  if (value.reflections !== undefined) {
    if (!isObject(value.reflections) || !Object.entries(value.reflections).every(([day, text]) =>
      isDay(day) && typeof text === 'string')) throw new Error(UNREADABLE)
    state.reflections = value.reflections as Record<string, string>
  }
  function uniqueIds(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(isText) && new Set(value).size === value.length
  }
  if (value.unavailableModules !== undefined) {
    const waiting = value.unavailableModules
    if (!isObject(waiting) || !isDay(waiting.day) || !uniqueIds(waiting.ids)) throw new Error(UNREADABLE)
    state.unavailableModules = { day: waiting.day, ids: waiting.ids }
  }
  if (value.turn !== undefined) {
    const turn = value.turn
    if (!isObject(turn) || !isDay(turn.day) || !isText(turn.holder) || !isText(turn.id)
      || (turn.unavailable !== undefined && !uniqueIds(turn.unavailable))
      || !isWhole(turn.elapsed, 0, 90 * MINUTE) || (turn.rotatedFrom !== undefined && !isText(turn.rotatedFrom))) throw new Error(UNREADABLE)
    state.turn = { day: turn.day, holder: turn.holder, id: turn.id, elapsed: turn.elapsed,
      ...(turn.rotatedFrom ? { rotatedFrom: turn.rotatedFrom } : {}), ...(turn.unavailable?.length ? { unavailable: turn.unavailable } : {}) }
  }
  if (value.pendingTarget !== undefined) {
    if (!isText(value.pendingTarget)) throw new Error(UNREADABLE)
    state.pendingTarget = value.pendingTarget
  }
  if (value.version >= 8) {
    const changes = value.focusHoursChanges
    if (!Array.isArray(changes) || !changes.every((entry, index): entry is FocusHoursChange => {
      if (!isObject(entry) || !isDay(entry.from) || (index > 0 && entry.from >= changes[index - 1].from)
        || typeof entry.timeZone !== 'string' || !isZone(entry.timeZone)) return false
      const hours = entry.hours
      return hours === null || (isObject(hours) && typeof hours.start === 'string' && CLOCK.test(hours.start)
        && typeof hours.end === 'string' && CLOCK.test(hours.end)
        && (hours.nextDay === true ? hours.end <= hours.start : hours.nextDay === undefined && hours.start < hours.end))
    })) throw new Error(UNREADABLE)
    state.focusHoursChanges = changes
  }
  if (value.extensions !== undefined) {
    if (!isObject(value.extensions) || !Object.entries(value.extensions).every(([day, item]) =>
      isDay(day) && isObject(item) && isTime(item.until) && (item.finished === undefined || item.finished === true))) throw new Error(UNREADABLE)
    state.extensions = value.extensions as Record<string, Extension>
  }
  // An older recurring cutoff still governs a timer already in progress.
  if (value.version < 6 && state.timer) {
    const legacy = isObject(value.settings) ? value.settings : {}
    const hour = legacy.focusEndHour
    const minute = 'focusEndMinute' in legacy ? legacy.focusEndMinute
      : hour === null || (isWhole(hour, 1, 24) && hour <= state.settings.dayStartHour) ? null
      : isWhole(hour, 1, 24) ? hour % 24 * 60 : 1200
    if (isWhole(minute, 0, 1439)) {
      const day = workDay(state.timer.startedAt, state.settings)
      state.stops[day] = deadlineAt(minute <= state.settings.dayStartHour * 60 ? shiftDay(day, 1) : day, minute, state.settings)
    }
  }
  if (value.version === 3) {
    for (const task of state.tasks) {
      if (task.day) {
        const rows = state.days[task.day] ??= []
        if ((!task.folder || !rows.some(row => row.folder === task.folder))) rows.push({ ...task, estimate: task.estimate ?? 25, completedAt: null })
      }
      if (!task.completedAt && (!task.day || state.days[task.day]?.every(row => row.id !== task.id))) {
        state.later.push({ id: task.id, text: [categoryName(task), specificTask(task), task.note].filter(Boolean).join(' · '), state: 'open' })
      }
    }
    return state
  }
  if (uniqueIds(value.automaticDays) && value.automaticDays.every(isDay)) state.automaticDays = value.automaticDays
  else if (isDay(value.automaticDay)) state.automaticDays = [value.automaticDay]
  if (state.settings.carryDay && isObject(value.carryBaseline)) {
    state.carryBaseline = {}
    for (const [date, ids] of Object.entries(value.carryBaseline)) {
      if (!isDay(date) || !uniqueIds(ids)) throw new Error(UNREADABLE)
      state.carryBaseline[date] = ids
    }
  }
  const plans = (obj: unknown): obj is DayPlans => isObject(obj) && Object.entries(obj).every(([day, rows]) =>
    isDay(day) && Array.isArray(rows) && rows.every(validRow) && uniquePlanRows(rows))
  // Versions 4–6 automatically copied ordinary saves into routines. Only an explicit save creates a default.
  const defaults = value.version >= 7 ? value.defaults : {}
  if (!plans(value.days) || !plans(defaults) || (value.version < 7 && !plans(value.routines)) || (value.version === 4 && (!Array.isArray(value.closed) || !value.closed.every(isDay)))
    || !Array.isArray(value.later) || !value.later.every(isLaterNote)) throw new Error(UNREADABLE)
  const stops = value.stops ?? {}
  if (!isObject(stops) || !Object.entries(stops).every(([day, stamp]) => isDay(day) && isTime(stamp))) throw new Error(UNREADABLE)
  if (new Set(value.later.map(note => note.id)).size !== value.later.length) throw new Error(UNREADABLE)
  const deadlines: Record<string, number> = { ...state.stops, ...stops as Record<string, number> }
  if (value.version < 6 && state.timer) {
    const day = workDay(state.timer.startedAt, state.settings)
    // A legacy planned stop was advisory. Do not shorten an already scheduled timer on upgrade.
    if (deadlines[day] < deadline(state.timer)) {
      if (state.stops[day] === undefined) delete deadlines[day]
      else deadlines[day] = state.stops[day]
    }
  }
  return { ...state, stops: deadlines, days: value.days,
    defaults: Object.fromEntries(Object.entries(defaults).map(([day, rows]) => [day, defaultRows(rows)])), later: value.later }

}

// --- What the state means at a moment -------------------------------------------------------------------------------

export type Phase =
  | { name: 'idle' }
  /** Counting down. */
  | { name: 'focus'; timer: FocusTimer; endsAt: number }
  /** Past its planned end and not yet recorded: the user adds the extra time or takes the break. */
  | { name: 'overtime'; timer: FocusTimer; endsAt: number }
  | { name: 'break'; timer: BreakTimer; endsAt: number }
  /** Past its deadline, still the same break until it is ended or the grace runs out. */
  | { name: 'break-overtime'; timer: BreakTimer; endsAt: number }

const deadline = (timer: Timer) => timer.startedAt + timer.planned * MINUTE

/** Call on a state that `advance` has seen at `now`. */
export function phase(state: Plan, now: number): Phase {
  const timer = state.timer
  if (!timer) return { name: 'idle' }
  const cutoff = dayDeadline(state, timerDay(state, timer))
  const endsAt = Math.min(deadline(timer), cutoff ?? Infinity)
  if (timer.kind === 'focus') return { name: now < endsAt ? 'focus' : 'overtime', timer, endsAt }
  return { name: now < endsAt ? 'break' : 'break-overtime', timer, endsAt }
}

export function availableFocusMinutes(cutoff: number | null, now: number, opensAt: number | null = null) {
  if (opensAt !== null && now < opensAt) return []
  return FOCUS_OPTIONS.filter(minutes => cutoff === null || now + minutes * MINUTE <= cutoff)
}

export type TaskGroup = 'today' | 'later' | 'done'

/** Open tasks planned for a day or earlier are that day's; the rest wait in Later. */
export function taskGroup(task: Task, day: string): TaskGroup {
  if (task.completedAt !== null) return 'done'
  return task.day && task.day <= day ? 'today' : 'later'
}

/** A row on its owning plan day, with the original interval retained for editing. */
export type DailyRecord = TimeRecord & { source: TimeRecord; coveredUntil?: number }

function canAbsorbGap(record: TimeRecord) {
  return record.kind === 'break' || (record.kind === 'other' && record.type !== 'sleep')
}

/** Retain old accidental timers in storage, but never let them claim time. */
export function isTimelineRecord(record: TimeRecord & { source?: TimeRecord }): boolean {
  const original = record.source ?? record
  return original.planned === null || original.kind === 'other' || original.end - original.start >= MINUTE
}

/** Compare plan dates on the calendar, independent of clock changes or record order. */
export function nearestRecordedDay(state: Plan, selected: string, today: string): string | undefined {
  let before: string | undefined
  let after: string | undefined
  for (const record of state.records) {
    if (!isTimelineRecord(record)) continue
    const day = recordDay(state, record)
    if (day > today) continue
    if (day < selected && (!before || day > before)) before = day
    if (day > selected && (!after || day < after)) after = day
  }
  if (!before || !after) return before ?? after
  const pivot = Date.parse(selected)
  return pivot - Date.parse(before) < Date.parse(after) - pivot ? before : after
}

/** Project gaps only between records belonging to this plan. Always retain the editable source. */
export function recordsOn(state: Plan, day: string, mergeShortGaps = true): DailyRecord[] {
  const timeline = state.records.filter(isTimelineRecord)
  const owned = timeline.filter(r => recordDay(state, r) === day)
  if (!owned.length) return []
  const start = owned.reduce((earliest, r) => Math.min(earliest, r.start), Infinity)
  const timer = state.timer && timerDay(state, state.timer) === day ? state.timer.startedAt : null
  const end = owned.reduce((latest, r) => Math.max(latest, r.end), timer ?? start)
  const nearby = timeline.filter(r => r.end > start && r.start <= end)
  const owners = new Set(owned)
  const other = nearby.filter(r => !owners.has(r))
  const covered = new Map(accountedSpans(nearby).map(r => [r.id, r.start]))
  const rows: DailyRecord[] = owned.map(source => ({
    ...source, source, coveredUntil: covered.get(source.id)! > source.start ? covered.get(source.id) : undefined,
  })).sort((a, b) => a.start - b.start || Number(canAbsorbGap(b)) - Number(canAbsorbGap(a)))
  if (!mergeShortGaps) return rows

  const free = (from: number, to: number) => !other.some(r => r.start < to && r.end > from)
  let previous: DailyRecord | undefined
  for (const row of rows) {
    if (previous && row.start > previous.end && row.start - previous.end < SHORT_GAP_MS && free(previous.end, row.start)) {
      if (canAbsorbGap(previous)) previous.end = row.start
      else if (canAbsorbGap(row)) row.start = previous.end
    }
    // A nested record doesn't mark the end of the occupied interval.
    if (!previous || row.end > previous.end || (row.end === previous.end && canAbsorbGap(row))) previous = row
  }
  if (previous && canAbsorbGap(previous) && timer !== null) {
    if (timer > previous.end && timer - previous.end < SHORT_GAP_MS && free(previous.end, timer)) previous.end = timer
  }
  return rows
}

/** The first sleep belonging to this wake date fills the daily sleep slot. */
export function sleepOn(state: Plan, day: string): TimeRecord | undefined {
  let first: TimeRecord | undefined
  for (const record of state.records) {
    if (record.kind === 'other' && record.type === 'sleep' && (!first || record.end < first.end)
      && recordDay(state, record) === day) first = record
  }
  return first
}

/** For reports, the earlier interval owns any overlap. Keep each session's identity and count. */
export function accountedSpans<T extends TimeRecord & { coveredUntil?: number }>(records: T[]): T[] {
  const originalStart = (record: TimeRecord | DailyRecord) => 'source' in record ? record.source.start : record.start
  const ordered = records.filter(isTimelineRecord).sort((a, b) => a.start - b.start || originalStart(a) - originalStart(b) || a.id.localeCompare(b.id))
  let through = 0
  return ordered.map(record => {
    const start = Math.min(record.end, Math.max(record.start, through, record.coveredUntil ?? record.start))
    through = Math.max(through, record.end)
    return start === record.start ? record : { ...record, start }
  })
}

export type Totals = { focus: number; pomodoros: number; rest: number; other: number }

export function totals(records: TimeRecord[]): Totals {
  const sum: Totals = { focus: 0, pomodoros: 0, rest: 0, other: 0 }
  for (const record of accountedSpans(records)) {
    const length = record.end - record.start
    if (record.kind === 'focus') {
      sum.focus += length
      sum.pomodoros += 1
    } else if (record.kind === 'break') sum.rest += length
    else sum.other += length
  }
  return sum
}

/** Focus time and pomodoros per task. */
export function focusByTask(records: TimeRecord[]): Map<string, { time: number; pomodoros: number }> {
  const sums = new Map<string, { time: number; pomodoros: number }>()
  for (const record of accountedSpans(records)) {
    if (record.kind !== 'focus' || record.taskId === null) continue
    const sum = sums.get(record.taskId) ?? { time: 0, pomodoros: 0 }
    sum.time += record.end - record.start
    sum.pomodoros += 1
    sums.set(record.taskId, sum)
  }
  return sums
}

/** Stretches of at least `least` between a day's records that nothing accounts for. `until` closes the last one. */
export function gaps(records: Pick<TimeRecord, 'start' | 'end'>[], until: number | null, least = SHORT_GAP_MS, since: number | null = null): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = []
  let cursor = since
  for (const record of records) {
    if (cursor !== null && record.start - cursor >= least) found.push({ start: cursor, end: record.start })
    cursor = Math.max(cursor ?? 0, record.end)
  }
  if (cursor !== null && until !== null && until - cursor >= least) found.push({ start: cursor, end: until })
  return found
}

/** Suggest up to half an hour of free time on the selected plan's timeline. */
export function suggestRecordRange(state: Plan, day: string, now: number) {
  const today = day === activePlanDay(state, now)
  const midnightStart = midnight(day, state.settings)
  const since = Math.max(midnightStart, dayDeadline(state, shiftDay(day, -1)) ?? midnightStart)
  const limit = Math.min(state.timer?.startedAt ?? now, today ? now : midnight(shiftDay(day, 1), state.settings))
  // Records occupy both sides of midnight even though each is listed on only one plan.
  const occupied = state.records.filter(r => isTimelineRecord(r) && r.end > since && r.start < limit)
  const duration = 30 * MINUTE
  const fallback = today ? floorMinute(limit) - duration : midnightStart + 5 * HOUR
  const start = occupied.length ? occupied.reduce((latest, r) => Math.max(latest, r.end), since) : Math.max(since, fallback)
  if (!today && limit - start < MINUTE) {
    const lastGap = gaps(occupied.sort((a, b) => a.start - b.start), limit, MINUTE, since).at(-1)
    if (!lastGap) return null
    return { start: lastGap.start, end: Math.min(lastGap.end, lastGap.start + duration) }
  }
  return { start, end: Math.max(start, Math.min(limit, start + duration)) }
}

/** A gap requires two confirmed boundaries in the same plan. */
export function dayGaps(state: Plan, day: string, mergeShortGaps = true, least = 1) {
  const rows = recordsOn(state, day, mergeShortGaps)
  const until = state.timer && timerDay(state, state.timer) === day ? state.timer.startedAt : null
  if (!rows.length) return []
  const first = rows[0].start
  const last = rows.reduce((end, r) => Math.max(end, r.end), until ?? first)
  const occupied = state.records.filter(r => isTimelineRecord(r) && r.end > first && r.start < last && recordDay(state, r) !== day)
    .map(r => ({ start: Math.max(first, r.start), end: Math.min(last, r.end) }))
  const spans = [...rows, ...occupied].sort((a, b) => a.start - b.start)
  return gaps(spans, until, least).map(gap => ({ ...gap, short: gap.end - gap.start < SHORT_GAP_MS }))
}

/** Minutes of the break that follows the pomodoro ending at `end`: the long one after enough pomodoros in a row. */
function recentPomodoros(state: Plan, end: number): number {
  const day = activePlanDay(state, end)
  const earlier = state.records
    .filter(record => record.kind === 'focus' && isTimelineRecord(record) && record.end <= end && recordDay(state, record) === day)
    .sort((a, b) => b.start - a.start)
  let count = 0
  let next = end
  for (const record of earlier) {
    if (next - record.end >= CYCLE_RESET_MS) break
    count += 1
    next = record.start
  }
  return count
}

export function breakAfter(state: Plan, end: number): number {
  return recentPomodoros(state, end) >= state.settings.longBreakEvery ? state.settings.longBreak : state.settings.shortBreak
}

// --- Changes --------------------------------------------------------------------------------------------------------

/** Inspect raw boundaries only when a timer commits its focus record. History reads and edits never infer breaks. */
function breakBeforeFocus(state: Plan, focus: TimeRecord): TimeRecord | undefined {
  if (!state.settings.autoBreakShortGaps || focus.kind !== 'focus') return
  const earliest = focus.start - 15 * MINUTE
  let gapStart = -Infinity
  let followsFocus = false
  for (const record of state.records) {
    if (record.start >= focus.start || record.end <= earliest || record.end < gapStart || !isTimelineRecord(record)) continue
    if (record.end >= focus.start) return
    const sameDayFocus = record.kind === 'focus' && recordDay(state, record) === focus.planDay
    // Imported records can end together. Every record at the nearest boundary must qualify.
    followsFocus = record.end === gapStart ? followsFocus && sameDayFocus : sameDayFocus
    gapStart = record.end
  }
  if (!followsFocus) return
  return { id: crypto.randomUUID(), kind: 'break', planDay: focus.planDay,
    start: gapStart, end: focus.start, title: '', type: null, planned: null, taskId: null }
}

/** Use elapsed time before rounding or projecting the record onto the timeline. */
function settle(state: Plan, timer: Timer, end: number): Plan {
  const start = timer.startedAt
  if (end - start < MINUTE) return orderChangedDay(state, { ...state, timer: null }, timerDay(state, timer))
  const record: TimeRecord = {
    planDay: timerDay(state, timer), id: timer.id, kind: timer.kind, type: null, title: timer.kind === 'focus' ? timer.title : '',
    ...(timer.kind === 'focus' && timer.links?.length ? { links: timer.links } : {}),
    ...(timer.kind === 'focus' && timer.tasks ? { tasks: timer.tasks } : {}),
    ...(timer.kind === 'focus' && timer.activityName ? { activityName: timer.activityName } : {}),
    ...(timer.kind === 'focus' ? { folder: timer.folder ?? null, note: timer.note ?? null } : {}),
    ...(timer.kind === 'focus' && end < deadline(timer) && end - timer.startedAt < EARLY_FINISH_MS ? { partial: true as const } : {}),
    taskId: timer.kind === 'focus' ? timer.taskId : null, start, end, planned: timer.planned,
  }
  const gapBreak = breakBeforeFocus(state, record)
  const records = [...state.records]
  if (gapBreak) records.push(gapBreak)
  records.push(record)
  return orderChangedDay(state, { ...state, timer: null, records }, record.planDay!)
}

/** Where an open break stands as ended when nobody ended it. */
function breakLimit(timer: BreakTimer, state: Plan): number {
  const day = timerDay(state, timer)
  const cutoff = dayDeadline(state, day)
  let limit = deadline(timer) + BREAK_GRACE_MS
  if (cutoff !== null) limit = Math.min(limit, cutoff)
  return limit
}

/** What time alone decides: an unattended break ends at its limit, and a pomodoro nobody confirmed counts at its
 *  planned length once its day or its deadline has passed. */
export function advance(state: Plan, now: number, available = allModules): Plan {
  let next = advanceTimer(state, now)
  if (next !== state && state.timer?.kind === 'focus') next = updateTurn(state, next, timerDay(state, state.timer), available)
  const from = next.settings.carryDay
  if (!from) return next
  const day = activePlanDay(next, now)
  if (!carryDue(next, day) || dayLocked(next, day, now)) return next
  const base = dailyPlan(next, day)
  const result = { ...next }
  let rows = base
  if (from < day) {
    // Only the latest snapshot continues. Never rescan older incomplete lists.
    rows = mergeChecklists(next, rows, next.days[from] ?? [], day, from)
    result.settings = { ...next.settings, carryDay: day }
    delete result.automaticDays
  }
  if (next.carryBaseline) {
    const pending = { ...next.carryBaseline }
    for (const [date, ids] of Object.entries(pending)) {
      if (date >= day) continue
      // Keep siblings visible for path disambiguation, even when only one is eligible.
      rows = mergeChecklists(next, rows, next.days[date] ?? [], day, date, new Set(ids))
      delete pending[date]
    }
    if (Object.keys(pending).length) result.carryBaseline = pending
    else delete result.carryBaseline
  }
  if (rows.every((row, i) => row === base[i])) return result
  if (!next.days[day]) result.automaticDays = [...(result.automaticDays ?? []), day]
  result.days = { ...next.days, [day]: rows }
  return trackRevisitedDay(next, result, day)
}

export function carryDue(state: Plan, day: string) {
  return !!state.settings.carryDay && (state.settings.carryDay < day || Object.keys(state.carryBaseline ?? {}).some(date => date < day))
}

// Capture the original IDs once, so removing and undoing a task on a
// revisited date cannot replay work already deleted on the later date.
function trackRevisitedDay(previous: Plan, next: Plan, day: string) {
  if (!next.settings.carryDay || day >= next.settings.carryDay || next.carryBaseline?.[day]
    || next.days[day] === previous.days[day]) return next
  const ids = (previous.days[day] ?? []).flatMap(row =>
    row.children?.filter(task => !task.done).map(task => JSON.stringify([row.id, task.id])) ?? [])
  return { ...next, carryBaseline: { ...next.carryBaseline, [day]: [...new Set(ids)] } }
}

function advanceTimer(state: Plan, now: number): Plan {
  const timer = state.timer
  if (!timer) return state
  if (timer.kind === 'break') {
    const limit = breakLimit(timer, state)
    return now >= limit ? settle(state, timer, limit) : state
  }
  const end = deadline(timer)
  const day = timerDay(state, timer)
  const cutoff = dayDeadline(state, day)
  if (cutoff !== null && now >= cutoff) return settle(state, timer, Math.min(end, cutoff))
  return now >= end && cutoff === null && now >= midnight(shiftDay(day, 1), state.settings) ? settle(state, timer, end) : state
}

function taskInput(value: TaskInput): TaskInput {
  const title = value.title.trim()
  if (title.length > TITLE_LIMIT) throw new Error('Keep the task title within ' + TITLE_LIMIT + ' characters.')
  if (value.estimate !== null && !isWhole(value.estimate, 0, 1440)) throw new Error('Enter a whole target of 0 to 1,440 minutes.')
  if (value.day !== null && !isDay(value.day)) throw new Error('Choose a valid plan date.')
  return { title, estimate: value.estimate, day: value.day, note: value.note?.trim() || null }
}

function changeTask(state: Plan, id: string, change: (task: Task) => Task): Plan {
  if (!state.tasks.some(task => task.id === id)) throw new Error('This task is no longer available.')
  return { ...state, tasks: state.tasks.map(task => task.id === id ? change(task) : task) }
}

function renameNote(state: Plan, from: string, to: string): Plan {
  const renamed = (path: string | null) =>
    path === from || path?.startsWith(from + '/') ? to + path.slice(from.length) : path
  const rename = (task: Task) => {
    const folder = renamed(task.folder), note = renamed(task.note)
    const children = task.children?.map(child => {
      const rich = moveContent(child, path => renamed(path)!)
      const path = renamed(child.path)
      const subtasks = child.subtasks?.map(item => {
        if (item.content) return moveContent(item, path => renamed(path)!)
        if (!item.path) return item
        const updated = renamed(item.path)!
        if (updated === item.path) return item
        return { ...item, path: updated, title: item.customTitle ? item.title : noteBase(updated) }
      })
      if (rich === child && path === child.path && !subtasks?.some((item, i) => item !== child.subtasks![i])) return child
      if (child.content) return { ...rich, ...(subtasks && { subtasks }) }
      const title = path && path !== child.path && !child.customTitle ? path.split('/').at(-1)! : child.title
      return { ...child, path, title, ...(subtasks && { subtasks }) }
    })
    return folder === task.folder && note === task.note && children?.every((child, i) => child === task.children![i]) !== false
      ? task : { ...task, folder, note, ...(children ? { children } : {}) }
  }
  const tasks = state.tasks.map(rename)
  const snapshots = (plans: DayPlans) => Object.fromEntries(Object.entries(plans).map(([day, rows]) => {
    const updated = rows.map(rename)
    // A deleted folder can still own a budget and checklist at the destination path.
    if (!uniquePlanRows(updated)) throw new Error('Folder rename conflicts with an existing plan module. Saved paths were kept.')
    return [day, updated]
  }))
  const renameLink = <T extends { folder?: string | null; note?: string | null }>(item: T): T => {
    const folder = item.folder && renamed(item.folder), note = item.note && renamed(item.note)
    return folder === item.folder && note === item.note ? item : { ...item, ...(folder ? { folder } : {}), ...(note ? { note } : {}) }
  }
  const renameAssignment = <T extends TimeRecord | FocusTimer>(entry: T, day: string) => {
    let next = renameLink(entry)
    if (entry.links?.some(link => 'path' in link && renamed(link.path) !== link.path)) {
      next = { ...next, links: entry.links.map(link => 'path' in link ? { path: renamed(link.path)! } : link) }
    }
    const module = planModuleForFocus(state.days[day] ?? [], entry)
    const renameTask = (task: TaskAssignment) => {
      if (task.content) return moveContent(task, path => renamed(path)!)
      const child = !task.parent ? module?.children?.find(child => child.id === task.id) : undefined
      const oldPath = task.path ?? legacyPath(task, child)
      const path = oldPath && renamed(oldPath)
      if (!path || path === oldPath) return task
      if (task.parent) return { ...task, path, title: task.customTitle ? task.title : noteBase(path) }
      const automatic = !task.customTitle && (child?.path === oldPath && child.title === task.title ? !child.customTitle : task.title === oldPath.split('/').at(-1))
      const title = automatic ? path.split('/').at(-1)! : task.title
      return { ...task, title, path }
    }
    if (entry.tasks) {
      const tasks = entry.tasks.map(task => {
        const moved = renameTask(task)
        const parent = task.parent && renameTask(task.parent)
        return parent === task.parent ? moved : { ...moved, parent }
      })
      if (tasks.some((task, index) => task !== entry.tasks![index])) return { ...next, tasks: tasks }
    }
    return next
  }
  const timer = state.timer?.kind === 'focus' ? renameAssignment(state.timer, timerDay(state, state.timer)) : state.timer
  const records = state.records.map(record => {
    const next = renameAssignment(record, recordDay(state, record))
    const tasks = record.additionalTasks
    if (!tasks?.some(task => renamed(task.note) !== task.note)) return next
    return { ...next, additionalTasks: tasks.map(task => ({ ...task, note: renamed(task.note) })) }
  })
  if (timer === state.timer && records.every((record, index) => record === state.records[index]) && tasks.every((task, index) => task === state.tasks[index]) && ![...Object.values(state.days), ...Object.values(state.defaults)].some(rows => rows.some(row => rename(row) !== row))) return state
  return syncPlanTitles({ ...state, tasks, records, timer, days: snapshots(state.days), defaults: snapshots(state.defaults) })
}

function recordRange(state: Plan, value: RecordInput, known: TimeRecord | undefined, now: number, gap?: SelectedGap) {
  if (gap) {
    requireOpenDay(state, gap.day, now)
    const available = dayGaps(state, gap.day).some(row => row.start === gap.start && row.end === gap.end)
    if (!available) throw new Error('This gap has changed. Select it again on the timeline.')
    if (known) {
      const previous = known.end === gap.start && value.start === known.start && value.end === gap.end
      const next = known.start === gap.end && value.start === gap.start && value.end === known.end
      if (!previous && !next) throw new Error('Select a record adjacent to this gap.')
    } else if (value.start < gap.start || value.end > gap.end) throw new Error('Keep the entry within the selected gap.')
  }
  if (known && value.start === known.start && value.end === known.end) return { start: known.start, end: known.end }
  if (!gap && value.end > value.start && value.end - value.start < MINUTE) throw new Error('A record must last at least one minute.')
  const neighbors = state.records.filter(r => r !== known && isTimelineRecord(r))
  const precise = gap || (known && (known.start % MINUTE !== 0 || known.end % MINUTE !== 0))
  // Gap fills and drags already carry exact neighbor endpoints. Typed times have minute precision.
  // A record continued from an exact endpoint can reach a full minute between minute ticks.
  const handoff = neighbors.some(r => r.end === value.start)
  const from = precise || handoff ? value.start : floorMinute(value.start)
  // Edited ends are already resolved: Now is exact, while typed times use minute precision.
  const to = precise || known || handoff || neighbors.some(r => r.start === value.end) || value.end === state.timer?.startedAt ? value.end : floorMinute(value.end)
  if (!isTime(from) || !isTime(to) || to <= from) throw new Error('The end time must be after the start time.')
  let start = from, end = to
  for (const other of neighbors) {
    if (from >= other.end || to <= other.start) continue
    if (other.start < from && other.end < to && other.end - from < MINUTE) start = Math.max(start, other.end)
    else if (from < other.start && to < other.end && to - other.start < MINUTE) end = Math.min(end, other.start)
    else throw new Error('That time overlaps the record from ' + wallClock(other.start, state.settings) + ' to ' + wallClock(other.end, state.settings) + '.')
  }
  if (state.timer && end > state.timer.startedAt) {
    if (start >= state.timer.startedAt || end - state.timer.startedAt >= MINUTE) throw new Error('That time overlaps the running timer.')
    end = state.timer.startedAt
  }
  if (end <= start) throw new Error('The end time must be after the start time.')
  if (!gap && end - start < MINUTE) throw new Error('A record must last at least one minute.')
  if (end - start > MAX_RECORD_MS) throw new Error('A record can be at most 24 hours long.')
  if (end > now) throw new Error('A record cannot end in the future.')
  return { start, end }
}

export function focusRecordDay(state: Plan, start: number, known?: TimeRecord): string {
  return known?.kind === 'focus' && start === known.start ? recordDay(state, known) : activePlanDay(state, start)
}

function sessionTasks(selected: TaskAssignment[], children: PlanTask[], previous: TaskAssignment[]) {
  const saved = new Map<string, TaskAssignment>()
  const planned = new Map(planAssignments(children).map(task => [assignmentKey(task), task]))
  for (const input of selected) {
    const key = assignmentKey(input)
    const prior = previous.find(task => assignmentKey(task) === key && (!input.standalone || task.path === input.path))
    const child = planned.get(key)
    // Editing a comment must not replace a recorded sentence with today's edited task.
    // Legacy assignments without paths can still recover an explicitly reselected file.
    const recover = prior && input.path && input.path === legacyPath(prior, child)
    // Unlinking and deliberately reselecting an edited lesson supplies the current
    // plan snapshot. A draft note or an undo still carries the old snapshot.
    const relink = prior && child && !input.standalone && !sameAssignment(input, prior) && sameAssignment(input, child)
    let task = prior && !recover && !relink ? prior : child
    // A standalone file can outlive a rename that leaves its old file-derived ID in use.
    if (input.standalone && input.path && task?.path !== input.path) {
      task = sessionFile(input.path, children, [...previous.filter(item => item !== prior), ...saved.values()])
    }
    if (!task) throw new Error('Choose a task from the plan for this date.')
    const comment = input.comment ?? prior?.comment
    if (comment && comment !== prior?.comment && comment.length > NOTES_LIMIT) throw new Error('Keep the notes under ' + NOTES_LIMIT + ' characters.')
    bindSessionTask(saved, { ...task, ...(comment !== undefined && { comment }) })
  }
  return [...saved.values()]
}

function recordInput(state: Plan, id: string, value: RecordInput, now: number, gap?: SelectedGap): RecordInput & Pick<TimeRecord, 'note'> {
  if (!isKind(value.kind) || !isType(value.type)) throw new Error('Choose what kind of time this was.')
  const known = state.records.find(record => record.id === id)
  const additionalTypes = value.kind === 'other' ? value.additionalTypes : undefined
  if (additionalTypes) {
    const existing = known?.kind === 'other' ? [known.type, ...(known.additionalTypes ?? [])] : []
    if (!validAdditionalTypes(value.kind, value.type, additionalTypes)
      || ![value.type, ...additionalTypes].every(id => isGapLabel(id) || existing.includes(id))) {
      throw new Error('Choose what kind of time this was.')
    }
  }
  const { start, end } = recordRange(state, value, known, now, gap)
  const taskId = value.kind === 'focus' ? value.taskId : null
  const focus = value.kind === 'focus'
  const day = focusRecordDay(state, start, known)
  const oldFocus = focus && known?.kind === 'focus' ? known : undefined
  const prior = oldFocus && oldFocus.taskId === taskId && recordDay(state, oldFocus) === day ? oldFocus : undefined
  const selected = focus && !prior ? dailyPlan(state, day).find(row => row.id === taskId) : undefined
  if (focus && !prior && !selected) throw new Error('Choose a task from the plan for this date.')
  const module = selected ?? (prior && planModuleForFocus(dailyPlan(state, day), prior))
  const tasks = focus ? sessionTasks(value.tasks ?? prior?.tasks ?? [], module?.children ?? [], prior?.tasks ?? []) : []
  // A queued settlement must not transfer a new note to a rewritten assignment.
  if ((value.complete || value.reopen) && value.tasks) {
    const resolved = new Map(tasks.map(item => [assignmentKey(item), item]))
    for (const item of value.tasks) {
      const current = resolved.get(assignmentKey(item))
      if (!current || !sameAssignment(item, current)) throw new Error('The plan changed. Reload the draft.')
    }
  }
  const folder = focus ? prior?.folder ?? selected?.folder ?? null : undefined
  const note = prior?.note ?? null
  const moduleTitle = selected?.folder ? categoryName(selected) : selected && taskName(selected)
  const title = prior?.title ?? moduleTitle ?? value.title.trim()
  if (title.length > NOTES_LIMIT) throw new Error('Keep the notes under ' + NOTES_LIMIT + ' characters.')
  const activityName = focus ? prior?.activityName : value.kind === 'other' && known?.kind === 'other' && known.type === value.type ? known.activityName : undefined
  if (activityName && activityName.length > NOTES_LIMIT) throw new Error('Keep the notes under ' + NOTES_LIMIT + ' characters.')
  if (value.kind !== 'break' && !activityName && !title && !value.type && taskId === null && !(known && known.kind === value.kind && known.type === value.type && !known.title && !known.activityName)) throw new Error('Say what this time was, or choose a type.')
  const comment = value.comment === undefined || value.comment === oldFocus?.comment ? oldFocus?.comment : value.comment.trim()
  if (comment && comment !== oldFocus?.comment && comment.length > NOTES_LIMIT) throw new Error('Keep the notes under ' + NOTES_LIMIT + ' characters.')
  const paths = new Set(tasks.map(task => task.path))
  const links = (value.links ?? known?.links)?.filter(link => !('path' in link) || !paths.has(link.path))
  if (links && !links.every(isRecordLink)) throw new Error('Choose a vault item or a web address.')
  const focusType = prior?.type ?? (oldFocus?.type === 'pomodoro' ? 'pomodoro' : null)
  return { note, ...(focus && (!oldFocus || value.tasks || prior?.tasks) ? { tasks } : {}), ...(activityName ? { activityName } : {}), ...(links?.length ? { links } : {}), ...(folder !== undefined ? { folder } : {}), ...(focus && comment !== undefined ? { comment } : {}),
    ...(additionalTypes ? { additionalTypes } : {}),
    kind: value.kind, type: focus ? focusType : value.kind === 'break' ? null : value.type, title, taskId, start, end }
}

// A settlement may explicitly complete or reopen selected leaves. Validate against the live
// plan and the saved assignment, then publish both changes in the same store write.
function updateCompletion(state: Plan, record: TimeRecord, { complete = [], reopen = [] }: RecordInput, now: number): Plan {
  const day = recordDay(state, record)
  const rows = dailyPlan(state, day)
  const module = planModuleForFocus(rows, record)
  const selected = new Map(record.tasks?.map(item => [assignmentKey(item), item]))
  const planned = new Map(planAssignments(module?.children ?? []).map(item => [assignmentKey(item), item]))
  const changes = new Map<string, boolean>()
  const invalid = () => new Error('The plan changed. Reload the draft.')
  if (!module?.children || record.kind !== 'focus') throw invalid()
  const done = completionTimes(module.children)
  const change = (item: TaskAssignment, checked: boolean) => {
    const key = assignmentKey(item)
    const current = planned.get(key), saved = selected.get(key)
    if (!current || !saved || saved.standalone || !sameAssignment(current, item) || !sameAssignment(current, saved)) throw invalid()
    if (changes.has(key)) throw invalid()
    changes.set(key, checked)
  }
  for (const item of complete) change(item, true)
  for (const item of reopen) {
    if (done.get(assignmentKey(item)) !== item.completedAt) throw invalid()
    change(item, false)
  }
  const children = module.children.map(task => {
    const checked = changes.get(assignmentKey(task))
    if (checked !== undefined) {
      if (task.subtasks) throw invalid()
      return task.done === checked ? task : markPlanTask(task, checked, now)
    }
    if (!task.subtasks) return task
    return withSubtasks(task, task.subtasks.map(lesson => {
      const checked = changes.get(assignmentKey({ ...lesson, parent: task }))
      if (checked === undefined || checked === !!lesson.completed) return lesson
      const updated = { ...lesson }
      if (checked) updated.completed = { day, at: now }
      else delete updated.completed
      return updated
    }), now)
  })
  const updated = { ...module, children: groupRows(children, task => task.done) }
  return { ...state, days: { ...state.days, [day]: rows.map(row => row === module ? updated : row) },
    tasks: day === activePlanDay(state, now) ? state.tasks.map(row => row.id === module.id ? updated : row) : state.tasks }
}

function saveTimelineRecord(state: Plan, record: TimeRecord & { planDay: string }, today: string, input: RecordInput, previous?: TimeRecord): Plan {
  const day = record.planDay
  let { days, tasks } = state
  if (record.kind === 'focus') {
    if (input.addToPlan?.length) {
      const rows = storedPlanOn(state, day)
      const module = planModuleForFocus(rows, record)
      if (!module || !record.tasks?.length) throw new Error('The plan changed. Reload the draft.')
      // Normalizing a standalone file can change its local ID if a renamed file still uses it.
      const requested = new Set(input.addToPlan.map(id => {
        const task = input.tasks?.find(item => !item.parent && item.id === id)
        const binding = task?.standalone ? record.tasks?.find(item => item.path === task.path) : record.tasks?.find(item => !item.parent && item.id === id)
        if (!task || !binding || binding.parent) throw new Error('The plan changed. Reload the draft.')
        return binding.id
      }))
      const synced = addRecordTasksToPlan(module.children ?? [], record.tasks, requested)
      record = { ...record, tasks: synced.bindings }
      if (synced.children !== module.children) {
        const updated = { ...module, children: synced.children }
        days = { ...days, [day]: rows.map(row => row.id === module.id ? updated : row) }
        if (day === today) tasks = tasks.map(row => row.id === module.id ? updated : row)
      }
    }
    if (!previous && !days[day]) days = { ...days, [day]: dailyPlan(state, day) }
  }
  const records = previous ? state.records.map(row => row === previous ? record : row) : [...state.records, record]
  const next = { ...state, days, tasks, records }
  if (record.kind === 'focus') freezePlan(next, day)
  return next
}

function beginBreak(state: Plan, id: string, minutes: number, now: number): Plan {
  if (!BREAK_OPTIONS.includes(minutes)) throw new Error('Choose a break of 5 to 60 minutes in five-minute steps.')
  if (state.records.some(record => record.id === id)) throw new Error('This break was already started.')
  return { ...state, timer: { kind: 'break', planDay: activePlanDay(state, now), id, startedAt: now, planned: minutes } }
}

/** A pomodoro that is completely over is followed by its break at once, while the day still has focus time. */
function restAfter(state: Plan, id: string, now: number): Plan {
  const cutoff = dayDeadline(state, activePlanDay(state, now))
  if (cutoff !== null && now >= cutoff) return state
  return beginBreak(state, id, breakAfter(state, now), now)
}

/** Only called on a freshly created result of a successful edit. */
function freezePlan(next: Plan, day: string) {
  if (!next.automaticDays?.includes(day)) return
  next.automaticDays = next.automaticDays.filter(date => date !== day)
  if (!next.automaticDays.length) delete next.automaticDays
}

export function reduce(state: Plan, action: Action, now: number, available = allModules): Plan {
  if (action.type === 'refresh-module-availability') return restoreAvailableModules(state, activePlanDay(state, now), available)
  if (action.type === 'start-focus') state = restoreAvailableModules(state, activePlanDay(state, now), available)
  let next = applyAction(state, action, now, available)
  if (action.type === 'start-focus' && next.timer) freezePlan(next, timerDay(next, next.timer))
  if (action.type === 'save-plan' || action.type === 'regenerate-plan') freezePlan(next, action.day)
  // Undoing a Later move supplies the original module order, including its place among completed modules.
  if (action.type === 'save-plan' && action.laterTransfer?.restoreAt === undefined)
    next = orderChangedDay(state, next, action.day, action.restoreModulePosition, action.reorderedModules)
  if (action.type === 'edit-record' || action.type === 'add-record' || action.type === 'delete-record') {
    const before = state.records.find(record => record.id === action.id)
    const after = next.records.find(record => record.id === action.id)
    const days = new Set([before && recordDay(state, before), after && recordDay(next, after)])
    for (const day of days) if (day) next = orderChangedDay(state, next, day)
  }
  if (next === state || action.type === 'set-best-alignment' || action.type === 'save-reflection') return next
  const day = activePlanDay(next, now)
  if (!next.settings.carryDay && next.carryBaseline) delete next.carryBaseline
  next = trackRevisitedDay(state, next, day)
  if (action.type === 'start-focus' || (state.timer?.kind === 'focus' && state.timer.id !== next.timer?.id)) {
    next = updateTurn(state, next, state.timer?.kind === 'focus' ? timerDay(state, state.timer) : day, available)
  }
  return next
}

function applyAction(state: Plan, request: Exclude<Action, { type: 'refresh-module-availability' }>, now: number, available = allModules): Plan {
  const { timer, settings } = state
  const today = activePlanDay(state, now)
  // Resolve against the queued state so a newly started session is protected too.
  const regenerate = request.type === 'regenerate-plan'
  const action = regenerate
    ? { ...request, type: 'save-plan' as const, rows: regeneratedRows(state, request.day) }
    : request
  if ((action.type === 'edit-record' || action.type === 'delete-record') && action.expected &&
      JSON.stringify(action.expected) !== JSON.stringify(state.records.find(row => row.id === action.id))) {
    throw new Error('This record changed. Reopen the editor.')
  }
  switch (action.type) {
    case 'extend-deadline':
      return extendDeadline(state, action.day, action.until, now)
    case 'finish-day': {
      const extension = state.extensions?.[today]
      if (timer || action.day !== today || !extension || action.expected !== extension.until || extension.until <= now)
        throw new Error('The deadline changed. Reopen the time picker.')
      return advance({ ...state, extensions: { ...state.extensions, [today]: { until: now, finished: true } } }, now, available)
    }
    case 'set-focus-hours': {
      if (action.day !== today) throw new Error('Choose a valid plan date.')
      if (action.hours) validateFocusHours(action.hours)
      const next = setDailyFocusHours(state, today, action.hours, now)
      const extension = state.extensions?.[today]
      if (extension && !extension.finished && extension.until > (focusOpensAt(next, shiftDay(today, 1)) ?? Infinity))
        throw new Error('The next focus start overlaps the extended deadline.')
      const cutoff = dayDeadline(next, today)
      if (state.stops[today] === undefined && timer && timerDay(state, timer) === today && cutoff !== null && cutoff <= now) {
        return settle(next, timer, timer.kind === 'focus' ? Math.min(now, deadline(timer)) : now)
      }
      return next
    }
    case 'remove-module-suggestion': {
      const key = moduleNameKey(action.name)
      const hidden = settings.hiddenModuleNames ?? []
      if (!key || hidden.includes(key)) return state
      return { ...state, settings: { ...settings, hiddenModuleNames: [...hidden, key] } }
    }
    case 'save-default-plan':
    case 'save-plan': {
      const templateOnly = action.type === 'save-default-plan'
      if (!templateOnly) requireOpenDay(state, action.day, now)
      if (templateOnly && action.fromPlan !== undefined && action.fromPlan !== planBasis(state, action.day))
        throw new Error('The plan changed. Reload the draft.')
      const day = action.day
      const basis = templateOnly ? JSON.stringify(defaultPlanOn(state, today)) : planBasis(state, day)
      const editingHistory = !templateOnly && action.historical && !action.asDefault && day < today
      if (!isDay(day) || (day !== today && !editingHistory) || basis !== action.basis) throw new Error('The plan changed. Reload the draft.')
      if (!action.rows.every(row => isTask(row) && row.estimate !== null) || !uniquePlanRows(action.rows))
        throw new Error('Choose unique modules and valid minute targets.')
      if (action.rows.some(row => !row.folder && (!specificTask(row).trim() || specificTask(row).trim().length > TITLE_LIMIT)))
        throw new Error('Enter a specific task for each Other item.')
      const previousRows = templateOnly && action.fromPlan === undefined ? defaultPlanOn(state, day) : dailyPlan(state, day)
      const transfer = !templateOnly ? action.laterTransfer : undefined
      let later = state.later
      if (transfer) {
        if (day !== today) throw new Error('Choose a valid plan date.')
        const index = later.findIndex(note => note.id === transfer.note.id)
        if (transfer.restoreAt === undefined) {
          if (later[index]?.state !== 'open' || later[index].text !== transfer.note.text) throw new Error('This note has changed.')
          later = later.filter((_, i) => i !== index)
        } else {
          if (index >= 0) throw new Error('This note has changed.')
          later = later.slice()
          later.splice(transfer.restoreAt, 0, transfer.note)
        }
      }
      if (!regenerate && action.rows.some(row => {
        if (row.estimate! <= 1440) return false
        const prior = previousRows.find(item => item.id === row.id)
        // Undo may restore an inherited aggregate above the manual target limit.
        if ((!prior || transfer?.restoreAt !== undefined) && !templateOnly && row === action.restoredModule && row.day === day) return false
        return prior?.estimate !== row.estimate
      }))
        throw new Error('Enter a whole target of 0 to 1,440 minutes.')
      const rows = action.rows.map(row => {
        const normalized = { ...row, title: row.title.trim(), day, completedAt: null }
        if (templateOnly || !row.children?.length) return normalized
        const prior = previousRows.find(item => item.id === row.id)
        const previous = new Map(prior?.children?.map(task => [task.id, task]))
        normalized.children = row.children.map(task => {
          const before = previous.get(task.id)
          return before && before.done !== task.done
            ? markPlanTask(task, task.done, task.completedAt ?? now) : task
        })
        return normalized
      })
      const catalog = new Map(state.tasks.map(task => [task.id, task]))
      for (const row of rows) {
        if (state.records.some(record => record.id === row.id) || state.timer?.id === row.id || (catalog.has(row.id) && catalog.get(row.id)!.folder !== row.folder)) throw new Error('The plan changed. Reload the draft.')
        if ((!templateOnly && day === today) || !catalog.has(row.id)) catalog.set(row.id, row)
      }
      let days = state.days
      if (!templateOnly) days = { ...days, [day]: rows }
      // Keep today's visible plan independent, even when it was only a virtual copy of the default.
      else if (!days[today]) days = { ...days, [today]: dailyPlan(state, today) }
      let settings = state.settings
      if (!templateOnly && settings.hiddenModuleNames?.length) {
        // Only adding or renaming an Other module brings its suggestion back.
        const added = otherModuleKeys(rows)
        for (const key of otherModuleKeys(previousRows)) added.delete(key)
        const hidden = settings.hiddenModuleNames.filter(key => !added.has(key))
        if (hidden.length !== settings.hiddenModuleNames.length) settings = { ...settings, hiddenModuleNames: hidden }
      }
      const next = { ...state, settings, later, tasks: [...catalog.values()], days,
        defaults: templateOnly || action.asDefault ? { ...state.defaults, [today]: defaultRows(rows) } : state.defaults }
      if (templateOnly) freezePlan(next, today)
      if (templateOnly || action.asDefault) {
        for (const date of next.automaticDays ?? []) {
          if (date < today || (!templateOnly && date === day) || !days[date] || dayLocked(state, date, now)) continue
          const base = defaultPlanOn(next, date)
          next.days = { ...next.days, [date]: mergeChecklists(next, base, days[date], date, date) }
        }
      }
      return templateOnly || regenerate ? next : syncPlanTitles(next, day)
    }
    case 'park': {
      const text = action.text.trim()
      if (!text || text.length > LATER_TEXT_LIMIT || state.later.some(note => note.id === action.id)) throw new Error('Enter a thought of 1–300 characters.')
      return { ...state, later: [...state.later, { id: action.id, text, state: 'open' }] }
    }
    case 'save-reflection': {
      if (!isDay(action.day)) throw new Error('Choose a valid plan date.')
      const current = state.reflections?.[action.day]
      if (action.text === current) return state
      if (current !== action.expected) throw new Error('This reflection has changed.')
      return { ...state, reflections: { ...state.reflections, [action.day]: action.text } }
    }
    case 'edit-park': {
      const current = state.later.find(note => note.id === action.id)
      if (!current || current.state !== 'open' || current.text !== action.expected) throw new Error('This note has changed.')
      if (action.text === current.text) return state
      const text = action.text.trim()
      if (!text) throw new Error('Enter a thought.')
      if (current.text.length <= LATER_TEXT_LIMIT && text.length > LATER_TEXT_LIMIT) throw new Error('Enter a thought of 1–300 characters.')
      return { ...state, later: state.later.map(note => note === current ? { ...note, text } : note) }
    }
    case 'park-state': {
      if (!state.later.some(note => note.id === action.id && note.state === action.expected)) throw new Error('This note has changed.')
      return { ...state, later: state.later.map(note => note.id === action.id ? { ...note, state: action.value } : note) }
    }
    case 'add-task':
      if (state.tasks.some(task => task.id === action.id)) throw new Error('This task was already added.')
      return { ...state, tasks: [...state.tasks, { ...taskInput(action), folder: action.folder ?? null, id: action.id, completedAt: null }] }
    case 'edit-task':
      return changeTask(state, action.id, task => ({ ...task, ...taskInput(action) }))
    case 'set-estimate':
      return changeTask(state, action.id, task => ({ ...task, ...taskInput({ ...task, estimate: action.estimate }) }))
    case 'set-task-folder':
      return changeTask(state, action.id, task => ({ ...task, folder: action.folder }))
    case 'set-task-detail':
      return changeTask(state, action.id, task => ({ ...task, ...taskInput({ ...task, title: action.title ?? task.title, note: action.note === undefined ? task.note : action.note }) }))
    case 'toggle-task':
      return changeTask(state, action.id, task => ({ ...task, completedAt: task.completedAt === null ? now : null }))
    case 'plan-task':
      if (action.day !== null && !isDay(action.day)) throw new Error('Choose a valid plan date.')
      return changeTask(state, action.id, task => ({ ...task, day: action.day }))
    case 'delete-task': {
      if (!state.tasks.some(task => task.id === action.id)) return state
      // Its records stay: the time was spent, and each keeps the title it was recorded under.
      return {
        ...state, tasks: state.tasks.filter(task => task.id !== action.id),
        timer: timer?.kind === 'focus' && timer.taskId === action.id ? { ...timer, taskId: null } : timer,
      }
    }
    case 'move-task': {
      const moved = state.tasks.find(task => task.id === action.id)
      if (!moved || action.id === action.target) return state
      const rest = state.tasks.filter(task => task !== moved)
      const index = rest.findIndex(task => task.id === action.target)
      if (index < 0) return state
      rest.splice(index + (action.after ? 1 : 0), 0, moved)
      return rest.every((task, position) => task === state.tasks[position]) ? state : { ...state, tasks: rest }
    }
    case 'rename-note':
      return renameNote(state, action.from, action.to)
    case 'start-focus': {
      if (timer?.kind === 'focus') throw new Error('End the current focus before starting another.')
      if (!FOCUS_OPTIONS.includes(action.minutes)) throw new Error('Choose a focus of 25 to 60 minutes.')
      const opens = focusOpensAt(state, today)
      if (opens !== null && now < opens) throw new Error('Focus starts at ' + wallClock(opens, settings) + '.')
      const cutoff = dayDeadline(state, today)
      if (cutoff !== null && now + action.minutes * MINUTE > cutoff) {
        throw new Error(now >= cutoff ? 'Focus ended at ' + wallClock(cutoff, settings) + ' today.'
          : 'Choose a focus that can finish by ' + wallClock(cutoff, settings) + '.')
      }
      const task = action.manualDay === undefined ? suggestedModule(state, today, available)
        : action.manualDay === today && dailyPlan(state, today).find(row =>
          row.id === action.taskId && hasFocusBudget(row) && available(row))
      if (!task || task.id !== action.taskId) throw new Error('Choose a module from the plan for this date.')
      const note = task.folder ? action.note ?? null : task.note
      const selected = [...(action.tasks ?? [])]
      if (note) selected.push(taskForPath(note, task.children ?? [], selected))
      const tasks = sessionTasks(selected, task.children ?? [], [])
      const references = (action.links ?? []).filter(link => !('path' in link) || !tasks.some(task => task.path === link.path))
      const title = task.folder ? categoryName(task) : taskName(task)
      if (state.tasks.some(item => item.id === action.id) || state.records.some(record => record.id === action.id)) {
        throw new Error('This focus was already started.')
      }
      // Whatever break is open ends where the focus begins.
      const base = timer ? settle(state, timer, Math.min(now, breakLimit(timer, state))) : state
      return {
        ...base,
        days: base.days[today] ? base.days : { ...base.days, [today]: dailyPlan(base, today) },
        timer: { kind: 'focus', planDay: today, id: action.id, taskId: task.id, folder: task.folder, note: null,
          tasks,
          ...(references.length ? { links: references } : {}),
          title, startedAt: now, planned: action.minutes },
      }
    }
    case 'set-focus-tasks': {
      if (timer?.kind !== 'focus' || timer.id !== action.id ||
        JSON.stringify(timer.tasks ?? []) !== JSON.stringify(action.expected)) throw new Error('This record changed. Reopen the editor.')
      const day = timerDay(state, timer)
      requireOpenDay(state, day, now)
      const module = planModuleForFocus(dailyPlan(state, day), timer)
      const tasks = sessionTasks(action.tasks, module?.children ?? [], timer.tasks ?? [])
      return { ...state, timer: { ...timer, tasks } }
    }
    case 'stop-focus': {
      if (timer?.kind !== 'focus' || timer.id !== action.id) return state
      const end = deadline(timer)
      if (now < end && now - timer.startedAt < EARLY_FINISH_MS) throw new Error('Focus for at least 15 minutes before recording. To end earlier, choose Discard.')
      return restAfter(settle(state, timer, now), action.breakId, now)
    }
    case 'add-overtime': {
      if (timer?.kind !== 'focus' || timer.id !== action.id) throw new Error('That overtime is no longer available.')
      if (now < deadline(timer)) throw new Error('There is no extra focus time to add yet.')
      return restAfter(settle(state, timer, now), action.breakId, now)
    }
    case 'discard-focus': {
      if (timer?.kind !== 'focus' || timer.id !== action.id) return state
      const elapsed = now - timer.startedAt
      if (elapsed >= EARLY_FINISH_MS) {
        throw new Error(`This focus is long enough to count. Choose “Record ${Math.floor(elapsed / MINUTE)} min & rest”.`)
      }
      return orderChangedDay(state, { ...state, timer: null }, timerDay(state, timer))
    }
    case 'start-break': {
      if (action.focusId !== undefined && (timer?.kind !== 'focus' || timer.id !== action.focusId)) return state
      const cutoff = dayDeadline(state, today)
      if (cutoff !== null && now >= cutoff) throw new Error('Focus ended at ' + wallClock(cutoff, settings) + ' today.')
      if (timer?.kind === 'break') {
        return action.minutes === undefined ? state : applyAction(state, { type: 'set-break', minutes: action.minutes }, now)
      }
      if (!timer) return beginBreak(state, action.id, action.minutes ?? settings.shortBreak, now)
      const end = deadline(timer)
      if (now < end) throw new Error('End the current focus before starting a break.')
      // Taking the break records the pomodoro at its planned length: whatever ran past it is not focus.
      const settled = settle(state, timer, end)
      return beginBreak(settled, action.id, action.minutes ?? breakAfter(settled, end), now)
    }
    case 'set-break':
      if (timer?.kind !== 'break') return state
      if (!BREAK_OPTIONS.includes(action.minutes)) throw new Error('Choose a break of 5 to 60 minutes in five-minute steps.')
      return { ...state, timer: { ...timer, planned: action.minutes } }
    case 'end-break':
      if (timer?.kind !== 'break' || timer.id !== action.id) return state
      return settle(state, timer, Math.max(timer.startedAt, Math.min(now, breakLimit(timer, state))))
    case 'add-sleep':
      if (sleepOn(state, action.day)) throw new Error('Sleep is already recorded for this day.')
      if (localDateTime(action.end, settings).slice(0, 10) !== action.day) throw new Error('Choose a wake time on the selected date.')
      return applyAction(state, { type: 'add-record', id: action.id, record: {
        kind: 'other', type: 'sleep', title: '', taskId: null, start: action.start, end: action.end,
      } }, now)
    case 'label-gap':
    case 'add-record': {
      if (state.records.some(record => record.id === action.id) || timer?.id === action.id) throw new Error('This record was already added.')
      if (action.type === 'label-gap' && (!action.labels.length || !action.labels.every(isGapLabel))) throw new Error('Choose what kind of time this was.')
      const record: RecordInput = action.type === 'label-gap' ? {
        kind: 'other', type: action.labels[0], ...(action.labels.length > 1 ? { additionalTypes: action.labels.slice(1) } : {}),
        title: '', taskId: null, start: action.gap.start, end: action.gap.end,
      } : action.record
      const input = recordInput(state, action.id, record, now, action.gap)
      const day = action.gap && (action.type === 'label-gap' || input.kind === 'break') ? action.gap.day : recordDay(state, input)
      requireOpenDay(state, day, now)
      return saveTimelineRecord(state, { ...input, planDay: day, id: action.id, planned: null }, today, record)
    }
    case 'edit-record': {
      const known = state.records.find(record => record.id === action.id)
      if (!known) throw new Error('This record is no longer available.')
      const owner = recordDay(state, known)
      requireOpenDay(state, owner, now)
      const input = recordInput(state, action.id, action.record, now, action.gap)
      const sleep = (r: RecordInput) => r.kind === 'other' && r.type === 'sleep'
      const move = sleep(input) !== sleep(known) || (sleep(input) ? input.end !== known.end : input.start !== known.start)
      const planDay = input.kind === 'focus' ? focusRecordDay(state, input.start, known) : move ? recordDay(state, input) : owner
      requireOpenDay(state, planDay, now)
      const next = { ...known, ...input, planDay }
      delete next.autoGapBreak
      if (!input.tasks) delete next.tasks
      if (!input.activityName) delete next.activityName
      if (!input.links) delete next.links
      if (!input.additionalTypes) delete next.additionalTypes
      if (next.kind !== 'focus') { delete next.folder; delete next.comment; delete next.additionalTasks }
      const saved = saveTimelineRecord(state, next, today, action.record, known)
      return action.record.complete?.length || action.record.reopen?.length ? updateCompletion(saved, next, action.record, now) : saved
    }
    case 'delete-record': {
      const record = state.records.find(r => r.id === action.id)
      if (!record) return state
      requireOpenDay(state, recordDay(state, record), now)
      return { ...state, records: state.records.filter(r => r !== record) }
    }
    case 'set-best-alignment':
      return action.value === settings.bestAlignment ? state : { ...state, settings: { ...settings, bestAlignment: action.value } }
    case 'settings': {
      const value = readSettings({ ...settings, ...action.value })
      if (timer) {
        const changed = (['dayStartHour', 'timeZone'] as const).some(name => value[name] !== settings[name])
        if (changed) throw new Error('End the running timer before changing when a day starts.')
      }
      if (value.timeZone !== settings.timeZone) {
        const zone = value.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone
        return { ...changeFocusHoursZone(state, now, zone), settings: value }
      }
      return { ...state, settings: value }
    }
  }
}

/** An explicitly saved default applies from its save date forward. */
export function defaultPlanOn(state: Plan, day: string): Task[] {
  const since = Object.keys(state.defaults).filter(date => date <= day).sort().at(-1)
  return since ? state.defaults[since].map(row => ({ ...row, day })) : []
}

function storedPlanOn(state: Plan, day: string): Task[] {
  return state.days[day] ?? defaultPlanOn(state, day)
}

export function dailyPlan(state: Plan, day: string): Task[] {
  return storedPlanOn(state, day).filter(row => row.folder !== null || specificTask(row).trim())
}

/** Reapply budgets in template order without copying or re-keying today's work. */
function regeneratedRows(state: Plan, day: string): Task[] {
  const defaults = defaultPlanOn(state, day)
  if (!defaults.length) throw new Error('The plan changed. Reload the draft.')
  const current = dailyPlan(state, day)
  const active = new Set(state.records.filter(r => r.kind === 'focus' && recordDay(state, r) === day).map(focusModuleKey))
  if (state.timer?.kind === 'focus' && timerDay(state, state.timer) === day) active.add(focusModuleKey(state.timer))
  const remaining = new Set(current)
  const rows = defaults.map(template => {
    const row = matchingModule(current, template, defaults)
    if (!row) return template
    remaining.delete(row)
    return { ...row, estimate: template.estimate }
  })
  for (const row of remaining) {
    if (row.children?.length || row.note || (row.title && row.folder) || active.has(planModuleKey(row)))
      rows.push({ ...row, estimate: 0 })
  }
  return rows
}

const moduleNameKey = (name: string) => name.trim().toLowerCase()
function otherModuleKeys(rows: Task[]) {
  return new Set(rows.filter(row => row.folder === null).map(row => moduleNameKey(specificTask(row))))
}

/** Names from earlier saved plans, newest day first. A folder with the same name is a separate module. */
export function recentOtherModuleNames(state: Plan, day: string, rows = dailyPlan(state, day)): string[] {
  const seen = otherModuleKeys(rows)
  for (const key of state.settings.hiddenModuleNames ?? []) seen.add(key)
  const names: string[] = []
  for (const date of Object.keys(state.days).filter(date => date < day).sort().reverse()) {
    for (const row of state.days[date]) {
      if (row.folder !== null) continue
      const name = specificTask(row).trim()
      const key = moduleNameKey(name)
      if (!name || name.length > TITLE_LIMIT || seen.has(key)) continue
      seen.add(key)
      names.push(name)
    }
  }
  return names
}

export function planBasis(state: Plan, day: string) {
  return JSON.stringify([day, dailyPlan(state, day), defaultPlanOn(state, day)])
}

// Vault paths are relative (except "/" itself). Keep typed categories distinct even from identically named folders.
const namedPrefix = '/category/'
export const namedFocusKey = (name: string) => namedPrefix + name
export const namedFocusLabel = (key: string | null) => key?.startsWith(namedPrefix) ? key.slice(namedPrefix.length) : undefined

export const otherTaskPrefix = '/plan-task/'
export function planModuleKey(task: Pick<Task, 'folder' | 'id'>) {
  return task.folder ?? otherTaskPrefix + task.id
}

export const focusTypePrefix = '/type/'

export function focusModuleKey(record: TimeRecord | FocusTimer) {
  if (record.folder) return record.folder
  if (record.taskId && !record.activityName) return otherTaskPrefix + record.taskId
  if (record.activityName) return namedFocusKey(record.activityName)
  if ('type' in record && record.type && record.type !== 'pomodoro' && record.type !== 'other') return focusTypePrefix + record.type
  return null
}

export function planModuleForFocus(rows: Task[], focus: TimeRecord | FocusTimer) {
  const key = focusModuleKey(focus)
  return rows.find(row => planModuleKey(row) === key)
}

export function isManualRecord(record: TimeRecord): boolean {
  // The history import assigned these IDs to sleep sessions copied from Job Search.
  const importedSleep = record.kind === 'other' && record.type === 'sleep' && record.id.startsWith('job-search:sleep:')
  return record.planned === null && record.end > record.start && !importedSleep
}

export function moduleStats(records: DailyRecord[]) {
  const sums = new Map<Task['folder'], { time: number; pomodoros: number }>()
  for (const record of accountedSpans(records)) {
    if (record.kind !== 'focus') continue
    const folder = focusModuleKey(record.source)
    const value = sums.get(folder) ?? { time: 0, pomodoros: 0 }
    value.time += record.end - record.start
    value.pomodoros++
    sums.set(folder, value)
  }
  return sums
}

/** Dated record totals stay fixed until the next save. Only the running module changes on a tick. */
export function plannedTime(rows: Task[], stats: ReturnType<typeof moduleStats>, timer: FocusTimer | null) {
  const runningKey = timer && focusModuleKey(timer)
  let remaining = 0, runningRemaining = 0
  for (const row of rows) {
    if (!row.estimate) continue
    const left = Math.max(0, row.estimate * MINUTE - (stats.get(planModuleKey(row))?.time ?? 0))
    remaining += left
    if (runningKey === planModuleKey(row)) runningRemaining = left
  }
  return (now: number) => remaining - Math.min(runningRemaining, Math.max(0, now - (timer?.startedAt ?? now)))
}

export function focusWindowLeft(opensAt: number | null, cutoff: number | null, now: number) {
  if (opensAt === null || cutoff === null || now >= cutoff) return null
  return floorMinute(cutoff - Math.max(opensAt, now))
}

export function planProgress(rows: Task[], stats: ReturnType<typeof moduleStats>) {
  let focus = 0, target = 0, pomodoros = 0
  for (const row of rows) {
    const actual = stats.get(planModuleKey(row))
    focus += actual?.time ?? 0
    pomodoros += actual?.pomodoros ?? 0
    target += (row.estimate || 0) * MINUTE
  }
  return { focus, target, pomodoros }
}

export function targetMet(task: Task, time: number) {
  return !!task.estimate && time >= task.estimate * MINUTE
}

export function runningModuleId(state: Plan, day: string): string | null {
  const timer = state.timer
  return timer?.kind === 'focus' && timerDay(state, timer) === day ? timer.taskId : null
}

export function moduleCompletion(row: Task, stats: ReturnType<typeof moduleStats>, runningId?: string | null): 'budget' | 'tasks' | undefined {
  if (row.id === runningId) return
  if (row.estimate !== null && (stats.get(planModuleKey(row))?.time ?? 0) < row.estimate * MINUTE) return
  if (row.children?.length) return row.children.every(task => task.done) ? 'tasks' : undefined
  if (row.estimate !== null) return 'budget'
}

export function moduleDone(row: Task, stats: ReturnType<typeof moduleStats>, runningId?: string | null): boolean {
  return moduleCompletion(row, stats, runningId) !== undefined
}

function orderChangedDay(previous: Plan, next: Plan, day: string, restore?: { id: string; indexInGroup: number }, reorderedModules?: string[]): Plan {
  const rows = next.days[day]
  if (!rows?.length) return next
  const stats = moduleStats(recordsOn(next, day))
  const oldStats = previous.records === next.records ? stats : moduleStats(recordsOn(previous, day))
  const wasRunning = runningModuleId(previous, day), running = runningModuleId(next, day)
  const wasDone = new Map(dailyPlan(previous, day).map(row => [row.id, moduleDone(row, oldStats, wasRunning)]))
  const done = (row: Task) => moduleDone(row, stats, running)
  const turn = next.turn
  if (turn?.day === day && turn.holder !== running && wasDone.get(turn.holder) !== false
      && rows.some(row => row.id === turn.holder && !done(row))) {
    // Re-entry starts a new turn even when the holder is the only module.
    next = { ...next }
    delete next.turn
  }
  if (rows.length === 1) return next
  const changed = (row: Task) => wasDone.has(row.id) && wasDone.get(row.id) !== done(row)
  if (previous.days[day] === rows && !rows.some(changed)) return next
  // The user may have moved a reopened module after changing its checklist in the same draft.
  const placed = new Set(reorderedModules)
  let sorted = groupRows(rows, done, row => changed(row) && (done(row) || !placed.has(row.id)))
  const restored = restore && sorted.find(row => row.id === restore.id)
  if (restore && restored) sorted = restoreRow(sorted.filter(row => row !== restored), restored, restore.indexInGroup, done)
  return sorted.every((row, i) => row === rows[i]) ? next : { ...next, days: { ...next.days, [day]: sorted } }
}

export function suggestedModule(state: Plan, day: string, available: (row: Task) => boolean = () => true) {
  return eligibleModules(state, day, available)[0]
}

export function hasFocusBudget(row: Task) {
  return (row.estimate ?? 0) > 0
}

function eligibleModules(state: Plan, day: string, available: (row: Task) => boolean) {
  const stats = moduleStats(recordsOn(state, day))
  const running = runningModuleId(state, day)
  const open = dailyPlan(state, day).filter(row => available(row) && (row.id === running || (hasFocusBudget(row) && !moduleDone(row, stats))))
  const absent = state.unavailableModules?.day === day ? state.unavailableModules.ids : undefined
  if (!absent?.length) return open
  const returning = new Set(absent)
  return [...open.filter(row => !returning.has(row.id)), ...open.filter(row => returning.has(row.id))]
}

type AvailableModule = (row: Task) => boolean
const allModules: AvailableModule = () => true

/** Write back the eligible queue without moving unavailable, zero-budget or ended slots. */
function queueOrder(state: Plan, day: string, queue: Task[]) {
  const slots = new Set(queue.map(row => row.id))
  let index = 0
  const rows = dailyPlan(state, day).map(row => slots.has(row.id) ? queue[index++] : row)
  return { ...state.days, [day]: rows }
}

function restoreAvailableModules(state: Plan, day: string, available: AvailableModule): Plan {
  const absent = state.unavailableModules
  if (absent?.day !== day) return state
  const rows = new Map(dailyPlan(state, day).map(row => [row.id, row]))
  const waiting = absent.ids.filter(id => {
    const row = rows.get(id)
    return row && !available(row)
  })
  if (waiting.length === absent.ids.length) return state
  const queue = eligibleModules(state, day, available)
  const { unavailableModules, ...rest } = state
  return { ...rest, days: queueOrder(state, day, queue), ...(waiting.length ? { unavailableModules: { day, ids: waiting } } : {}) }
}

function updateTurn(previous: Plan, next: Plan, day: string, available: AvailableModule): Plan {
  const starting = next.timer?.kind === 'focus' && next.timer.id !== previous.timer?.id ? next.timer : undefined
  const timer = previous.timer
  const record = next.records.at(-1)
  const saved = timer?.kind === 'focus' && record?.id === timer.id && next.records !== previous.records ? record : undefined
  if (!starting && !saved) return next
  next = restoreAvailableModules(next, day, available)
  // Use the queue before starting: a running focus temporarily makes even a finished module eligible.
  const queueState = starting ? previous : next
  const open = eligibleModules(queueState, day, available)
  // A folder can disappear and return between sessions. Only absences observed during a turn affect queue order.
  const unavailable = dailyPlan(next, day).filter(row => !available(row)).map(row => row.id)
  const { unavailableModules, ...rest } = next
  next = unavailable.length ? { ...rest, unavailableModules: { day, ids: unavailable } } : rest
  const holder = open[0]
  if (starting && starting.taskId !== holder?.id) return next
  const prior = previous.turn?.day === day ? previous.turn : undefined
  if (!holder) {
    if (!prior) return next
    const { turn, ...rest } = next
    return rest
  }
  if (starting) {
    const turn = prior?.holder === holder.id ? prior : { day, holder: holder.id, id: starting.id, elapsed: 0 }
    return { ...next, turn, timer: { ...starting, turnId: turn.id } }
  }

  if (!saved || timer?.kind !== 'focus') return next
  if (prior?.holder !== holder.id) {
    return { ...next, turn: { day, holder: holder.id, id: 'after-' + saved.id, elapsed: 0 } }
  }
  if (timer.taskId !== holder.id || timer.turnId !== prior.id) return next
  const elapsed = prior.elapsed + saved.end - saved.start
  if (elapsed < 90 * MINUTE) return { ...next, turn: { ...prior, elapsed } }

  const following = open[1]
  const turn = { day, holder: following?.id ?? holder.id, id: 'after-' + timer.id, elapsed: 0,
    ...(following ? { rotatedFrom: holder.folder ?? holder.title } : {}) }
  return { ...next, turn, days: following ? queueOrder(next, day, [...open.slice(1), holder]) : next.days }
}

/** All planned tasks remain available for attribution, including earlier completions. */
export function roundTasks(state: Plan, record: TimeRecord): PlanTask[] {
  const module = planModuleForFocus(dailyPlan(state, recordDay(state, record)), record)
  return module?.children ?? []
}
