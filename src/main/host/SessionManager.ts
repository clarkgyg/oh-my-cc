import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  archiveSession,
  deleteSession as deleteClaudeSession,
  filterEscalatingDefaultMode,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  query,
  renameSession,
  resolveSettings,
  unarchiveSession,
  type Query,
  type SDKSessionInfo,
  type SessionMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type {
  AppSettings,
  AssistantEvent,
  ClaudeRuntimeConfig,
  ClaudeWorktreeSettings,
  ContextUsageInfo,
  CreateSessionInput,
  ErrorEvent,
  FileReferenceCandidate,
  HostEvent,
  ModelOption,
  PendingPermission,
  PermissionDecision,
  ResultEvent,
  SdkPermissionMode,
  SessionDetail,
  SessionRuntimeInfo,
  SessionStatus,
  SessionSummary,
  SlashCommandOption,
  StreamingDraft,
  ThinkingEvent,
  TokenUsageInfo,
  ToolEvent,
  UiEvent,
  UiPermissionMode,
  UserEvent,
} from '../../shared/types'
import { parseAttachmentBlock, type AttachmentPayload, type UserAttachment } from '../../shared/attachments'
import { isSdkPermissionMode, toolLabel } from '../../shared/modes'
import { createSessionWorktree, detectGitBranch } from './git'
import { isLocalSelectionSuperseded, resolveMetadatum } from './sessionMetadata'
import {
  SessionRuntime,
  contextUsageFrom,
  tokenUsageFromModelUsage,
} from './SessionRuntime'
import { AppStore, type StoredSessionMeta } from './store'
import { TranscriptHintsReader, type TranscriptHints } from './transcriptHints'
import { listFileReferences as scanFileReferences } from './workspaceFiles'
import { logDebug, logError, logInfo, logWarn } from './logger'
import { applyClaudeModelConfig } from '../../shared/claudeConfig'

interface SessionState {
  events: UiEvent[]
  index: Map<string, UiEvent>
  streaming: StreamingDraft | null
  pending: PendingPermission[]
  info: SessionRuntimeInfo
}

export interface SessionManagerDeps {
  dataDir: string
  getClaudeExe: () => string | null
  getClaudeVersion?: () => string | null
  broadcast: (event: HostEvent) => void
  notify?: (kind: 'permission' | 'done' | 'error', title: string, body: string) => void
}

function makeTitle(text: string): string {
  const firstLine = text.replace(/\s+/g, ' ').trim()
  return firstLine.length > 56 ? firstLine.slice(0, 56) + '…' : firstLine || '新会话'
}

function shortId(id: string): string {
  return id.slice(0, 8)
}

function emptyState(): SessionState {
  return {
    events: [],
    index: new Map(),
    streaming: null,
    pending: [],
    info: {},
  }
}

function idlePrompt(): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<SDKUserMessage>>(() => undefined),
      return: () => Promise.resolve({ value: undefined as unknown as SDKUserMessage, done: true }),
    }),
  }
}

