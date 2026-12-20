import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SdkPermissionMode } from '../../shared/types'

/**
 * Metadata that Claude Code records in its own local transcript (JSONL) but
 * that the public Agent SDK session-info API does not expose yet. These fields
 * are internal to Claude Code, so every read is best-effort: a future format
 * change must degrade to "no hints" instead of breaking the session list.
 */
export interface TranscriptHints {
  /** Explicit model selection stored on the latest main-agent assistant entry. */
  requestedModel?: string
  requestedModelAt?: number
  /** Concrete model id reported in that entry's `message.model`. */
  model?: string
  /** Permission mode of the latest real user prompt. */
  permissionMode?: SdkPermissionMode
  permissionModeAt?: number
}

interface CachedHints {
  size: number
  mtimeMs: number
  hints: TranscriptHints
}

/** Only the tail is read: these fields are written on recent entries. */
const TAIL_BYTES = 512 * 1024
const REINDEX_INTERVAL_MS = 1500

const PERMISSION_MODES = new Set<SdkPermissionMode>([
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'bypassPermissions',
  'dontAsk',
])

export function defaultClaudeProjectsDir(): string {
  const configDir = process.env.CLAUDE_CONFIG_DIR?.trim()
  return path.join(configDir || path.join(os.homedir(), '.claude'), 'projects')
}

function timestampOf(entry: Record<string, unknown>): number | undefined {
  const raw = entry.timestamp
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function isToolResultEntry(entry: Record<string, unknown>): boolean {
  const message = entry.message as { content?: unknown } | undefined
  const content = message?.content
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((block) => Boolean(block) && typeof block === 'object' && (block as { type?: string }).type === 'tool_result')
  )
}

/**
 * Reads requested model / permission mode hints from the tail of Claude Code's
 * own transcript. Sidechain (subagent) entries and tool-result user entries
 * carry fields too, and must not overwrite the main conversation's choices.
 */
export function readTranscriptHints(file: string, size?: number, mtimeMs?: number): TranscriptHints {
  const hints: TranscriptHints = {}
  try {
    const stat = fs.statSync(file)
    const fileSize = size ?? stat.size
    if (fileSize <= 0) return hints
    const start = Math.max(0, fileSize - TAIL_BYTES)
    const length = fileSize - start
    const buffer = Buffer.alloc(length)
    const fd = fs.openSync(file, 'r')
    try {
      fs.readSync(fd, buffer, 0, length, start)
    } finally {
      fs.closeSync(fd)
    }
    let text = buffer.toString('utf8')
    if (start > 0) {
      // The first line of a tail chunk is very likely truncated.
      const newline = text.indexOf('\n')
      if (newline < 0) return hints
      text = text.slice(newline + 1)
    }
    const lines = text.split(/\r?\n/)
    let foundModel = false
    let foundPermission = false
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]
      if (!line.trim()) continue
      let entry: Record<string, unknown>
      try {
        const parsed: unknown = JSON.parse(line)
        if (!parsed || typeof parsed !== 'object') continue
        entry = parsed as Record<string, unknown>
      } catch {
        continue
      }
      const type = entry.type
      const sidechain = entry.isSidechain === true
      if (type === 'assistant' && !sidechain) {
        const message = entry.message as { model?: unknown } | undefined
        if (!foundModel && typeof message?.model === 'string' && message.model) {
          hints.model = message.model
          foundModel = true
        }
        if (hints.requestedModel === undefined && typeof entry.requestedModel === 'string' && entry.requestedModel) {
          hints.requestedModel = entry.requestedModel
          hints.requestedModelAt = timestampOf(entry) ?? mtimeMs
        }
      } else if (
        type === 'user' &&
        !sidechain &&
        entry.isMeta !== true &&
        hints.permissionMode === undefined &&
        !isToolResultEntry(entry)
      ) {
        if (typeof entry.permissionMode === 'string' && PERMISSION_MODES.has(entry.permissionMode as SdkPermissionMode)) {
          hints.permissionMode = entry.permissionMode as SdkPermissionMode
          hints.permissionModeAt = timestampOf(entry) ?? mtimeMs
          foundPermission = true
        }
      }
      if (hints.requestedModel !== undefined && foundModel && foundPermission) break
    }
  } catch {
    // Missing/unreadable transcript simply means no hints.
  }
  return hints
}

/**
 * Index of local transcripts keyed by session id, with a small stat-based
 * cache so bootstrap can inspect many sessions without re-reading whole files.
 */
export class TranscriptHintsReader {
  private readonly projectsDir: string
  private index: Map<string, string> | null = null
  private indexedAt = 0
  private readonly cache = new Map<string, CachedHints>()

  constructor(projectsDir: string = defaultClaudeProjectsDir()) {
    this.projectsDir = projectsDir
  }

  private rebuildIndex(): Map<string, string> {
    const index = new Map<string, string>()
    try {
      for (const project of fs.readdirSync(this.projectsDir, { withFileTypes: true })) {
        if (!project.isDirectory()) continue
        const projectDir = path.join(this.projectsDir, project.name)
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(projectDir, { withFileTypes: true })
        } catch {
          continue
        }
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
          const id = entry.name.slice(0, -'.jsonl'.length)
          if (id) index.set(id, path.join(projectDir, entry.name))
        }
      }
    } catch {
      // No Claude Code projects directory yet.
    }
    this.index = index
    this.indexedAt = Date.now()
    return index
  }

  private locate(id: string): string | undefined {
    let index = this.index ?? this.rebuildIndex()
    let file = index.get(id)
    if (!file && Date.now() - this.indexedAt >= REINDEX_INTERVAL_MS) {
      // The session may have just been created by Claude Code.
      index = this.rebuildIndex()
      file = index.get(id)
    }
    return file
  }

  get(id: string): TranscriptHints {
    const file = this.locate(id)
    if (!file) return {}
    let stat: fs.Stats
    try {
      stat = fs.statSync(file)
    } catch {
      return {}
    }
    const cached = this.cache.get(id)
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.hints
    const hints = readTranscriptHints(file, stat.size, stat.mtimeMs)
    this.cache.set(id, { size: stat.size, mtimeMs: stat.mtimeMs, hints })
    return hints
  }
}
