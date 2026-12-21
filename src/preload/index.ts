import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC } from '../shared/ipc'
import type {
  AppSettings,
  BootstrapData,
  ClaudeCliUpdateResult,
  ClaudeCliUpdateStatus,
  ClaudeDefaultPermissionModeSetting,
  ClaudeRuntimeConfig,
  ContextUsageInfo,
  CreateSessionInput,
  DefaultPermissionMode,
  FileReferenceCandidate,
  GitWorkspaceInfo,
  HostEvent,
  ModelOption,
  OhMyCcApi,
  PermissionDecision,
  SdkPermissionMode,
  SessionDetail,
  SessionSummary,
  SlashCommandOption,
  SshDirectoryListing,
  SshExecResult,
  SshHostInput,
  SshHostSummary,
  SshImportResult,
  SshTerminalEvent,
  SshTerminalOpenInput,
  SshTestResult,
  SshTunnelInfo,
  SshTunnelInput,
  TokenUsageInfo,
  UiPermissionMode,
} from '../shared/types'

const api: OhMyCcApi = {
  bootstrap: () => ipcRenderer.invoke(IPC.bootstrap) as Promise<BootstrapData>,
  chooseFolder: () => ipcRenderer.invoke(IPC.chooseFolder) as Promise<string | null>,
  getSettings: () => ipcRenderer.invoke(IPC.getSettings) as Promise<AppSettings>,
  updateSettings: (patch) => ipcRenderer.invoke(IPC.updateSettings, patch) as Promise<AppSettings>,
  openPath: (target) => ipcRenderer.invoke(IPC.openPath, target) as Promise<string>,
  openLogDirectory: () => ipcRenderer.invoke(IPC.openLogDirectory) as Promise<string>,
  reportRendererError: (kind, message, stack) => {
    ipcRenderer.send(IPC.rendererError, { kind, message, ...(stack ? { stack } : {}) })
  },
  createSession: (input: CreateSessionInput) =>
    ipcRenderer.invoke(IPC.createSession, input) as Promise<SessionDetail>,
  getSession: (id: string) => ipcRenderer.invoke(IPC.getSession, id) as Promise<SessionDetail>,
  listSessions: () => ipcRenderer.invoke(IPC.listSessions) as Promise<SessionSummary[]>,
  sendMessage: (id: string, text: string, attachments?) =>
    ipcRenderer.invoke(IPC.sendMessage, id, text, attachments) as Promise<void>,
  // Electron removed File.path; this is the supported way for the renderer to
  // obtain the absolute path of a file chosen through a file input.
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  interrupt: (id: string) => ipcRenderer.invoke(IPC.interrupt, id) as Promise<void>,
  stopBackgroundTask: (id: string, taskId: string) =>
    ipcRenderer.invoke(IPC.stopBackgroundTask, id, taskId) as Promise<void>,
  getContextUsage: (id: string) =>
    ipcRenderer.invoke(IPC.getContextUsage, id) as Promise<ContextUsageInfo | null>,
  getTokenUsage: (id: string) =>
    ipcRenderer.invoke(IPC.getTokenUsage, id) as Promise<TokenUsageInfo | null>,
  setPermissionMode: (id: string, mode: UiPermissionMode) =>
    ipcRenderer.invoke(IPC.setPermissionMode, id, mode) as Promise<SdkPermissionMode>,
  setModel: (id: string, model: string) => ipcRenderer.invoke(IPC.setModel, id, model) as Promise<void>,
  setEffort: (id: string, effort: string | null) =>
    ipcRenderer.invoke(IPC.setEffort, id, effort) as Promise<void>,
  getModelCatalog: (cwd?: string) => ipcRenderer.invoke(IPC.getModelCatalog, cwd) as Promise<ModelOption[]>,
  getDefaultEffort: (cwd?: string) =>
    ipcRenderer.invoke(IPC.getDefaultEffort, cwd) as Promise<string | null>,
  getDefaultPermissionMode: (cwd?: string) =>
    ipcRenderer.invoke(IPC.getDefaultPermissionMode, cwd) as Promise<DefaultPermissionMode>,
  getClaudeRuntimeConfig: (cwd?: string) =>
    ipcRenderer.invoke(IPC.getClaudeRuntimeConfig, cwd) as Promise<ClaudeRuntimeConfig>,
  getClaudeDefaultPermissionMode: () =>
    ipcRenderer.invoke(IPC.getClaudeDefaultPermissionMode) as Promise<ClaudeDefaultPermissionModeSetting>,
  setClaudeDefaultPermissionMode: (mode: SdkPermissionMode) =>
    ipcRenderer.invoke(IPC.setClaudeDefaultPermissionMode, mode) as Promise<ClaudeDefaultPermissionModeSetting>,
  setClaudeBypassPermission: (enabled: boolean) =>
    ipcRenderer.invoke(IPC.setClaudeBypassPermission, enabled) as Promise<void>,
  setClaudeTheme: (theme: 'light' | 'dark' | 'auto') =>
    ipcRenderer.invoke(IPC.setClaudeTheme, theme) as Promise<void>,
  checkClaudeUpdate: () => ipcRenderer.invoke(IPC.checkClaudeUpdate) as Promise<ClaudeCliUpdateStatus>,
  updateClaudeCli: () => ipcRenderer.invoke(IPC.updateClaudeCli) as Promise<ClaudeCliUpdateResult>,
  listFileReferences: (cwd: string, query: string) =>
    ipcRenderer.invoke(IPC.listFileReferences, cwd, query) as Promise<FileReferenceCandidate[]>,
  listSlashCommands: (cwd?: string) => ipcRenderer.invoke(IPC.listSlashCommands, cwd) as Promise<SlashCommandOption[]>,
  getGitWorkspaceInfo: (cwd: string) =>
    ipcRenderer.invoke(IPC.getGitWorkspaceInfo, cwd) as Promise<GitWorkspaceInfo>,
  readImageAttachment: (path: string) =>
    ipcRenderer.invoke(IPC.readImageAttachment, path) as Promise<string | null>,
  listSshHosts: () => ipcRenderer.invoke(IPC.listSshHosts) as Promise<SshHostSummary[]>,
  saveSshHost: (input: SshHostInput) =>
    ipcRenderer.invoke(IPC.saveSshHost, input) as Promise<SshHostSummary>,
  deleteSshHost: (alias: string) => ipcRenderer.invoke(IPC.deleteSshHost, alias) as Promise<void>,
  importSshConfig: () => ipcRenderer.invoke(IPC.importSshConfig) as Promise<SshImportResult>,
  testSshHost: (alias: string) => ipcRenderer.invoke(IPC.testSshHost, alias) as Promise<SshTestResult>,
  execSshCommand: (alias: string, command: string, timeoutMs?: number) =>
    ipcRenderer.invoke(IPC.execSshCommand, alias, command, timeoutMs) as Promise<SshExecResult>,
  clusterSshExec: (aliases: string[], command: string, timeoutMs?: number) =>
    ipcRenderer.invoke(IPC.clusterSshExec, aliases, command, timeoutMs) as Promise<SshExecResult[]>,
  chooseSshUploadFiles: () =>
    ipcRenderer.invoke(IPC.chooseSshUploadFiles) as Promise<string[]>,
  chooseSshDownloadPath: (defaultName: string) =>
    ipcRenderer.invoke(IPC.chooseSshDownloadPath, defaultName) as Promise<string | null>,
  listSshDirectory: (alias: string, path?: string) =>
    ipcRenderer.invoke(IPC.listSshDirectory, alias, path) as Promise<SshDirectoryListing>,
  uploadSshFiles: (alias: string, localPaths: string[], remoteDir: string) =>
    ipcRenderer.invoke(IPC.uploadSshFiles, alias, localPaths, remoteDir) as Promise<string[]>,
  downloadSshFile: (alias: string, remotePath: string, localPath: string) =>
    ipcRenderer.invoke(IPC.downloadSshFile, alias, remotePath, localPath) as Promise<void>,
  listSshTunnels: () => ipcRenderer.invoke(IPC.listSshTunnels) as Promise<SshTunnelInfo[]>,
  startSshTunnel: (input: SshTunnelInput) =>
    ipcRenderer.invoke(IPC.startSshTunnel, input) as Promise<SshTunnelInfo>,
  stopSshTunnel: (id: string) => ipcRenderer.invoke(IPC.stopSshTunnel, id) as Promise<void>,
  sshTerminalOpen: (input: SshTerminalOpenInput) =>
    ipcRenderer.invoke(IPC.sshTerminalOpen, input) as Promise<void>,
  sshTerminalWrite: (sessionId: string, data: string) =>
    ipcRenderer.invoke(IPC.sshTerminalWrite, sessionId, data) as Promise<void>,
  sshTerminalResize: (sessionId: string, cols: number, rows: number) =>
    ipcRenderer.invoke(IPC.sshTerminalResize, sessionId, cols, rows) as Promise<void>,
  sshTerminalClose: (sessionId: string) =>
    ipcRenderer.invoke(IPC.sshTerminalClose, sessionId) as Promise<void>,
  onSshTerminalEvent: (listener: (event: SshTerminalEvent) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: SshTerminalEvent) => listener(payload)
    ipcRenderer.on(IPC.sshTerminalEvent, wrapped)
    return () => ipcRenderer.removeListener(IPC.sshTerminalEvent, wrapped)
  },
  respondPermission: (id: string, requestId: string, decision: PermissionDecision, message?: string) =>
    ipcRenderer.invoke(IPC.respondPermission, id, requestId, decision, message) as Promise<void>,
  renameSession: (id: string, title: string) => ipcRenderer.invoke(IPC.renameSession, id, title) as Promise<void>,
  setArchived: (id: string, archived: boolean) =>
    ipcRenderer.invoke(IPC.setArchived, id, archived) as Promise<void>,
  deleteSession: (id: string) => ipcRenderer.invoke(IPC.deleteSession, id) as Promise<void>,
  onHostEvent: (listener: (event: HostEvent) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: HostEvent) => listener(payload)
    ipcRenderer.on(IPC.hostEvent, wrapped)
    return () => ipcRenderer.removeListener(IPC.hostEvent, wrapped)
  },
}

contextBridge.exposeInMainWorld('ohMyCc', api)
