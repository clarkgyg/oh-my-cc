import { create } from 'zustand'
import type {
  AppSettings,
  BootstrapData,
  ClaudeCliUpdateResult,
  ClaudeCliUpdateStatus,
  ClaudeRuntimeConfig,
  CreateSessionInput,
  HostEvent,
  PendingPermission,
  PermissionDecision,
  SessionDetail,
  SessionRuntimeInfo,
  SessionSummary,
  StreamingDraft,
  UiEvent,
  UiPermissionMode,
} from '@shared/types'
import type { AttachmentPayload } from '@shared/attachments'
import { resolveClaudeTheme } from '@shared/claudeConfig'

export interface ToastItem {
  id: string
  message: string
  tone: 'error' | 'info' | 'success'
}

interface AppState {
  ready: boolean
  initError: string | null
  sessions: SessionSummary[]
  settings: AppSettings
  claudeConfig: ClaudeRuntimeConfig | null
  claudeUpdate: ClaudeCliUpdateStatus | null
  claudeUpdateBusy: 'check' | 'update' | null
  runtime: BootstrapData['runtime']
  appVersion: string
  selectedId: string | null
  sshViewOpen: boolean
  details: Record<string, SessionDetail>
  loadingSession: boolean
  toasts: ToastItem[]
  /** Bumped whenever the local Claude Code default permission mode changes on disk. */
  defaultPermissionRevision: number
  /** Sessions whose latest finished run has not been read yet. */
  unreadSessions: Record<string, boolean>

  init: () => Promise<void>
  selectSession: (id: string | null) => Promise<void>
  openSshPanel: () => void
  createSession: (input: CreateSessionInput) => Promise<string | null>
  sendMessage: (text: string, attachments?: AttachmentPayload[]) => Promise<boolean>
  interrupt: () => Promise<void>
  setMode: (mode: UiPermissionMode) => Promise<void>
  setModel: (model: string) => Promise<void>
  setEffort: (effort: string | null) => Promise<void>
  respondPermission: (requestId: string, decision: PermissionDecision) => Promise<void>
  updateSettings: (patch: Partial<AppSettings>) => Promise<boolean>
  renameSession: (id: string, title: string) => Promise<void>
  archiveSession: (id: string, archived: boolean) => Promise<boolean>
  deleteSession: (id: string) => Promise<boolean>
  markSessionRead: (id: string) => void
  refreshSessions: () => Promise<void>
  bumpDefaultPermissionRevision: () => void
  refreshClaudeConfig: (cwd?: string) => Promise<ClaudeRuntimeConfig | null>
  checkClaudeUpdate: () => Promise<ClaudeCliUpdateStatus | null>
  updateClaudeCli: () => Promise<ClaudeCliUpdateResult | null>
  toast: (message: string, tone?: ToastItem['tone']) => void
  dismissToast: (id: string) => void
  handleHostEvent: (event: HostEvent) => void
}

let subscribed = false
let focusBound = false
let sessionRequestSeq = 0

function applyClaudeAppearance(config: ClaudeRuntimeConfig | null): void {
  if (!config) return
  const root = document.documentElement
  const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches === true
  const theme = resolveClaudeTheme(config.theme, systemDark)
  root.dataset.claudeTheme = theme
  root.style.colorScheme = theme
  root.dataset.reducedMotion =
    config.prefersReducedMotion === true ? 'true' : 'false'
}

interface DetailBacklog {
  events: UiEvent[]
  info?: SessionRuntimeInfo
  streaming?: StreamingDraft | null
  hasStreaming?: boolean
  permissions?: PendingPermission[]
}

/**
 * Incremental host events for the session that is currently being loaded.
 * `selectSession` awaits a snapshot; anything pushed between the snapshot and
 * the renderer storing it is queued here and applied on commit.
 */
const detailBacklog = new Map<string, DetailBacklog>()

function ensureDetailBacklog(id: string): DetailBacklog {
  let backlog = detailBacklog.get(id)
  if (!backlog) {
    backlog = { events: [] }
    detailBacklog.set(id, backlog)
  }
  return backlog
}

