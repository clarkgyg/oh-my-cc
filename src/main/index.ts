import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, safeStorage, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { IPC } from '../shared/ipc'
import type { AttachmentPayload } from '../shared/attachments'
import type {
  AppSettings,
  BootstrapData,
  CreateSessionInput,
  HostEvent,
  PermissionDecision,
  UiPermissionMode,
} from '../shared/types'
import { mergeWorkspacePaths } from '../shared/workspaces'
import { PERMISSION_MODES } from '../shared/modes'
import { resolveClaude, type ResolvedClaude } from './host/claude'
import { getGitWorkspaceInfo } from './host/git'
import { SessionManager } from './host/SessionManager'
import { SshService } from './host/sshService'
import { AppStore } from './host/store'

let mainWindow: BrowserWindow | null = null
let manager: SessionManager | null = null
let sshService: SshService | null = null
let settings: AppSettings
let claudeInfo: ResolvedClaude

const UI_PERMISSION_MODES = new Set<string>(PERMISSION_MODES.map((mode) => mode.id))

function seedUserDataDirectory(previous: string, next: string): void {
  if (!fs.existsSync(previous)) return
  const alreadyPopulated =
    fs.existsSync(path.join(next, 'settings.json')) ||
    fs.existsSync(path.join(next, 'sessions.json')) ||
    fs.existsSync(path.join(next, 'events'))
  if (alreadyPopulated) return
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
    } catch (error) {
      console.warn(`[host] failed to copy ${name} into the new data directory:`, error)
    }
  }
  for (const name of ['events', 'Local Storage']) {
    const source = path.join(previous, name)
    if (!fs.existsSync(source)) continue
    try {
      fs.cpSync(source, path.join(next, name), { recursive: true })
    } catch (error) {
      console.warn(`[host] failed to copy ${name} into the new data directory:`, error)
    }
  }
}

/**
 * Optional full-profile relocation. Electron resolves userData for business
 * data, session storage (localStorage/caches), and the single-instance lock,
 * so OH_MY_CC_DATA_DIR must be applied before the lock is requested and before
 * the app is ready. A brand-new target directory is seeded from the previous
 * default location; the old directory is left untouched as a backup.
 */
function resolveUserDataDirectory(): string {
  const defaultDir = app.getPath('userData')
  const requested = process.env.OH_MY_CC_DATA_DIR?.trim()
  if (!requested) return defaultDir
  const resolved = path.resolve(requested)
  const sameDir =
    process.platform === 'win32'
      ? resolved.toLowerCase() === defaultDir.toLowerCase()
      : resolved === defaultDir
  if (sameDir) return defaultDir
  fs.mkdirSync(resolved, { recursive: true })
  app.setPath('userData', resolved)
  app.setPath('sessionData', resolved)
  seedUserDataDirectory(defaultDir, resolved)
  return resolved
}

const dataDirectory = resolveUserDataDirectory()

function assertPermissionMode(mode: unknown): asserts mode is UiPermissionMode {
  if (typeof mode !== 'string' || !UI_PERMISSION_MODES.has(mode)) {
    throw new Error('不支持的权限模式。')
  }
  if (mode === 'bypassPermissions' && !settings.allowBypassPermissions) {
    throw new Error('“绕过权限”模式尚未在设置中启用。')
  }
}

// Local UI smoke tests can attach a Chrome DevTools Protocol client to our own
// renderer. This is opt-in only and never enabled in normal use.
if (process.env.OH_MY_CC_REMOTE_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.OH_MY_CC_REMOTE_DEBUG_PORT)
}

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  app.quit()
}

function sendEvent(event: HostEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC.hostEvent, event)
  }
}

