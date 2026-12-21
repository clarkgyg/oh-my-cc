import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, safeStorage, shell } from 'electron'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { IPC } from '../shared/ipc'
import type { AttachmentPayload } from '../shared/attachments'
import type {
  AppSettings,
  BootstrapData,
  ClaudeCliUpdateResult,
  ClaudeCliUpdateStatus,
  ClaudeDefaultPermissionModeSetting,
  CreateSessionInput,
  DefaultPermissionMode,
  HostEvent,
  PermissionDecision,
  UiPermissionMode,
} from '../shared/types'
import { isSdkPermissionMode, PERMISSION_MODES, resolveDefaultUiPermissionMode } from '../shared/modes'
import { isClaudeUpdateAvailable, parseClaudeVersion } from '../shared/claudeUpdate'
import { resolveClaude, type ResolvedClaude } from './host/claude'
import {
  claudeUserSettingsPath,
  readClaudeUserDefaultPermissionMode,
  writeClaudeUserBypassConsent,
  writeClaudeUserDefaultPermissionMode,
  writeClaudeUserTheme,
} from './host/claudeSettings'
import { getGitWorkspaceInfo, resolveWorktreeDefaultBase } from './host/git'
import { claudeUpdateCommand, detectClaudeInstallMethod } from './host/claudeInstall'
import { SessionManager } from './host/SessionManager'
import { SshService } from './host/sshService'
import { AppStore } from './host/store'
import { getLogDirectory, initLogger, logDebug, logError, logInfo, logWarn, redactLogText } from './host/logger'

let mainWindow: BrowserWindow | null = null
let manager: SessionManager | null = null
let sshService: SshService | null = null
let settings: AppSettings
let claudeInfo: ResolvedClaude
let claudeSettingsWatcher: fs.FSWatcher | null = null
let claudeSettingsWatchTimer: NodeJS.Timeout | null = null

const UI_PERMISSION_MODES = new Set<string>(PERMISSION_MODES.map((mode) => mode.id))

interface SeedResult {
  skipped: boolean
  copied: string[]
  failed: Array<{ name: string; error: string }>
}

