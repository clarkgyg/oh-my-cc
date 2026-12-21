import type { AttachmentPayload, UserAttachment } from './attachments'

export type SdkPermissionMode =
  | 'default'
  | 'acceptEdits'
  | 'plan'
  | 'auto'
  | 'bypassPermissions'
  | 'dontAsk'

/** The five modes shown in the desktop-style mode menu. */
export type UiPermissionMode = Exclude<SdkPermissionMode, 'dontAsk'>

export type SessionStatus = 'idle' | 'running' | 'awaiting_permission' | 'error'

export type SshAuthKind = 'key' | 'password' | 'agent'

/** Public SSH host metadata; secrets never leave the main process. */
export interface SshHostSummary {
  alias: string
  host: string
  port: number
  user: string
  authKind: SshAuthKind
  keyPath?: string
  agentPath?: string
  description?: string
  hasPassword: boolean
  hasPassphrase: boolean
  updatedAt: number
}

export interface SshHostInput {
  alias: string
  host: string
  port: number
  user: string
  authKind: SshAuthKind
  keyPath?: string
  agentPath?: string
  description?: string
  /** Empty/omitted on edit preserves the stored secret. */
  password?: string
  passphrase?: string
}

export interface SshImportResult {
  imported: number
  skipped: string[]
}

export interface SshTestResult {
  ok: boolean
  message: string
  server?: string
}

export interface SshExecResult {
  alias: string
  code: number | null
  stdout: string
  stderr: string
  error?: string
  durationMs: number
}

export interface SshDirectoryEntry {
  name: string
  kind: 'file' | 'directory' | 'symlink' | 'other'
  size?: number
  modifiedAt?: number
}

export interface SshDirectoryListing {
  path: string
  entries: SshDirectoryEntry[]
}

export interface SshTunnelInput {
  hostAlias: string
  localPort?: number
  remoteHost: string
  remotePort: number
}

export interface SshTunnelInfo {
  id: string
  hostAlias: string
  localHost: string
  localPort: number
  remoteHost: string
  remotePort: number
  createdAt: number
}

export interface SshTerminalOpenInput {
  sessionId: string
  hostAlias: string
  cols: number
  rows: number
}

export type SshTerminalEvent =
  | { type: 'data'; sessionId: string; data: string }
  | { type: 'exit'; sessionId: string; reason?: string }

export interface ModelOption {
  value: string
  displayName: string
  description?: string
  /** Concrete model id this option resolves to, as reported by Claude Code. */
  resolvedModel?: string
  supportsAutoMode?: boolean
  /** Whether the local Claude Code model supports reasoning effort levels. */
  supportsEffort?: boolean
  /** Effort levels offered by the local Claude Code for this model. */
  supportedEffortLevels?: string[]
}

/** One slash command reported by the local Claude Code CLI for a workspace. */
export interface SlashCommandOption {
  /** Name without the leading slash. */
  name: string
  description: string
  argumentHint?: string
  aliases?: string[]
  builtin?: boolean
}

/** One path-only `@file` completion candidate, relative to the session cwd. */
export interface FileReferenceCandidate {
  /** User-facing path accepted by the prompt; directories have no trailing slash. */
  path: string
  /** Directories stay open for completion; files finish the mention. */
  kind: 'file' | 'directory'
}

export interface GitRemoteInfo {
  name: string
  url: string
  /** Host repository path, e.g. owner/repo, without credentials. */
  repository: string
  /** Remote-tracking branch names without the remote prefix. */
  branches: string[]
}

export interface GitWorkspaceInfo {
  isGit: boolean
  root?: string
  currentBranch?: string
  detached?: boolean
  commit?: string
  localBranches: string[]
  remotes: GitRemoteInfo[]
  /** Default base chosen from the local Claude Code `worktree.baseRef` setting. */
  defaultWorktreeBase?: string
}

export interface CreateSessionWorktreeInput {
  /** Local branch name, remote-tracking ref such as origin/main, or HEAD. */
  base: string
  /** New branch name; omitted/empty means generate automatically. */
  branch?: string
}

export interface SessionSummary {
  id: string
  title: string
  cwd: string
  createdAt: number
  updatedAt: number
  gitBranch?: string
  archived?: boolean
  status: SessionStatus
  model?: string
  /** Model value explicitly chosen by the user; undefined means follow config. */
  requestedModel?: string
  /** Reasoning effort explicitly chosen by the user; undefined means model default. */
  requestedEffort?: string
  permissionMode?: SdkPermissionMode
  /** true when the session has a Claude Code transcript that can be resumed. */
  resumable?: boolean
}

