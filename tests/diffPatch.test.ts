import assert from 'node:assert/strict'
import test from 'node:test'
import { createTwoFilesPatch } from 'diff'
import { parsePatch } from '../src/renderer/src/lib/diffPatch.ts'

test('keeps added lines starting with ++ and removed lines starting with -- as content', () => {
  const patch = createTwoFilesPatch(
    'sample.ts',
    'sample.ts',
    '---\nkeep\n',
    '++i;\nkeep\n',
    '',
    '',
    { context: 3 },
  )
  const lines = parsePatch(patch)
  assert.ok(lines.some((line) => line.kind === 'meta' && line.text === '--- sample.ts'))
  assert.ok(lines.some((line) => line.kind === 'meta' && line.text === '+++ sample.ts'))
  assert.ok(lines.some((line) => line.kind === 'del' && line.text === '----'))
  assert.ok(lines.some((line) => line.kind === 'add' && line.text === '+++i;'))
  assert.ok(lines.some((line) => line.kind === 'ctx' && line.text === ' keep'))
})

test('recognizes file headers across multiple concatenated patches', () => {
  const first = createTwoFilesPatch('a.txt', 'a.txt', 'old\n', 'new\n')
  const second = createTwoFilesPatch('b.txt', 'b.txt', 'before\n', 'after\n')
  const lines = parsePatch(`${first}\n${second}`)
  assert.equal(lines.filter((line) => line.kind === 'meta' && line.text === '--- a.txt').length, 1)
  assert.equal(lines.filter((line) => line.kind === 'meta' && line.text === '--- b.txt').length, 1)
  assert.equal(lines.filter((line) => line.kind === 'add').length, 2)
  assert.equal(lines.filter((line) => line.kind === 'del').length, 2)
})