async function refreshClaude(): Promise<void> {
  claudeInfo = await resolveClaude(settings.claudeExecutablePath)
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

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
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

function registerIpc(): void {
  ipcMain.handle(IPC.bootstrap, async (): Promise<BootstrapData> => {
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

  ipcMain.handle(IPC.chooseFolder, async (): Promise<string | null> => {
    const options: Electron.OpenDialogOptions = {
      title: '选择项目文件夹',
      defaultPath: settings.lastFolder ?? undefined,
      properties: ['openDirectory', 'createDirectory'],
    }
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    const chosen = result.filePaths[0]
    settings = {
      ...settings,
      lastFolder: chosen,
      workspaces: mergeWorkspacePaths(settings.workspaces, [chosen]),
    }
    manager?.getStore().saveSettings(settings)
    sendEvent({ type: 'settings', settings })
    return chosen
  })

  ipcMain.handle(IPC.getSettings, async (): Promise<AppSettings> => settings)

  ipcMain.handle(IPC.updateSettings, async (_event, patch: Partial<AppSettings>): Promise<AppSettings> => {
    settings = {
      ...settings,
      ...patch,
      allowBypassPermissions:
        typeof patch.allowBypassPermissions === 'boolean'
          ? patch.allowBypassPermissions
          : settings.allowBypassPermissions,
      claudeExecutablePath:
        patch.claudeExecutablePath !== undefined ? patch.claudeExecutablePath : settings.claudeExecutablePath,
      lastFolder: patch.lastFolder !== undefined ? patch.lastFolder : settings.lastFolder,
      workspaces:
        patch.workspaces !== undefined
          ? mergeWorkspacePaths(Array.isArray(patch.workspaces) ? patch.workspaces : [])
          : settings.workspaces,
    }
    manager?.getStore().saveSettings(settings)
    await refreshClaude()
    sendEvent({ type: 'settings', settings })
    return settings
  })

  ipcMain.handle(IPC.openPath, async (_event, target: string): Promise<string> => {
    if (typeof target !== 'string' || !target.trim()) return '路径为空。'
    if (!fs.existsSync(target)) return '路径不存在。'
    return shell.openPath(target)
  })

  ipcMain.handle(IPC.listSessions, async () => manager?.listSessions() ?? [])

  ipcMain.handle(IPC.getSession, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getDetail(id)
  })

  ipcMain.handle(IPC.createSession, async (_event, input: CreateSessionInput) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    if (!input || typeof input !== 'object') throw new Error('无效的会话参数。')
    assertPermissionMode(input.permissionMode)
    const detail = await manager.createSession(input, input.attachments ?? [])
    settings = {
      ...settings,
      lastFolder: input.cwd,
      workspaces: mergeWorkspacePaths(settings.workspaces, [input.cwd]),
    }
    manager.getStore().saveSettings(settings)
    sendEvent({ type: 'settings', settings })
    return detail
  })

  ipcMain.handle(IPC.sendMessage, async (_event, id: string, text: string, attachments?: AttachmentPayload[]) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.sendMessage(id, text, attachments ?? [])
  })

  ipcMain.handle(IPC.interrupt, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.interrupt(id)
  })

  ipcMain.handle(IPC.stopBackgroundTask, async (_event, id: string, taskId: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.stopBackgroundTask(id, taskId)
  })

  ipcMain.handle(IPC.getContextUsage, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getContextUsage(id)
  })

  ipcMain.handle(IPC.getTokenUsage, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getTokenUsage(id)
  })

  ipcMain.handle(IPC.setPermissionMode, async (_event, id: string, mode: UiPermissionMode) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    assertPermissionMode(mode)
    return manager.setPermissionMode(id, mode)
  })

  ipcMain.handle(IPC.setModel, async (_event, id: string, model: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.setModel(id, model)
  })

  ipcMain.handle(IPC.setEffort, async (_event, id: string, effort: string | null) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.setEffort(id, effort)
  })

  ipcMain.handle(IPC.getModelCatalog, async (_event, cwd?: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getModelCatalog(cwd)
  })

  ipcMain.handle(IPC.getDefaultEffort, async (_event, cwd?: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getDefaultEffort(cwd)
  })

  ipcMain.handle(IPC.listFileReferences, async (_event, cwd: string, query: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.listFileReferences(cwd, query)
  })

  ipcMain.handle(IPC.listSlashCommands, async (_event, cwd?: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    return manager.getSlashCommandCatalog(cwd)
  })

  ipcMain.handle(IPC.getGitWorkspaceInfo, async (_event, cwd: string) => {
    return getGitWorkspaceInfo(cwd)
  })

  ipcMain.handle(IPC.readImageAttachment, async (_event, target: string): Promise<string | null> => {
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
    } catch {
      return null
    }
  })

  ipcMain.handle(IPC.listSshHosts, async () => sshService?.listHosts() ?? [])
  ipcMain.handle(IPC.saveSshHost, async (_event, input: Parameters<SshService['saveHost']>[0]) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.saveHost(input)
  })
  ipcMain.handle(IPC.deleteSshHost, async (_event, alias: string) => {
    sshService?.deleteHost(alias)
  })
  ipcMain.handle(IPC.importSshConfig, async () => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.importSshConfig()
  })
  ipcMain.handle(IPC.testSshHost, async (_event, alias: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.testHost(alias)
  })
  ipcMain.handle(IPC.execSshCommand, async (_event, alias: string, command: string, timeoutMs?: number) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.exec(alias, command, timeoutMs)
  })
  ipcMain.handle(IPC.clusterSshExec, async (_event, aliases: string[], command: string, timeoutMs?: number) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.clusterExec(aliases, command, timeoutMs)
  })
  ipcMain.handle(IPC.chooseSshUploadFiles, async () => {
    const options: Electron.OpenDialogOptions = { title: '选择要上传的文件', properties: ['openFile', 'multiSelections'] }
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  })
  ipcMain.handle(IPC.chooseSshDownloadPath, async (_event, defaultName: string) => {
    const options: Electron.SaveDialogOptions = {
      title: '选择下载保存位置',
      defaultPath: path.join(app.getPath('downloads'), path.basename(defaultName || 'download')),
    }
    const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options)
    return result.canceled || !result.filePath ? null : result.filePath
  })
  ipcMain.handle(IPC.listSshDirectory, async (_event, alias: string, target?: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.listDirectory(alias, target)
  })
  ipcMain.handle(IPC.uploadSshFiles, async (_event, alias: string, localPaths: string[], remoteDir: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.uploadFiles(alias, localPaths, remoteDir)
  })
  ipcMain.handle(IPC.downloadSshFile, async (_event, alias: string, remotePath: string, localPath: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    await sshService.downloadFile(alias, remotePath, localPath)
  })
  ipcMain.handle(IPC.listSshTunnels, async () => sshService?.listTunnels() ?? [])
  ipcMain.handle(IPC.startSshTunnel, async (_event, input: Parameters<SshService['startTunnel']>[0]) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.startTunnel(input)
  })
  ipcMain.handle(IPC.stopSshTunnel, async (_event, id: string) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.stopTunnel(id)
  })
  ipcMain.handle(IPC.sshTerminalOpen, async (_event, input: Parameters<SshService['openTerminal']>[0]) => {
    if (!sshService) throw new Error('SSH 服务尚未初始化。')
    return sshService.openTerminal(input)
  })
  ipcMain.handle(IPC.sshTerminalWrite, async (_event, sessionId: string, data: string) => {
    sshService?.writeTerminal(sessionId, data)
  })
  ipcMain.handle(IPC.sshTerminalResize, async (_event, sessionId: string, cols: number, rows: number) => {
    sshService?.resizeTerminal(sessionId, cols, rows)
  })
  ipcMain.handle(IPC.sshTerminalClose, async (_event, sessionId: string) => {
    sshService?.closeTerminal(sessionId)
  })

  ipcMain.handle(
    IPC.respondPermission,
    async (_event, id: string, requestId: string, decision: PermissionDecision, message?: string) => {
      if (!manager) throw new Error('Host 尚未初始化。')
      await manager.respondPermission(id, requestId, decision, message)
    },
  )

  ipcMain.handle(IPC.renameSession, async (_event, id: string, title: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.renameSession(id, title)
  })

  ipcMain.handle(IPC.setArchived, async (_event, id: string, archived: boolean) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.setArchived(id, archived)
  })

  ipcMain.handle(IPC.deleteSession, async (_event, id: string) => {
    if (!manager) throw new Error('Host 尚未初始化。')
    await manager.deleteSession(id)
  })
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.whenReady().then(async () => {
  app.setAppUserModelId('com.ohmycc.desktop')
  const dataDir = dataDirectory
  settings = new AppStore(dataDir).loadSettings()
  await refreshClaude()
  sshService = new SshService(
    dataDir,
    (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.sshTerminalEvent, event)
      }
    },
    {
      encrypt: (value) => {
        try {
          if (safeStorage.isEncryptionAvailable()) {
            return `enc:${safeStorage.encryptString(value).toString('base64')}`
          }
        } catch {
          // Fall back to base64 where the OS keyring is unavailable.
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
  createWindow()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  manager?.disposeAll()
  sshService?.dispose()
})
