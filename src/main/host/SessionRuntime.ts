import { randomUUID } from 'node:crypto'
import {
  query,
  type CanUseTool,
  type EffortLevel,
  type Options,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type {
  AssistantEvent,
  BackgroundTaskInfo,
  ContextUsageInfo,
  ErrorEvent,
  ModelOption,
  PendingPermission,
  PermissionDecision,
  ResultEvent,
  SdkPermissionMode,
  SessionRuntimeInfo,
  SessionStatus,
  StreamingDraft,
  ThinkingEvent,
  TokenUsageInfo,
  ToolEvent,
  UserEvent,
} from '../../shared/types'
import { attachmentMetadata, type AttachmentPayload } from '../../shared/attachments'
import { logDebug, logError, logInfo, logWarn } from './logger'

export interface SessionRuntimeDeps {
  sessionId: string
  cwd: string
  claudeExe: string
  /** Version reported by `claude --version`, used to detect SDK/CLI mismatch. */
  expectedClaudeVersion?: string | null
  initialMode: SdkPermissionMode
  model?: string
  /** Reasoning effort level from local Claude Code's supportedEffortLevels. */
  effort?: string
  /** true when a Claude Code transcript already exists for this id. */
  resume: boolean
  handlers: {
    onEvent: (event: UserEvent | AssistantEvent | ThinkingEvent | ToolEvent | ErrorEvent | ResultEvent) => void
    onStreaming: (draft: StreamingDraft | null) => void
    onPermission: (pending: PendingPermission) => void
    onPermissionResolved: (requestId: string) => void
    onInfo: (info: SessionRuntimeInfo) => void
    onStatus: (status: SessionStatus) => void
    onResult: (result: { isError: boolean }) => void
    onClosed: () => void
  }
}

interface PendingEntry {
  pending: PendingPermission
  suggestions?: PermissionUpdate[]
  resolve: (result: PermissionResult) => void
  cleanup: () => void
}

interface ToolStart {
  toolUseId: string
  name: string
  input: Record<string, unknown>
  timestamp: number
  parentToolUseId?: string | null
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : JSON.stringify(error)
}

function versionCore(value: string | null | undefined): string | null {
  if (!value) return null
  const match = /\d+\.\d+\.\d+/.exec(value)
  return match ? match[0] : null
}

function blockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content)
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === 'string') parts.push(item)
    else if (item && typeof item === 'object') {
      const block = item as { type?: string; text?: string }
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      else if (block.type === 'image') parts.push('[图片]')
      else parts.push(JSON.stringify(item))
    }
  }
  return parts.join('\n')
}

function truncateResult(text: string): string {
  const limit = 160_000
  if (text.length <= limit) return text
  return text.slice(0, limit) + `\n\n…（输出过长，已截断，共 ${text.length} 字符）`
}

const SYSTEM_CONTEXT_CATEGORY_IDS = new Set([
  'system_prompt',
  'mcp_instructions',
  'memory_files',
  'skills',
  'custom_agents',
])
const TOOL_CONTEXT_CATEGORY_IDS = new Set(['system_tools', 'mcp_tools'])

/**
 * Reduce the SDK's structured context usage to the three composition buckets
 * DSH's context meter displays. Free space, compaction buffers and deferred
 * tool schemas are excluded, matching the used-context percentage.
 */
export function contextUsageFrom(raw: unknown): ContextUsageInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const totalTokens = typeof value.totalTokens === 'number' ? Math.max(0, value.totalTokens) : null
  const maxTokens = typeof value.maxTokens === 'number' ? Math.max(0, value.maxTokens) : null
  if (totalTokens === null || maxTokens === null) return null
  let systemTokens = 0
  let toolsTokens = 0
  let messageTokens = 0
  if (Array.isArray(value.categories)) {
    for (const entry of value.categories) {
      if (!entry || typeof entry !== 'object') continue
      const category = entry as Record<string, unknown>
      if (category.kind !== 'used' || typeof category.tokens !== 'number') continue
      const tokens = Math.max(0, category.tokens)
      const id = typeof category.id === 'string' ? category.id : ''
      if (SYSTEM_CONTEXT_CATEGORY_IDS.has(id)) systemTokens += tokens
      else if (TOOL_CONTEXT_CATEGORY_IDS.has(id)) toolsTokens += tokens
      else messageTokens += tokens
    }
  }
  const percentage =
    typeof value.percentage === 'number' && Number.isFinite(value.percentage)
      ? Math.max(0, Math.round(value.percentage))
      : maxTokens > 0
        ? Math.round((totalTokens / maxTokens) * 100)
        : 0
  return {
    totalTokens,
    maxTokens,
    ...(typeof value.rawMaxTokens === 'number' ? { rawMaxTokens: value.rawMaxTokens } : {}),
    percentage,
    systemTokens,
    toolsTokens,
    messageTokens,
    ...(typeof value.model === 'string' ? { model: value.model } : {}),
    updatedAt: Date.now(),
  }
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

