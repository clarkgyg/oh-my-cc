import os from 'node:os'
import path from 'node:path'
import type { ClaudeInstallMethod } from '../../shared/types'

/**
 * Infer how the detected claude.exe was installed on Windows from its path.
 * `native` and `npm` installations are updated by Claude Code's own
 * `claude update`; WinGet installations must be upgraded through WinGet.
 */
export function detectClaudeInstallMethod(
  exePath: string,
  homeDir: string = os.homedir(),
): ClaudeInstallMethod {
  const normalized = path.resolve(exePath).toLowerCase().replace(/\//g, '\\')
  if (
    normalized.includes('\\microsoft\\winget\\') ||
    normalized.includes('\\winget\\packages\\')
  ) {
    return 'winget'
  }
  const home = path.resolve(homeDir).toLowerCase()
  if (
    normalized.startsWith(`${home}\\.local\\`) ||
    normalized.includes('\\.local\\share\\claude\\')
  ) {
    return 'native'
  }
  if (
    normalized.includes('node_modules\\@anthropic-ai\\claude-code\\') ||
    normalized.includes('\\@anthropic-ai\\claude-code\\bin\\')
  ) {
    return 'npm'
  }
  return 'unknown'
}

export interface ClaudeUpdateCommand {
  command: string
  args: string[]
  /** Safe, human-readable command description for logs and tooltips. */
  label: string
}

export function claudeUpdateCommand(
  exePath: string,
  method: ClaudeInstallMethod,
): ClaudeUpdateCommand {
  if (method === 'winget') {
    return {
      command: 'winget.exe',
      args: [
        'upgrade',
        '--id',
        'Anthropic.ClaudeCode',
        '--exact',
        '--accept-source-agreements',
        '--accept-package-agreements',
        '--disable-interactivity',
      ],
      label: 'winget upgrade --id Anthropic.ClaudeCode',
    }
  }
  return {
    command: exePath,
    args: ['update'],
    label: 'claude update',
  }
}
