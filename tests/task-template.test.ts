import assert from 'node:assert/strict'
import test from 'node:test'
import { formatTask, recentFormats } from '../src/task-template.ts'
import { moveContent, validContent } from '../src/task-content.ts'

test('template placement preserves spaces, aliases and only replaces the selected reference', () => {
  const format = { before: ' 完成 ', after: ' 学习和初步的笔记  ' }
  const item = formatTask({ type: 'file', path: 'mlsd/L1.md' }, format)
  assert.equal(item.title, '完成 L1 学习和初步的笔记')
  assert.ok(validContent(item))
  const moved = moveContent(item, () => 'mlsd/Part 1.md')
  assert.equal(moved.title, '完成 Part 1 学习和初步的笔记')
  const alias = formatTask({ type: 'folder', path: 'ML/ch07', alias: '第七章' }, format)
  assert.equal(moveContent(alias, () => 'Archive/ch07').title, '完成 第七章 学习和初步的笔记')
})

test('recent formats are bounded, deduplicated, ordered and store only surrounding text', () => {
  const formats = Array.from({ length: 9 }, (_, i) => ({ before: String(i), after: '', path: 'private' }))
  assert.deepEqual(recentFormats({}, { before: ' ', after: '' }), [])
  assert.deepEqual(recentFormats([null, ...formats], formats[3]), [3, 0, 1, 2, 4].map(i => ({ before: String(i), after: '' })))
})

test('reserved template markers are excluded from local format history', () => {
  for (const text of ['Review [[Index]]', '\uFFFC', 'A\nB']) {
    assert.deepEqual(recentFormats([{ before: text, after: ' suffix' }], { before: 'intro', after: text }), [])
  }
})
