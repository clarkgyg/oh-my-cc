import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const MAX_FILES = 5000
const MAX_SCANNED = 30000
const MAX_SCAN_MS = 2500
const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'out',
  'dist',
  'build',
  'release',
  '.tmp',
  '.next',
  '.nuxt',
  '.cache',
  'coverage',
  '.turbo',
  '.idea',
  '.vscode',
  '__pycache__',
])

function toProjectPath(root: string, file: string): string | null {
  const relative = path.relative(root, file)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
  return relative.replace(/\\/g, '/')
}

function listWithGit(root: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 8000,
          maxBuffer: 32 * 1024 * 1024,
        },
        async (error, stdout) => {
          if (error) {
            resolve(null)
            return
          }
          const seen = new Set<string>()
          const files: string[] = []
          for (const raw of stdout.split('\0')) {
            if (!raw) continue
            const relative = raw.replace(/\\/g, '/')
            if (seen.has(relative)) continue
            seen.add(relative)
            // Cached entries can reference files that were deleted from disk since.
            try {
              if (!(await fs.promises.stat(path.join(root, ...relative.split('/')))).isFile()) continue
            } catch {
              continue
            }
            files.push(relative)
            if (files.length >= MAX_FILES) break
          }
          resolve(files)
        },
      )
    } catch {
      resolve(null)
    }
  })
}

async function listByWalking(root: string): Promise<string[]> {
  const files: string[] = []
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]
  const startedAt = Date.now()
  let scanned = 0
  while (stack.length > 0 && files.length < MAX_FILES && scanned < MAX_SCANNED) {
    if (Date.now() - startedAt > MAX_SCAN_MS) break
    const { dir, depth } = stack.pop() as { dir: string; depth: number }
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      scanned += 1
      if (scanned > MAX_SCANNED) break
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (depth < 12 && !EXCLUDED_DIRS.has(entry.name)) stack.push({ dir: full, depth: depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      const relative = toProjectPath(root, full)
      if (relative) files.push(relative)
      if (files.length >= MAX_FILES) break
    }
  }
  return files
}

/**
 * Lists files inside a workspace for the composer's `@` picker. In a Git
 * worktree this uses Git itself so tracked + untracked-not-ignored files match
 * the CLI's notion of the workspace; otherwise a bounded directory walk with
 * common build/dependency folders excluded is used.
 */
export async function listWorkspaceFiles(cwd: string): Promise<string[]> {
  const raw = cwd?.trim()
  if (!raw) return []
  let root: string
  try {
    root = await fs.promises.realpath(path.resolve(raw))
    if (!(await fs.promises.stat(root)).isDirectory()) return []
  } catch {
    return []
  }
  const files = (await listWithGit(root)) ?? (await listByWalking(root))
  return [...new Set(files)].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
}