export interface SessionRuntimeInfo {
  model?: string
  /** Model value explicitly chosen by the user; undefined means follow config. */
  requestedModel?: string
  /** Reasoning effort explicitly chosen by the user; undefined means model default. */
  requestedEffort?: string
  /** Effective reasoning effort reported by local Claude Code after clamping/defaults. */
  effort?: string
  permissionMode?: SdkPermissionMode
  claudeCodeVersion?: string
  tools?: string[]
  slashCommands?: string[]
  skills?: string[]
  mcpServers?: { name: string; status: string }[]
  models?: ModelOption[]
  autoModeSupported?: boolean
  apiKeySource?: string
  servedByAnthropic?: boolean
  /** Live background tasks reported by the current Claude Code process. */
  backgroundTasks?: BackgroundTaskInfo[]
  /** Latest context-window reading, refreshed after turns and on demand. */
  contextUsage?: ContextUsageInfo
  /** Latest cumulative token usage for the current session. */
  tokenUsage?: TokenUsageInfo
}

export interface TokenUsageInfo {
  /** Prompt-side tokens that were not served from cache. */
  uncachedInputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  /** Sum of the four disjoint buckets. */
  totalTokens: number
  updatedAt: number
}

export interface ContextUsageInfo {
  totalTokens: number
  maxTokens: number
  rawMaxTokens?: number
  percentage: number
  /** Heuristic composition buckets aligned with the DSH context meter. */
  systemTokens: number
  toolsTokens: number
  messageTokens: number
  model?: string
  updatedAt: number
}

export interface BackgroundTaskInfo {
  taskId: string
  runId?: string
  taskType: string
  description: string
  subagentType?: string
  parentTaskId?: string
  toolUseId?: string
  startedAt?: number
  lastToolName?: string
  summary?: string
}

export interface PendingPermission {
  id: string
  toolName: string
  input: Record<string, unknown>
  title?: string
  displayName?: string
  description?: string
  decisionReason?: string
  blockedPath?: string
  suggestions?: unknown[]
  autoModeUnchecked?: boolean
  defaultToNo?: boolean
  createdAt: number
}

export interface StreamingDraft {
  messageId?: string
  text: string
  thinking: string
  toolName?: string
  toolInput?: string
  startedAt: number
  parentToolUseId?: string | null
}

interface EventBase {
  id: string
  timestamp: number
}

export interface UserEvent extends EventBase {
  kind: 'user'
  text: string
  turnId?: string
  /** Files sent with this user message. */
  attachments?: UserAttachment[]
}

export interface AssistantEvent extends EventBase {
  kind: 'assistant'
  text: string
  parentToolUseId?: string | null
}

export interface ThinkingEvent extends EventBase {
  kind: 'thinking'
  text: string
  parentToolUseId?: string | null
}

export interface ToolEvent extends EventBase {
  kind: 'tool'
  toolUseId: string
  name: string
  input: Record<string, unknown>
  status: 'running' | 'done' | 'error'
  result?: string
  resultIsError?: boolean
  elapsedMs?: number
  parentToolUseId?: string | null
}

export interface ErrorEvent extends EventBase {
  kind: 'error'
  message: string
  raw?: string
}

export interface NoticeEvent extends EventBase {
  kind: 'notice'
  message: string
  tone?: 'info' | 'warning' | 'success'
}

export interface ResultEvent extends EventBase {
  kind: 'result'
  subtype: string
  isError: boolean
  text?: string
  durationMs?: number
  numTurns?: number
}

export type UiEvent =
  | UserEvent
  | AssistantEvent
  | ThinkingEvent
  | ToolEvent
  | ErrorEvent
  | NoticeEvent
  | ResultEvent

export interface SessionDetail {
  summary: SessionSummary
  events: UiEvent[]
  streaming: StreamingDraft | null
  pendingPermissions: PendingPermission[]
  info: SessionRuntimeInfo
}

export interface AppSettings {
  claudeExecutablePath: string | null
}

export interface BootstrapData {
  sessions: SessionSummary[]
  settings: AppSettings
  runtime: {
    claudePath: string | null
    claudeVersion: string | null
    error?: string
  }
  appVersion: string
}

export interface CreateSessionInput {
  cwd: string
  /** Omitted means: use the default permission mode from the local Claude Code settings. */
  permissionMode?: SdkPermissionMode
  model?: string
  /** Reasoning effort level from local Claude Code's supportedEffortLevels. */
  effort?: string
  text: string
  attachments?: AttachmentPayload[]
  worktree?: CreateSessionWorktreeInput
}