function applyDetailBacklog(detail: SessionDetail, backlog: DetailBacklog): SessionDetail {
  let next = detail
  if (backlog.info) next = { ...next, info: { ...next.info, ...backlog.info } }
  for (const event of backlog.events) next = upsertEvent(next, event)
  if (backlog.hasStreaming) next = { ...next, streaming: backlog.streaming ?? null }
  if (backlog.permissions) next = { ...next, pendingPermissions: backlog.permissions }
  return next
}

const UNREAD_STORAGE_KEY = 'oh-my-cc:unread-sessions'

function loadUnreadSessions(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(UNREAD_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return {}
    const result: Record<string, boolean> = {}
    for (const id of parsed) {
      if (typeof id === 'string' && id) result[id] = true
    }
    return result
  } catch {
    return {}
  }
}

function persistUnreadSessions(unread: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(UNREAD_STORAGE_KEY, JSON.stringify(Object.keys(unread).filter((id) => unread[id])))
  } catch {
    // Read state is a convenience; storage can be unavailable.
  }
}

function pruneUnread(unread: Record<string, boolean>, sessions: SessionSummary[]): Record<string, boolean> {
  const valid = new Set(sessions.map((session) => session.id))
  let changed = false
  const next: Record<string, boolean> = {}
  for (const [id, value] of Object.entries(unread)) {
    if (!value) continue
    if (valid.has(id)) next[id] = true
    else changed = true
  }
  return changed ? next : unread
}

function normalizeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
}

function upsertEvent(detail: SessionDetail, event: UiEvent): SessionDetail {
  const index = detail.events.findIndex((item) => item.id === event.id)
  const events = index >= 0
    ? detail.events.map((item, i) => (i === index ? event : item))
    : [...detail.events, event]
  return { ...detail, events }
}

function mergeSummary(sessions: SessionSummary[], incoming: SessionSummary): SessionSummary[] {
  const exists = sessions.some((session) => session.id === incoming.id)
  const next = exists
    ? sessions.map((session) => (session.id === incoming.id ? incoming : session))
    : [...sessions, incoming]
  return [...next].sort((a, b) => b.updatedAt - a.updatedAt)
}

