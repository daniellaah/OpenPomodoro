import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_SETTINGS, emptyPlan, reduce, shiftDay, type Plan, type Settings, type TimeRecord } from '../src/model.ts'
import { carriedLink, recentLinks, RECENT_LIMIT } from '../src/recent-links.ts'

const minute = 60_000
const settings: Settings = { ...DEFAULT_SETTINGS, timeZone: 'America/Los_Angeles', moduleFolders: ['Coding', 'Deep'] }
const day = '2026-11-27'
const at = (clock: string, on = day) => Date.parse(on + 'T' + clock + ':00-08:00')
const A = 'Coding/Problems/A.md', B = 'Coding/Problems/B.md', C = 'Coding/Patterns/C.md'
const everything = () => true

let ids = 0
function focus(clock: string, note: string | null, { folder = 'Coding', on = day, minutes = 25 } = {}): TimeRecord {
  const start = at(clock, on)
  return { planDay: on, id: 'r' + ++ids, kind: 'focus', type: null, title: '', taskId: folder, folder, note, start, end: start + minutes * minute, planned: minutes }
}
const plan = (...records: TimeRecord[]): Plan => ({ ...emptyPlan(), settings, records })

test('the latest focus of the module on this plan day is carried over', () => {
  const state = plan(focus('09:00', B), focus('10:00', A), focus('11:00', C, { folder: 'Deep' }))
  assert.equal(carriedLink(state, day, 'Coding', everything), A)
  assert.equal(carriedLink(state, day, 'Deep', everything), null, 'a note outside the module is not its task')
  assert.equal(carriedLink(plan(focus('11:00', 'Deep/D.md', { folder: 'Deep' })), day, 'Deep', everything), 'Deep/D.md')
})

test('a latest focus without a task carries nothing, not an earlier task', () => {
  const state = plan(focus('09:00', A), focus('10:00', null))
  assert.equal(carriedLink(state, day, 'Coding', everything), null)
})

test('nothing carries over into the next plan day or into another module', () => {
  const state = plan(focus('09:00', A))
  assert.equal(carriedLink(state, shiftDay(day, 1), 'Coding', everything), null)
  assert.equal(carriedLink(state, day, 'Deep', everything), null)
})

test('a focus given up after the latest record carries over what it was linked to', () => {
  const state = plan(focus('09:00', A))
  assert.equal(carriedLink(state, day, 'Coding', everything, { start: at('10:00'), note: B }), B)
  assert.equal(carriedLink(state, day, 'Coding', everything, { start: at('10:00'), note: null }), null)
  assert.equal(carriedLink(state, day, 'Coding', everything, { start: at('08:00'), note: B }), A, 'a later record wins')
  assert.equal(carriedLink(plan(), day, 'Coding', everything, { start: at('10:00'), note: B }), B)
  assert.equal(carriedLink(state, day, 'Coding', path => path !== B, { start: at('10:00'), note: B }), null)
})

test('a missing file is not carried over', () => {
  const state = plan(focus('09:00', A))
  assert.equal(carriedLink(state, day, 'Coding', path => path !== A), null)
})

test('a renamed task carries over under its new path', () => {
  const renamed = reduce(plan(focus('09:00', A)), { type: 'rename-note', from: A, to: 'Coding/Problems/A2.md' }, at('10:00'))
  assert.equal(carriedLink(renamed, day, 'Coding', everything), 'Coding/Problems/A2.md')
})

test('the plan day follows a next-day deadline', () => {
  const late = focus('00:30', A, { on: shiftDay(day, 1) })
  const state = { ...plan({ ...late, planDay: day }), stops: { [day]: at('02:00', shiftDay(day, 1)) } }
  assert.equal(carriedLink(state, day, 'Coding', everything), A)
})

test('today lists each task once, most recently started first, with the focus it received', () => {
  const state = plan(focus('09:00', A), focus('09:30', B, { minutes: 30 }), focus('10:05', A), focus('11:00', null), focus('12:00', C, { folder: 'Deep' }))
  const { today } = recentLinks(state, day, 'Coding', everything)
  assert.deepEqual(today.map(link => [link.path, link.pomodoros, link.time / minute]), [[A, 2, 50], [B, 1, 30]])
})

test('the last 7 plan days list tasks not used today, newest first, at most five', () => {
  const records = [focus('09:00', A)]
  for (let i = 1; i <= 8; i++) records.push(focus('09:00', 'Coding/Problems/P' + i + '.md', { on: shiftDay(day, -i) }))
  records.push(focus('10:00', A, { on: shiftDay(day, -1) }), focus('08:00', 'Coding/Problems/P1.md', { on: shiftDay(day, -2) }))
  const { today, earlier } = recentLinks(plan(...records), day, 'Coding', everything)
  assert.deepEqual(today.map(link => link.path), [A])
  assert.equal(earlier.length, RECENT_LIMIT)
  assert.deepEqual(earlier.map(link => link.path), [1, 2, 3, 4, 5].map(i => 'Coding/Problems/P' + i + '.md'))
})

test('the 7-day window ends a week back and drops missing files before counting', () => {
  const records = [focus('09:00', 'Coding/old.md', { on: shiftDay(day, -8) }), focus('09:00', 'Coding/week.md', { on: shiftDay(day, -7) })]
  for (let i = 1; i <= 5; i++) records.push(focus('10:00', 'Coding/gone' + i + '.md', { on: shiftDay(day, -1) }))
  const { earlier } = recentLinks(plan(...records), day, 'Coding', path => !path.includes('gone'))
  assert.deepEqual(earlier.map(link => link.path), ['Coding/week.md'])
})

test('recent tasks belong to the module and exclude its deleted files', () => {
  const state = plan(focus('09:00', A), focus('10:00', B), focus('11:00', 'Deep/D.md', { folder: 'Deep' }), focus('12:00', 'Elsewhere/E.md'))
  const { today } = recentLinks(state, day, 'Coding', path => path !== B)
  assert.deepEqual(today.map(link => link.path), [A])
})
