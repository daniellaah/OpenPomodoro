/** Which tasks a folder module linked recently, derived from its focus records alone. Nothing here is stored. */
import { accountedSpans, isTimelineRecord, recordDay, recordsOn, shiftDay, type Plan, type TimeRecord } from './model.ts'

/** Plan days before today that the Recent group looks back over, and how many tasks it lists. */
export const RECENT_DAYS = 7
export const RECENT_LIMIT = 5

export type RecentLink = { path: string; last: number; time: number; pomodoros: number }

export function insideModule(folder: string, path: string) {
  return folder === '/' ? path !== '/' : path.startsWith(folder + '/')
}

const moduleFocus = (record: TimeRecord, folder: string) => record.kind === 'focus' && record.folder === folder

/** A focus that left no record, such as one given up, but still says what the user last chose. */
export type UnrecordedFocus = { start: number; note: string | null }

/** The task the module's latest focus on this plan day was linked to, if that file is still there. A latest focus
 *  with no task means the user chose not to link one, so nothing earlier is carried over either. `unrecorded`, from
 *  the same module and plan day, counts as the latest focus when it started after every record. */
export function carriedLink(state: Plan, day: string, folder: string, exists: (path: string) => boolean, unrecorded?: UnrecordedFocus): string | null {
  let latest: TimeRecord | undefined
  for (const record of state.records) {
    if (!moduleFocus(record, folder) || !isTimelineRecord(record) || recordDay(state, record) !== day) continue
    if (!latest || record.start > latest.start || (record.start === latest.start && record.end > latest.end)) latest = record
  }
  const note = unrecorded && (!latest || unrecorded.start > latest.start) ? unrecorded.note : latest?.note
  return note && insideModule(folder, note) && exists(note) ? note : null
}

/** Tasks linked today, with the focus they received, then up to RECENT_LIMIT others from the previous RECENT_DAYS
 *  plan days. Each list is most recently started first, and lists only paths that still exist inside the module. */
export function recentLinks(state: Plan, day: string, folder: string, exists: (path: string) => boolean): { today: RecentLink[]; earlier: RecentLink[] } {
  const usable = (path: string | null | undefined): path is string => !!path && insideModule(folder, path) && exists(path)
  const newest = (a: RecentLink, b: RecentLink) => b.last - a.last || a.path.localeCompare(b.path)

  const today = new Map<string, RecentLink>()
  for (const record of accountedSpans(recordsOn(state, day))) {
    const source = record.source
    if (!moduleFocus(source, folder) || !usable(source.note)) continue
    const link = today.get(source.note) ?? { path: source.note, last: -Infinity, time: 0, pomodoros: 0 }
    link.time += record.end - record.start
    link.pomodoros++
    link.last = Math.max(link.last, source.start)
    today.set(source.note, link)
  }

  const previousDays = new Set(Array.from({ length: RECENT_DAYS }, (_, i) => shiftDay(day, -1 - i)))
  const earlier = new Map<string, RecentLink>()
  for (const record of state.records) {
    const note = record.note
    if (!moduleFocus(record, folder) || !note || today.has(note) || !isTimelineRecord(record) || !previousDays.has(recordDay(state, record))) continue
    const link = earlier.get(note) ?? { path: note, last: -Infinity, time: 0, pomodoros: 0 }
    link.time += record.end - record.start
    link.pomodoros++
    link.last = Math.max(link.last, record.start)
    earlier.set(note, link)
  }

  return {
    today: [...today.values()].sort(newest),
    earlier: [...earlier.values()].filter(link => usable(link.path)).sort(newest).slice(0, RECENT_LIMIT),
  }
}