function seedUserDataDirectory(previous: string, next: string): SeedResult {
  const result: SeedResult = { skipped: false, copied: [], failed: [] }
  if (!fs.existsSync(previous)) return { ...result, skipped: true }
  const alreadyPopulated =
    fs.existsSync(path.join(next, 'settings.json')) ||
    fs.existsSync(path.join(next, 'sessions.json')) ||
    fs.existsSync(path.join(next, 'events'))
  if (alreadyPopulated) return { ...result, skipped: true }
  for (const name of [
    'settings.json',
    'settings.json.bak',
    'sessions.json',
    'sessions.json.bak',
    'ssh-hosts.json',
  ]) {
    const source = path.join(previous, name)
    if (!fs.existsSync(source)) continue
    try {
      fs.copyFileSync(source, path.join(next, name))
      result.copied.push(name)
    } catch (error) {
      result.failed.push({ name, error: error instanceof Error ? error.message : String(error) })
    }
  }
  for (const name of ['events', 'Local Storage']) {
    const source = path.join(previous, name)
    if (!fs.existsSync(source)) continue
    try {
      fs.cpSync(source, path.join(next, name), { recursive: true })
      result.copied.push(name)
    } catch (error) {
      result.failed.push({ name, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return result
}

/**
 * Optional full-profile relocation. Electron resolves userData for business
 * data, session storage (localStorage/caches), and the single-instance lock,
 * so OH_MY_CC_DATA_DIR must be applied before the lock is requested and before
 * the app is ready. A brand-new target directory is seeded from the previous
 * default location; the old directory is left untouched as a backup.
 */
interface UserDataResolution {
  dataDir: string
  defaultDir: string
  relocated: boolean
  seed: SeedResult | null
}

function resolveUserDataDirectory(): UserDataResolution {
  const defaultDir = app.getPath('userData')
  const requested = process.env.OH_MY_CC_DATA_DIR?.trim()
  if (!requested) return { dataDir: defaultDir, defaultDir, relocated: false, seed: null }
  const resolved = path.resolve(requested)
  const sameDir =
    process.platform === 'win32'
      ? resolved.toLowerCase() === defaultDir.toLowerCase()
      : resolved === defaultDir
  if (sameDir) return { dataDir: defaultDir, defaultDir, relocated: false, seed: null }
  fs.mkdirSync(resolved, { recursive: true })
  app.setPath('userData', resolved)
  app.setPath('sessionData', resolved)
  const seed = seedUserDataDirectory(defaultDir, resolved)
  return { dataDir: resolved, defaultDir, relocated: true, seed }
}

const userDataResolution = resolveUserDataDirectory()
const dataDirectory = userDataResolution.dataDir
const processStartedAt = Date.now()
// Debug logging is opt-in with the documented exact value; values such as "0"
// or "false" must not accidentally enable verbose logs.
const debugLogging = process.env.OH_MY_CC_DEBUG === '1'

initLogger({
  dataDir: dataDirectory,
  level: debugLogging ? 'debug' : 'info',
  retentionDays: 30,
})
logInfo('startup', 'application starting', {
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
  arch: process.arch,
  dataDir: dataDirectory,
  defaultUserDataDir: userDataResolution.defaultDir,
  relocated: userDataResolution.relocated,
  logLevel: debugLogging ? 'debug' : 'info',
  env: {
    OH_MY_CC_DATA_DIR: Boolean(process.env.OH_MY_CC_DATA_DIR?.trim()),
    OH_MY_CC_DEBUG: debugLogging,
    OH_MY_CC_CLAUDE_EXE: Boolean(process.env.OH_MY_CC_CLAUDE_EXE?.trim()),
    OH_MY_CC_REMOTE_DEBUG_PORT: Boolean(process.env.OH_MY_CC_REMOTE_DEBUG_PORT),
  },
})
if (userDataResolution.relocated && userDataResolution.seed) {
  const seed = userDataResolution.seed
  if (seed.skipped) {
    logInfo('startup', 'userData target already populated; migration skipped', {
      from: userDataResolution.defaultDir,
      to: dataDirectory,
    })
  } else if (seed.copied.length === 0 && seed.failed.length === 0) {
    logInfo('startup', 'no legacy userData found to migrate', {
      from: userDataResolution.defaultDir,
      to: dataDirectory,
    })
  } else {
    logInfo('startup', 'userData seeded from previous location', {
      from: userDataResolution.defaultDir,
      to: dataDirectory,
      copied: seed.copied,
      failed: seed.failed,
    })
  }
}

// Log crash diagnostics without changing Node's default crash handling.
process.on('uncaughtExceptionMonitor', (error, origin) => {
  logError('process', 'uncaught exception', error, { origin })
})
process.on('unhandledRejection', (reason) => {
  logError('process', 'unhandled promise rejection', reason)
  // Adding this listener would otherwise swallow Node's default fatal
  // handling. If nobody else is listening, re-surface it as an uncaught
  // exception so the process still fails the way it did before logging.
  if (process.listenerCount('unhandledRejection') === 1) {
    setImmediate(() => {
      throw reason instanceof Error ? reason : new Error(`Unhandled rejection: ${String(reason)}`)
    })
  }
})
process.on('warning', (warning) => {
  logWarn('process', 'node warning', {
    name: warning.name,
    code: (warning as NodeJS.ErrnoException).code,
    message: warning.message,
  })
})
app.on('child-process-gone', (_event, details) => {
  logError('electron', 'child process gone', undefined, {
    type: details.type,
    reason: details.reason,
    exitCode: details.exitCode,
    serviceName: details.serviceName,
  })
})

function assertPermissionMode(mode: unknown): asserts mode is UiPermissionMode {
  if (typeof mode !== 'string' || !UI_PERMISSION_MODES.has(mode)) {
    throw new Error('不支持的权限模式。')
  }
}

async function assertBypassAllowed(cwd?: string): Promise<void> {
  if (!manager) return
  const policy = await manager.getClaudeBypassPolicy(cwd)
  if (policy.bypassDisabled) {
    throw new Error('本机 Claude Code 已禁用“绕过权限”模式（permissions.disableBypassPermissionsMode）。')
  }
  if (!policy.allowBypass) {
    throw new Error('“绕过权限”需要先在本机 Claude Code 中确认启用；请在权限菜单或设置中确认。')
  }
}

// Local UI smoke tests can attach a Chrome DevTools Protocol client to our own
// renderer. This is opt-in only and never enabled in normal use.
if (process.env.OH_MY_CC_REMOTE_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.OH_MY_CC_REMOTE_DEBUG_PORT)
}

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  logWarn('startup', 'another instance already holds the single-instance lock; quitting this process')
  app.quit()
} else {
  logDebug('startup', 'single-instance lock acquired')
}

function sendEvent(event: HostEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC.hostEvent, event)
  }
}

