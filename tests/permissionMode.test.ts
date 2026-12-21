import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveDefaultUiPermissionMode } from '../src/shared/modes.ts'

test('default permission mode maps local Claude settings onto selectable UI modes', () => {
  assert.deepEqual(resolveDefaultUiPermissionMode(null, false), { mode: 'default' })
  assert.deepEqual(resolveDefaultUiPermissionMode(undefined, false), { mode: 'default' })
  for (const mode of ['default', 'acceptEdits', 'plan', 'auto'] as const) {
    assert.deepEqual(resolveDefaultUiPermissionMode(mode, false), { mode })
  }
})

test('local bypassPermissions default follows the app bypass switch', () => {
  assert.deepEqual(resolveDefaultUiPermissionMode('bypassPermissions', true), {
    mode: 'bypassPermissions',
  })
  assert.deepEqual(resolveDefaultUiPermissionMode('bypassPermissions', false), {
    mode: 'default',
    fallbackReason: 'bypass-locked',
  })
})

test('dontAsk has no UI entry and falls back to manual approval', () => {
  assert.deepEqual(resolveDefaultUiPermissionMode('dontAsk', true), {
    mode: 'default',
    fallbackReason: 'unsupported-mode',
  })
})
