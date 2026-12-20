import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isLocalSelectionSuperseded,
  resolveMetadatum,
} from '../src/main/host/sessionMetadata.ts'

test('resolveMetadatum lets a newer local selection win over the native record', () => {
  assert.equal(
    resolveMetadatum({ value: 'opus', at: 200 }, { value: 'sonnet', at: 100 }),
    'opus',
  )
  assert.equal(
    resolveMetadatum({ value: 'opus', at: 100 }, { value: 'sonnet', at: 200 }),
    'sonnet',
  )
})

test('resolveMetadatum treats a timestamp-less local value as fallback only', () => {
  assert.equal(resolveMetadatum({}, { value: 'local' }), 'local')
  assert.equal(resolveMetadatum({ value: 'native', at: 10 }, { value: 'local' }), 'native')
  assert.equal(resolveMetadatum({}, {}), undefined)
})

test('isLocalSelectionSuperseded covers matching, newer native and legacy values', () => {
  assert.equal(
    isLocalSelectionSuperseded({ value: 'default', at: 10 }, { value: 'default', at: 20 }),
    true,
  )
  assert.equal(
    isLocalSelectionSuperseded({ value: 'default', at: 30 }, { value: 'opus', at: 20 }),
    true,
  )
  assert.equal(
    isLocalSelectionSuperseded({ value: 'default', at: 10 }, { value: 'opus', at: 20 }),
    false,
  )
  assert.equal(isLocalSelectionSuperseded({}, { value: 'opus', at: 20 }), false)
})