export type PermissionDecision = 'allow' | 'allow_always' | 'deny'

export interface DefaultPermissionMode {
  /** Mode that can actually be used for a new session in this app. */
  mode: SdkPermissionMode
  /** Default mode resolved from local Claude Code settings (after its project trust filter). */
  rawMode: SdkPermissionMode | null
  /** Set when the local default could not be used as-is in this app. */
  fallbackReason?: 'bypass-locked'
}

/** `permissions.defaultMode` from the local Claude Code user settings file. */
export interface ClaudeDefaultPermissionModeSetting {
  /** Explicit default mode, or `default` when the file does not configure one. */
  mode: SdkPermissionMode
  /** False when `permissions.defaultMode` is absent from the file. */
  configured: boolean
  /** Human-readable problem when the file could not be read or parsed. */
  error?: string
}

export type ClaudeInstallMethod = 'native' | 'npm' | 'winget' | 'unknown'

export interface ClaudeCliUpdateStatus {
  ok: boolean
  checkedAt: number
  /** Current CLI version, normalized (for example `2.1.353`). */
  currentVersion: string | null
  /** Raw `claude --version` output. */
  cliVersion: string | null
  latestVersion: string | null
  updateAvailable: boolean
  cliPath: string | null
  installMethod: ClaudeInstallMethod
  error?: string
}

export interface ClaudeCliUpdateResult {
  ok: boolean
  exitCode: number | null
  output: string
  error?: string
  status: ClaudeCliUpdateStatus
}

export interface ClaudeModelSetting {
  effortLevel?: string
  maxEffortLevel?: string
}

export interface ClaudeModelPickerRow {
  model: string
  label?: string
  description?: string
}

export interface ClaudeWorktreeSettings {
  baseRef?: 'fresh' | 'head'
  symlinkDirectories: string[]
  sparsePaths: string[]
  bgIsolation?: 'worktree' | 'none'
}

/** Effective settings Claude Code itself would see for a workspace. */
export interface ClaudeRuntimeConfig {
  cwd: string
  /** Resolved default model reported by Claude Code (`getSettings().applied.model`). */
  model: string | null
  /** Applied reasoning effort reported by Claude Code. */
  effort: string | null
  defaultPermissionMode: SdkPermissionMode | null
  maxEffortLevel: string | null
  modelSettings: Record<string, ClaudeModelSetting>
  /** True when `disableAutoMode` is set to `disable`. */
  disableAutoMode: boolean
  /** True when local Claude settings disable bypass mode outright. */
  bypassDisabled: boolean
  /** True when the user already accepted bypass mode and it is not disabled. */
  allowBypass: boolean
  theme: string | null
  outputStyle: string | null
  language: string | null
  prefersReducedMotion: boolean | null
  alwaysThinkingEnabled: boolean | null
  fastMode: boolean | null
  respectGitignore: boolean
  fileSuggestion: { type: 'command'; command: string } | null
  worktree: ClaudeWorktreeSettings | null
  modelPicker: ClaudeModelPickerRow[] | null
  availableModels: string[] | null
  deniedModels: string[] | null
  enforceAvailableModels: boolean
  /** Claude `modelOverrides` mapping from Anthropic model id to provider id. */
  modelOverrides: Record<string, string>
}

export type HostEvent =
  | { type: 'session:upsert'; session: SessionSummary }
  | { type: 'session:removed'; sessionId: string }
  | { type: 'sessions'; sessions: SessionSummary[] }
  | { type: 'session:event'; sessionId: string; event: UiEvent }
  | { type: 'session:info'; sessionId: string; info: SessionRuntimeInfo }
  | { type: 'session:streaming'; sessionId: string; streaming: StreamingDraft | null }
  | { type: 'session:permissions'; sessionId: string; pending: PendingPermission[] }
  | { type: 'settings'; settings: AppSettings }
  | { type: 'claude:settings-changed' }
  | { type: 'host:error'; message: string }

