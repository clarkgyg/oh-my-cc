import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  claudeUserSettingsPath,
  readClaudeUserDefaultPermissionMode,
  writeClaudeUserBypassConsent,
  writeClaudeUserDefaultPermissionMode,
  writeClaudeUserTheme,
} from '../src/main/host/claudeSettings.ts'
import { resetLoggerForTests } from '../src/main/host/logger.ts'

function withTempClaudeDir(run: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omc-claude-settings-'))
  const previous = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = dir
  try {
    run(dir)
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    fs.rmSync(dir, { recursive: true, force: true })
    resetLoggerForTests()
  }
}

test('reads and writes permissions.defaultMode in local Claude user settings', () => {
  withTempClaudeDir((dir) => {
    const file = path.join(dir, 'settings.json')
    assert.equal(claudeUserSettingsPath(), file)
    assert.deepEqual(readClaudeUserDefaultPermissionMode(), { mode: 'default', configured: false })

    fs.writeFileSync(
      file,
      JSON.stringify({ theme: 'dark', permissions: { allow: ['Bash(ls)'], defaultMode: 'plan' } }),
    )
    assert.deepEqual(readClaudeUserDefaultPermissionMode(), { mode: 'plan', configured: true })

    assert.deepEqual(writeClaudeUserDefaultPermissionMode('acceptEdits'), {
      mode: 'acceptEdits',
      configured: true,
    })
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(written.permissions.defaultMode, 'acceptEdits')
    assert.deepEqual(written.permissions.allow, ['Bash(ls)'])
    assert.equal(written.theme, 'dark')

    fs.rmSync(file)
    writeClaudeUserDefaultPermissionMode('bypassPermissions')
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {
      permissions: { defaultMode: 'bypassPermissions' },
    })
  })
})

test('corrupt local Claude user settings are reported and never overwritten', () => {
  withTempClaudeDir((dir) => {
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, '{ not valid json')
    const state = readClaudeUserDefaultPermissionMode()
    assert.equal(state.mode, 'default')
    assert.equal(state.configured, false)
    assert.ok(state.error)
    assert.throws(() => writeClaudeUserDefaultPermissionMode('plan'), /无法解析/)
    assert.equal(fs.readFileSync(file, 'utf8'), '{ not valid json')
  })
})

test('bypass consent is written to and removed from skipDangerousModePermissionPrompt', () => {
  withTempClaudeDir((dir) => {
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ theme: 'dark', permissions: { defaultMode: 'plan' } }))
    writeClaudeUserBypassConsent(true)
    let written = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(written.skipDangerousModePermissionPrompt, true)
    assert.equal(written.permissions.defaultMode, 'plan')
    assert.equal(written.theme, 'dark')
    writeClaudeUserBypassConsent(false)
    written = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal('skipDangerousModePermissionPrompt' in written, false)
    assert.equal(written.permissions.defaultMode, 'plan')
  })
})

test('appearance theme is written to the local Claude user settings', () => {
  withTempClaudeDir((dir) => {
    const file = path.join(dir, 'settings.json')
    fs.writeFileSync(file, JSON.stringify({ theme: 'dark', permissions: { defaultMode: 'plan' } }))
    writeClaudeUserTheme('light')
    const written = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(written.theme, 'light')
    assert.equal(written.permissions.defaultMode, 'plan')
    writeClaudeUserTheme('auto')
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).theme, 'auto')
  })
})
