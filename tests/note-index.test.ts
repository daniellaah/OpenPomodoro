import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NoteIndex } from '../src/note-index.ts'

test('scopes cached matches to a folder and its descendants and refreshes after vault changes', () => {
  const files = ['A/One.md', 'AB/Two.md', 'A/Sub/Two.md', 'Root.md'].map(path => ({ path }))
  let reads = 0
  const index = new NoteIndex(() => { reads++; return files })
  assert.deepEqual(index.find('A', 'TWO', 10), ['A/Sub/Two.md'])
  assert.equal(index.find('/', '', 2).length, 2)
  assert.deepEqual(index.find(null, 'ROOT', 10), ['Root.md'])
  assert.equal(reads, 1)
  files[0].path = 'B/One.md'
  index.invalidate()
  assert.deepEqual(index.find('B', 'one', 5), ['B/One.md'])
  assert.deepEqual(index.find('A', 'one', 5), [])
  assert.equal(reads, 2)
})

test('name search ranks exact, prefix and substring hits before limiting, without leaking ancestor matches', () => {
  const paths = ['A/Educative/Notes.md', 'A/Schedule.md', 'A/Study edu.md', 'B/education', 'Z/EDU.md']
  const index = new NoteIndex(() => paths.map(path => ({ path })))
  assert.deepEqual(index.find('/', 'edu', 2), ['Z/EDU.md', 'B/education'])
  assert.deepEqual(index.find('A', 'EDU', 8), ['A/Schedule.md', 'A/Study edu.md'])
  assert.deepEqual(index.find('/', 'educative/', 8), ['A/Educative/Notes.md'])
  assert.deepEqual(index.find('/', 'EDU.md', 8), ['Z/EDU.md', 'A/Study edu.md'])
  assert.deepEqual(index.find('/', 'md', 8), [])
  assert.deepEqual(index.find('/', '', 2), paths.slice(0, 2))
})

test('a repeated path query ranks the exact final segment above a prefix', () => {
  const exact = 'Z/ch02/lesson-notes/ch02/lesson.md'
  const index = new NoteIndex(() => [{ path: 'A/ch02/lesson-plan.md' }, { path: exact }])
  assert.deepEqual(index.find('/', 'ch02/lesson', 1), [exact])
})
