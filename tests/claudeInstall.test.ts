import assert from 'node:assert/strict'
import test from 'node:test'
import { claudeUpdateCommand, detectClaudeInstallMethod } from '../src/main/host/claudeInstall.ts'

test('detects Windows Claude Code installation methods from the executable path', () => {
  const home = 'C:\\Users\\tester'
  assert.equal(
    detectClaudeInstallMethod(`${home}\\.local\\bin\\claude.exe`, home),
    'native',
  )
  assert.equal(
    detectClaudeInstallMethod(`${home}\\.local\\share\\claude\\versions\\2.1.353\\claude.exe`, home),
    'native',
  )
  assert.equal(
    detectClaudeInstallMethod(
      `${home}\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`,
      home,
    ),
    'npm',
  )
  assert.equal(
    detectClaudeInstallMethod(
      'D:\\npm\\node_global\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
      home,
    ),
    'npm',
  )
  assert.equal(
    detectClaudeInstallMethod(
      `${home}\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe`,
      home,
    ),
    'winget',
  )
  assert.equal(
    detectClaudeInstallMethod(
      `${home}\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe\\claude.exe`,
      home,
    ),
    'winget',
  )
  assert.equal(detectClaudeInstallMethod('D:\\tools\\claude.exe', home), 'unknown')
})

test('chooses winget upgrade for WinGet and claude update otherwise', () => {
  const winget = claudeUpdateCommand('C:\\x\\claude.exe', 'winget')
  assert.equal(winget.command, 'winget.exe')
  assert.deepEqual(winget.args.slice(0, 4), ['upgrade', '--id', 'Anthropic.ClaudeCode', '--exact'])
  const npm = claudeUpdateCommand('D:\\npm\\claude.exe', 'npm')
  assert.deepEqual(npm, { command: 'D:\\npm\\claude.exe', args: ['update'], label: 'claude update' })
  const native = claudeUpdateCommand('C:\\Users\\x\\.local\\bin\\claude.exe', 'native')
  assert.deepEqual(native.args, ['update'])
  const unknown = claudeUpdateCommand('D:\\tools\\claude.exe', 'unknown')
  assert.deepEqual(unknown.args, ['update'])
})