export function tokenUsageFromModelUsage(value: unknown): TokenUsageInfo | null {
  if (!value || typeof value !== 'object') return null
  const entries = Object.values(value as Record<string, unknown>)
  if (entries.length === 0) return null
  let uncached = 0
  let cacheRead = 0
  let cacheWrite = 0
  let output = 0
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const model = entry as Record<string, unknown>
    uncached += nonNegativeNumber(model.inputTokens ?? model.input_tokens)
    cacheRead += nonNegativeNumber(model.cacheReadInputTokens ?? model.cache_read_input_tokens)
    cacheWrite += nonNegativeNumber(
      model.cacheCreationInputTokens ?? model.cache_creation_input_tokens,
    )
    output += nonNegativeNumber(model.outputTokens ?? model.output_tokens)
  }
  const info: TokenUsageInfo = {
    uncachedInputTokens: Math.round(uncached),
    cacheReadTokens: Math.round(cacheRead),
    cacheWriteTokens: Math.round(cacheWrite),
    outputTokens: Math.round(output),
    totalTokens: Math.round(uncached + cacheRead + cacheWrite + output),
    updatedAt: Date.now(),
  }
  return info
}

function tokenUsageFromResult(
  msg: Record<string, any>,
  previous?: TokenUsageInfo,
): TokenUsageInfo | null {
  const fromModels = tokenUsageFromModelUsage(msg.modelUsage ?? msg.model_usage)
  if (fromModels) return fromModels
  if (!msg.usage || typeof msg.usage !== 'object') return null
  const usage = msg.usage as Record<string, unknown>
  const uncached = nonNegativeNumber(usage.input_tokens ?? usage.inputTokens)
  const cacheRead = nonNegativeNumber(
    usage.cache_read_input_tokens ?? usage.cacheReadInputTokens,
  )
  const cacheWrite = nonNegativeNumber(
    usage.cache_creation_input_tokens ?? usage.cacheCreationInputTokens,
  )
  const output = nonNegativeNumber(usage.output_tokens ?? usage.outputTokens)
  if (uncached + cacheRead + cacheWrite + output === 0) return null
  const turn: TokenUsageInfo = {
    uncachedInputTokens: Math.round(uncached),
    cacheReadTokens: Math.round(cacheRead),
    cacheWriteTokens: Math.round(cacheWrite),
    outputTokens: Math.round(output),
    totalTokens: Math.round(uncached + cacheRead + cacheWrite + output),
    updatedAt: Date.now(),
  }
  // Older CLIs do not send the cumulative `modelUsage`. Their `usage` field
  // is per-turn in streaming-input sessions, so add it to the running total
  // instead of replacing the session's usage with only the latest turn.
  if (!previous) return turn
  return {
    uncachedInputTokens: Math.round(previous.uncachedInputTokens + turn.uncachedInputTokens),
    cacheReadTokens: Math.round(previous.cacheReadTokens + turn.cacheReadTokens),
    cacheWriteTokens: Math.round(previous.cacheWriteTokens + turn.cacheWriteTokens),
    outputTokens: Math.round(previous.outputTokens + turn.outputTokens),
    totalTokens: Math.round(previous.totalTokens + turn.totalTokens),
    updatedAt: Date.now(),
  }
}

/**
 * One live Agent SDK query for one session. Owns the stdin message queue,
 * permission promises and streaming draft; all persistence/broadcasting lives
 * in SessionManager.
 */
export class SessionRuntime {
  readonly sessionId: string
  private readonly deps: SessionRuntimeDeps
  private queryInstance: Query | null = null
  private started = false
  private disposed = false
  private info: SessionRuntimeInfo = {}
  private readonly exitPromise: Promise<void>
  private finishExit!: () => void
  private exited = false

  private readonly inbox: SDKUserMessage[] = []
  private waiter: ((result: IteratorResult<SDKUserMessage>) => void) | null = null
  private inputClosed = false

  private readonly pending = new Map<string, PendingEntry>()
  private readonly toolStarts = new Map<string, ToolStart>()
  private backgroundTasks = new Map<string, BackgroundTaskInfo>()
  private draft: StreamingDraft | null = null
  private draftTimer: NodeJS.Timeout | null = null
  private modelsRequested = false
  private stderrTail: string[] = []
  private processPid: number | null = null
  private processStartedAt: number | null = null
  private lastExitCode: number | null = null
  private processExitLogged = false
  private turnStartedAt: number | null = null
  private firstVisibleOutputLogged = false

  constructor(deps: SessionRuntimeDeps) {
    this.sessionId = deps.sessionId
    this.deps = deps
    this.info = {
      model: deps.model,
      requestedModel: deps.model,
      ...(deps.effort ? { requestedEffort: deps.effort } : {}),
      permissionMode: deps.initialMode,
      backgroundTasks: [],
    }
    this.exitPromise = new Promise<void>((resolve) => {
      this.finishExit = () => {
        if (this.exited) return
        this.exited = true
        resolve()
      }
    })
  }

  getInfo(): SessionRuntimeInfo {
    return this.info
  }

  getStderrTail(): string {
    return this.stderrTail.join('\n')
  }