function upsert(state: SessionState, event: UiEvent): void {
  const existing = state.index.get(event.id)
  if (existing) {
    const index = state.events.findIndex((item) => item.id === event.id)
    if (index >= 0) state.events[index] = event
  } else {
    state.events.push(event)
  }
  state.index.set(event.id, event)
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

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Token usage for sessions that predate our live result capture. The SDK's
 * getUsage only knows calls made by its current process, so fall back to the
 * durable transcript. An assistant response may appear as several transcript
 * rows (text + tool_use), each repeating the same usage; dedupe by message id.
 */
function tokenUsageFromTranscript(messages: SessionMessage[]): TokenUsageInfo | null {
  const seen = new Set<string>()
  let uncached = 0
  let cacheRead = 0
  let cacheWrite = 0
  let output = 0
  for (const message of messages) {
    if (message.type !== 'assistant') continue
    const payload = message.message as Record<string, any> | null | undefined
    const usage = payload?.usage as Record<string, unknown> | undefined
    if (!usage || typeof usage !== 'object') continue
    const key =
      typeof payload?.id === 'string' && payload.id
        ? `id:${payload.id}`
        : `uuid:${message.uuid}`
    if (seen.has(key)) continue
    seen.add(key)
    uncached += nonNegativeNumber(usage.input_tokens)
    cacheRead += nonNegativeNumber(usage.cache_read_input_tokens)
    cacheWrite += nonNegativeNumber(usage.cache_creation_input_tokens)
    output += nonNegativeNumber(usage.output_tokens)
  }
  const total = uncached + cacheRead + cacheWrite + output
  if (total <= 0) return null
  return {
    uncachedInputTokens: Math.round(uncached),
    cacheReadTokens: Math.round(cacheRead),
    cacheWriteTokens: Math.round(cacheWrite),
    outputTokens: Math.round(output),
    totalTokens: Math.round(total),
    updatedAt: Date.now(),
  }
}

/**
 * Owns the app's session list, normalized transcripts, pending permissions and
 * live SDK runtimes. The renderer only ever sees the types in shared/types.ts.
 */
export class SessionManager {
  private readonly deps: SessionManagerDeps
  private readonly store: AppStore
  private meta: Map<string, StoredSessionMeta>
  private readonly summaries = new Map<string, SessionSummary>()
  private readonly states = new Map<string, SessionState>()
  private readonly runtimes = new Map<string, SessionRuntime>()
  private readonly sdkInfos = new Map<string, SDKSessionInfo>()
  private readonly hints: TranscriptHintsReader
  private readonly modelCatalogCache = new Map<string, { checkedAt: number; models: ModelOption[] }>()
  private readonly modelCatalogPending = new Map<string, Promise<ModelOption[]>>()
  private readonly claudeConfigCache = new Map<string, { checkedAt: number; config: ClaudeRuntimeConfig }>()
  private readonly claudeConfigPending = new Map<string, Promise<ClaudeRuntimeConfig>>()
  private readonly effectiveClaudeCache = new Map<
    string,
    { checkedAt: number; effective: Record<string, any> }
  >()
  private readonly commandCatalogCache = new Map<string, { checkedAt: number; commands: SlashCommandOption[] }>()
  private readonly commandCatalogPending = new Map<string, Promise<SlashCommandOption[]>>()
  private readonly gitBranches = new Map<string, string | undefined>()
  private lastStorageErrorAt = 0

  constructor(deps: SessionManagerDeps) {
    this.deps = deps
    this.store = new AppStore(deps.dataDir)
    this.meta = this.store.loadMeta()
    this.hints = new TranscriptHintsReader()
  }

  getStore(): AppStore {
    return this.store
  }

  getSettings(): AppSettings {
    return this.store.loadSettings()
  }

  async bootstrap(): Promise<SessionSummary[]> {
    await this.refreshFromSdk()
    return this.listSessions()
  }

  async refreshFromSdk(): Promise<void> {
    const startedAt = Date.now()
    try {
      const infos = await listSessions({ limit: 300 })
      for (const info of infos) {
        // The sidebar only lists sessions whose project folder still exists on
        // this machine. Historical/cloud entries with no local cwd cannot be
        // resumed locally and would only add noise.
        if (!info.cwd) continue
        try {
          if (!fs.statSync(info.cwd).isDirectory()) continue
        } catch {
          continue
        }
        this.sdkInfos.set(info.sessionId, info)
      }
    } catch (error) {
      logWarn('sessions', 'failed to list native Claude Code sessions', error)
    }
    // Bring legacy app-only values (custom title / archive flag) into Claude
    // Code the first time this version sees them. Native values always win.
    await this.pushPendingLocalMetadata()
    await this.refreshGitBranches()
    const ids = new Set<string>([
      ...this.meta.keys(),
      ...this.sdkInfos.keys(),
      ...this.summaries.keys(),
    ])
    for (const id of ids) this.mergeSummary(id)
    let metaChanged = false
    for (const id of this.meta.keys()) {
      if (this.reconcileMeta(id)) metaChanged = true
    }
    if (metaChanged) this.saveMeta()
    logInfo('sessions', 'refreshed sessions from SDK', {
      native: this.sdkInfos.size,
      total: this.summaries.size,
      meta: this.meta.size,
      durationMs: Date.now() - startedAt,
    })
    this.deps.broadcast({ type: 'sessions', sessions: this.listSessions() })
  }

  /**
   * If the app has a local rename/archive choice that Claude Code has not
   * recorded yet (e.g. renamed before the first transcript existed), write it
   * through the SDK so Claude Code's record becomes the single source.
   */
  private async pushPendingLocalMetadata(): Promise<void> {
    for (const id of this.sdkInfos.keys()) {
      const meta = this.meta.get(id)
      const info = this.sdkInfos.get(id)
      if (!meta || !info) continue
      const dir = meta.cwd || info.cwd
      const options = dir ? { dir } : undefined
      if (meta.customTitle && !info.customTitle) {
        try {
          await renameSession(id, meta.customTitle, options)
          info.customTitle = meta.customTitle
        } catch {
          // Keep the local fallback title if Claude Code has no session file yet.
        }
      }
      if (meta.archived === true && info.archived === undefined) {
        try {
          await archiveSession(id, options)
          info.archived = true
        } catch {
          // Keep the local fallback archive flag for sessions without a transcript.
        }
      }
    }
  }

  /**
   * Drop local copies once Claude Code is authoritative for them. A pending
   * model/mode selection made after the latest transcript entry is kept until
   * Claude records it (or the user changes it again).
   */
  private reconcileMeta(id: string): boolean {
    const meta = this.meta.get(id)
    if (!meta) return false
    const info = this.sdkInfos.get(id)
    const hints = this.hints.get(id)
    let changed = false
    if (info) {
      if (meta.archived !== undefined) {
        delete meta.archived
        changed = true
      }
      if (meta.title !== undefined) {
        delete meta.title
        changed = true
      }
    }
    if (info?.customTitle && meta.customTitle !== undefined) {
      delete meta.customTitle
      changed = true
    }
    if (hints.model !== undefined && meta.model !== undefined) {
      delete meta.model
      changed = true
    }
    if (
      isLocalSelectionSuperseded(
        { value: hints.requestedModel, at: hints.requestedModelAt },
        { value: meta.requestedModel, at: meta.requestedModelAt },
      )
    ) {
      delete meta.requestedModel
      delete meta.requestedModelAt
      changed = true
    }
    if (
      isLocalSelectionSuperseded(
        { value: hints.permissionMode, at: hints.permissionModeAt },
        { value: meta.permissionMode, at: meta.permissionModeAt },
      )
    ) {
      delete meta.permissionMode
      delete meta.permissionModeAt
      changed = true
    }
    return changed
  }

  private mergeSummary(id: string): SessionSummary | null {
    const meta = this.meta.get(id)
    const info = this.sdkInfos.get(id)
    const existing = this.summaries.get(id)
    if (!meta && !info && !existing) return null
    const hints: TranscriptHints = this.hints.get(id)
    const live = this.states.get(id)?.info

    const cwd = existing?.cwd || info?.cwd || meta?.cwd || ''
    const title =
      info?.customTitle ||
      meta?.customTitle ||
      info?.summary ||
      meta?.title ||
      existing?.title ||
      '新会话'

    let status: SessionStatus = existing?.status ?? 'idle'
    if (!this.runtimes.has(id) && (status === 'running' || status === 'awaiting_permission')) status = 'idle'

    const summary: SessionSummary = {
      id,
      title,
      cwd,
      createdAt: meta?.createdAt ?? info?.createdAt ?? info?.lastModified ?? existing?.createdAt ?? Date.now(),
      updatedAt: Math.max(
        meta?.updatedAt ?? 0,
        info?.lastModified ?? 0,
        existing?.updatedAt ?? 0,
        meta?.createdAt ?? info?.createdAt ?? 0,
      ),
      // SDK session metadata may carry a placeholder like "HEAD" for folders
      // that are not Git repositories. Ask Git itself before showing a branch.
      gitBranch: cwd ? this.gitBranches.get(cwd.toLowerCase()) : undefined,
      // Claude Code is authoritative whenever it knows this session. The
      // local flag is only a fallback for a session without a native record.
      archived: info ? info.archived === true : (meta?.archived ?? existing?.archived ?? false),
      status,
      model: live?.model ?? hints.model ?? existing?.model ?? meta?.model,
      requestedModel:
        live?.requestedModel ??
        resolveMetadatum(
          { value: hints.requestedModel, at: hints.requestedModelAt },
          { value: meta?.requestedModel, at: meta?.requestedModelAt },
        ),
      requestedEffort: live?.requestedEffort ?? meta?.requestedEffort,
      permissionMode:
        live?.permissionMode ??
        resolveMetadatum(
          { value: hints.permissionMode, at: hints.permissionModeAt },
          { value: meta?.permissionMode, at: meta?.permissionModeAt },
        ),
      resumable: meta?.started === true || Boolean(info),
    }
    this.summaries.set(id, summary)
    return summary
  }

  listSessions(): SessionSummary[] {
    return [...this.summaries.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  private emitSummary(id: string): void {
    const summary = this.summaries.get(id)
    if (summary) this.deps.broadcast({ type: 'session:upsert', session: summary })
  }

  private reportStorageError(error: unknown): void {
    const now = Date.now()
    if (now - this.lastStorageErrorAt < 5_000) return
    this.lastStorageErrorAt = now
    const detail = error instanceof Error ? error.message : String(error)
    logError('store', 'failed to persist local session data', error)
    this.deps.broadcast({
      type: 'host:error',
      message: `保存本地会话数据失败：${detail}。请检查磁盘空间和文件权限。`,
    })
  }

  private saveMeta(): boolean {
    try {
      this.store.saveMeta(this.meta)
      return true
    } catch (error) {
      logWarn('store', 'failed to save session metadata', error)
      this.reportStorageError(error)
      return false
    }
  }

  private async refreshGitBranch(cwd: string | undefined): Promise<void> {
    if (!cwd) return
    this.gitBranches.set(cwd.toLowerCase(), await detectGitBranch(cwd))
  }

  /** Non-sensitive session identity fields shared by lifecycle log entries. */
  private sessionLogContext(id: string): {
    sessionId: string
    cwd: string | undefined
    model: string | undefined
    permissionMode: string | undefined
  } {
    const summary = this.summaries.get(id)
    const meta = this.meta.get(id)
    const state = this.states.get(id)
    return {
      sessionId: shortId(id),
      cwd: summary?.cwd ?? meta?.cwd,
      model:
        state?.info.model ??
        summary?.model ??
        state?.info.requestedModel ??
        summary?.requestedModel ??
        meta?.model ??
        meta?.requestedModel,
      permissionMode: state?.info.permissionMode ?? summary?.permissionMode ?? meta?.permissionMode,
    }
  }

  private async refreshGitBranches(): Promise<void> {
    const cwds = new Set<string>()
    for (const summary of this.summaries.values()) if (summary.cwd) cwds.add(summary.cwd)
    for (const meta of this.meta.values()) if (meta.cwd) cwds.add(meta.cwd)
    for (const info of this.sdkInfos.values()) if (info.cwd) cwds.add(info.cwd)
    await Promise.all([...cwds].map((cwd) => this.refreshGitBranch(cwd)))
  }

  private ensureMeta(id: string): StoredSessionMeta {
    let meta = this.meta.get(id)
    if (!meta) {
      const info = this.sdkInfos.get(id)
      const summary = this.summaries.get(id)
      meta = {
        id,
        cwd: info?.cwd ?? summary?.cwd ?? '',
        createdAt: info?.createdAt ?? info?.lastModified ?? summary?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        started: Boolean(info),
      }
      this.meta.set(id, meta)
    }
    return meta
  }

  private async ensureState(id: string): Promise<SessionState> {
    let state = this.states.get(id)
    if (state) return state
    state = emptyState()
    this.states.set(id, state)

    const cached = this.store.loadEvents(id)
    if (cached.length > 0) {
      for (const event of cached) upsert(state, event)
    } else {
      // A session may have been created in the terminal or in an earlier
      // version of the app. The SDK can read its transcript without starting
      // a model turn, so import it once and cache the normalized events.
      try {
        const importStartedAt = Date.now()
        const info = this.sdkInfos.get(id)
        const messages = await getSessionMessages(id, { dir: info?.cwd ?? this.meta.get(id)?.cwd })
        if (messages.length > 0) {
          const imported = this.normalizeHistory(messages)
          for (const event of imported) upsert(state, event)
          if (imported.length > 0) this.store.rewriteEvents(id, imported)
          logInfo('sessions', 'transcript imported', {
            sessionId: shortId(id),
            messages: messages.length,
            events: imported.length,
            durationMs: Date.now() - importStartedAt,
          })
        }
      } catch (error) {
        logDebug('sessions', 'failed to import messages from the Claude Code transcript', {
          sessionId: shortId(id),
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const summary = this.summaries.get(id)
    state.info = {
      ...state.info,
      model: state.info.model ?? summary?.model,
      requestedModel: state.info.requestedModel ?? summary?.requestedModel,
      requestedEffort: state.info.requestedEffort ?? summary?.requestedEffort,
      permissionMode: state.info.permissionMode ?? summary?.permissionMode,
    }
    return state
  }

  private normalizeHistory(messages: SessionMessage[]): UiEvent[] {
    const state = emptyState()
    const toolStarts = new Map<string, ToolEvent>()
    const now = Date.now()
    messages.forEach((message, messageIndex) => {
      const raw = message.message as Record<string, any> | null
      if (!raw) return
      const content = raw.content
      const parentToolUseId = (message.parent_tool_use_id as string | null) ?? null
      if (message.type === 'assistant' && Array.isArray(content)) {
        content.forEach((block: Record<string, any>, index: number) => {
          if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
            const event: AssistantEvent = {
              id: `assistant:${message.uuid}:${index}`,
              kind: 'assistant',
              text: block.text,
              timestamp: now + messageIndex,
              ...(parentToolUseId ? { parentToolUseId } : {}),
            }
            upsert(state, event)
          } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.length > 0) {
            const event: ThinkingEvent = {
              id: `thinking:${message.uuid}:${index}`,
              kind: 'thinking',
              text: block.thinking,
              timestamp: now + messageIndex,
              ...(parentToolUseId ? { parentToolUseId } : {}),
            }
            upsert(state, event)
          } else if (block.type === 'tool_use' && typeof block.id === 'string') {
            const event: ToolEvent = {
              id: `tool:${block.id}`,
              kind: 'tool',
              toolUseId: block.id,
              name: String(block.name ?? '工具'),
              input: (block.input ?? {}) as Record<string, unknown>,
              status: 'running',
              timestamp: now + messageIndex,
              ...(parentToolUseId ? { parentToolUseId } : {}),
            }
            toolStarts.set(block.id, event)
            upsert(state, event)
          }
        })
        return
      }
      if (message.type === 'user') {
        if (typeof content === 'string' && content.trim()) {
          const event: UserEvent = {
            id: `user:${message.uuid}`,
            kind: 'user',
            text: content,
            timestamp: now + messageIndex,
          }
          upsert(state, event)
          return
        }
        if (!Array.isArray(content)) return
        const textParts: string[] = []
        const attachments: UserAttachment[] = []
        for (const block of content as Array<Record<string, any>>) {
          if (block.type === 'text' && typeof block.text === 'string') {
            const parsed = parseAttachmentBlock(block.text)
            if (parsed) {
              attachments.push(parsed.attachment)
              continue
            }
            textParts.push(block.text)
          } else if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
            const start = toolStarts.get(block.tool_use_id)
            const resultText = blockText(block.content)
            const isError = block.is_error === true
            const updated: ToolEvent = start
              ? {
                  ...start,
                  status: isError ? 'error' : 'done',
                  result: resultText.length > 160_000 ? resultText.slice(0, 160_000) + '\n\n…（输出过长，已截断）' : resultText,
                  resultIsError: isError,
                }
              : {
                  id: `tool:${block.tool_use_id}`,
                  kind: 'tool',
                  toolUseId: block.tool_use_id,
                  name: '工具',
                  input: {},
                  status: isError ? 'error' : 'done',
                  result: resultText,
                  resultIsError: isError,
                  timestamp: now + messageIndex,
                }
            if (start) toolStarts.set(start.toolUseId, updated)
            upsert(state, updated)
          }
        }
        const userText = textParts.join('\n')
        if (userText.trim() || attachments.length > 0) {
          const event: UserEvent = {
            id: `user:${message.uuid}`,
            kind: 'user',
            text: userText,
            timestamp: now + messageIndex,
            ...(attachments.length > 0 ? { attachments } : {}),
          }
          upsert(state, event)
        }
      }
    })
    return state.events
  }

  async getDetail(id: string): Promise<SessionDetail> {
    let summary = this.summaries.get(id)
    if (!summary) {
      summary = this.mergeSummary(id) ?? undefined
    }
    if (!summary) throw new Error('找不到这个会话。')
    const state = await this.ensureState(id)
    return {
      summary: { ...summary },
      events: [...state.events],
      streaming: state.streaming,
      pendingPermissions: [...state.pending],
      info: { ...state.info },
    }
  }

  private async refreshSdkInfo(id: string): Promise<void> {
    const cwd = this.summaries.get(id)?.cwd
    try {
      const info = await getSessionInfo(id, { dir: cwd || undefined })
      if (info) this.sdkInfos.set(id, info)
    } catch (error) {
      // Native info refresh is best effort.
      logDebug('sessions', 'failed to refresh native session info', {
        sessionId: shortId(id),
        error: error instanceof Error ? error.message : String(error),
      })
    }
    // A rename/archive made before the transcript existed is flushed now.
    const meta = this.meta.get(id)
    const info = this.sdkInfos.get(id)
    if (meta && info) {
      try {
        const options = (meta.cwd || info.cwd) ? { dir: meta.cwd || info.cwd } : undefined
        if (meta.customTitle && !info.customTitle) {
          await renameSession(id, meta.customTitle, options)
          info.customTitle = meta.customTitle
        }
        if (meta.archived === true && info.archived === undefined) {
          await archiveSession(id, options)
          info.archived = true
        }
      } catch (error) {
        // Fallback values stay in place when Claude Code has no record yet.
        logDebug('sessions', 'failed to flush pending native metadata', {
          sessionId: shortId(id),
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    await this.refreshGitBranch(cwd)
    this.mergeSummary(id)
    if (this.reconcileMeta(id)) this.saveMeta()
    this.emitSummary(id)
  }

  private ensureRuntime(id: string): SessionRuntime {
    const existing = this.runtimes.get(id)
    if (existing) return existing
    const summary = this.summaries.get(id)
    if (!summary) throw new Error('找不到这个会话。')
    const claudeExe = this.deps.getClaudeExe()
    if (!claudeExe) {
      logError('runtime', 'cannot start Claude Code: executable not found', undefined, {
        sessionId: shortId(id),
      })
      throw new Error('没有找到原生 Claude Code 可执行文件（claude.exe）。请先在设置里指定路径。')
    }
    const state = this.states.get(id)
    if (!state) throw new Error('会话状态尚未加载。')
    const meta = this.ensureMeta(id)
    // Background tasks belong to one Claude Code process; a restarted process
    // starts with an empty live set and will report its own snapshot.
    if (state.info.backgroundTasks?.length) {
      state.info = { ...state.info, backgroundTasks: [] }
      this.deps.broadcast({ type: 'session:info', sessionId: id, info: { ...state.info } })
    }

    let runtime!: SessionRuntime
    logInfo('runtime', 'starting Claude Code process', {
      sessionId: shortId(id),
      cwd: summary.cwd,
      claudeExe,
      resume: meta.started === true || Boolean(this.sdkInfos.get(id)),
      model: state.info.requestedModel ?? summary.requestedModel ?? state.info.model ?? summary.model,
      permissionMode: state.info.permissionMode ?? summary.permissionMode ?? 'default',
    })
    runtime = new SessionRuntime({
      sessionId: id,
      cwd: summary.cwd,
      claudeExe,
      expectedClaudeVersion: this.deps.getClaudeVersion?.() ?? null,
      initialMode: state.info.permissionMode ?? summary.permissionMode ?? 'default',
      model: state.info.requestedModel ?? summary.requestedModel ?? state.info.model ?? summary.model,
      effort: state.info.requestedEffort ?? summary.requestedEffort,
      resume: meta.started === true || Boolean(this.sdkInfos.get(id)),
      handlers: {
        onEvent: (event) => this.handleRuntimeEvent(id, event),
        onStreaming: (streaming) => {
          const current = this.states.get(id)
          if (!current) return
          current.streaming = streaming
          this.deps.broadcast({ type: 'session:streaming', sessionId: id, streaming })
        },
        onPermission: (pending) => {
          const current = this.states.get(id)
          if (!current) return
          current.pending.push(pending)
          logInfo('permission', 'permission requested', {
            sessionId: shortId(id),
            requestId: pending.id,
            tool: pending.toolName,
          })
          this.deps.broadcast({ type: 'session:permissions', sessionId: id, pending: [...current.pending] })
          this.deps.notify?.(
            'permission',
            '需要你的批准',
            `${toolLabel(pending.toolName)} · ${this.summaries.get(id)?.title ?? 'Claude Code'}`,
          )
        },
        onPermissionResolved: (requestId) => {
          const current = this.states.get(id)
          if (!current) return
          current.pending = current.pending.filter((item) => item.id !== requestId)
          this.deps.broadcast({ type: 'session:permissions', sessionId: id, pending: [...current.pending] })
        },
        onInfo: (info) => {
          const current = this.states.get(id)
          const summaryNow = this.summaries.get(id)
          if (current) current.info = { ...current.info, ...info }
          if (summaryNow) {
            if (info.model) summaryNow.model = info.model
            if (info.requestedModel !== undefined) summaryNow.requestedModel = info.requestedModel
            if (info.permissionMode) summaryNow.permissionMode = info.permissionMode
          }
          if (info.claudeCodeVersion || info.tools || info.slashCommands) {
            meta.started = true
            if (summaryNow) summaryNow.resumable = true
          }
          // Runtime-reported model/mode come from Claude Code itself; they are
          // not stored locally. Explicit app selections are persisted in
          // setModel/setPermissionMode as pending values only.
          this.saveMeta()
          this.deps.broadcast({ type: 'session:info', sessionId: id, info: { ...(current?.info ?? info) } })
          this.emitSummary(id)
        },
        onStatus: (status) => {
          const summaryNow = this.summaries.get(id)
          if (!summaryNow) return
          const previousStatus = summaryNow.status
          summaryNow.status = status
          summaryNow.updatedAt = Date.now()
          if (previousStatus !== status) {
            logInfo('session', 'status changed', {
              sessionId: shortId(id),
              from: previousStatus,
              to: status,
            })
          }
          this.emitSummary(id)
        },
        onResult: ({ isError }) => {
          this.deps.notify?.(
            isError ? 'error' : 'done',
            isError ? '会话出错' : '会话已完成',
            this.summaries.get(id)?.title ?? 'Claude Code',
          )
        },
        onClosed: () => {
          if (this.runtimes.get(id) === runtime) this.runtimes.delete(id)
          logInfo('runtime', 'Claude Code runtime closed', { sessionId: shortId(id) })
          const current = this.states.get(id)
          if (!current) return
          if (current.pending.length > 0) {
            current.pending = []
            this.deps.broadcast({ type: 'session:permissions', sessionId: id, pending: [] })
          }
          if (current.streaming) {
            current.streaming = null
            this.deps.broadcast({ type: 'session:streaming', sessionId: id, streaming: null })
          }
          if (current.info.backgroundTasks?.length) {
            current.info = { ...current.info, backgroundTasks: [] }
            this.deps.broadcast({ type: 'session:info', sessionId: id, info: { ...current.info } })
          }
        },
      },
    })
    this.runtimes.set(id, runtime)
    runtime.start()
    return runtime
  }

  private handleRuntimeEvent(id: string, event: UiEvent): void {
    const state = this.states.get(id)
    if (!state) return
    upsert(state, event)
    this.store.appendEvent(id, event)
    this.deps.broadcast({ type: 'session:event', sessionId: id, event })

    const summary = this.summaries.get(id)
    if (summary) {
      summary.updatedAt = Date.now()
      if (event.kind === 'result') {
        if (event.isError && event.text) {
          const errorEvent: ErrorEvent = {
            id: `error:result:${event.id}`,
            kind: 'error',
            message: event.text,
            timestamp: Date.now(),
          }
          if (!state.index.has(errorEvent.id)) {
            upsert(state, errorEvent)
            this.store.appendEvent(id, errorEvent)
            this.deps.broadcast({ type: 'session:event', sessionId: id, event: errorEvent })
          }
        }
      }
      this.emitSummary(id)
    }

    if (event.kind === 'error') {
      logWarn('session', 'session error event', {
        sessionId: shortId(id),
        message: event.message.slice(0, 1000),
      })
    } else if (event.kind === 'tool' && event.status === 'error') {
      logWarn('session', 'tool execution failed', {
        sessionId: shortId(id),
        tool: event.name,
        resultLength: event.result?.length ?? 0,
      })
    }

    if (event.kind === 'result') {
      logInfo('session', 'turn finished', {
        sessionId: shortId(id),
        isError: event.isError,
        subtype: event.subtype,
        durationMs: event.durationMs,
        numTurns: event.numTurns,
      })
      const meta = this.ensureMeta(id)
      meta.updatedAt = Date.now()
      this.saveMeta()
      void this.refreshSdkInfo(id)
    }
  }

  async createSession(input: CreateSessionInput, attachments: AttachmentPayload[] = []): Promise<SessionDetail> {
    let cwd = input.cwd?.trim()
    const attachmentsList = Array.isArray(attachments) ? attachments : []
    const text = input.text?.trim() || (attachmentsList.length > 0 ? '请查看以下附件。' : '')
    if (!cwd) throw new Error('请先选择项目文件夹。')
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('所选工作目录不存在，请重新选择。')
    if (!text) throw new Error('请输入内容。')
    if (!this.deps.getClaudeExe()) throw new Error('没有找到原生 Claude Code 可执行文件（claude.exe）。请先在设置里指定路径。')
    const permissionMode: SdkPermissionMode = input.permissionMode ?? 'default'
    logInfo('session', 'creating session', {
      cwd,
      worktree: Boolean(input.worktree),
      permissionMode,
      model: input.model ?? null,
      effort: input.effort ?? null,
      attachments: attachmentsList.length,
    })

    const id = randomUUID()
    if (input.worktree) {
      const claudeWorktree = (await this.getClaudeWorktreeSettings(cwd)) ?? undefined
      cwd = (await createSessionWorktree(cwd, input.worktree, id, claudeWorktree)).cwd
    }
    await this.refreshGitBranch(cwd)
    const now = Date.now()
    const requestedModel = input.model?.trim() || undefined
    const requestedEffort = input.effort?.trim() || undefined
    const meta: StoredSessionMeta = {
      id,
      cwd,
      createdAt: now,
      updatedAt: now,
      requestedModel,
      requestedModelAt: requestedModel ? now : undefined,
      requestedEffort,
      permissionMode,
      permissionModeAt: now,
      title: makeTitle(text),
      started: false,
    }
    this.meta.set(id, meta)
    this.saveMeta()

    const summary: SessionSummary = {
      id,
      title: meta.title as string,
      cwd,
      createdAt: now,
      updatedAt: now,
      status: 'idle',
      gitBranch: cwd ? this.gitBranches.get(cwd.toLowerCase()) : undefined,
      model: meta.model,
      requestedModel: meta.requestedModel,
      requestedEffort: meta.requestedEffort,
      permissionMode: meta.permissionMode,
      archived: false,
      resumable: false,
    }
    this.summaries.set(id, summary)
    const state = emptyState()
    state.info = {
      requestedModel: meta.requestedModel,
      requestedEffort: meta.requestedEffort,
      permissionMode: meta.permissionMode,
    }
    this.states.set(id, state)
    this.emitSummary(id)
    this.deps.broadcast({ type: 'sessions', sessions: this.listSessions() })
    logInfo('session', 'session created', {
      ...this.sessionLogContext(id),
      cwd,
      worktree: Boolean(input.worktree),
    })

    await this.sendMessage(id, text, attachmentsList)
    return this.getDetail(id)
  }

  async sendMessage(id: string, text: string, attachments: AttachmentPayload[] = []): Promise<void> {
    const attachmentsList = Array.isArray(attachments) ? attachments : []
    const trimmed = text.trim() || (attachmentsList.length > 0 ? '请查看以下附件。' : '')
    if (!trimmed) throw new Error('请输入内容。')
    await this.ensureState(id)
    const summary = this.summaries.get(id)
    if (!summary) throw new Error('找不到这个会话。')
    logDebug('session', 'message requested', {
      sessionId: shortId(id),
      textLength: trimmed.length,
      attachments: attachmentsList.length,
    })
    const runtime = this.ensureRuntime(id)
    runtime.send(trimmed, attachmentsList)
    const meta = this.ensureMeta(id)
    meta.updatedAt = Date.now()
    this.saveMeta()
    summary.updatedAt = Date.now()
    this.emitSummary(id)
  }

  async interrupt(id: string): Promise<void> {
    logInfo('session', 'interrupt requested', this.sessionLogContext(id))
    await this.runtimes.get(id)?.interrupt()
  }

  async stopBackgroundTask(id: string, taskId: string): Promise<void> {
    const runtime = this.runtimes.get(id)
    if (!runtime) throw new Error('会话当前没有运行中的 Claude Code 进程。')
    logInfo('session', 'stopping background task', { ...this.sessionLogContext(id), taskId })
    await runtime.stopTask(taskId)
  }

  private rememberUsage(id: string, patch: Partial<SessionRuntimeInfo>): void {
    const state = this.states.get(id)
    if (!state) return
    state.info = { ...state.info, ...patch }
    this.deps.broadcast({ type: 'session:info', sessionId: id, info: { ...state.info } })
  }

  /**
   * Run a read-only control request against a short-lived resumed query. This
   * is used for usage meters on historical sessions so reading a number never
   * leaves a persistent Claude Code child process behind.
   */
  private async withShortLivedSessionQuery<T>(
    id: string,
    run: (active: Query) => Promise<T>,
  ): Promise<T | null> {
    const claudeExe = this.deps.getClaudeExe()
    if (!claudeExe) return null
    const summary = this.summaries.get(id)
    if (!summary?.cwd) return null
    const meta = this.meta.get(id)
    const resumable = meta?.started === true || Boolean(this.sdkInfos.get(id))
    if (!resumable) return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    let active: Query | null = null
    try {
      active = query({
        prompt: idlePrompt(),
        options: {
          cwd: summary.cwd,
          pathToClaudeCodeExecutable: claudeExe,
          settingSources: ['user', 'project', 'local'],
          permissionMode: 'default',
          abortController: controller,
          stderr: () => undefined,
          resume: id,
        },
      })
      return await run(active)
    } catch (error) {
      logDebug('usage', 'short-lived SDK query failed', {
        sessionId: shortId(id),
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    } finally {
      clearTimeout(timer)
      try {
        active?.close?.()
      } catch {
        // The short-lived usage query is going away.
      }
    }
  }

  async getContextUsage(id: string): Promise<ContextUsageInfo | null> {
    await this.ensureState(id)
    const runtime = this.runtimes.get(id)
    const usage = runtime
      ? await runtime.refreshContextUsage()
      : await this.withShortLivedSessionQuery(id, async (active) =>
          contextUsageFrom(await active.getContextUsage({ detail: 'summary' })),
        )
    if (usage) this.rememberUsage(id, { contextUsage: usage })
    return usage
  }

  async getTokenUsage(id: string): Promise<TokenUsageInfo | null> {
    await this.ensureState(id)
    const state = this.states.get(id)
    const existing = state?.info.tokenUsage
    if (existing && existing.totalTokens > 0) return existing
    const summary = this.summaries.get(id)
    try {
      const messages = await getSessionMessages(id, { dir: summary?.cwd })
      const fromHistory = tokenUsageFromTranscript(messages)
      if (fromHistory) {
        this.rememberUsage(id, { tokenUsage: fromHistory })
        return fromHistory
      }
    } catch (error) {
      // Fall through to the live runtime's usage response.
      logDebug('usage', 'failed to read token usage from transcript', {
        sessionId: shortId(id),
        error: error instanceof Error ? error.message : String(error),
      })
    }
    const runtime = this.runtimes.get(id)
    if (runtime) return runtime.refreshTokenUsage()
    const usage = await this.withShortLivedSessionQuery(id, async (active) => {
      const raw = await active.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
        skipBehaviors: true,
      })
      const session =
        raw && typeof raw === 'object'
          ? (raw as { session?: { model_usage?: unknown } }).session
          : undefined
      return tokenUsageFromModelUsage(session?.model_usage)
    })
    if (usage) this.rememberUsage(id, { tokenUsage: usage })
    return usage
  }

  async setPermissionMode(id: string, mode: UiPermissionMode): Promise<SdkPermissionMode> {
    await this.ensureState(id)
    const runtime = this.runtimes.get(id)
    let actual: SdkPermissionMode = mode
    if (runtime) {
      actual = await runtime.setPermissionMode(mode)
    } else {
      const state = this.states.get(id)
      if (state) state.info = { ...state.info, permissionMode: mode }
    }
    const meta = this.ensureMeta(id)
    meta.permissionMode = actual
    meta.permissionModeAt = Date.now()
    this.saveMeta()
    const summary = this.summaries.get(id)
    if (summary) summary.permissionMode = actual
    this.emitSummary(id)
    logInfo('permission', 'permission mode changed', {
      sessionId: shortId(id),
      requested: mode,
      actual,
    })
    return actual
  }

  async setModel(id: string, model: string): Promise<void> {
    await this.ensureState(id)
    const runtime = this.runtimes.get(id)
    if (runtime) await runtime.setModel(model)
    const state = this.states.get(id)
    if (state) state.info = { ...state.info, requestedModel: model }
    const meta = this.ensureMeta(id)
    meta.requestedModel = model
    meta.requestedModelAt = Date.now()
    this.saveMeta()
    const summary = this.summaries.get(id)
    if (summary) summary.requestedModel = model
    this.emitSummary(id)
    logInfo('session', 'model changed', { sessionId: shortId(id), model })
  }

  async setEffort(id: string, effort: string | null): Promise<void> {
    await this.ensureState(id)
    const next = effort?.trim() || undefined
    const runtime = this.runtimes.get(id)
    if (runtime) await runtime.setEffort(next ?? null)
    const state = this.states.get(id)
    if (state) state.info = { ...state.info, requestedEffort: next }
    const meta = this.ensureMeta(id)
    if (next) meta.requestedEffort = next
    else delete meta.requestedEffort
    this.saveMeta()
    const summary = this.summaries.get(id)
    if (summary) summary.requestedEffort = next
    this.emitSummary(id)
    logInfo('session', 'effort changed', { sessionId: shortId(id), effort: next ?? null })
  }

  /**
   * Returns the model enumeration reported by the local Claude Code CLI for a
   * working directory. A short-lived SDK query is used only to read
   * supportedModels(); no user message is sent and no model turn is started.
   */
  async getModelCatalog(cwd?: string): Promise<ModelOption[]> {
    const claudeExe = this.deps.getClaudeExe()
    if (!claudeExe) throw new Error('没有找到原生 Claude Code 可执行文件（claude.exe）。')
    let target = cwd?.trim() || os.homedir()
    try {
      if (!fs.statSync(target).isDirectory()) target = os.homedir()
    } catch {
      target = os.homedir()
    }
    const key = target.toLowerCase()
    const config = await this.getClaudeRuntimeConfig(target)
    const cached = this.modelCatalogCache.get(key)
    if (cached && Date.now() - cached.checkedAt < 60_000) {
      return applyClaudeModelConfig(cached.models, config)
    }
    const pending = this.modelCatalogPending.get(key)
    if (pending) return pending.then((models) => applyClaudeModelConfig(models, config))

    const promise = this.loadModelCatalog(target, claudeExe)
      .then((models) => {
        this.modelCatalogCache.set(key, { checkedAt: Date.now(), models })
        return models
      })
      .finally(() => {
        this.modelCatalogPending.delete(key)
      })
    this.modelCatalogPending.set(key, promise)
    return promise.then((models) => applyClaudeModelConfig(models, config))
  }

  /** `@file` candidates for the composer, scoped to the session working directory. */
  async listFileReferences(cwd: string, query: string): Promise<FileReferenceCandidate[]> {
    return scanFileReferences(cwd, query, await this.getClaudeFileReferenceOptions(cwd))
  }

  getSessionCwd(id: string): string | undefined {
    return this.summaries.get(id)?.cwd ?? this.meta.get(id)?.cwd
  }

  /**
   * Returns the slash commands reported by the local Claude Code CLI for a
   * working directory. A short-lived SDK query reads supportedCommands() only;
   * no user message is sent and no conversation is created.
   */
  async getSlashCommandCatalog(cwd?: string): Promise<SlashCommandOption[]> {
    const claudeExe = this.deps.getClaudeExe()
    if (!claudeExe) throw new Error('没有找到原生 Claude Code 可执行文件（claude.exe）。')
    let target = cwd?.trim() || os.homedir()
    try {
      if (!fs.statSync(target).isDirectory()) target = os.homedir()
    } catch {
      target = os.homedir()
    }
    const key = target.toLowerCase()
    const cached = this.commandCatalogCache.get(key)
    if (cached && Date.now() - cached.checkedAt < 60_000) return cached.commands
    const pending = this.commandCatalogPending.get(key)
    if (pending) return pending
    const promise = this.loadSlashCommandCatalog(target, claudeExe)
      .then((commands) => {
        this.commandCatalogCache.set(key, { checkedAt: Date.now(), commands })
        return commands
      })
      .finally(() => {
        this.commandCatalogPending.delete(key)
      })
    this.commandCatalogPending.set(key, promise)
    return promise
  }

  private async loadSlashCommandCatalog(cwd: string, claudeExe: string): Promise<SlashCommandOption[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    const startedAt = Date.now()
    let catalogQuery: ReturnType<typeof query> | null = null
    try {
      catalogQuery = query({
        prompt: idlePrompt(),
        options: {
          cwd,
          pathToClaudeCodeExecutable: claudeExe,
          settingSources: ['user', 'project', 'local'],
          permissionMode: 'default',
          abortController: controller,
          stderr: () => undefined,
        },
      })
      const commands = await catalogQuery.supportedCommands()
      const mapped = commands
        .filter((command) => typeof command.name === 'string' && command.name.length > 0 && !command.name.startsWith('__'))
        .map((command) => ({
          name: command.name,
          description: typeof command.description === 'string' ? command.description : '',
          ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
          ...(Array.isArray(command.aliases) && command.aliases.length > 0 ? { aliases: command.aliases } : {}),
          ...(command.builtin === true ? { builtin: true } : {}),
        }))
      logInfo('catalog', 'slash command catalog loaded', {
        cwd,
        count: mapped.length,
        durationMs: Date.now() - startedAt,
      })
      return mapped
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logWarn('catalog', 'failed to load slash command catalog', error, {
        cwd,
        timedOut: controller.signal.aborted,
      })
      if (controller.signal.aborted) throw new Error('读取本机 Claude Code 命令列表超时，请稍后重试。')
      throw new Error(`读取本机 Claude Code 命令列表失败：${message}`)
    } finally {
      clearTimeout(timer)
      try {
        catalogQuery?.close?.()
      } catch {
        // The short-lived catalog process is going away.
      }
    }
  }

  private async loadModelCatalog(cwd: string, claudeExe: string): Promise<ModelOption[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    const startedAt = Date.now()
    let catalogQuery: ReturnType<typeof query> | null = null
    try {
      catalogQuery = query({
        prompt: idlePrompt(),
        options: {
          cwd,
          pathToClaudeCodeExecutable: claudeExe,
          settingSources: ['user', 'project', 'local'],
          permissionMode: 'default',
          abortController: controller,
          stderr: () => undefined,
        },
      })
      const models = await catalogQuery.supportedModels()
      const mapped = models.map((model) => ({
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
      logInfo('catalog', 'model catalog loaded', {
        cwd,
        count: mapped.length,
        durationMs: Date.now() - startedAt,
      })
      return mapped
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logWarn('catalog', 'failed to load model catalog', error, {
        cwd,
        timedOut: controller.signal.aborted,
      })
      if (controller.signal.aborted) throw new Error('读取本机模型列表超时，请稍后重试。')
      throw new Error(`读取本机 Claude Code 模型列表失败：${message}`)
    } finally {
      clearTimeout(timer)
      try {
        catalogQuery?.close?.()
      } catch {
        // The short-lived catalog process is going away.
      }
    }
  }

  private resolveClaudeCwd(cwd?: string): string {
    let target = cwd?.trim() || os.homedir()
    try {
      if (!fs.statSync(target).isDirectory()) target = os.homedir()
    } catch {
      target = os.homedir()
    }
    return target
  }

  /** Drop cached effective Claude settings after the local file changes. */
  invalidateDefaultPermissionModeCache(): void {
    this.claudeConfigCache.clear()
    this.effectiveClaudeCache.clear()
  }

  /**
   * Effective local Claude Code settings for a workspace: settings resolved
   * with the CLI's own merge/trust rules plus the applied default model and
   * effort reported by a short-lived SDK settings query.
   */
  async getClaudeRuntimeConfig(cwd?: string): Promise<ClaudeRuntimeConfig> {
    const target = this.resolveClaudeCwd(cwd)
    const explicitCwd = Boolean(cwd?.trim())
    const key = `${target.toLowerCase()}|${explicitCwd ? 'full' : 'user'}`
    const cached = this.claudeConfigCache.get(key)
    if (cached && Date.now() - cached.checkedAt < 60_000) return cached.config
    const pending = this.claudeConfigPending.get(key)
    if (pending) return pending
    const promise = this.loadClaudeRuntimeConfig(target, explicitCwd)
      .then((config) => {
        this.claudeConfigCache.set(key, { checkedAt: Date.now(), config })
        return config
      })
      .finally(() => {
        this.claudeConfigPending.delete(key)
      })
    this.claudeConfigPending.set(key, promise)
    return promise
  }

  private async getEffectiveClaudeSettings(
    cwd?: string,
  ): Promise<{ cwd: string; effective: Record<string, any> }> {
    const explicitCwd = Boolean(cwd?.trim())
    const target = this.resolveClaudeCwd(cwd)
    const key = `${target.toLowerCase()}|${explicitCwd ? 'full' : 'user'}`
    const cached = this.effectiveClaudeCache.get(key)
    if (cached && Date.now() - cached.checkedAt < 60_000) {
      return { cwd: target, effective: cached.effective }
    }
    let effective: Record<string, any> = {}
    try {
      // With no explicit workspace, only read user-level settings. Treating
      // the home directory as a project would mistakenly load
      // ~/.claude/settings.json as project settings when CLAUDE_CONFIG_DIR is
      // redirected, letting one file override the other.
      const settingSources: Array<'user' | 'project' | 'local'> = explicitCwd
        ? ['user', 'project', 'local']
        : ['user']
      const resolved = await resolveSettings({ cwd: target, settingSources })
      effective = filterEscalatingDefaultMode(resolved) as unknown as Record<string, any>
      const rawDefault = effective?.permissions?.defaultMode
      if (rawDefault !== undefined) {
        logInfo('permission', 'resolved local Claude default permission mode', { cwd: target, mode: String(rawDefault) })
      } else {
        logDebug('permission', 'local Claude settings define no default permission mode', { cwd: target })
      }
    } catch (error) {
      logWarn('permission', 'failed to resolve local Claude settings', error, { cwd: target })
    }
    this.effectiveClaudeCache.set(key, { checkedAt: Date.now(), effective })
    return { cwd: target, effective }
  }

  private normalizeClaudeFileSuggestion(
    raw: unknown,
  ): { type: 'command'; command: string } | null {
    if (!raw || typeof raw !== 'object') return null
    const item = raw as Record<string, unknown>
    return item.type === 'command' && typeof item.command === 'string'
      ? { type: 'command', command: item.command }
      : null
  }

  private normalizeClaudeWorktree(raw: unknown): ClaudeWorktreeSettings | null {
    if (!raw || typeof raw !== 'object') return null
    const item = raw as Record<string, unknown>
    return {
      ...(item.baseRef === 'fresh' || item.baseRef === 'head'
        ? { baseRef: item.baseRef as 'fresh' | 'head' }
        : {}),
      symlinkDirectories: Array.isArray(item.symlinkDirectories)
        ? item.symlinkDirectories.filter((entry): entry is string => typeof entry === 'string')
        : [],
      sparsePaths: Array.isArray(item.sparsePaths)
        ? item.sparsePaths.filter((entry): entry is string => typeof entry === 'string')
        : [],
      ...(item.bgIsolation === 'worktree' || item.bgIsolation === 'none'
        ? { bgIsolation: item.bgIsolation as 'worktree' | 'none' }
        : {}),
    }
  }

  async getClaudeWorktreeSettings(cwd?: string): Promise<ClaudeWorktreeSettings | null> {
    const { effective } = await this.getEffectiveClaudeSettings(cwd)
    return this.normalizeClaudeWorktree(effective.worktree)
  }

  async getClaudeFileReferenceOptions(
    cwd?: string,
  ): Promise<{ respectGitignore: boolean; fileSuggestion: { type: 'command'; command: string } | null }> {
    const { effective } = await this.getEffectiveClaudeSettings(cwd)
    return {
      respectGitignore: effective.respectGitignore !== false,
      fileSuggestion: this.normalizeClaudeFileSuggestion(effective.fileSuggestion),
    }
  }

  async getClaudePermissionDefaults(cwd?: string): Promise<{
    defaultMode: SdkPermissionMode | null
    bypassDisabled: boolean
    allowBypass: boolean
  }> {
    const { effective } = await this.getEffectiveClaudeSettings(cwd)
    const permissions = (effective.permissions ?? {}) as Record<string, unknown>
    const bypassDisabled = permissions.disableBypassPermissionsMode === 'disable'
    return {
      defaultMode: isSdkPermissionMode(permissions.defaultMode) ? permissions.defaultMode : null,
      bypassDisabled,
      allowBypass: !bypassDisabled && effective.skipDangerousModePermissionPrompt === true,
    }
  }

  async getClaudeBypassPolicy(cwd?: string): Promise<{ bypassDisabled: boolean; allowBypass: boolean }> {
    const { bypassDisabled, allowBypass } = await this.getClaudePermissionDefaults(cwd)
    return { bypassDisabled, allowBypass }
  }

  private async loadClaudeRuntimeConfig(
    cwd: string,
    explicitCwd: boolean,
  ): Promise<ClaudeRuntimeConfig> {
    const { effective } = await this.getEffectiveClaudeSettings(explicitCwd ? cwd : undefined)
    const applied = await this.loadAppliedClaudeDefaults(cwd)
    const permissions = (effective.permissions ?? {}) as Record<string, unknown>
    const rawDefault = permissions.defaultMode
    const defaultPermissionMode = isSdkPermissionMode(rawDefault) ? rawDefault : null
    const bypassDisabled = permissions.disableBypassPermissionsMode === 'disable'
    const allowBypass = !bypassDisabled && effective.skipDangerousModePermissionPrompt === true
    const settingsMap: Record<string, { effortLevel?: string; maxEffortLevel?: string }> = {}
    if (effective.modelSettings && typeof effective.modelSettings === 'object') {
      for (const [modelKey, value] of Object.entries(effective.modelSettings as Record<string, unknown>)) {
        if (!value || typeof value !== 'object') continue
        const item = value as Record<string, unknown>
        const entry: { effortLevel?: string; maxEffortLevel?: string } = {}
        if (typeof item.effortLevel === 'string') entry.effortLevel = item.effortLevel
        if (typeof item.maxEffortLevel === 'string') entry.maxEffortLevel = item.maxEffortLevel
        if (Object.keys(entry).length > 0) settingsMap[modelKey] = entry
      }
    }
    const worktree = this.normalizeClaudeWorktree(effective.worktree)
    const pickerRaw = effective.modelPicker as { options?: unknown } | undefined
    const modelPicker =
      pickerRaw && Array.isArray(pickerRaw.options)
        ? pickerRaw.options
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
            .filter((item) => typeof item.model === 'string')
            .map((item) => ({
              model: String(item.model),
              ...(typeof item.label === 'string' ? { label: item.label } : {}),
              ...(typeof item.description === 'string' ? { description: item.description } : {}),
            }))
        : null
    const fileSuggestion = this.normalizeClaudeFileSuggestion(effective.fileSuggestion)
    return {
      cwd,
      model: applied.model ?? (typeof effective.model === 'string' ? effective.model : null),
      effort: applied.effort ?? (typeof effective.effortLevel === 'string' ? effective.effortLevel : null),
      defaultPermissionMode,
      maxEffortLevel: typeof effective.maxEffortLevel === 'string' ? effective.maxEffortLevel : null,
      modelSettings: settingsMap,
      disableAutoMode: effective.disableAutoMode === 'disable',
      bypassDisabled,
      allowBypass,
      theme: typeof effective.theme === 'string' ? effective.theme : null,
      outputStyle: typeof effective.outputStyle === 'string' ? effective.outputStyle : null,
      language: typeof effective.language === 'string' ? effective.language : null,
      prefersReducedMotion:
        typeof effective.prefersReducedMotion === 'boolean' ? effective.prefersReducedMotion : null,
      alwaysThinkingEnabled:
        typeof effective.alwaysThinkingEnabled === 'boolean' ? effective.alwaysThinkingEnabled : null,
      fastMode: typeof effective.fastMode === 'boolean' ? effective.fastMode : null,
      respectGitignore: effective.respectGitignore !== false,
      fileSuggestion,
      worktree,
      modelPicker,
      availableModels: Array.isArray(effective.availableModels)
        ? effective.availableModels.filter((item): item is string => typeof item === 'string')
        : null,
      deniedModels: Array.isArray(effective.deniedModels)
        ? effective.deniedModels.filter((item): item is string => typeof item === 'string')
        : null,
      enforceAvailableModels: effective.enforceAvailableModels === true,
      modelOverrides:
        effective.modelOverrides && typeof effective.modelOverrides === 'object'
          ? Object.fromEntries(
              Object.entries(effective.modelOverrides as Record<string, unknown>).filter(
                (entry): entry is [string, string] => typeof entry[1] === 'string',
              ),
            )
          : {},
    }
  }

  private async loadAppliedClaudeDefaults(
    cwd: string,
  ): Promise<{ model: string | null; effort: string | null }> {
    const claudeExe = this.deps.getClaudeExe()
    if (!claudeExe) return { model: null, effort: null }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    let settingsQuery: ReturnType<typeof query> | null = null
    try {
      settingsQuery = query({
        prompt: idlePrompt(),
        options: {
          cwd,
          pathToClaudeCodeExecutable: claudeExe,
          settingSources: ['user', 'project', 'local'],
          permissionMode: 'default',
          abortController: controller,
          stderr: () => undefined,
        },
      })
      // getSettings is present on the SDK Query at runtime but missing from
      // the published type surface, so it is read through a narrow cast.
      const settings = await (
        settingsQuery as unknown as {
          getSettings?: () => Promise<{
            applied?: { model?: string | null; effort?: string | null }
          }>
        }
      ).getSettings?.()
      const model = settings?.applied?.model
      const effort = settings?.applied?.effort
      return {
        model: typeof model === 'string' && model ? model : null,
        effort: typeof effort === 'string' && effort ? effort : null,
      }
    } catch (error) {
      logDebug('catalog', 'failed to read applied Claude defaults', {
        cwd,
        error: error instanceof Error ? error.message : String(error),
      })
      return { model: null, effort: null }
    } finally {
      clearTimeout(timer)
      try {
        settingsQuery?.close?.()
      } catch {
        // The short-lived defaults probe is going away.
      }
    }
  }

  async getDefaultPermissionMode(cwd?: string): Promise<SdkPermissionMode | null> {
    return (await this.getClaudePermissionDefaults(cwd)).defaultMode
  }

  /** Applied effort the local Claude Code uses for a workspace when none is chosen. */
  async getDefaultEffort(cwd?: string): Promise<string | null> {
    return (await this.getClaudeRuntimeConfig(cwd)).effort
  }
  async respondPermission(
    id: string,
    requestId: string,
    decision: PermissionDecision,
    message?: string,
  ): Promise<void> {
    const runtime = this.runtimes.get(id)
    if (!runtime) throw new Error('这个会话没有正在运行的进程。')
    const pending = this.states.get(id)?.pending.find((item) => item.id === requestId)
    logInfo('permission', 'permission decision', {
      sessionId: shortId(id),
      requestId,
      tool: pending?.toolName ?? null,
      decision,
      hasMessage: Boolean(message),
      waitedMs: pending ? Date.now() - pending.createdAt : undefined,
    })
    runtime.resolvePermission(requestId, decision, message)
  }

  async renameSession(id: string, title: string): Promise<void> {
    const clean = title.trim()
    if (!clean) throw new Error('标题不能为空。')
    const summary = this.summaries.get(id) ?? this.mergeSummary(id) ?? undefined
    const info = this.sdkInfos.get(id)
    const meta = this.meta.get(id)
    let nativeApplied = false
    try {
      await renameSession(id, clean, { dir: summary?.cwd || meta?.cwd || undefined })
      nativeApplied = true
    } catch (error) {
      // Claude Code knows this session, so a failed native rename is a real
      // error. Only sessions without any transcript use the local draft title.
      if (info) throw error
    }
    if (nativeApplied) {
      // custom-title is now stored in Claude Code's transcript; drop the fallback.
      if (info) info.customTitle = clean
      if (meta?.customTitle !== undefined || meta?.title !== undefined) {
        if (meta) {
          delete meta.customTitle
          delete meta.title
          meta.updatedAt = Date.now()
          this.saveMeta()
        }
      }
    } else {
      const draft = this.ensureMeta(id)
      draft.customTitle = clean
      draft.updatedAt = Date.now()
      this.saveMeta()
    }
    if (summary) summary.title = clean
    this.emitSummary(id)
    logInfo('session', 'session renamed', {
      ...this.sessionLogContext(id),
      nativeApplied,
      titleLength: clean.length,
    })
  }

  async setArchived(id: string, archived: boolean): Promise<void> {
    const summary = this.summaries.get(id) ?? this.mergeSummary(id)
    if (archived && summary && (summary.status === 'running' || summary.status === 'awaiting_permission')) {
      throw new Error('会话正在运行，请先停止它，等状态变为空闲后再归档。')
    }
    const info = this.sdkInfos.get(id)
    const meta = this.meta.get(id)
    const dir = summary?.cwd || meta?.cwd || info?.cwd
    try {
      if (archived) {
        await archiveSession(id, dir ? { dir } : undefined)
      } else if (info?.archived !== false) {
        await unarchiveSession(id, dir ? { dir } : undefined)
      }
    } catch (error) {
      // Claude Code knows this session, so surface a failed native archive
      // instead of reporting a state Claude Code did not accept.
      if (info) throw error
      // Sessions without a transcript keep the local fallback flag below.
    }
    if (info) {
      // Claude Code's archive record is the source of truth; remove any local copy.
      info.archived = archived
      if (meta?.archived !== undefined) {
        delete meta.archived
        meta.updatedAt = Date.now()
        this.saveMeta()
      }
    } else {
      // Session has no native transcript (draft) — keep a local fallback flag.
      const draft = this.ensureMeta(id)
      draft.archived = archived
      draft.updatedAt = Date.now()
      this.saveMeta()
    }
    if (summary) summary.archived = archived
    this.emitSummary(id)
    this.deps.broadcast({ type: 'sessions', sessions: this.listSessions() })
    logInfo('session', 'archive state changed', { ...this.sessionLogContext(id), archived })
  }

  /**
   * Permanently delete a session: stop its live process, remove Claude Code's
   * local transcript (and subagent directory) through the SDK, then remove our
   * metadata, normalized event log and in-memory state.
   */
  async deleteSession(id: string): Promise<void> {
    const summary = this.summaries.get(id) ?? this.mergeSummary(id)
    const meta = this.meta.get(id)
    if (!summary && !meta && !this.sdkInfos.has(id)) throw new Error('找不到这个会话。')
    if (summary && (summary.status === 'running' || summary.status === 'awaiting_permission')) {
      throw new Error('会话正在运行，请先停止它，等状态变为空闲后再删除。')
    }
    const logContext = this.sessionLogContext(id)
    logInfo('session', 'deleting session', logContext)
    const cwd = summary?.cwd || meta?.cwd || undefined
    const runtime = this.runtimes.get(id)
    // A live runtime means a Claude Code child was started for this id, even
    // if the first init event has not arrived yet and meta.started is still
    // false. Always attempt the SDK deletion in that case.
    const hasSdkRecord = Boolean(runtime) || Boolean(this.sdkInfos.get(id)) || meta?.started === true
    if (runtime) {
      runtime.dispose()
      this.runtimes.delete(id)
      // Wait for the SDK pump to finish so the dying child cannot flush a new
      // transcript after we delete it, then give the filesystem a short beat.
      const exited = await runtime.whenExited(5_000)
      if (!exited) throw new Error('会话进程未能及时退出，请稍后重试删除。')
      await new Promise((resolve) => setTimeout(resolve, 150))
    }

    if (hasSdkRecord) {
      try {
        await deleteClaudeSession(id, cwd ? { dir: cwd } : undefined)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        // A session that never wrote a Claude Code transcript only exists in
        // our own store; there is nothing left to remove on the SDK side.
        if (!/not found|no such session|不存在/i.test(message)) throw error
      }
    }

    this.meta.delete(id)
    this.saveMeta()
    this.summaries.delete(id)
    this.states.delete(id)
    this.sdkInfos.delete(id)
    this.store.deleteEvents(id)
    this.deps.broadcast({ type: 'session:removed', sessionId: id })
    this.deps.broadcast({ type: 'sessions', sessions: this.listSessions() })
    logInfo('session', 'session deleted', logContext)
  }

  disposeAll(): void {
    logInfo('runtime', 'disposing all session runtimes', { count: this.runtimes.size })
    for (const runtime of this.runtimes.values()) runtime.dispose()
    this.runtimes.clear()
    this.saveMeta()
  }
}