export interface OhMyCcApi {
  bootstrap(): Promise<BootstrapData>
  chooseFolder(): Promise<string | null>
  getSettings(): Promise<AppSettings>
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  openPath(target: string): Promise<string>
  /** Open the main-process log directory in the system file browser. */
  openLogDirectory(): Promise<string>
  /** Forward a renderer error to the main-process file log. */
  reportRendererError(kind: 'error' | 'unhandledrejection', message: string, stack?: string): void
  createSession(input: CreateSessionInput): Promise<SessionDetail>
  getSession(id: string): Promise<SessionDetail>
  listSessions(): Promise<SessionSummary[]>
  sendMessage(id: string, text: string, attachments?: AttachmentPayload[]): Promise<void>
  getPathForFile(file: File): string
  interrupt(id: string): Promise<void>
  stopBackgroundTask(id: string, taskId: string): Promise<void>
  getContextUsage(id: string): Promise<ContextUsageInfo | null>
  getTokenUsage(id: string): Promise<TokenUsageInfo | null>
  setPermissionMode(id: string, mode: UiPermissionMode): Promise<SdkPermissionMode>
  setModel(id: string, model: string): Promise<void>
  setEffort(id: string, effort: string | null): Promise<void>
  getModelCatalog(cwd?: string): Promise<ModelOption[]>
  /** Applied reasoning effort the local Claude Code uses when none is chosen. */
  getDefaultEffort(cwd?: string): Promise<string | null>
  /** Default permission mode from the local Claude Code settings for this workspace. */
  getDefaultPermissionMode(cwd?: string): Promise<DefaultPermissionMode>
  /** Effective local Claude Code settings for a workspace. */
  getClaudeRuntimeConfig(cwd?: string): Promise<ClaudeRuntimeConfig>
  /** `permissions.defaultMode` stored in the local Claude Code user settings. */
  getClaudeDefaultPermissionMode(): Promise<ClaudeDefaultPermissionModeSetting>
  /** Update `permissions.defaultMode` in the local Claude Code user settings. */
  setClaudeDefaultPermissionMode(mode: SdkPermissionMode): Promise<ClaudeDefaultPermissionModeSetting>
  /** Accept (or revoke) the bypass-permissions consent in local Claude user settings. */
  setClaudeBypassPermission(enabled: boolean): Promise<void>
  /** Switch the app / local Claude Code user theme between light and dark. */
  setClaudeTheme(theme: 'light' | 'dark' | 'auto'): Promise<void>
  /** Check whether a newer local Claude Code CLI release is available. */
  checkClaudeUpdate(): Promise<ClaudeCliUpdateStatus>
  /** Run the local Claude Code CLI's own `update` command. */
  updateClaudeCli(): Promise<ClaudeCliUpdateResult>
  listFileReferences(cwd: string, query: string): Promise<FileReferenceCandidate[]>
  listSlashCommands(cwd?: string): Promise<SlashCommandOption[]>
  getGitWorkspaceInfo(cwd: string): Promise<GitWorkspaceInfo>
  /** Read an image attachment from the machine as a data URL for the original-size preview. */
  readImageAttachment(path: string): Promise<string | null>
  listSshHosts(): Promise<SshHostSummary[]>
  saveSshHost(input: SshHostInput): Promise<SshHostSummary>
  deleteSshHost(alias: string): Promise<void>
  importSshConfig(): Promise<SshImportResult>
  testSshHost(alias: string): Promise<SshTestResult>
  execSshCommand(alias: string, command: string, timeoutMs?: number): Promise<SshExecResult>
  clusterSshExec(aliases: string[], command: string, timeoutMs?: number): Promise<SshExecResult[]>
  chooseSshUploadFiles(): Promise<string[]>
  chooseSshDownloadPath(defaultName: string): Promise<string | null>
  listSshDirectory(alias: string, path?: string): Promise<SshDirectoryListing>
  uploadSshFiles(alias: string, localPaths: string[], remoteDir: string): Promise<string[]>
  downloadSshFile(alias: string, remotePath: string, localPath: string): Promise<void>
  listSshTunnels(): Promise<SshTunnelInfo[]>
  startSshTunnel(input: SshTunnelInput): Promise<SshTunnelInfo>
  stopSshTunnel(id: string): Promise<void>
  sshTerminalOpen(input: SshTerminalOpenInput): Promise<void>
  sshTerminalWrite(sessionId: string, data: string): Promise<void>
  sshTerminalResize(sessionId: string, cols: number, rows: number): Promise<void>
  sshTerminalClose(sessionId: string): Promise<void>
  onSshTerminalEvent(listener: (event: SshTerminalEvent) => void): () => void
  respondPermission(
    id: string,
    requestId: string,
    decision: PermissionDecision,
    message?: string,
  ): Promise<void>
  renameSession(id: string, title: string): Promise<void>
  setArchived(id: string, archived: boolean): Promise<void>
  deleteSession(id: string): Promise<void>
  onHostEvent(listener: (event: HostEvent) => void): () => void
}