/** Watch the local Claude Code user settings so external edits sync into the UI. */
function startClaudeSettingsWatcher(): void {
  const file = claudeUserSettingsPath()
  const directory = path.dirname(file)
  const settingsName = path.basename(file).toLowerCase()
  try {
    fs.mkdirSync(directory, { recursive: true })
    claudeSettingsWatcher = fs.watch(directory, { persistent: false }, (_eventType, filename) => {
      if (filename && path.basename(filename.toString()).toLowerCase() !== settingsName) return
      if (claudeSettingsWatchTimer) clearTimeout(claudeSettingsWatchTimer)
      claudeSettingsWatchTimer = setTimeout(() => {
        claudeSettingsWatchTimer = null
        manager?.invalidateDefaultPermissionModeCache()
        const state = readClaudeUserDefaultPermissionMode()
        logInfo('permission', 'local Claude settings changed on disk; notifying renderer', {
          mode: state.mode,
          configured: state.configured,
          ...(state.error ? { error: state.error } : {}),
        })
        sendEvent({ type: 'claude:settings-changed' })
      }, 250)
    })
    claudeSettingsWatcher.on('error', (error) => {
      logWarn('permission', 'local Claude settings watcher error', error)
    })
  } catch (error) {
    logWarn('permission', 'failed to watch local Claude user settings', error, {
      file: path.basename(file),
    })
  }
}

function stopClaudeSettingsWatcher(): void {
  if (claudeSettingsWatchTimer) {
    clearTimeout(claudeSettingsWatchTimer)
    claudeSettingsWatchTimer = null
  }
  claudeSettingsWatcher?.close()
  claudeSettingsWatcher = null
}

async function refreshClaude(): Promise<void> {
  claudeInfo = await resolveClaude(settings.claudeExecutablePath)
  logInfo('claude', 'resolved local Claude Code executable', {
    path: claudeInfo.path,
    version: claudeInfo.version,
    error: claudeInfo.error,
    overrideSource: settings.claudeExecutablePath?.trim()
      ? 'settings.claudeExecutablePath'
      : process.env.OH_MY_CC_CLAUDE_EXE?.trim()
        ? 'OH_MY_CC_CLAUDE_EXE'
        : 'auto',
  })
}

const CLAUDE_RELEASE_LATEST_URL = 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest'
const CLI_UPDATE_TIMEOUT_MS = 180_000

function sanitizeCliOutput(raw: string): string {
  const withoutAnsi = raw.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
  return redactLogText(withoutAnsi).trim().slice(-8000)
}

async function fetchLatestClaudeCliVersion(): Promise<{
  ok: boolean
  version?: string
  error?: string
}> {
  try {
    const response = await fetch(CLAUDE_RELEASE_LATEST_URL, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    })
    if (!response.ok) return { ok: false, error: `更新服务返回 HTTP ${response.status}` }
    const data = (await response.json()) as { version?: unknown }
    const version = typeof data?.version === 'string' ? parseClaudeVersion(data.version) : null
    if (!version) return { ok: false, error: '更新服务返回了无效的版本号' }
    return { ok: true, version }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

async function checkClaudeCliUpdates(): Promise<ClaudeCliUpdateStatus> {
  const cliVersion = claudeInfo.version
  const cliPath = claudeInfo.path
  const currentVersion = parseClaudeVersion(cliVersion)
  const installMethod = cliPath ? detectClaudeInstallMethod(cliPath) : 'unknown'
  const base: ClaudeCliUpdateStatus = {
    ok: false,
    checkedAt: Date.now(),
    currentVersion,
    cliVersion,
    latestVersion: null,
    updateAvailable: false,
    cliPath,
    installMethod,
  }
  if (!cliPath) return { ...base, error: '没有找到本地 Claude Code CLI。' }
  const latest = await fetchLatestClaudeCliVersion()
  if (!latest.ok || !latest.version) {
    logWarn('claude', 'failed to check Claude Code CLI updates', { error: latest.error ?? 'unknown' })
    return { ...base, error: `检查更新失败：${latest.error ?? '网络错误'}` }
  }
  const updateAvailable = isClaudeUpdateAvailable(latest.version, currentVersion)
  const status: ClaudeCliUpdateStatus = {
    ...base,
    ok: true,
    checkedAt: Date.now(),
    latestVersion: latest.version,
    updateAvailable,
  }
  logInfo('claude', 'checked for Claude Code CLI updates', {
    currentVersion,
    latestVersion: latest.version,
    updateAvailable,
    installMethod,
  })
  return status
}

function runClaudeCliUpdate(
  command: string,
  args: string[],
): Promise<{ exitCode: number | null; output: string; error?: string }> {
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: CLI_UPDATE_TIMEOUT_MS,
          maxBuffer: 8 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          const output = sanitizeCliOutput(
            `${typeof stdout === 'string' ? stdout : ''}${typeof stderr === 'string' && stderr ? `\n${stderr}` : ''}`,
          )
          const code = (error as { code?: unknown } | null)?.code
          const exitCode = typeof code === 'number' ? code : error ? null : 0
          if (error) {
            resolve({
              exitCode,
              output,
              error: error.killed ? 'Claude Code CLI 更新超时。' : error.message,
            })
          } else {
            resolve({ exitCode, output })
          }
        },
      )
    } catch (error) {
      resolve({
        exitCode: null,
        output: '',
        error: error instanceof Error ? error.message : String(error),
      })
    }
  })
}