  private readonly prompt: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({
      next: () => this.nextInput(),
      return: () => {
        this.inputClosed = true
        this.finishWaiter()
        return Promise.resolve({ value: undefined as unknown as SDKUserMessage, done: true })
      },
    }),
  }

  private nextInput(): Promise<IteratorResult<SDKUserMessage>> {
    if (this.inbox.length > 0) {
      return Promise.resolve({ value: this.inbox.shift() as SDKUserMessage, done: false })
    }
    if (this.inputClosed || this.disposed) {
      return Promise.resolve({ value: undefined as unknown as SDKUserMessage, done: true })
    }
    return new Promise((resolve) => {
      this.waiter = resolve
    })
  }

  private finishWaiter(): void {
    const waiter = this.waiter
    this.waiter = null
    waiter?.({ value: undefined as unknown as SDKUserMessage, done: true })
  }

  private pushInput(message: SDKUserMessage): void {
    if (this.disposed || this.inputClosed) throw new Error('会话已关闭，无法发送消息。')
    if (this.waiter) {
      const waiter = this.waiter
      this.waiter = null
      waiter({ value: message, done: false })
    } else {
      this.inbox.push(message)
    }
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    const options: Options & {
      onProcessSpawned?: (pid: number, info?: { spawnSyncMs?: number }) => void
      onProcessExit?: (exitCode: number | null) => void
    } = {
      cwd: this.deps.cwd,
      pathToClaudeCodeExecutable: this.deps.claudeExe,
      includePartialMessages: true,
      settingSources: ['user', 'project', 'local'],
      permissionMode: this.deps.initialMode,
      // The UI is the gate for bypass mode: it is off by default and requires
      // an explicit confirmation. The SDK still needs this flag to allow a
      // later switch to bypassPermissions on a session started in another mode.
      allowDangerouslySkipPermissions: true,
      canUseTool: this.canUseTool,
      stderr: (line: string) => {
        const trimmed = line.trim()
        if (!trimmed) return
        this.stderrTail.push(trimmed)
        if (this.stderrTail.length > 30) this.stderrTail.shift()
        logDebug('claude', 'stderr', { sessionId: this.sessionId.slice(0, 8), line: trimmed })
      },
      ...(this.deps.model ? { model: this.deps.model } : {}),
      ...(this.deps.effort ? { effort: this.deps.effort as EffortLevel } : {}),
      ...(this.deps.resume ? { resume: this.sessionId } : { sessionId: this.sessionId }),
      // Runtime-only SDK hooks (not present in the published .d.ts yet).
      onProcessSpawned: (pid, info) => {
        this.processPid = pid
        this.processStartedAt = Date.now()
        logInfo('runtime', 'Claude Code process spawned', {
          sessionId: this.sessionId.slice(0, 8),
          pid,
          spawnSyncMs: info?.spawnSyncMs,
        })
      },
      onProcessExit: (exitCode) => {
        this.logProcessExit(exitCode)
      },
    }

    try {
      this.queryInstance = query({ prompt: this.prompt, options })
      void this.pump(this.queryInstance)
    } catch (error) {
      logError('runtime', 'Claude Code process failed to start', error, {
        sessionId: this.sessionId.slice(0, 8),
        claudeExe: this.deps.claudeExe,
      })
      this.reportFailure(errorText(error))
      this.clearDraft()
      this.drainPending('Claude Code 进程启动失败。')
      this.finishExit()
      this.deps.handlers.onClosed()
    }
  }

  private logProcessExit(exitCode: number | null): void {
    if (this.processExitLogged) return
    this.processExitLogged = true
    this.lastExitCode = exitCode
    const runtimeMs = this.processStartedAt === null ? undefined : Date.now() - this.processStartedAt
    const abnormal = exitCode !== 0 && !this.disposed
    const fields = {
      sessionId: this.sessionId.slice(0, 8),
      pid: this.processPid,
      exitCode,
      signal: exitCode === null ? 'unknown-or-signal' : null,
      runtimeMs,
      abnormal,
      disposed: this.disposed,
    }
    if (abnormal) logWarn('runtime', 'Claude Code process exited abnormally', fields)
    else logInfo('runtime', 'Claude Code process exited', fields)
  }

  private async pump(activeQuery: Query): Promise<void> {
    try {
      for await (const message of activeQuery) {
        if (this.disposed) break
        this.handleMessage(message)
      }
      if (!this.disposed) {
        const stderr = this.stderrTail.slice(-4).join('\n')
        this.reportFailure(stderr ? `Claude Code 进程已结束。\n${stderr}` : 'Claude Code 进程已结束。')
      }
    } catch (error) {
      if (!this.disposed) this.reportFailure(errorText(error))
    } finally {
      if (!this.processExitLogged) this.logProcessExit(this.lastExitCode)
      if (!this.disposed) {
        this.clearDraft()
        this.drainPending('Claude Code 进程已结束。')
      }
      if (this.queryInstance === activeQuery) this.queryInstance = null
      this.finishExit()
      if (!this.disposed) this.deps.handlers.onClosed()
    }
  }

  /**
   * Resolves when the SDK pump has actually finished (the child process is
   * gone). Physical deletion waits for this so a dying process cannot flush a
   * new transcript after the file was removed.
   */
  async whenExited(timeoutMs = 5_000): Promise<boolean> {
    if (this.exited) return true
    return Promise.race([
      this.exitPromise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ])
  }

  private reportFailure(message: string): void {
    if (this.disposed) return
    logError('runtime', 'Claude Code runtime failure', undefined, {
      sessionId: this.sessionId.slice(0, 8),
      message: message.slice(0, 1500),
      pid: this.processPid,
      exitCode: this.lastExitCode,
      runtimeMs: this.processStartedAt === null ? undefined : Date.now() - this.processStartedAt,
    })
    const event: ErrorEvent = {
      id: `error:${randomUUID()}`,
      kind: 'error',
      message,
      timestamp: Date.now(),
    }
    this.deps.handlers.onEvent(event)
    this.deps.handlers.onStatus('error')
  }

  send(text: string, attachments: AttachmentPayload[] = []): void {
    if (this.disposed) throw new Error('会话已关闭。')
    this.turnStartedAt = Date.now()
    this.firstVisibleOutputLogged = false
    logInfo('runtime', 'turn started', {
      sessionId: this.sessionId.slice(0, 8),
      textLength: text.length,
      attachments: attachments.length,
    })
    const uuid = randomUUID()
    const event: UserEvent = {
      id: `user:${uuid}`,
      kind: 'user',
      text,
      timestamp: Date.now(),
      turnId: uuid,
      ...(attachments.length > 0 ? { attachments: attachments.map(attachmentMetadata) } : {}),
    }
    this.deps.handlers.onEvent(event)
    this.deps.handlers.onStatus('running')
    const content =
      attachments.length === 0
        ? text
        : ([{ type: 'text', text }, ...attachments.flatMap((attachment) => attachment.blocks)] as unknown as SDKUserMessage['message']['content'])
    this.pushInput({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      uuid,
    })
  }

  async interrupt(): Promise<void> {
    if (!this.queryInstance) return
    await this.queryInstance.interrupt()
  }

  async stopTask(taskId: string): Promise<void> {
    if (!this.queryInstance) throw new Error('会话当前没有运行中的 Claude Code 进程。')
    await this.queryInstance.stopTask(taskId)
  }

  async refreshContextUsage(): Promise<ContextUsageInfo | null> {
    const active = this.queryInstance
    if (!active) return null
    const raw = await active.getContextUsage({ detail: 'summary' })
    if (this.disposed) return null
    const usage = contextUsageFrom(raw)
    if (!usage) return null
    this.info = { ...this.info, contextUsage: usage }
    this.deps.handlers.onInfo(this.info)
    return usage
  }

  async refreshTokenUsage(): Promise<TokenUsageInfo | null> {
    const active = this.queryInstance
    if (!active) return null
    const raw = await active.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
      skipBehaviors: true,
    })
    if (this.disposed) return null
    const session =
      raw && typeof raw === 'object'
        ? (raw as { session?: { model_usage?: unknown } }).session
        : undefined
    const usage = tokenUsageFromModelUsage(session?.model_usage)
    if (!usage) return null
    this.info = { ...this.info, tokenUsage: usage }
    this.deps.handlers.onInfo(this.info)
    return usage
  }

  async setPermissionMode(mode: SdkPermissionMode): Promise<SdkPermissionMode> {
    if (!this.queryInstance) {
      this.info = { ...this.info, permissionMode: mode }
      this.deps.handlers.onInfo(this.info)
      return mode
    }
    const response = await this.queryInstance.setPermissionMode(mode)
    const actual = (response?.mode ?? mode) as SdkPermissionMode
    this.info = { ...this.info, permissionMode: actual }
    this.deps.handlers.onInfo(this.info)
    return actual
  }

  async setModel(model: string): Promise<void> {
    if (!this.queryInstance) {
      this.info = { ...this.info, requestedModel: model }
      this.deps.handlers.onInfo(this.info)
      return
    }
    await this.queryInstance.setModel(model)
    this.info = { ...this.info, requestedModel: model }
    // Claude Code may reset the effort to the new model's default on a model
    // switch. Re-apply the user's explicit choice so the selection stays in
    // force for the next turn.
    if (this.info.requestedEffort) {
      try {
        await this.queryInstance.applyFlagSettings({
          effortLevel: this.info.requestedEffort as EffortLevel,
        })
      } catch (error) {
        // The CLI clamps unsupported levels on its own; a rejected re-apply
        // must not undo the model switch.
        logDebug('sdk', 'failed to re-apply effort after model switch', {
          sessionId: this.sessionId.slice(0, 8),
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    await this.refreshEffort()
    this.refreshAutoSupport()
    this.deps.handlers.onInfo(this.info)
  }

  async setEffort(effort: string | null): Promise<void> {
    const next = effort?.trim() || undefined
    if (this.queryInstance) {
      await this.queryInstance.applyFlagSettings({
        effortLevel: next ? (next as EffortLevel) : null,
      })
    }
    this.info = { ...this.info, requestedEffort: next }
    this.deps.handlers.onInfo(this.info)
    await this.refreshEffort()
  }

  /**
   * Read the effort Claude Code actually applies after its own model defaults
   * and clamping. `getSettings` exists on the SDK Query at runtime but is not
   * declared in the 0.3.x type surface, so it is read through a narrow cast.
   */
  private async refreshEffort(): Promise<void> {
    const active = this.queryInstance
    if (!active) return
    try {
      const settings = await (
        active as unknown as {
          getSettings?: () => Promise<{ applied?: { effort?: string | null } }>
        }
      ).getSettings?.()
      if (this.disposed) return
      const raw = settings?.applied?.effort
      const next = typeof raw === 'string' && raw ? raw : undefined
      if (this.info.effort === next) return
      this.info = { ...this.info, effort: next }
      this.deps.handlers.onInfo(this.info)
    } catch (error) {
      // Older CLIs may not answer get_settings; the requested level still
      // applies to this session through Options.effort / applyFlagSettings.
      logDebug('sdk', 'failed to read applied effort from SDK settings', {
        sessionId: this.sessionId.slice(0, 8),
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private refreshAutoSupport(): void {
    const models = this.info.models
    if (!models || models.length === 0) return
    const current =
      models.find((m) => m.value === this.info.requestedModel) ??
      models.find((m) => m.value === this.info.model || m.resolvedModel === this.info.model)
    if (current) this.info = { ...this.info, autoModeSupported: current.supportsAutoMode !== false }
  }

  resolvePermission(requestId: string, decision: PermissionDecision, message?: string): void {
    const entry = this.pending.get(requestId)
    if (!entry) throw new Error('这条审批请求已经失效。')
    this.pending.delete(requestId)
    entry.cleanup()
    let result: PermissionResult
    if (decision === 'deny') {
      result = { behavior: 'deny', message: message?.trim() || '用户拒绝了此操作。' }
    } else {
      result = { behavior: 'allow' }
      if (decision === 'allow_always' && entry.suggestions && entry.suggestions.length > 0) {
        result = { behavior: 'allow', updatedPermissions: entry.suggestions }
      }
    }
    entry.resolve(result)
    this.deps.handlers.onPermissionResolved(requestId)
    if (this.pending.size === 0) this.deps.handlers.onStatus('running')
  }

  private readonly canUseTool: CanUseTool = async (toolName, input, options) => {
    const requestId = randomUUID()
    const pending: PendingPermission = {
      id: requestId,
      toolName,
      input,
      title: options.title,
      displayName: options.displayName,
      description: options.description,
      decisionReason: options.decisionReason,
      blockedPath: options.blockedPath,
      suggestions: options.suggestions,
      autoModeUnchecked: options.autoModeUnchecked,
      defaultToNo: options.defaultToNo,
      createdAt: Date.now(),
    }

    return new Promise<PermissionResult>((resolve) => {
      const cleanup = () => options.signal.removeEventListener('abort', onAbort)
      const onAbort = () => {
        if (!this.pending.delete(requestId)) return
        options.signal.removeEventListener('abort', onAbort)
        logDebug('permission', 'permission request aborted', {
          sessionId: this.sessionId.slice(0, 8),
          requestId,
          tool: pending.toolName,
          waitedMs: Date.now() - pending.createdAt,
        })
        resolve({ behavior: 'deny', message: '操作已中止。' })
        this.deps.handlers.onPermissionResolved(requestId)
        if (this.pending.size === 0 && !this.disposed) this.deps.handlers.onStatus('running')
      }

      if (options.signal.aborted) {
        resolve({ behavior: 'deny', message: '操作已中止。' })
        return
      }

      options.signal.addEventListener('abort', onAbort, { once: true })
      this.pending.set(requestId, {
        pending,
        suggestions: options.suggestions,
        resolve,
        cleanup,
      })
      this.deps.handlers.onPermission(pending)
      this.deps.handlers.onStatus('awaiting_permission')
    })
  }

  private handleMessage(message: SDKMessage): void {
    const msg = message as unknown as Record<string, any>
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') this.handleInit(msg)
        else if (msg.subtype === 'local_command_output') this.handleLocalCommandOutput(msg)
        else if (msg.subtype === 'background_tasks_changed') this.handleBackgroundTasksChanged(msg)
        else if (msg.subtype === 'task_started') this.handleTaskStarted(msg)
        else if (msg.subtype === 'task_updated') this.handleTaskUpdated(msg)
        else if (msg.subtype === 'task_progress') this.handleTaskProgress(msg)
        else if (msg.subtype === 'task_notification') this.handleTaskNotification(msg)
        else if (msg.subtype === 'compact_boundary') {
          void this.refreshContextUsage().catch((error) => {
            // Context usage is best effort and may be unavailable on older CLIs.
            logDebug('sdk', 'failed to refresh context usage', {
              sessionId: this.sessionId.slice(0, 8),
              error: error instanceof Error ? error.message : String(error),
            })
          })
        }
        return
      case 'stream_event':
        this.handleStreamEvent(msg)
        return
      case 'assistant':
        this.handleAssistant(msg)
        return
      case 'user':
        this.handleUser(msg)
        return
      case 'result':
        this.handleResult(msg)
        return
    default:
      logDebug('sdk', 'unhandled SDK message', {
        sessionId: this.sessionId.slice(0, 8),
        type: typeof msg.type === 'string' ? msg.type : null,
        subtype: typeof msg.subtype === 'string' ? msg.subtype : null,
      })
      return
  }
}

  private handleInit(msg: Record<string, any>): void {
    const next: SessionRuntimeInfo = {
      ...this.info,
      model: typeof msg.model === 'string' ? msg.model : this.info.model,
      permissionMode: msg.permissionMode as SdkPermissionMode,
      claudeCodeVersion: typeof msg.claude_code_version === 'string' ? msg.claude_code_version : this.info.claudeCodeVersion,
      tools: Array.isArray(msg.tools) ? msg.tools : this.info.tools,
      slashCommands: Array.isArray(msg.slash_commands) ? msg.slash_commands : this.info.slashCommands,
      skills: Array.isArray(msg.skills) ? msg.skills : this.info.skills,
      mcpServers: Array.isArray(msg.mcp_servers)
        ? msg.mcp_servers.map((server: { name?: string; status?: string }) => ({
            name: String(server.name ?? 'MCP'),
            status: String(server.status ?? 'unknown'),
          }))
        : this.info.mcpServers,
      apiKeySource: typeof msg.apiKeySource === 'string' ? msg.apiKeySource : this.info.apiKeySource,
      servedByAnthropic: typeof msg.served_by_anthropic === 'boolean' ? msg.served_by_anthropic : this.info.servedByAnthropic,
    }
    this.info = next
    const expectedVersion = versionCore(this.deps.expectedClaudeVersion)
    const reportedVersion = versionCore(next.claudeCodeVersion)
    if (expectedVersion && reportedVersion && expectedVersion !== reportedVersion) {
      logWarn('runtime', 'Claude Code version mismatch', {
        sessionId: this.sessionId.slice(0, 8),
        expected: expectedVersion,
        reported: reportedVersion,
      })
    }
    logInfo('runtime', 'Claude Code initialized', {
      sessionId: this.sessionId.slice(0, 8),
      version: next.claudeCodeVersion,
      model: next.model,
      tools: next.tools?.length,
      slashCommands: next.slashCommands?.length,
      mcpServers: next.mcpServers?.length,
    })
    this.deps.handlers.onInfo(this.info)
    void this.refreshEffort()
    void this.refreshContextUsage().catch(() => {
      // Context usage is best effort and may be unavailable on older CLIs.
    })

    if (!this.modelsRequested && this.queryInstance) {
      this.modelsRequested = true
      const active = this.queryInstance
      void active
        .supportedModels()
        .then((models) => {
          if (this.disposed) return
          const mapped: ModelOption[] = models.map((model) => ({
            value: model.value,
            displayName: model.displayName,
            description: model.description,
            resolvedModel: model.resolvedModel,
            supportsAutoMode: model.supportsAutoMode,
            supportsEffort: model.supportsEffort,
            ...(Array.isArray(model.supportedEffortLevels)
              ? { supportedEffortLevels: [...model.supportedEffortLevels] }
              : {}),
          }))
          this.info = { ...this.info, models: mapped }
          const current =
            mapped.find((m) => m.value === this.info.requestedModel) ??
            mapped.find((m) => m.value === this.info.model || m.resolvedModel === this.info.model)
          if (current) this.info = { ...this.info, autoModeSupported: current.supportsAutoMode !== false }
          this.deps.handlers.onInfo(this.info)
        })
        .catch((error) => {
          // Older CLIs or custom providers may not expose a model list.
          logDebug('sdk', 'failed to read the SDK model list', {
            sessionId: this.sessionId.slice(0, 8),
            error: error instanceof Error ? error.message : String(error),
          })
        })
    }
  }

  private handleLocalCommandOutput(msg: Record<string, any>): void {
    const text = typeof msg.content === 'string' ? msg.content : ''
    if (!text.trim()) return
    const event: AssistantEvent = {
      id: `local-command:${typeof msg.uuid === 'string' ? msg.uuid : randomUUID()}`,
      kind: 'assistant',
      text,
      timestamp: Date.now(),
    }
    this.deps.handlers.onEvent(event)
  }

  private mergeBackgroundTask(
    raw: Record<string, any>,
    previous?: BackgroundTaskInfo,
  ): BackgroundTaskInfo | null {
    const taskId = typeof raw.task_id === 'string' ? raw.task_id : ''
    if (!taskId) return null
    const sameRun =
      previous &&
      (typeof raw.run_id !== 'string' || !previous.runId || raw.run_id === previous.runId)
    const base = sameRun ? previous : undefined
    const taskType =
      typeof raw.task_type === 'string' && raw.task_type
        ? raw.task_type
        : base?.taskType
    const description =
      typeof raw.description === 'string' && raw.description
        ? raw.description
        : base?.description
    if (!taskType && !description) return null
    const task: BackgroundTaskInfo = {
      ...base,
      taskId,
      taskType: taskType ?? 'background',
      description: description ?? '',
    }
    if (typeof raw.run_id === 'string') task.runId = raw.run_id
    if (typeof raw.subagent_type === 'string' && raw.subagent_type) {
      task.subagentType = raw.subagent_type
    }
    if (typeof raw.parent_task_id === 'string' && raw.parent_task_id) {
      task.parentTaskId = raw.parent_task_id
    }
    if (typeof raw.tool_use_id === 'string') task.toolUseId = raw.tool_use_id
    if (typeof raw.start_time === 'number') task.startedAt = raw.start_time
    if (typeof raw.last_tool_name === 'string') task.lastToolName = raw.last_tool_name
    if (typeof raw.summary === 'string') task.summary = raw.summary
    return task
  }

  private emitBackgroundTasks(): void {
    this.info = { ...this.info, backgroundTasks: [...this.backgroundTasks.values()] }
    this.deps.handlers.onInfo(this.info)
  }

  private handleBackgroundTasksChanged(msg: Record<string, any>): void {
    const next = new Map<string, BackgroundTaskInfo>()
    if (Array.isArray(msg.tasks)) {
      for (const raw of msg.tasks as unknown[]) {
        if (!raw || typeof raw !== 'object') continue
        const item = raw as Record<string, any>
        if (item.ambient === true) continue
        const id = typeof item.task_id === 'string' ? item.task_id : ''
        if (!id) continue
        const task = this.mergeBackgroundTask(item, this.backgroundTasks.get(id))
        if (task) next.set(id, task)
      }
    }
    this.backgroundTasks = next
    this.emitBackgroundTasks()
  }

  private handleTaskStarted(msg: Record<string, any>): void {
    if (msg.ambient === true) return
    const taskId = typeof msg.task_id === 'string' ? msg.task_id : ''
    if (!taskId) return
    const previous = this.backgroundTasks.get(taskId)
    if (msg.is_backgrounded !== true && !previous) return
    const task = this.mergeBackgroundTask(msg, previous)
    if (!task) return
    this.backgroundTasks.set(taskId, task)
    logInfo('runtime', 'background task started', {
      sessionId: this.sessionId.slice(0, 8),
      taskId,
      taskType: task.taskType,
    })
    this.emitBackgroundTasks()
  }

  private handleTaskProgress(msg: Record<string, any>): void {
    const taskId = typeof msg.task_id === 'string' ? msg.task_id : ''
    const previous = this.backgroundTasks.get(taskId)
    if (!previous) return
    const next: BackgroundTaskInfo = {
      ...previous,
      ...(typeof msg.description === 'string' && msg.description
        ? { description: msg.description }
        : {}),
      ...(typeof msg.last_tool_name === 'string'
        ? { lastToolName: msg.last_tool_name }
        : {}),
      ...(typeof msg.summary === 'string' ? { summary: msg.summary } : {}),
    }
    if (
      next.description === previous.description &&
      next.lastToolName === previous.lastToolName &&
      next.summary === previous.summary
    ) {
      return
    }
    this.backgroundTasks.set(taskId, next)
    this.emitBackgroundTasks()
  }

  private handleTaskUpdated(msg: Record<string, any>): void {
    const taskId = typeof msg.task_id === 'string' ? msg.task_id : ''
    const previous = this.backgroundTasks.get(taskId)
    if (!previous) return
    if (typeof msg.run_id === 'string' && previous.runId && msg.run_id < previous.runId) return
    const patch = msg.patch && typeof msg.patch === 'object' ? (msg.patch as Record<string, any>) : {}
    if (patch.is_backgrounded === false) {
      this.backgroundTasks.delete(taskId)
      this.emitBackgroundTasks()
      return
    }
    const status = typeof patch.status === 'string' ? patch.status : ''
    if (status === 'completed' || status === 'failed' || status === 'killed') {
      logInfo('runtime', 'background task ended', {
        sessionId: this.sessionId.slice(0, 8),
        taskId,
        status,
      })
      this.backgroundTasks.delete(taskId)
      this.emitBackgroundTasks()
      return
    }
    if (typeof patch.description === 'string' && patch.description && patch.description !== previous.description) {
      this.backgroundTasks.set(taskId, { ...previous, description: patch.description })
      this.emitBackgroundTasks()
    }
  }

  private handleTaskNotification(msg: Record<string, any>): void {
    const taskId = typeof msg.task_id === 'string' ? msg.task_id : ''
    if (!taskId) return
    logInfo('runtime', 'background task notification', {
      sessionId: this.sessionId.slice(0, 8),
      taskId,
    })
    if (this.backgroundTasks.delete(taskId)) this.emitBackgroundTasks()
  }

  private ensureDraft(): StreamingDraft {
    if (!this.draft) {
      this.draft = {
        text: '',
        thinking: '',
        startedAt: Date.now(),
        parentToolUseId: null,
      }
    }
    return this.draft
  }

  private handleStreamEvent(msg: Record<string, any>): void {
    if (msg.parent_tool_use_id) return
    const event = msg.event as Record<string, any> | undefined
    if (!event) return
    switch (event.type) {
      case 'message_start': {
        this.draft = {
          messageId: event.message?.id,
          text: '',
          thinking: '',
          startedAt: Date.now(),
          parentToolUseId: null,
        }
        break
      }
      case 'content_block_start': {
        const draft = this.ensureDraft()
        const block = event.content_block as Record<string, any> | undefined
        if (block?.type === 'text' && typeof block.text === 'string') draft.text += block.text
        else if (block?.type === 'thinking' && typeof block.thinking === 'string') draft.thinking += block.thinking
        else if (block?.type === 'tool_use') {
          draft.toolName = String(block.name ?? '工具')
          draft.toolInput = block.input ? JSON.stringify(block.input) : ''
        }
        break
      }
      case 'content_block_delta': {
        const draft = this.ensureDraft()
        const delta = event.delta as Record<string, any> | undefined
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') draft.text += delta.text
        else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') draft.thinking += delta.thinking
        else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          draft.toolInput = (draft.toolInput ?? '') + delta.partial_json
        }
        break
      }
      case 'message_stop':
        break
      default:
        return
    }
    this.scheduleDraft()
    const draft = this.draft
    if (draft) {
      if (draft.thinking.trim().length > 0) this.noteFirstVisibleOutput('thinking')
      else if (draft.text.trim().length > 0) this.noteFirstVisibleOutput('text')
      else if (draft.toolName) this.noteFirstVisibleOutput('tool')
    }
  }

  /** Time from the user's message entering this runtime to the first visible output. */
  private noteFirstVisibleOutput(kind: string): void {
    if (this.firstVisibleOutputLogged) return
    this.firstVisibleOutputLogged = true
    logInfo('runtime', 'first visible output', {
      sessionId: this.sessionId.slice(0, 8),
      kind,
      ttftMs: this.turnStartedAt === null ? undefined : Date.now() - this.turnStartedAt,
    })
  }

  private scheduleDraft(): void {
    if (this.draftTimer) return
    this.draftTimer = setTimeout(() => {
      this.draftTimer = null
      this.flushDraft()
    }, 32)
  }

  private flushDraft(): void {
    if (this.draftTimer) {
      clearTimeout(this.draftTimer)
      this.draftTimer = null
    }
    this.deps.handlers.onStreaming(this.draft ? { ...this.draft } : null)
  }

  private clearDraft(): void {
    if (!this.draft && !this.draftTimer) return
    this.draft = null
    this.flushDraft()
  }

  private handleAssistant(msg: Record<string, any>): void {
    if (!msg.parent_tool_use_id) this.clearDraft()
    const blocks = (msg.message?.content ?? []) as Array<Record<string, any>>
    const timestamp = Date.now()
    const parentToolUseId = (msg.parent_tool_use_id as string | null) ?? null
    if (!parentToolUseId) {
      const firstKind = blocks.find(
        (block) => block.type === 'text' || block.type === 'thinking' || block.type === 'tool_use',
      )?.type
      if (firstKind) this.noteFirstVisibleOutput(String(firstKind))
    }
    blocks.forEach((block, index) => {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
        const event: AssistantEvent = {
          id: `assistant:${msg.uuid}:${index}`,
          kind: 'assistant',
          text: block.text,
          timestamp,
          ...(parentToolUseId ? { parentToolUseId } : {}),
        }
        this.deps.handlers.onEvent(event)
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.length > 0) {
        const event: ThinkingEvent = {
          id: `thinking:${msg.uuid}:${index}`,
          kind: 'thinking',
          text: block.thinking,
          timestamp,
          ...(parentToolUseId ? { parentToolUseId } : {}),
        }
        this.deps.handlers.onEvent(event)
      } else if (block.type === 'tool_use' && typeof block.id === 'string') {
        const input = (block.input ?? {}) as Record<string, unknown>
        const start: ToolStart = {
          toolUseId: block.id,
          name: String(block.name ?? '工具'),
          input,
          timestamp,
          parentToolUseId,
        }
        this.toolStarts.set(block.id, start)
        const event: ToolEvent = {
          id: `tool:${block.id}`,
          kind: 'tool',
          toolUseId: block.id,
          name: start.name,
          input,
          status: 'running',
          timestamp,
          ...(parentToolUseId ? { parentToolUseId } : {}),
        }
        this.deps.handlers.onEvent(event)
      }
    })
  }

  private handleUser(msg: Record<string, any>): void {
    const content = msg.message?.content
    if (!Array.isArray(content)) return
    for (const block of content as Array<Record<string, any>>) {
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue
      const start = this.toolStarts.get(block.tool_use_id)
      const result = truncateResult(blockText(block.content))
      const isError = block.is_error === true
      const timestamp = Date.now()
      const event: ToolEvent = start
        ? {
            id: `tool:${start.toolUseId}`,
            kind: 'tool',
            toolUseId: start.toolUseId,
            name: start.name,
            input: start.input,
            status: isError ? 'error' : 'done',
            result,
            resultIsError: isError,
            elapsedMs: Math.max(0, timestamp - start.timestamp),
            timestamp: start.timestamp,
            ...(start.parentToolUseId ? { parentToolUseId: start.parentToolUseId } : {}),
          }
        : {
            id: `tool:${block.tool_use_id}`,
            kind: 'tool',
            toolUseId: block.tool_use_id,
            name: '工具',
            input: {},
            status: isError ? 'error' : 'done',
            result,
            resultIsError: isError,
            timestamp,
          }
      this.deps.handlers.onEvent(event)
    }
  }

  private handleResult(msg: Record<string, any>): void {
    this.clearDraft()
    const isError = msg.is_error === true
    const event: ResultEvent = {
      id: `result:${msg.uuid ?? randomUUID()}`,
      kind: 'result',
      subtype: String(msg.subtype ?? 'success'),
      isError,
      text: typeof msg.result === 'string' ? msg.result : undefined,
      durationMs: typeof msg.duration_ms === 'number' ? msg.duration_ms : undefined,
      numTurns: typeof msg.num_turns === 'number' ? msg.num_turns : undefined,
      timestamp: Date.now(),
    }
    this.deps.handlers.onEvent(event)
    this.deps.handlers.onStatus('idle')
    this.deps.handlers.onResult({ isError })
    const tokenUsage = tokenUsageFromResult(msg, this.info.tokenUsage)
    logInfo('runtime', 'turn completed', {
      sessionId: this.sessionId.slice(0, 8),
      isError,
      subtype: String(msg.subtype ?? 'success'),
      durationMs: typeof msg.duration_ms === 'number' ? msg.duration_ms : undefined,
      numTurns: typeof msg.num_turns === 'number' ? msg.num_turns : undefined,
      wallMs: this.turnStartedAt === null ? undefined : Date.now() - this.turnStartedAt,
      // Not named "tokens": the logger redacts any field whose key looks like a secret.
      usage: tokenUsage
        ? {
            total: tokenUsage.totalTokens,
            uncachedInput: tokenUsage.uncachedInputTokens,
            cacheRead: tokenUsage.cacheReadTokens,
            cacheWrite: tokenUsage.cacheWriteTokens,
            output: tokenUsage.outputTokens,
          }
        : undefined,
    })
    if (tokenUsage) {
      this.info = { ...this.info, tokenUsage }
      this.deps.handlers.onInfo(this.info)
    }
    void this.refreshContextUsage().catch(() => {
      // Context usage is best effort and may be unavailable on older CLIs.
    })
  }

  private drainPending(reason: string): void {
    for (const [requestId, entry] of this.pending) {
      entry.cleanup()
      entry.resolve({ behavior: 'deny', message: reason })
      this.deps.handlers.onPermissionResolved(requestId)
    }
    this.pending.clear()
  }

  dispose(): void {
    if (this.disposed) return
    logInfo('runtime', 'disposing Claude Code runtime', { sessionId: this.sessionId.slice(0, 8) })
    this.disposed = true
    this.inputClosed = true
    this.finishWaiter()
    this.drainPending('应用正在关闭。')
    this.clearDraft()
    try {
      this.queryInstance?.close?.()
    } catch {
      // Process is going away anyway.
    }
    this.queryInstance = null
  }
}
