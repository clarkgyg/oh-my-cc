import fs from 'node:fs'
import path from 'node:path'
import { exec, spawn } from 'node:child_process'
import type { FileReferenceCandidate } from '../../shared/types'

export interface FileReferenceOptions {
  /** Local Claude Code `respectGitignore` (default true). */
  respectGitignore?: boolean
  /** Local Claude Code `fileSuggestion` command override. */
  fileSuggestion?: { type: 'command'; command: string } | null
}

/**
 * Workspace-relative `@file` discovery, modelled after DSH's
 * dsh-file-reference-local provider:
 * - rooted at the session working directory, not at a Git repository root
 * - respects `.gitignore` unless local Claude Code sets `respectGitignore:false`
 * - can delegate to Claude Code's `fileSuggestion` command when configured
 * - hides dot-prefixed paths unless the query mentions a dot
 * - returns files and directories; saving one file or descending into a folder
 *   are both first-class candidates
 * - empty and slash-containing queries list one directory; bare queries use a
 *   bounded recursive index with deterministic fuzzy ranking
 * - directory symlinks are never followed
 */
export const FILE_REFERENCE_MAX_RESULTS = 20
export const FILE_REFERENCE_MAX_ENTRIES = 50_000
export const FILE_REFERENCE_EXCLUDED_DIRECTORIES = [
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.gradle',
] as const
const EXCLUDED = new Set<string>(FILE_REFERENCE_EXCLUDED_DIRECTORIES)
const INDEX_TTL_MS = 5_000

interface IndexState {
  entries: FileReferenceCandidate[]
  builtAt: number
}

const indexCache = new Map<string, IndexState>()
const indexBuilds = new Map<string, Promise<FileReferenceCandidate[]>>()