async function updateClaudeCli(): Promise<ClaudeCliUpdateResult> {
  const exePath = claudeInfo.path
  if (!exePath) {
    return {
      ok: false,
      exitCode: null,
      output: '',
      error: '没有找到本地 Claude Code CLI。',
      status: await checkClaudeCliUpdates(),
    }
  }
  const installMethod = detectClaudeInstallMethod(exePath)
  const plan = claudeUpdateCommand(exePath, installMethod)
  logInfo('claude', 'running local Claude Code CLI update', {
    installMethod,
    command: plan.label,
  })
  const startedAt = Date.now()
  const run = await runClaudeCliUpdate(plan.command, plan.args)
  if (installMethod === 'winget' && run.error && /ENOENT/i.test(run.error)) {
    run.error = '未找到 winget，无法自动更新 WinGet 安装的 Claude Code；请在终端运行 winget upgrade Anthropic.ClaudeCode。'
  }
  // Package managers can replace the executable, so resolve path/version again.
  await refreshClaude()
  const status = await checkClaudeCliUpdates()
  const ok = run.exitCode === 0 && !run.error
  logInfo('claude', 'Claude Code CLI update finished', {
    ok,
    exitCode: run.exitCode,
    durationMs: Date.now() - startedAt,
    currentVersion: status.currentVersion,
    installMethod,
    command: plan.label,
  })
  if (!ok) {
    logWarn('claude', 'Claude Code CLI update did not complete successfully', {
      exitCode: run.exitCode,
      error: run.error ?? null,
    })
  }
  return {
    ok,
    exitCode: run.exitCode,
    output: run.output,
    ...(run.error ? { error: run.error } : {}),
    status,
  }
}

function preloadPath(): string {
  const base = path.join(app.getAppPath(), 'out', 'preload')
  for (const name of ['index.cjs', 'index.mjs', 'index.js']) {
    const candidate = path.join(base, name)
    if (fs.existsSync(candidate)) return candidate
  }
  return path.join(base, 'index.mjs')
}

function appIconPath(): string | undefined {
  const names = process.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png']
  const bases = [path.join(app.getAppPath(), 'resources'), process.resourcesPath]
  for (const base of bases) {
    for (const name of names) {
      const candidate = path.join(base, name)
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return undefined
}

function createWindow(): void {
  const icon = appIconPath()
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#161513',
    title: 'oh-my-cc',
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  const webContents = mainWindow.webContents
  webContents.on('did-finish-load', () => {
    logInfo('window', 'renderer finished loading', { msSinceStart: Date.now() - processStartedAt })
  })
  webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    logWarn('window', 'renderer failed to load', { errorCode, errorDescription, validatedURL })
  })
  webContents.on('preload-error', (_event, preloadPath, error) => {
    logError('window', 'preload script failed', error, { preloadPath })
  })
  webContents.on('render-process-gone', (_event, details) => {
    logError('electron', 'renderer process gone', undefined, {
      reason: details.reason,
      exitCode: details.exitCode,
    })
  })
  webContents.on('unresponsive', () => logWarn('window', 'renderer became unresponsive'))
  webContents.on('responsive', () => logInfo('window', 'renderer responsive again'))

  mainWindow.on('ready-to-show', () => {
    logInfo('window', 'window ready to show', { msSinceStart: Date.now() - processStartedAt })
    mainWindow?.show()
  })
  mainWindow.on('closed', () => {
    logInfo('window', 'window closed')
    mainWindow = null
  })
  webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      logDebug('window', 'opening external link in the system browser', { url })
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(path.join(app.getAppPath(), 'out', 'renderer', 'index.html'))
  }

  if (process.env.OH_MY_CC_DEVTOOLS === '1') {
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  }
}

