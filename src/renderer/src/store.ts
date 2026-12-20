import { create } from 'zustand'
import type {
  AppSettings,
  BootstrapData,
  CreateSessionInput,
  HostEvent,
  PermissionDecision,
  SessionDetail,
  SessionSummary,
  UiEvent,
  UiPermissionMode,
} from '@shared/types'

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
  runtime: BootstrapData['runtime']
  appVersion: string
  selectedId: string | null
  details: Record<string, SessionDetail>
  loadingSession: boolean
  toasts: ToastItem[]

  init: () => Promise<void>
  selectSession: (id: string | null) => Promise<void>
  createSession: (input: CreateSessionInput) => Promise<string | null>
  sendMessage: (text: string) => Promise<void>
  interrupt: () => Promise<void>
  setMode: (mode: UiPermissionMode) => Promise<void>
  setModel: (model: string) => Promise<void>
  respondPermission: (requestId: string, decision: PermissionDecision) => Promise<void>
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>
  renameSession: (id: string, title: string) => Promise<void>
  archiveSession: (id: string, archived: boolean) => Promise<void>
  deleteSession: (id: string) => Promise<boolean>
  refreshSessions: () => Promise<void>
  toast: (message: string, tone?: ToastItem['tone']) => void
  dismissToast: (id: string) => void
  handleHostEvent: (event: HostEvent) => void
}

let subscribed = false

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
    allowBypassPermissions: false,
    claudeExecutablePath: null,
    lastFolder: null,
    workspaces: [],
  },
  runtime: { claudePath: null, claudeVersion: null },
  appVersion: '',
  selectedId: null,
  details: {},
  loadingSession: false,
  toasts: [],

  async init() {
    try {
      if (!subscribed) {
        subscribed = true
        window.ohMyCc.onHostEvent((event) => get().handleHostEvent(event))
      }
      const boot = await window.ohMyCc.bootstrap()
      set({
        ready: true,
        initError: null,
        sessions: boot.sessions,
        settings: boot.settings,
        runtime: boot.runtime,
        appVersion: boot.appVersion,
      })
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

  async selectSession(id) {
    if (id === null) {
      set({ selectedId: null, loadingSession: false })
      return
    }
    set({ selectedId: id, loadingSession: true })
    try {
      const detail = await window.ohMyCc.getSession(id)
      set((state) => ({
        loadingSession: false,
        details: { ...state.details, [id]: detail },
      }))
    } catch (error) {
      set({ loadingSession: false })
      get().toast(normalizeError(error), 'error')
    }
  },

  async createSession(input) {
    try {
      const detail = await window.ohMyCc.createSession(input)
      set((state) => ({
        selectedId: detail.summary.id,
        sessions: mergeSummary(state.sessions, detail.summary),
        details: { ...state.details, [detail.summary.id]: detail },
      }))
      return detail.summary.id
    } catch (error) {
      get().toast(normalizeError(error), 'error')
      return null
    }
  },

  async sendMessage(text) {
    const id = get().selectedId
    if (!id) return
    try {
      await window.ohMyCc.sendMessage(id, text)
    } catch (error) {
      get().toast(normalizeError(error), 'error')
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
    } catch (error) {
      get().toast(normalizeError(error), 'error')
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
    } catch (error) {
      get().toast(normalizeError(error), 'error')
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

  handleHostEvent(event) {
    if (event.type === 'session:upsert') {
      set((state) => {
        const detail = state.details[event.session.id]
        return {
          sessions: mergeSummary(state.sessions, event.session),
          details: detail
            ? { ...state.details, [event.session.id]: { ...detail, summary: event.session } }
            : state.details,
        }
      })
      return
    }
    if (event.type === 'sessions') {
      set({ sessions: [...event.sessions].sort((a, b) => b.updatedAt - a.updatedAt) })
      return
    }
    if (event.type === 'session:removed') {
      set((state) => {
        const details = { ...state.details }
        delete details[event.sessionId]
        return {
          sessions: state.sessions.filter((session) => session.id !== event.sessionId),
          details,
          selectedId: state.selectedId === event.sessionId ? null : state.selectedId,
        }
      })
      return
    }
    if (event.type === 'settings') {
      set({ settings: event.settings })
      return
    }
    if (event.type === 'session:event') {
      set((state) => {
        const detail = state.details[event.sessionId]
        if (!detail) return state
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
        if (!detail) return state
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
        if (!detail) return state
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
        if (!detail) return state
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
