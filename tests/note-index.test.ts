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
