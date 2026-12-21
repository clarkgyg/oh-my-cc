import assert from 'node:assert/strict'
import test from 'node:test'
import {
  compareClaudeVersions,
  isClaudeUpdateAvailable,
  parseClaudeVersion,
} from '../src/shared/claudeUpdate.ts'

test('parses Claude Code CLI version output and compares semantic versions', () => {
  assert.equal(parseClaudeVersion('2.1.353 (Claude Code)'), '2.1.353')
  assert.equal(parseClaudeVersion('1.2.3-beta.1'), '1.2.3-beta.1')
  assert.equal(parseClaudeVersion('unknown'), null)
  assert.equal(compareClaudeVersions('2.1.354', '2.1.353') > 0, true)
  assert.equal(compareClaudeVersions('2.1.10', '2.1.9') > 0, true)
  assert.equal(compareClaudeVersions('2.1.353', '2.1.353'), 0)
  assert.equal(compareClaudeVersions('2.1.353', '2.1.354') < 0, true)
  assert.equal(compareClaudeVersions('2.1.353-beta.1', '2.1.353') < 0, true)
})

test('update availability requires a known newer latest version', () => {
  assert.equal(isClaudeUpdateAvailable('2.1.354', '2.1.353'), true)
  assert.equal(isClaudeUpdateAvailable('2.1.353', '2.1.353'), false)
  assert.equal(isClaudeUpdateAvailable('2.1.352', '2.1.353'), false)
  assert.equal(isClaudeUpdateAvailable(null, '2.1.353'), false)
  assert.equal(isClaudeUpdateAvailable('2.1.354', null), false)
})
