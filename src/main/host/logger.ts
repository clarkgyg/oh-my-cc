import fs from 'node:fs'
import path from 'node:path'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export type LogFields = Record<string, unknown>

export interface LoggerOptions {
  /** Application data directory; logs go into `<dataDir>/logs`. */
  dataDir?: string
  /** Explicit log directory (takes precedence over dataDir). */
  dir?: string
  level?: LogLevel
  /** Maximum number of calendar days kept, including today. Defaults to 30. */
  retentionDays?: number
  /** Rotate the day file after this many bytes. Defaults to 5 MiB. */
  maxFileBytes?: number
  /** Test seam for deterministic day changes. */
  now?: () => Date
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const DEFAULT_RETENTION_DAYS = 30
const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024
const LOG_FILE_PATTERN = /^main-(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?\.log$/
const SENSITIVE_KEY =
  /pass(?:word|phrase)|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential/i

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function localIso(date: Date): string {
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const absolute = Math.abs(offset)
  return `${dateKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(
    date.getMilliseconds(),
    3,
  )}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
}

/** Remove common secret shapes from free-form text before it reaches a log. */
export function redactLogText(value: string): string {
  return value
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, 'sk-[REDACTED]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]')
    .replace(/\b((?:token|password|passphrase|secret|api[_-]?key)\s*[=:]\s*)[^\s'",;]+/gi, '$1[REDACTED]')
    .replace(/\b(gh[pousr]_|xox[baprs]-)[A-Za-z0-9_-]+/g, '$1[REDACTED]')
    .replace(/(authorization\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
}

export function serializeLogError(error: unknown): LogFields {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return {
      name: error.name,
      message: redactLogText(error.message).slice(0, 1200),
      ...(code ? { code } : {}),
      ...(error.stack
        ? { stack: redactLogText(error.stack).split(/\r?\n/).slice(0, 10).join('\n').slice(0, 4000) }
        : {}),
    }
  }
  if (typeof error === 'string') return { message: redactLogText(error).slice(0, 1200) }
  try {
    return { message: redactLogText(JSON.stringify(error)).slice(0, 1200) }
  } catch {
    return { message: String(error).slice(0, 1200) }
  }
}

export function redactLogFields(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (depth > 5) return '[Truncated]'
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    const text = redactLogText(value)
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Error) return serializeLogError(value)
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactLogFields(item, depth + 1, seen))
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    const result: LogFields = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SENSITIVE_KEY.test(key) ? '[REDACTED]' : redactLogFields(item, depth + 1, seen)
    }
    return result
  }
  return String(value)
}

/**
 * File logger for the main process. One file per local calendar day, rotated by
 * size (`main-YYYY-MM-DD.1.log`, …) and pruned to the retention window at
 * startup and whenever the day rolls over. Logging must never break the app:
 * write failures fall back to a single console error.
 */
export class AppLogger {
  readonly dir: string
  readonly retentionDays: number
  readonly maxFileBytes: number
  private level: LogLevel
  private readonly now: () => Date
  private lastCleanupDay: string | null = null
  private failureReported = false

  constructor(options: LoggerOptions = {}) {
    this.dir = options.dir ?? path.join(options.dataDir ?? process.cwd(), 'logs')
    this.level = options.level ?? 'info'
    this.retentionDays = Math.max(1, Math.floor(options.retentionDays ?? DEFAULT_RETENTION_DAYS))
    this.maxFileBytes = Math.max(1, Math.floor(options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES))
    this.now = options.now ?? (() => new Date())
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      this.cleanup(this.now())
    } catch (error) {
      this.reportFailure(error)
    }
  }

  getLevel(): LogLevel {
    return this.level
  }

  setLevel(level: LogLevel): void {
    this.level = level
  }

  private reportFailure(error: unknown): void {
    if (this.failureReported) return
    this.failureReported = true
    console.error('[logger] failed to write application log:', error)
  }

  private filePath(day: string, index?: number): string {
    return path.join(this.dir, index === undefined ? `main-${day}.log` : `main-${day}.${index}.log`)
  }

  /** Delete day files older than the retention window. */
  cleanup(now: Date = this.now()): void {
    try {
      const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (this.retentionDays - 1))
      const cutoffDay = dateKey(cutoff)
      for (const name of fs.readdirSync(this.dir)) {
        const match = LOG_FILE_PATTERN.exec(name)
        if (!match) continue
        const day = `${match[1]}-${match[2]}-${match[3]}`
        if (day < cutoffDay) {
          try {
            fs.unlinkSync(path.join(this.dir, name))
          } catch (error) {
            this.reportFailure(error)
          }
        }
      }
      this.lastCleanupDay = dateKey(now)
    } catch (error) {
      this.reportFailure(error)
    }
  }

  private append(day: string, line: string): void {
    const base = this.filePath(day)
    let size = 0
    try {
      size = fs.statSync(base).size
    } catch {
      size = 0
    }
    let target = base
    if (size > 0 && size + Buffer.byteLength(line, 'utf8') > this.maxFileBytes) {
      let index = 1
      while (fs.existsSync(this.filePath(day, index))) index += 1
      target = this.filePath(day, index)
    }
    fs.appendFileSync(target, line, 'utf8')
  }

  private write(level: LogLevel, scope: string, message: string, fields?: LogFields): void {
    if (LEVEL_RANK[level] < LEVEL_RANK[this.level]) return
    try {
      const now = this.now()
      const day = dateKey(now)
      if (this.lastCleanupDay !== day) this.cleanup(now)
      const cleanScope = scope.replace(/\s+/g, ' ').slice(0, 60)
      const cleanMessage = redactLogText(message).slice(0, 4000)
      let suffix = ''
      if (fields && Object.keys(fields).length > 0) {
        try {
          suffix = ` ${JSON.stringify(redactLogFields(fields))}`
        } catch {
          suffix = ' {"fields":"[unserializable]"}'
        }
      }
      const line = `${localIso(now)} ${level.toUpperCase().padEnd(5)} [${cleanScope}] ${cleanMessage}${suffix}\n`
      this.append(day, line)
    } catch (error) {
      this.reportFailure(error)
    }
  }

  debug(scope: string, message: string, fields?: LogFields): void {
    this.write('debug', scope, message, fields)
  }

  info(scope: string, message: string, fields?: LogFields): void {
    this.write('info', scope, message, fields)
  }

  warn(scope: string, message: string, fields?: LogFields): void {
    this.write('warn', scope, message, fields)
  }

  error(scope: string, message: string, error?: unknown, fields?: LogFields): void {
    const next: LogFields = { ...(fields ?? {}) }
    if (error !== undefined) next.error = serializeLogError(error)
    this.write('error', scope, message, next)
  }
}

let activeLogger: AppLogger | null = null

export function initLogger(options: LoggerOptions): AppLogger {
  activeLogger = new AppLogger(options)
  return activeLogger
}

export function getLogger(): AppLogger | null {
  return activeLogger
}

export function getLogDirectory(): string {
  return activeLogger?.dir ?? ''
}

export function logDebug(scope: string, message: string, fields?: LogFields): void {
  activeLogger?.debug(scope, message, fields)
}

export function logInfo(scope: string, message: string, fields?: LogFields): void {
  activeLogger?.info(scope, message, fields)
}

/**
 * Warn with either structured fields or an Error + fields. The 3-argument
 * form treats plain objects as fields and Error/string values as the error.
 */
export function logWarn(scope: string, message: string, errorOrFields?: unknown, fields?: LogFields): void {
  const looksLikeError =
    errorOrFields instanceof Error ||
    (errorOrFields !== undefined &&
      (errorOrFields === null || typeof errorOrFields !== 'object'))
  if (fields !== undefined || looksLikeError) {
    const next: LogFields = { ...(fields ?? {}) }
    if (errorOrFields !== undefined) next.error = serializeLogError(errorOrFields)
    activeLogger?.warn(scope, message, next)
    return
  }
  activeLogger?.warn(scope, message, errorOrFields as LogFields | undefined)
}

export function logError(scope: string, message: string, error?: unknown, fields?: LogFields): void {
  activeLogger?.error(scope, message, error, fields)
}

/** Test-only: detach the singleton so tests cannot leak a logger into each other. */
export function resetLoggerForTests(): void {
  activeLogger = null
}
