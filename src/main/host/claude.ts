import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { logDebug, logInfo, logWarn } from './logger'

export interface ResolvedClaude {
  path: string | null
  version: string | null
  error?: string
}

function readShimCandidates(shimPath: string): string[] {
  const found: string[] = []
  try {
    const content = fs.readFileSync(shimPath, 'utf8')
    const literal = content.match(/[A-Za-z]:\\[^\r\n"']*?claude\.exe/gi) ?? []
    found.push(...literal.map((p) => p.replace(/%dp0%|%~dp0/gi, path.dirname(shimPath))))
  } catch {
    // A missing or unreadable shim is simply skipped.
  }
  const dir = path.dirname(shimPath)
  found.push(
    path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    path.join(dir, '..', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
  )
  return found
}

function runExecutable(file: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(
        file,
        args,
        { encoding: 'utf8', windowsHide: true, timeout },
        (error, stdout) => {
          resolve(error ? '' : typeof stdout === 'string' ? stdout : '')
        },
      )
    } catch {
      resolve('')
    }
  })
}

async function whereClaude(): Promise<string[]> {
  const output = await runExecutable('where.exe', ['claude'], 5_000)
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * Finds a real native Claude Code executable. We deliberately never return the
 * npm `.cmd` shim: Node/Electron should spawn the native exe directly, not go
 * through a shell.
 */
export async function findClaudeExecutable(
  override?: string | null,
): Promise<{ path: string | null; error?: string }> {
  const candidates: Array<{ value: string; source: string }> = []
  const add = (value: string | null | undefined, source: string) => {
    if (value && value.trim()) candidates.push({ value: value.trim().replace(/^"|"$/g, ''), source })
  }

  add(override, 'settings.claudeExecutablePath')
  add(process.env.OH_MY_CC_CLAUDE_EXE, 'OH_MY_CC_CLAUDE_EXE')

  const home = os.homedir()
  add(path.join(home, '.local', 'bin', 'claude.exe'), '~/.local/bin')

  for (const found of await whereClaude()) {
    const ext = path.extname(found).toLowerCase()
    if (ext === '.exe') {
      add(found, 'where.exe')
    } else if (ext === '.cmd' || ext === '.bat' || ext === '.ps1') {
      for (const candidate of readShimCandidates(found)) add(candidate, `shim:${path.basename(found)}`)
      // Also look for a sibling native exe next to a `.cmd` shim.
      const sibling = found.replace(/\.(cmd|bat|ps1)$/i, '.exe')
      add(sibling, 'shim-sibling')
    }
  }

  const npmDefault = path.join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
  add(npmDefault, 'npm-default')

  logDebug('claude', 'resolving Claude Code executable', {
    candidates: candidates.length,
    hasSettingsOverride: Boolean(override?.trim()),
    hasEnvOverride: Boolean(process.env.OH_MY_CC_CLAUDE_EXE?.trim()),
    sources: [...new Set(candidates.map((candidate) => candidate.source))],
  })

  const seen = new Set<string>()
  for (const candidate of candidates) {
    const raw = candidate.value
    const normalized = path.resolve(raw)
    const key = normalized.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    try {
      if (!normalized.toLowerCase().endsWith('.exe')) {
        logDebug('claude', 'candidate skipped: not an .exe', { path: normalized, source: candidate.source })
        continue
      }
      if (!fs.existsSync(normalized) || !fs.statSync(normalized).isFile()) {
        logDebug('claude', 'candidate skipped: file missing', { path: normalized, source: candidate.source })
        continue
      }
      logDebug('claude', 'candidate selected', { path: normalized, source: candidate.source })
      return { path: normalized }
    } catch {
      // Keep looking.
      logDebug('claude', 'candidate skipped: stat failed', { path: normalized, source: candidate.source })
    }
  }

  logWarn('claude', 'no usable claude.exe found', {
    tried: seen.size,
    sources: [...new Set(candidates.map((candidate) => candidate.source))],
  })
  return {
    path: null,
    error:
      '没有找到原生 Claude Code 可执行文件（claude.exe）。请确认 Claude Code 已安装，或在设置里填写 claude.exe 的完整路径。',
  }
}

export async function resolveClaude(override?: string | null): Promise<ResolvedClaude> {
  const found = await findClaudeExecutable(override)
  if (!found.path) return { path: null, version: null, error: found.error }
  let version: string | null = null
  try {
    version =
      (await runExecutable(found.path, ['--version'], 8_000))
        .trim()
        .split(/\r?\n/)[0] ?? null
  } catch {
    // Version is diagnostic only; the SDK call itself will surface real errors.
  }
  if (!version) {
    logWarn('claude', 'could not read the Claude Code version from --version', { path: found.path })
  } else {
    logDebug('claude', 'Claude Code version probe succeeded', { path: found.path, version })
  }
  return { path: found.path, version }
}
