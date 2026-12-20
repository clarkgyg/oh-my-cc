import fs from 'node:fs'
import path from 'node:path'
import type { AppSettings, SdkPermissionMode, UiEvent } from '../../shared/types'
import { mergeWorkspacePaths } from '../../shared/workspaces'

export interface StoredSessionMeta {
  id: string
  cwd: string
  createdAt: number
  updatedAt: number
  /** Cached concrete model reported by a runtime; fallback until Claude's transcript has one. */
  model?: string
  /** Explicit choice that Claude Code may not have observed yet (unsent selection). */
  requestedModel?: string
  requestedModelAt?: number
  /** Explicit reasoning effort chosen by the user; absent means model default. */
  requestedEffort?: string
  /** Explicit mode that Claude Code may not have observed yet (unsent selection). */
  permissionMode?: SdkPermissionMode
  permissionModeAt?: number
  /** Provisional title for a session without a native transcript yet, or rename fallback. */
  title?: string
  /** Rename fallback when the SDK has no transcript for this id yet. */
  customTitle?: string
  started?: boolean
  /** Archive fallback for sessions Claude Code does not know about. */
  archived?: boolean
}

const DEFAULT_SETTINGS: AppSettings = {
  allowBypassPermissions: false,
  claudeExecutablePath: null,
  lastFolder: null,
  workspaces: [],
}

function readJson<T>(file: string, fallback: T): T {
  for (const candidate of [file, `${file}.bak`]) {
    try {
      if (!fs.existsSync(candidate)) continue
      return JSON.parse(fs.readFileSync(candidate, 'utf8')) as T
    } catch (error) {
      if (candidate === file && process.env.OH_MY_CC_DEBUG) {
        console.warn(`[store] failed to read ${path.basename(file)}:`, error)
      }
    }
  }
  return fallback
}

function writeJson(file: string, value: unknown): void {
  const directory = path.dirname(file)
  fs.mkdirSync(directory, { recursive: true })
  const body = JSON.stringify(value, null, 2)
  const temporary = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  try {
    fs.writeFileSync(temporary, body, 'utf8')
    // Keep the last known-good file as a recovery copy. Only back up content
    // that still parses, so a corrupt main file cannot overwrite the backup.
    if (fs.existsSync(file)) {
      try {
        JSON.parse(fs.readFileSync(file, 'utf8'))
        fs.copyFileSync(file, `${file}.bak`)
      } catch {
        // The new file below is still written atomically.
      }
    }
    fs.renameSync(temporary, file)
  } catch (error) {
    try {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
    } catch {
      // Best effort cleanup of the temporary file.
    }
    throw error
  }
}

/**
 * Local, app-owned persistence. Claude Code's own transcripts and archive
 * records are the source of truth for title, archive state, requested model
 * and permission mode. This store only keeps transient app-only state (an
 * unsent model/mode selection or a not-yet-started session draft), fallbacks
 * for sessions Claude Code does not know about, and the normalized UI event
 * log used by the renderer.
 */
export class AppStore {
  readonly dataDir: string
  private readonly metaFile: string
  private readonly settingsFile: string
  private readonly eventsDir: string

  constructor(dataDir: string) {
    this.dataDir = dataDir
    this.metaFile = path.join(dataDir, 'sessions.json')
    this.settingsFile = path.join(dataDir, 'settings.json')
    this.eventsDir = path.join(dataDir, 'events')
    fs.mkdirSync(this.eventsDir, { recursive: true })
  }

  loadSettings(): AppSettings {
    const raw = readJson<Partial<AppSettings>>(this.settingsFile, {})
    const lastFolder = typeof raw.lastFolder === 'string' ? raw.lastFolder : null
    const rawWorkspaces = Array.isArray(raw.workspaces)
      ? raw.workspaces.filter((item): item is string => typeof item === 'string')
      : []
    return {
      ...DEFAULT_SETTINGS,
      ...raw,
      allowBypassPermissions: raw.allowBypassPermissions === true,
      claudeExecutablePath: typeof raw.claudeExecutablePath === 'string' ? raw.claudeExecutablePath : null,
      lastFolder,
      // Migrate the pre-workspace-list setting: the last opened folder starts
      // out as an added workspace.
      workspaces: mergeWorkspacePaths(rawWorkspaces, lastFolder ? [lastFolder] : []),
    }
  }

