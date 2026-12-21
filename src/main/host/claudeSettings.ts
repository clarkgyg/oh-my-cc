import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ClaudeDefaultPermissionModeSetting, SdkPermissionMode } from '../../shared/types'
import { isSdkPermissionMode } from '../../shared/modes'
import { logError, logInfo, logWarn } from './logger'

/**
 * Local Claude Code user settings file. Claude Code honors
 * `~/.claude/settings.json` (and CLAUDE_CONFIG_DIR when set); this is the file
 * the app's settings UI reads and writes `permissions.defaultMode` in.
 */
export function claudeUserSettingsPath(): string {
  const configDir = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude')
  return path.join(configDir, 'settings.json')
}

type JsonObject = Record<string, unknown>

function isPlainObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

interface SettingsReadResult {
  file: string
  exists: boolean
  value?: JsonObject
  /** Parsing failed or the file is not a JSON object. */
  parseError?: string
}

function readSettingsFile(): SettingsReadResult {
  const file = claudeUserSettingsPath()
  if (!fs.existsSync(file)) return { file, exists: false }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!isPlainObject(parsed)) {
      return { file, exists: true, parseError: '设置文件内容不是 JSON 对象。' }
    }
    return { file, exists: true, value: parsed }
  } catch (error) {
    return {
      file,
      exists: true,
      parseError: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Read `permissions.defaultMode` from the local Claude Code user settings. */
export function readClaudeUserDefaultPermissionMode(): ClaudeDefaultPermissionModeSetting {
  const result = readSettingsFile()
  if (result.parseError) {
    logWarn('permission', 'failed to read local Claude user settings', result.parseError, {
      file: path.basename(result.file),
    })
    return {
      mode: 'default',
      configured: false,
      error: `无法读取本机 Claude Code 设置：${result.parseError}`,
    }
  }
  const permissions = result.value?.permissions
  const raw = isPlainObject(permissions) ? permissions.defaultMode : undefined
  if (raw === undefined) return { mode: 'default', configured: false }
  if (isSdkPermissionMode(raw)) return { mode: raw, configured: true }
  logWarn('permission', 'local Claude user settings contain an unsupported default permission mode', {
    mode: String(raw),
  })
  return {
    mode: 'default',
    configured: false,
    error: `本机 Claude Code 设置中的默认权限值不受支持：${String(raw)}`,
  }
}

/**
 * Write `permissions.defaultMode` into the local Claude Code user settings,
 * preserving every other key. Refuses to overwrite a file that is not valid
 * JSON so a typo in another tool cannot destroy the user's Claude settings.
 */
export function writeClaudeUserDefaultPermissionMode(
  mode: SdkPermissionMode,
): ClaudeDefaultPermissionModeSetting {
  if (!isSdkPermissionMode(mode)) throw new Error('不支持的权限模式。')
  const result = readSettingsFile()
  const file = result.file
  if (result.parseError) {
    logWarn('permission', 'refusing to overwrite an unreadable local Claude settings file', {
      file: path.basename(file),
      error: result.parseError,
    })
    throw new Error('本机 Claude Code 设置文件无法解析，已取消保存，未修改文件。')
  }
  const root: JsonObject = result.value ? { ...result.value } : {}
  const existingPermissions = root.permissions
  if (existingPermissions !== undefined && !isPlainObject(existingPermissions)) {
    throw new Error('本机 Claude Code 设置中的 permissions 字段格式无效，已取消保存，未修改文件。')
  }
  const permissions: JsonObject = existingPermissions ? { ...existingPermissions } : {}
  permissions.defaultMode = mode
  const next: JsonObject = { ...root, permissions }
  const temporary = `${file}.oh-my-cc-${process.pid}-${Date.now()}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    fs.renameSync(temporary, file)
  } catch (error) {
    try {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
    } catch {
      // Best-effort cleanup only.
    }
    logError('permission', 'failed to save local Claude default permission mode', error, {
      file: path.basename(file),
      mode,
    })
    throw error
  }
  logInfo('permission', 'saved local Claude default permission mode', {
    file: path.basename(file),
    mode,
  })
  return { mode, configured: true }
}