async function resolveRoot(raw: string | undefined): Promise<string | null> {
  const value = raw?.trim()
  if (!value) return null
  try {
    const root = await fs.promises.realpath(path.resolve(value))
    const stat = await fs.promises.stat(root)
    return stat.isDirectory() ? root : null
  } catch {
    return null
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

async function readWorkspaceRoot(absolute: string): Promise<fs.Dirent[]> {
  const entries = await fs.promises.readdir(absolute, { withFileTypes: true })
  return entries.sort((left, right) => compareText(left.name, right.name))
}

async function readDirectory(absolute: string): Promise<fs.Dirent[]> {
  try {
    return await readWorkspaceRoot(absolute)
  } catch {
    // An unreadable subtree contributes no candidates; other readable branches
    // remain useful and completion is advisory.
    return []
  }
}

async function scanWorkspace(root: string): Promise<FileReferenceCandidate[]> {
  const indexed: FileReferenceCandidate[] = []
  const directories: Array<{ absolute: string; relative: string }> = [
    { absolute: root, relative: '' },
  ]
  for (
    let cursor = 0;
    cursor < directories.length && indexed.length < FILE_REFERENCE_MAX_ENTRIES;
    cursor += 1
  ) {
    const directory = directories[cursor]
    const entries =
      cursor === 0
        ? await readWorkspaceRoot(directory.absolute)
        : await readDirectory(directory.absolute)
    for (const entry of entries) {
      const relative =
        directory.relative === '' ? entry.name : `${directory.relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (EXCLUDED.has(entry.name)) continue
        indexed.push({ path: relative, kind: 'directory' })
        directories.push({ absolute: path.join(directory.absolute, entry.name), relative })
      } else if (entry.isFile()) {
        indexed.push({ path: relative, kind: 'file' })
      }
      if (indexed.length >= FILE_REFERENCE_MAX_ENTRIES) break
    }
  }
  return indexed
}

/** Paths under `root` ignored by git (tracked files are never reported). */
function gitIgnoredPaths(root: string, relativePaths: string[]): Promise<Set<string>> {
  if (relativePaths.length === 0) return Promise.resolve(new Set())
  return new Promise((resolve) => {
    let settled = false
    const done = (value: Set<string>) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    try {
      const child = spawn('git', ['-C', root, 'check-ignore', '--stdin', '-z'], {
        windowsHide: true,
      })
      let output = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        output += chunk
      })
      child.on('error', () => done(new Set()))
      child.on('close', () => {
        done(
          new Set(
            output
              .split('\0')
              .map((item) => item.replace(/\\/g, '/'))
              .filter(Boolean),
          ),
        )
      })
      child.stdin.end(`${relativePaths.join('\0')}\0`)
    } catch {
      done(new Set())
    }
  })
}

async function filterGitIgnored(
  root: string,
  candidates: FileReferenceCandidate[],
): Promise<FileReferenceCandidate[]> {
  if (candidates.length === 0) return candidates
  const ignored = await gitIgnoredPaths(
    root,
    candidates.map((candidate) => candidate.path),
  )
  if (ignored.size === 0) return candidates
  return candidates.filter((candidate) => !ignored.has(candidate.path))
}

async function indexFor(root: string, respectGitignore: boolean): Promise<FileReferenceCandidate[]> {
  // Keep separate index entries so toggling respectGitignore cannot reuse a
  // list produced under the other rule.
  const cacheKey = `${root}|gitignore=${respectGitignore ? '1' : '0'}`
  const cached = indexCache.get(cacheKey)
  if (cached && Date.now() - cached.builtAt < INDEX_TTL_MS) return cached.entries
  const building = indexBuilds.get(cacheKey)
  if (building) return building
  const promise = scanWorkspace(root)
    .then(async (scanned) => {
      const entries = respectGitignore ? await filterGitIgnored(root, scanned) : scanned
      indexCache.delete(cacheKey)
      indexCache.set(cacheKey, { entries, builtAt: Date.now() })
      while (indexCache.size > 32) {
        const oldest = indexCache.keys().next().value
        if (oldest === undefined || oldest === cacheKey) break
        indexCache.delete(oldest)
      }
      return entries
    })
    .finally(() => {
      indexBuilds.delete(cacheKey)
    })
  indexBuilds.set(cacheKey, promise)
  return promise
}

async function resolveDisplayDirectory(
  root: string,
  displayDirectory: string,
): Promise<string | undefined> {
  const absolute = path.resolve(root, displayDirectory === '' ? '.' : displayDirectory)
  const fromRoot = path.relative(root, absolute)
  if (fromRoot === '..' || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
    return undefined
  }
  let current = root
  for (const segment of fromRoot.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    try {
      const status = await fs.promises.lstat(current)
      if (status.isSymbolicLink() || !status.isDirectory()) return undefined
    } catch {
      return undefined
    }
  }
  return absolute
}

async function listDirectory(
  root: string,
  displayDirectory: string,
  fragment: string,
  respectGitignore: boolean,
): Promise<FileReferenceCandidate[]> {
  if (displayDirectory.split('/').some((segment) => EXCLUDED.has(segment))) return []
  const absolute = await resolveDisplayDirectory(root, displayDirectory)
  if (absolute === undefined) return []
  const entries = await readDirectory(absolute)
  const candidates: FileReferenceCandidate[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') && !fragment.startsWith('.')) continue
    if (entry.isDirectory()) {
      if (EXCLUDED.has(entry.name)) continue
      candidates.push({ path: `${displayDirectory}${entry.name}`, kind: 'directory' })
    } else if (entry.isFile()) {
      candidates.push({ path: `${displayDirectory}${entry.name}`, kind: 'file' })
    }
  }
  const visible = respectGitignore ? await filterGitIgnored(root, candidates) : candidates
  return rankCandidates(visible, fragment, FILE_REFERENCE_MAX_RESULTS)
}

function customFileSuggestions(
  root: string,
  query: string,
  command: string,
): Promise<FileReferenceCandidate[] | null> {
  return new Promise((resolve) => {
    try {
      exec(
        command,
        {
          cwd: root,
          encoding: 'utf8',
          timeout: 5_000,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, CLAUDE_FILE_SUGGESTION_QUERY: query },
        },
        (error, stdout) => {
          if (error) {
            resolve(null)
            return
          }
          const lines = String(stdout)
            .split(/\r?\n/)
            .map((line) => line.trim().replace(/\\/g, '/').replace(/^\.\//, ''))
            .filter(Boolean)
            .slice(0, FILE_REFERENCE_MAX_ENTRIES)
          const candidates: FileReferenceCandidate[] = []
          for (const relative of lines) {
            try {
              const stat = fs.statSync(path.join(root, relative))
              candidates.push({ path: relative, kind: stat.isDirectory() ? 'directory' : 'file' })
            } catch {
              candidates.push({ path: relative, kind: 'file' })
            }
          }
          resolve(rankCandidates(candidates, query.replace(/\\/g, '/'), FILE_REFERENCE_MAX_RESULTS))
        },
      )
    } catch {
      resolve(null)
    }
  })
}

function visibleForGlobalQuery(filePath: string, query: string): boolean {
  if (query.startsWith('.') || query.includes('/.')) return true
  return !filePath.split('/').some((segment) => segment.startsWith('.'))
}

function subsequenceScore(target: string, query: string): number | undefined {
  let targetIndex = 0
  let gap = 0
  for (const character of query) {
    const found = target.indexOf(character, targetIndex)
    if (found < 0) return undefined
    gap += found - targetIndex
    targetIndex = found + 1
  }
  return Math.max(0, 100 - gap)
}

function scoreCandidate(candidate: FileReferenceCandidate, query: string): number | undefined {
  if (query === '') return 0
  const filePath = candidate.path.toLowerCase()
  const name = filePath.slice(filePath.lastIndexOf('/') + 1)
  const needle = query.toLowerCase()
  const directoryBonus = candidate.kind === 'directory' ? 25 : 0
  if (name === needle) return 1_000 + directoryBonus
  if (name.startsWith(needle)) return 900 + directoryBonus
  if (name.includes(needle)) return 700 + directoryBonus
  if (filePath.includes(needle)) return 500 + directoryBonus
  const subsequence = subsequenceScore(filePath, needle)
  return subsequence === undefined ? undefined : 300 + subsequence + directoryBonus
}

function kindRank(kind: FileReferenceCandidate['kind']): number {
  return kind === 'directory' ? 0 : 1
}

function rankCandidates(
  candidates: readonly FileReferenceCandidate[],
  query: string,
  limit: number,
): FileReferenceCandidate[] {
  const ranked: Array<{ candidate: FileReferenceCandidate; score: number }> = []
  for (const candidate of candidates) {
    const score = scoreCandidate(candidate, query)
    if (score !== undefined) ranked.push({ candidate, score })
  }
  ranked.sort(
    (left, right) =>
      right.score - left.score ||
      kindRank(left.candidate.kind) - kindRank(right.candidate.kind) ||
      (query === '' ? 0 : left.candidate.path.length - right.candidate.path.length) ||
      compareText(left.candidate.path, right.candidate.path),
  )
  return ranked.slice(0, limit).map((entry) => entry.candidate)
}

/**
 * Lists `@file` candidates for one session working directory and the query
 * after `@` (or `@"`). Directories are returned without a trailing slash; the
 * composer appends it when accepting a directory and keeps the menu open.
 */
export async function listFileReferences(
  cwd: string,
  query: string,
  options: FileReferenceOptions = {},
): Promise<FileReferenceCandidate[]> {
  const root = await resolveRoot(cwd)
  if (!root) return []
  const normalized = (query ?? '').replace(/\\/g, '/')
  if (options.fileSuggestion?.type === 'command') {
    const custom = await customFileSuggestions(root, normalized, options.fileSuggestion.command)
    if (custom !== null) return custom
  }
  const respectGitignore = options.respectGitignore !== false
  const slash = normalized.lastIndexOf('/')
  if (normalized === '' || slash >= 0) {
    const directory = slash < 0 ? '' : normalized.slice(0, slash + 1)
    const fragment = slash < 0 ? '' : normalized.slice(slash + 1)
    return listDirectory(root, directory, fragment, respectGitignore)
  }
  const indexed = await indexFor(root, respectGitignore)
  return rankCandidates(
    indexed.filter((candidate) => visibleForGlobalQuery(candidate.path, normalized)),
    normalized,
    FILE_REFERENCE_MAX_RESULTS,
  )
}

/** Test-only escape hatch for isolating index caches between fixtures. */
export function clearFileReferenceIndexForTests(): void {
  indexCache.clear()
  indexBuilds.clear()
}