type IpcHandler = (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown

function handleIpc(channel: string, listener: IpcHandler): void {
  ipcMain.handle(channel, async (event, ...args) => {
    const startedAt = Date.now()
    try {
      return await listener(event, ...args)
    } catch (error) {
      logError('ipc', 'IPC handler failed', error, {
        channel,
        durationMs: Date.now() - startedAt,
      })
      throw error
    } finally {
      const durationMs = Date.now() - startedAt
      if (durationMs >= 2000) {
        logWarn('ipc', 'slow IPC handler', { channel, durationMs })
      }
    }
  })
}

function registerRendererErrorLogging(): void {
  ipcMain.on(IPC.rendererError, (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') return
    const data = payload as { kind?: unknown; message?: unknown; stack?: unknown }
    const message = typeof data.message === 'string' ? data.message.slice(0, 1500) : 'renderer error'
    const kind = typeof data.kind === 'string' ? data.kind.slice(0, 40) : 'error'
    const stack = typeof data.stack === 'string' ? data.stack.slice(0, 3000) : undefined
    logError('renderer', message, undefined, { kind, ...(stack ? { stack } : {}) })
  })
}

async function resolveDefaultPermissionMode(cwd?: string): Promise<DefaultPermissionMode> {
  const defaults = manager ? await manager.getClaudePermissionDefaults(cwd) : null
  const rawMode = defaults?.defaultMode ?? null
  const resolved = resolveDefaultUiPermissionMode(rawMode, defaults?.allowBypass ?? false)
  const result: DefaultPermissionMode = {
    mode: resolved.mode,
    rawMode,
    ...(resolved.fallbackReason ? { fallbackReason: resolved.fallbackReason } : {}),
  }
  if (rawMode) {
    logInfo('permission', 'local Claude default permission mode resolved', {
      cwd,
      rawMode,
      effectiveMode: result.mode,
      fallbackReason: result.fallbackReason ?? null,
    })
  }
  return result
}

function registerIpc(): void {
  registerRendererErrorLogging()
  handleIpc(IPC.bootstrap, async (): Promise<BootstrapData> => {
    if (!manager) throw new Error('Host 尚未初始化。')
    const sessions = await manager.bootstrap()
    await refreshClaude()
    return {
      sessions,
      settings,
      runtime: {
        claudePath: claudeInfo.path,
        claudeVersion: claudeInfo.version,
        error: claudeInfo.error,
      },
      appVersion: app.getVersion(),
    }
  })

  handleIpc(IPC.chooseFolder, async (): Promise<string | null> => {
    const options: Electron.OpenDialogOptions = {
      title: '选择项目文件夹',
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    const chosen = result.filePaths[0]
    logInfo('settings', 'workspace folder chosen', { folder: chosen })
    return chosen
  })

  handleIpc(IPC.getSettings, async (): Promise<AppSettings> => settings)

  handleIpc(IPC.updateSettings, async (_event, patch: Partial<AppSettings>): Promise<AppSettings> => {
    settings = {
      ...settings,
      claudeExecutablePath:
        patch.claudeExecutablePath !== undefined ? patch.claudeExecutablePath : settings.claudeExecutablePath,
    }
    manager?.getStore().saveSettings(settings)
    await refreshClaude()
    sendEvent({ type: 'settings', settings })
    logInfo('settings', 'settings updated', {
      changed: Object.keys(patch),
      claudeExecutablePath: settings.claudeExecutablePath,
    })
    return settings
  })

  handleIpc(IPC.openPath, async (_event, target: string): Promise<string> => {
    if (typeof target !== 'string' || !target.trim()) return '路径为空。'
    if (!fs.existsSync(target)) return '路径不存在。'
    return shell.openPath(target)
  })

  handleIpc(IPC.openLogDirectory, async (): Promise<string> => {
    const dir = getLogDirectory()
    if (!dir) return '日志目录尚未初始化。'
    fs.mkdirSync(dir, { recursive: true })
    const error = await shell.openPath(dir)
    if (error) {
      logWarn('logs', 'failed to open log directory', { dir, error })
      return error
    }
    logInfo('logs', 'opened log directory', { dir })
    return ''
  })

  handleIpc(IPC.listSessions, async () => manager?.listSessions() ?? [])

  handleIpc(IPC.getSession, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getDetail(id)
  })

  handleIpc(IPC.createSession, async (_event, input: CreateSessionInput) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    if (!input || typeof input !== 'object') throw new Error('无效的会话参数。')
    let permissionMode = input.permissionMode
    if (permissionMode === undefined) {
      permissionMode = (await resolveDefaultPermissionMode(input.cwd)).mode
      logInfo('session', 'using the local Claude default permission mode for a new session', {
        cwd: input.cwd,
        permissionMode,
      })
    } else {
      assertPermissionMode(permissionMode)
      if (permissionMode === 'bypassPermissions') await assertBypassAllowed(input.cwd)
    }
    const detail = await manager.createSession({ ...input, permissionMode }, input.attachments ?? [])
    return detail
  })

  handleIpc(IPC.sendMessage, async (_event, id: string, text: string, attachments?: AttachmentPayload[]) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.sendMessage(id, text, attachments ?? [])
  })

  handleIpc(IPC.interrupt, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.interrupt(id)
  })

  handleIpc(IPC.stopBackgroundTask, async (_event, id: string, taskId: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.stopBackgroundTask(id, taskId)
  })

  handleIpc(IPC.getContextUsage, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getContextUsage(id)
  })

  handleIpc(IPC.getTokenUsage, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getTokenUsage(id)
  })

  handleIpc(IPC.setPermissionMode, async (_event, id: string, mode: UiPermissionMode) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    assertPermissionMode(mode)
    if (mode === 'bypassPermissions') await assertBypassAllowed(manager.getSessionCwd(id))
    return manager.setPermissionMode(id, mode)
  })

  handleIpc(IPC.setModel, async (_event, id: string, model: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.setModel(id, model)
  })

  handleIpc(IPC.setEffort, async (_event, id: string, effort: string | null) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.setEffort(id, effort)
  })

  handleIpc(IPC.getModelCatalog, async (_event, cwd?: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getModelCatalog(cwd)
  })

  handleIpc(IPC.getDefaultEffort, async (_event, cwd?: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getDefaultEffort(cwd)
  })

  handleIpc(IPC.getDefaultPermissionMode, async (_event, cwd?: string): Promise<DefaultPermissionMode> => {
    if (!manager) return { mode: 'default', rawMode: null }
    return resolveDefaultPermissionMode(cwd)
  })

  handleIpc(IPC.getClaudeRuntimeConfig, async (_event, cwd?: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getClaudeRuntimeConfig(cwd)
  })

  handleIpc(IPC.getClaudeDefaultPermissionMode, async (): Promise<ClaudeDefaultPermissionModeSetting> => {
    return readClaudeUserDefaultPermissionMode()
  })

  handleIpc(
    IPC.setClaudeDefaultPermissionMode,
    async (_event, mode: unknown): Promise<ClaudeDefaultPermissionModeSetting> => {
      if (!isSdkPermissionMode(mode)) throw new Error('不支持的权限模式。')
      if (mode === 'bypassPermissions') {
        const policy = manager ? await manager.getClaudeBypassPolicy(undefined) : null
        if (policy?.bypassDisabled) {
          throw new Error('本机 Claude Code 已禁用“绕过权限”模式，无法保存该默认权限。')
        }
        if (!policy?.allowBypass) {
          throw new Error('请先在本机 Claude Code 中确认启用“绕过权限”，再保存这个默认权限。')
        }
      }
      const next = writeClaudeUserDefaultPermissionMode(mode)
      manager?.invalidateDefaultPermissionModeCache()
      return next
    },
  )

  handleIpc(IPC.setClaudeBypassPermission, async (_event, enabled: unknown): Promise<void> => {
    if (typeof enabled !== 'boolean') throw new Error('无效的绕过权限开关。')
    if (enabled) {
      const policy = manager ? await manager.getClaudeBypassPolicy(undefined) : null
      if (policy?.bypassDisabled) {
        throw new Error('本机 Claude Code 已禁用“绕过权限”模式（permissions.disableBypassPermissionsMode）。')
      }
    }
    writeClaudeUserBypassConsent(enabled)
    manager?.invalidateDefaultPermissionModeCache()
    logInfo('permission', 'updated local Claude bypass consent', { enabled })
  })

  handleIpc(IPC.setClaudeTheme, async (_event, theme: unknown): Promise<void> => {
    if (theme !== 'light' && theme !== 'dark' && theme !== 'auto') throw new Error('不支持的主题。')
    writeClaudeUserTheme(theme)
    manager?.invalidateDefaultPermissionModeCache()
    logInfo('appearance', 'updated local Claude theme', { theme })
  })

  handleIpc(IPC.checkClaudeUpdate, async (): Promise<ClaudeCliUpdateStatus> => {
    return checkClaudeCliUpdates()
  })

  handleIpc(IPC.updateClaudeCli, async (): Promise<ClaudeCliUpdateResult> => {
    return updateClaudeCli()
  })

  handleIpc(IPC.listFileReferences, async (_event, cwd: string, query: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.listFileReferences(cwd, query)
  })

  handleIpc(IPC.listSlashCommands, async (_event, cwd?: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getSlashCommandCatalog(cwd)
  })

  handleIpc(IPC.getGitWorkspaceInfo, async (_event, cwd: string) => {
    const info = await getGitWorkspaceInfo(cwd)
    if (!manager || !info.isGit) return info
    const worktree = await manager.getClaudeWorktreeSettings(cwd)
    return {
      ...info,
      defaultWorktreeBase: resolveWorktreeDefaultBase(info, worktree?.baseRef),
    }
  })

  handleIpc(IPC.readImageAttachment, async (_event, target: string): Promise<string | null> => {
    try {
      if (typeof target !== 'string' || !target) return null
      const stat = await fs.promises.stat(target)
      if (!stat.isFile() || stat.size > 25 * 1024 * 1024) return null
      const mimeByExtension: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
      }
      const mime = mimeByExtension[path.extname(target).toLowerCase()]
      if (!mime) return null
      const data = await fs.promises.readFile(target)
      return `data:${mime};base64,${data.toString('base64')}`
    } catch (error) {
      logDebug('attachments', 'failed to read an image attachment for preview', {
        path: target,
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  })

  handleIpc(IPC.listSshHosts, async () => sshService?.listHosts() ?? [])
  handleIpc(IPC.saveSshHost, async (_event, input: Parameters<SshService['saveHost']>[0]) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.saveHost(input)
  })
  handleIpc(IPC.deleteSshHost, async (_event, alias: string) => {
    sshService?.deleteHost(alias)
  })
  handleIpc(IPC.importSshConfig, async () => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.importSshConfig()
  })
  handleIpc(IPC.testSshHost, async (_event, alias: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.testHost(alias)
  })
  handleIpc(IPC.execSshCommand, async (_event, alias: string, command: string, timeoutMs?: number) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.exec(alias, command, timeoutMs)
  })
  handleIpc(IPC.clusterSshExec, async (_event, aliases: string[], command: string, timeoutMs?: number) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.clusterExec(aliases, command, timeoutMs)
  })
  handleIpc(IPC.chooseSshUploadFiles, async () => {
    const options: Electron.OpenDialogOptions = { title: '选择要上传的文件', properties: ['openFile', 'multiSelections'] }
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  })
  handleIpc(IPC.chooseSshDownloadPath, async (_event, defaultName: string) => {
    const options: Electron.SaveDialogOptions = {
      title: '选择下载保存位置',
      defaultPath: path.join(app.getPath('downloads'), path.basename(defaultName || 'download')),
    }
    const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options)
    return result.canceled || !result.filePath ? null : result.filePath
  })
  handleIpc(IPC.listSshDirectory, async (_event, alias: string, target?: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.listDirectory(alias, target)
  })
  handleIpc(IPC.uploadSshFiles, async (_event, alias: string, localPaths: string[], remoteDir: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.uploadFiles(alias, localPaths, remoteDir)
  })
  handleIpc(IPC.downloadSshFile, async (_event, alias: string, remotePath: string, localPath: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    await sshService.downloadFile(alias, remotePath, localPath)
  })
  handleIpc(IPC.listSshTunnels, async () => sshService?.listTunnels() ?? [])
  handleIpc(IPC.startSshTunnel, async (_event, input: Parameters<SshService['startTunnel']>[0]) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.startTunnel(input)
  })
  handleIpc(IPC.stopSshTunnel, async (_event, id: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.stopTunnel(id)
  })
  handleIpc(IPC.sshTerminalOpen, async (_event, input: Parameters<SshService['openTerminal']>[0]) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.openTerminal(input)
  })
  handleIpc(IPC.sshTerminalWrite, async (_event, sessionId: string, data: string) => {
    sshService?.writeTerminal(sessionId, data)
  })
  handleIpc(IPC.sshTerminalResize, async (_event, sessionId: string, cols: number, rows: number) => {
    sshService?.resizeTerminal(sessionId, cols, rows)
  })
  handleIpc(IPC.sshTerminalClose, async (_event, sessionId: string) => {
    sshService?.closeTerminal(sessionId)
  })

  handleIpc(
    IPC.respondPermission,
    async (_event, id: string, requestId: string, decision: PermissionDecision, message?: string) => {
      if (!manager) throw new Error('Host 尚未初始化。')
      await manager.respondPermission(id, requestId, decision, message)
    },
  )

  handleIpc(IPC.renameSession, async (_event, id: string, title: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.renameSession(id, title)
  })

  handleIpc(IPC.setArchived, async (_event, id: string, archived: boolean) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.setArchived(id, archived)
  })

  handleIpc(IPC.deleteSession, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.deleteSession(id)
  })
}

