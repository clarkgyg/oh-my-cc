import fs from 'node:fs'
import path from 'node:path'
import type { AppSettings, SdkPermissionMode, UiEvent } from '../../shared/types'
import { mergeWorkspacePaths } from '../../shared/workspaces'
import { logDebug, logError, logWarn } from './logger'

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
  let mainFailed = false
  for (const candidate of [file, `${file}.bak`]) {
    try {
      if (!fs.existsSync(candidate)) continue
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as T
      if (candidate !== file) {
        logWarn('store', 'recovered data file from backup', { file: path.basename(file) })
      }
      return parsed
    } catch (error) {
      if (candidate === file) {
        mainFailed = true
        logWarn('store', 'failed to read data file', { file: path.basename(file), error: String(error) })
      } else if (mainFailed) {
        logError('store', 'failed to read data file backup', error, { file: path.basename(file) })
      }
    }
  }
  if (mainFailed) {
    logWarn('store', 'using default data because the file and backup are unreadable', {
      file: path.basename(file),
    })
  }
  return fallback
}

function writeJson(file: string, value: unknown): void {
  const directory = path.dirname(file)
  try {
    fs.mkdirSync(directory, { recursive: true })
  } catch (error) {
    logError('store', 'failed to create the data directory (permissions or disk)', error, {
      file: path.basename(file),
      directory,
    })
    throw error
  }
  const body = JSON.stringify(value, null, 2)
  const temporary = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
  let step = 'write-temporary'
  try {
    fs.writeFileSync(temporary, body, 'utf8')
    // Keep the last known-good file as a recovery copy. Only back up content
    // that still parses, so a corrupt main file cannot overwrite the backup.
    if (fs.existsSync(file)) {
      try {
        JSON.parse(fs.readFileSync(file, 'utf8'))
        step = 'backup'
        fs.copyFileSync(file, `${file}.bak`)
        step = 'write-temporary'
      } catch (error) {
        // The new file below is still written atomically.
        step = 'write-temporary'
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          logWarn('store', 'failed to refresh the backup copy', {
            file: path.basename(file),
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }
    step = 'atomic-rename'
    fs.renameSync(temporary, file)
  } catch (error) {
    try {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
    } catch {
      // Best effort cleanup of the temporary file.
    }
    logError(
      'store',
      step === 'atomic-rename'
        ? 'failed to atomically replace data file'
        : step === 'backup'
          ? 'failed to write data file backup'
          : 'failed to write temporary data file',
      error,
      { file: path.basename(file), step },
    )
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
    } catch (error) {
      // A failed cache write must never break a live session.
      logWarn('store', 'failed to append a cached session event', {
        sessionId: sessionId.slice(0, 8),
        kind: event.kind,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  rewriteEvents(sessionId: string, events: UiEvent[]): void {
    try {
      const body = events.map((event) => JSON.stringify({ event })).join('\n')
      fs.writeFileSync(this.eventFile(sessionId), body ? body + '\n' : '', 'utf8')
    } catch (error) {
      // Cache only.
      logWarn('store', 'failed to rewrite cached session events', {
        sessionId: sessionId.slice(0, 8),
        count: events.length,
        error: error instanceof Error ? error.message : String(error),
      })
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
          logDebug('store', 'skipped an unreadable cached event line', { sessionId: sessionId.slice(0, 8) })
        }
      }
    } catch (error) {
      // Cache only.
      logWarn('store', 'failed to read cached session events', {
        sessionId: sessionId.slice(0, 8),
        error: error instanceof Error ? error.message : String(error),
      })
    }
    if (removedLegacyCost) this.rewriteEvents(sessionId, events)
    return events
  }

  deleteEvents(sessionId: string): void {
    try {
      const file = this.eventFile(sessionId)
      if (fs.existsSync(file)) fs.unlinkSync(file)
    } catch (error) {
      // Cache only. Claude Code's transcript deletion is handled by the SDK.
      logWarn('store', 'failed to delete cached session events', {
        sessionId: sessionId.slice(0, 8),
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
