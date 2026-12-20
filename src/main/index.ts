import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, shell } from 'electron'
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
import { AppStore } from './host/store'

let mainWindow: BrowserWindow | null = null
let manager: SessionManager | null = null
let settings: AppSettings
let claudeInfo: ResolvedClaude

const UI_PERMISSION_MODES = new Set<string>(PERMISSION_MODES.map((mode) => mode.id))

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
  const dataDir = process.env.OH_MY_CC_DATA_DIR || app.getPath('userData')
  settings = new AppStore(dataDir).loadSettings()
  await refreshClaude()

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
})