export const useAppStore = create<AppState>()((set, get) => ({
  ready: false,
  initError: null,
  sessions: [],
  settings: {
    claudeExecutablePath: null,
  },
  claudeConfig: null,
  claudeUpdate: null,
  claudeUpdateBusy: null,
  runtime: { claudePath: null, claudeVersion: null },
  appVersion: '',
  selectedId: null,
  sshViewOpen: false,
  details: {},
  loadingSession: false,
  toasts: [],
  defaultPermissionRevision: 0,
  unreadSessions: loadUnreadSessions(),

  async init() {
    try {
      if (!subscribed) {
        subscribed = true
        window.ohMyCc.onHostEvent((event) => get().handleHostEvent(event))
      }
      if (!focusBound) {
        focusBound = true
        // A completed background session becomes read once its window is
        // focused and that session is the one on screen.
        window.addEventListener('focus', () => {
          const id = get().selectedId
          if (id) get().markSessionRead(id)
        })
      }
      const boot = await window.ohMyCc.bootstrap()
      await get().refreshClaudeConfig(
        boot.sessions.find((session) => !session.archived && session.cwd)?.cwd ??
          boot.sessions.find((session) => session.cwd)?.cwd,
      )
      set({
        ready: true,
        initError: null,
        sessions: boot.sessions,
        settings: boot.settings,
        runtime: boot.runtime,
        appVersion: boot.appVersion,
      })
      void get().checkClaudeUpdate()
    } catch (error) {
      set({ ready: true, initError: normalizeError(error) })
    }
  },

  async refreshSessions() {
    try {
      const sessions = await window.ohMyCc.listSessions()
      set({ sessions: [...sessions].sort((a, b) => b.updatedAt - a.updatedAt) })
    } catch (error) {
      get().toast(normalizeError(error), 'error')
    }
  },

  bumpDefaultPermissionRevision() {
    set((state) => ({ defaultPermissionRevision: state.defaultPermissionRevision + 1 }))
  },

  async refreshClaudeConfig(cwd) {
    try {
      const target =
        cwd ??
        get().sessions.find((session) => !session.archived && session.cwd)?.cwd ??
        get().sessions.find((session) => session.cwd)?.cwd
      const config = await window.ohMyCc.getClaudeRuntimeConfig(target)
      applyClaudeAppearance(config)
      set({ claudeConfig: config })
      return config
    } catch {
      return null
    }
  },

  async checkClaudeUpdate() {
    if (get().claudeUpdateBusy === 'update') return get().claudeUpdate
    set({ claudeUpdateBusy: 'check' })
    try {
      const status = await window.ohMyCc.checkClaudeUpdate()
      set({ claudeUpdate: status })
      return status
    } catch (error) {
      const runtime = get().runtime
      const status: ClaudeCliUpdateStatus = {
        ok: false,
        checkedAt: Date.now(),
        currentVersion: null,
        cliVersion: runtime.claudeVersion,
        latestVersion: null,
        updateAvailable: false,
        cliPath: runtime.claudePath,
        installMethod: 'unknown',
        error: normalizeError(error),
      }
      set({ claudeUpdate: status })
      return status
    } finally {
      set({ claudeUpdateBusy: null })
    }
  },

  async updateClaudeCli() {
    if (get().claudeUpdateBusy) return null
    set({ claudeUpdateBusy: 'update' })
    try {
      const result = await window.ohMyCc.updateClaudeCli()
      set((state) => ({
        claudeUpdate: result.status,
        runtime: {
          ...state.runtime,
          ...(result.status.cliVersion !== undefined ? { claudeVersion: result.status.cliVersion } : {}),
          ...(result.status.cliPath ? { claudePath: result.status.cliPath, error: undefined } : {}),
        },
      }))
      return result
    } finally {
      set({ claudeUpdateBusy: null })
    }
  },

  async selectSession(id) {
    const requestId = ++sessionRequestSeq
    detailBacklog.clear()
    if (get().sshViewOpen) set({ sshViewOpen: false })
    if (id === null) {
      set({ selectedId: null, loadingSession: false })
      return
    }
    get().markSessionRead(id)
    set({ selectedId: id, loadingSession: true })
    try {
      const detail = await window.ohMyCc.getSession(id)
      if (requestId !== sessionRequestSeq) return
      const backlog = detailBacklog.get(id)
      detailBacklog.delete(id)
      set((state) => {
        if (state.selectedId !== id) return state
        const latest = state.sessions.find((session) => session.id === id)
        let nextDetail = latest ? { ...detail, summary: latest } : detail
        if (backlog) nextDetail = applyDetailBacklog(nextDetail, backlog)
        return {
          loadingSession: false,
          details: { ...state.details, [id]: nextDetail },
        }
      })
    } catch (error) {
      if (requestId !== sessionRequestSeq) return
      detailBacklog.delete(id)
      set({ loadingSession: false })
      get().toast(normalizeError(error), 'error')
    }
  },

  openSshPanel() {
    sessionRequestSeq += 1
    detailBacklog.clear()
    set({ sshViewOpen: true, selectedId: null, loadingSession: false })
  },

  async createSession(input) {
    try {
      const detail = await window.ohMyCc.createSession(input)
      sessionRequestSeq += 1
      detailBacklog.clear()
      set((state) => ({
        selectedId: detail.summary.id,
        sshViewOpen: false,
        loadingSession: false,
        sessions: mergeSummary(state.sessions, detail.summary),
        details: { ...state.details, [detail.summary.id]: detail },
      }))
      return detail.summary.id
    } catch (error) {
      get().toast(normalizeError(error), 'error')
      return null
    }
  },

  async sendMessage(text, attachments = []) {
    const id = get().selectedId
    if (!id) return false
    try {
      await window.ohMyCc.sendMessage(id, text, attachments)
      return true
    } catch (error) {
      get().toast(normalizeError(error), 'error')
      return false
    }
  },

  async interrupt() {
    const id = get().selectedId
    if (!id) return
    try {
      await window.ohMyCc.interrupt(id)
    } catch (error) {
      get().toast(normalizeError(error), 'error')
    }
  },

  async setMode(mode) {
    const id = get().selectedId
    if (!id) return
    try {
      const actual = await window.ohMyCc.setPermissionMode(id, mode)
      set((state) => {
        const detail = state.details[id]
        if (!detail) return state
        return {
          details: {
            ...state.details,
            [id]: {
              ...detail,
              info: { ...detail.info, permissionMode: actual },
              summary: { ...detail.summary, permissionMode: actual },
            },
          },
        }
      })
    } catch (error) {
      get().toast(normalizeError(error), 'error')
    }
  },

  async setModel(model) {
    const id = get().selectedId
    if (!id) return
    try {
      await window.ohMyCc.setModel(id, model)
      set((state) => {
        const detail = state.details[id]
        if (!detail) return state
        return {
          details: {
            ...state.details,
            [id]: {
              ...detail,
              info: { ...detail.info, requestedModel: model },
              summary: { ...detail.summary, requestedModel: model },
            },
          },
        }
      })
    } catch (error) {
      get().toast(normalizeError(error), 'error')
    }
  },

  async setEffort(effort) {
    const id = get().selectedId
    if (!id) return
    try {
      await window.ohMyCc.setEffort(id, effort)
      set((state) => {
        const detail = state.details[id]
        if (!detail) return state
        return {
          details: {
            ...state.details,
            [id]: {
              ...detail,
              info: { ...detail.info, requestedEffort: effort ?? undefined },
              summary: { ...detail.summary, requestedEffort: effort ?? undefined },
            },
          },
        }
      })
    } catch (error) {
      get().toast(normalizeError(error), 'error')
    }
  },

  async respondPermission(requestId, decision) {
    const id = get().selectedId
    if (!id) return
    try {
      await window.ohMyCc.respondPermission(id, requestId, decision)
    } catch (error) {
      get().toast(normalizeError(error), 'error')
    }
  },

  async updateSettings(patch) {
    try {
      const next = await window.ohMyCc.updateSettings(patch)
      set({ settings: next })
      try {
        const boot = await window.ohMyCc.bootstrap()
        set({ settings: boot.settings, runtime: boot.runtime, sessions: boot.sessions })
      } catch {
        // Settings were saved; a refresh failure should not undo them.
      }
      return true
    } catch (error) {
      get().toast(normalizeError(error), 'error')
      return false
    }
  },

  async renameSession(id, title) {
    try {
      await window.ohMyCc.renameSession(id, title)
    } catch (error) {
      get().toast(normalizeError(error), 'error')
    }
  },

  async archiveSession(id, archived) {
    try {
      await window.ohMyCc.setArchived(id, archived)
      if (archived && get().selectedId === id) set({ selectedId: null })
      get().toast(
        archived ? '会话已归档，可在「设置 → 归档管理」中还原或删除。' : '会话已还原到左侧工作区。',
        archived ? 'info' : 'success',
      )
      return true
    } catch (error) {
      get().toast(normalizeError(error), 'error')
      return false
    }
  },

  async deleteSession(id) {
    try {
      await window.ohMyCc.deleteSession(id)
      set((state) => {
        const details = { ...state.details }
        delete details[id]
        return {
          sessions: state.sessions.filter((session) => session.id !== id),
          details,
          selectedId: state.selectedId === id ? null : state.selectedId,
        }
      })
      return true
    } catch (error) {
      get().toast(normalizeError(error), 'error')
      return false
    }
  },

  toast(message, tone = 'error') {
    const id = crypto.randomUUID()
    set((state) => ({ toasts: [...state.toasts, { id, message, tone }] }))
    window.setTimeout(() => get().dismissToast(id), 6000)
  },

  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }))
  },

  markSessionRead(id) {
    set((state) => {
      if (!state.unreadSessions[id]) return state
      const next = { ...state.unreadSessions }
      delete next[id]
      persistUnreadSessions(next)
      return { unreadSessions: next }
    })
  },

  handleHostEvent(event) {
    if (event.type === 'claude:settings-changed') {
      set((state) => ({ defaultPermissionRevision: state.defaultPermissionRevision + 1 }))
      void get().refreshClaudeConfig()
      return
    }
    if (event.type === 'session:upsert') {
      set((state) => {
        const previous = state.sessions.find((session) => session.id === event.session.id)
        const wasActive = previous?.status === 'running' || previous?.status === 'awaiting_permission'
        const nowFinished = event.session.status === 'idle' || event.session.status === 'error'
        const viewing = state.selectedId === event.session.id && document.hasFocus()
        let unreadSessions = state.unreadSessions
        if (wasActive && nowFinished) {
          if (viewing) {
            if (unreadSessions[event.session.id]) {
              unreadSessions = { ...unreadSessions }
              delete unreadSessions[event.session.id]
              persistUnreadSessions(unreadSessions)
            }
          } else if (!unreadSessions[event.session.id]) {
            unreadSessions = { ...unreadSessions, [event.session.id]: true }
            persistUnreadSessions(unreadSessions)
          }
        }
        const detail = state.details[event.session.id]
        return {
          unreadSessions,
          sessions: mergeSummary(state.sessions, event.session),
          details: detail
            ? { ...state.details, [event.session.id]: { ...detail, summary: event.session } }
            : state.details,
        }
      })
      return
    }
    if (event.type === 'sessions') {
      set((state) => {
        const unreadSessions = pruneUnread(state.unreadSessions, event.sessions)
        if (unreadSessions !== state.unreadSessions) persistUnreadSessions(unreadSessions)
        return {
          sessions: [...event.sessions].sort((a, b) => b.updatedAt - a.updatedAt),
          unreadSessions,
        }
      })
      return
    }
    if (event.type === 'session:removed') {
      detailBacklog.delete(event.sessionId)
      set((state) => {
        const details = { ...state.details }
        delete details[event.sessionId]
        let unreadSessions = state.unreadSessions
        if (unreadSessions[event.sessionId]) {
          unreadSessions = { ...unreadSessions }
          delete unreadSessions[event.sessionId]
          persistUnreadSessions(unreadSessions)
        }
        return {
          sessions: state.sessions.filter((session) => session.id !== event.sessionId),
          details,
          selectedId: state.selectedId === event.sessionId ? null : state.selectedId,
          unreadSessions,
        }
      })
      return
    }
    if (event.type === 'settings') {
      set({ settings: event.settings })
      return
    }
    if (event.type === 'host:error') {
      get().toast(event.message, 'error')
      return
    }
    if (event.type === 'session:event') {
      set((state) => {
        const detail = state.details[event.sessionId]
        if (!detail) {
          if (state.selectedId === event.sessionId && state.loadingSession) {
            ensureDetailBacklog(event.sessionId).events.push(event.event)
          }
          return state
        }
        return {
          details: {
            ...state.details,
            [event.sessionId]: upsertEvent(detail, event.event),
          },
        }
      })
      return
    }
    if (event.type === 'session:streaming') {
      set((state) => {
        const detail = state.details[event.sessionId]
        if (!detail) {
          if (state.selectedId === event.sessionId && state.loadingSession) {
            const backlog = ensureDetailBacklog(event.sessionId)
            backlog.streaming = event.streaming
            backlog.hasStreaming = true
          }
          return state
        }
        return {
          details: {
            ...state.details,
            [event.sessionId]: { ...detail, streaming: event.streaming },
          },
        }
      })
      return
    }
    if (event.type === 'session:info') {
      set((state) => {
        const detail = state.details[event.sessionId]
        if (!detail) {
          if (state.selectedId === event.sessionId && state.loadingSession) {
            const backlog = ensureDetailBacklog(event.sessionId)
            backlog.info = { ...(backlog.info ?? {}), ...event.info }
          }
          return state
        }
        return {
          details: {
            ...state.details,
            [event.sessionId]: { ...detail, info: { ...detail.info, ...event.info } },
          },
        }
      })
      return
    }
    if (event.type === 'session:permissions') {
      set((state) => {
        const detail = state.details[event.sessionId]
        if (!detail) {
          if (state.selectedId === event.sessionId && state.loadingSession) {
            ensureDetailBacklog(event.sessionId).permissions = event.pending
          }
          return state
        }
        return {
          details: {
            ...state.details,
            [event.sessionId]: { ...detail, pendingPermissions: event.pending },
          },
        }
      })
    }
  },
}))