  saveSettings(settings: AppSettings): void {
    writeJson(this.settingsFile, settings)
  }

  loadMeta(): Map<string, StoredSessionMeta> {
    const raw = readJson<Record<string, StoredSessionMeta & Record<string, unknown>>>(this.metaFile, {})
    const map = new Map<string, StoredSessionMeta>()
    let removedLegacyFields = false
    for (const [id, meta] of Object.entries(raw)) {
      if (!meta || typeof meta.id !== 'string') continue
      // `totalCostUsd` and `lastPrompt` belonged to the removed cost feature /
      // an unused cache. Drop them from existing files on load.
      if ('totalCostUsd' in meta || 'lastPrompt' in meta) removedLegacyFields = true
      const clean: StoredSessionMeta = {
        id: meta.id,
        cwd: typeof meta.cwd === 'string' ? meta.cwd : '',
        createdAt: typeof meta.createdAt === 'number' ? meta.createdAt : Date.now(),
        updatedAt: typeof meta.updatedAt === 'number' ? meta.updatedAt : Date.now(),
      }
      if (typeof meta.model === 'string') clean.model = meta.model
      if (typeof meta.requestedModel === 'string') clean.requestedModel = meta.requestedModel
      if (typeof meta.requestedModelAt === 'number') clean.requestedModelAt = meta.requestedModelAt
      if (typeof meta.requestedEffort === 'string' && meta.requestedEffort) {
        clean.requestedEffort = meta.requestedEffort
      }
      if (typeof meta.permissionMode === 'string') clean.permissionMode = meta.permissionMode
      if (typeof meta.permissionModeAt === 'number') clean.permissionModeAt = meta.permissionModeAt
      if (typeof meta.title === 'string') clean.title = meta.title
      if (typeof meta.customTitle === 'string') clean.customTitle = meta.customTitle
      if (typeof meta.started === 'boolean') clean.started = meta.started
      if (typeof meta.archived === 'boolean') clean.archived = meta.archived
      map.set(id, clean)
    }
    if (removedLegacyFields) this.saveMeta(map)
    return map
  }

  saveMeta(meta: Map<string, StoredSessionMeta>): void {
    writeJson(this.metaFile, Object.fromEntries(meta))
  }

  private eventFile(sessionId: string): string {
    // Session ids are UUIDs generated by us or by Claude Code; still guard
    // against path traversal before using one as a file name.
    const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')
    return path.join(this.eventsDir, `${safe}.jsonl`)
  }

  appendEvent(sessionId: string, event: UiEvent): void {
    try {
      fs.appendFileSync(this.eventFile(sessionId), JSON.stringify({ event }) + '\n', 'utf8')
    } catch {
      // A failed cache write must never break a live session.
    }
  }

  rewriteEvents(sessionId: string, events: UiEvent[]): void {
    try {
      const body = events.map((event) => JSON.stringify({ event })).join('\n')
      fs.writeFileSync(this.eventFile(sessionId), body ? body + '\n' : '', 'utf8')
    } catch {
      // Cache only.
    }
  }

  loadEvents(sessionId: string): UiEvent[] {
    const file = this.eventFile(sessionId)
    if (!fs.existsSync(file)) return []
    const events: UiEvent[] = []
    let removedLegacyCost = false
    try {
      const text = fs.readFileSync(file, 'utf8')
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue
        try {
          const parsed = JSON.parse(line) as { event?: UiEvent & { costUsd?: unknown } }
          const event = parsed.event
          if (event && typeof event.id === 'string' && typeof event.kind === 'string') {
            // Cache written by versions that still showed a per-turn cost.
            if ('costUsd' in event) {
              delete event.costUsd
              removedLegacyCost = true
            }
            events.push(event)
          }
        } catch {
          // Skip a torn last line; the rest of the log is still useful.
        }
      }
    } catch {
      // Cache only.
    }
    if (removedLegacyCost) this.rewriteEvents(sessionId, events)
    return events
  }

  deleteEvents(sessionId: string): void {
    try {
      const file = this.eventFile(sessionId)
      if (fs.existsSync(file)) fs.unlinkSync(file)
    } catch {
      // Cache only. Claude Code's transcript deletion is handled by the SDK.
    }
  }
}
