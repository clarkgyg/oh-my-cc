import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC } from '../shared/ipc'
import type {
  AppSettings,
  BootstrapData,
  ContextUsageInfo,
  CreateSessionInput,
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
  TokenUsageInfo,
  UiPermissionMode,
} from '../shared/types'

const api: OhMyCcApi = {
  bootstrap: () => ipcRenderer.invoke(IPC.bootstrap) as Promise<BootstrapData>,
  chooseFolder: () => ipcRenderer.invoke(IPC.chooseFolder) as Promise<string | null>,
  getSettings: () => ipcRenderer.invoke(IPC.getSettings) as Promise<AppSettings>,
  updateSettings: (patch) => ipcRenderer.invoke(IPC.updateSettings, patch) as Promise<AppSettings>,
  openPath: (target) => ipcRenderer.invoke(IPC.openPath, target) as Promise<string>,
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
  listFileReferences: (cwd: string, query: string) =>
    ipcRenderer.invoke(IPC.listFileReferences, cwd, query) as Promise<FileReferenceCandidate[]>,
  listSlashCommands: (cwd?: string) => ipcRenderer.invoke(IPC.listSlashCommands, cwd) as Promise<SlashCommandOption[]>,
  getGitWorkspaceInfo: (cwd: string) =>
    ipcRenderer.invoke(IPC.getGitWorkspaceInfo, cwd) as Promise<GitWorkspaceInfo>,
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