app.on('second-instance', () => {
  logInfo('startup', 'second instance launch requested; focusing the existing window')
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.whenReady().then(async () => {
  logInfo('startup', 'app ready', { msSinceStart: Date.now() - processStartedAt })
  app.setAppUserModelId('com.ohmycc.desktop')
  const dataDir = dataDirectory
  settings = new AppStore(dataDir).loadSettings()
  logInfo('startup', 'settings loaded', {
    claudeExecutablePath: settings.claudeExecutablePath,
  })
  await refreshClaude()
  let safeStorageAvailable = false
  try {
    safeStorageAvailable =
      typeof safeStorage.isAsyncEncryptionAvailable === 'function'
        ? await safeStorage.isAsyncEncryptionAvailable()
        : safeStorage.isEncryptionAvailable()
  } catch {
    safeStorageAvailable = false
  }
  if (!safeStorageAvailable) {
    logWarn('security', 'OS safeStorage is unavailable; SSH credentials use base64 fallback storage')
  } else {
    logInfo('security', 'OS safeStorage is available; SSH credentials are encrypted with the OS keyring')
  }
  sshService = new SshService(
    dataDir,
    (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.sshTerminalEvent, event)
      }
    },
    {
      encrypt: (value) => {
        if (safeStorageAvailable) {
          try {
            return `enc:${safeStorage.encryptString(value).toString('base64')}`
          } catch (error) {
            logWarn('security', 'safeStorage encryption failed; SSH credential falls back to base64', error)
          }
        }
        return `b64:${Buffer.from(value, 'utf8').toString('base64')}`
      },
      decrypt: (stored) => {
        if (stored.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'))
        if (stored.startsWith('b64:')) return Buffer.from(stored.slice(4), 'base64').toString('utf8')
        throw new Error('不支持的凭据格式。')
      },
    },
  )

  manager = new SessionManager({
    dataDir,
    getClaudeExe: () => claudeInfo.path,
    getClaudeVersion: () => claudeInfo.version,
    broadcast: sendEvent,
    notify: (kind, title, body) => {
      if (!Notification.isSupported()) return
      if (mainWindow && mainWindow.isFocused()) return
      const notification = new Notification({ title, body })
      notification.on('click', () => {
        if (!mainWindow) return
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
      })
      notification.show()
    },
  })

  registerIpc()
  Menu.setApplicationMenu(null)
  startClaudeSettingsWatcher()
  createWindow()
})

app.on('window-all-closed', () => {
  logDebug('startup', 'all windows closed')
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  logInfo('startup', 'application quitting')
  stopClaudeSettingsWatcher()
  manager?.disposeAll()
  sshService?.dispose()
})
