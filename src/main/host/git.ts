import { execFileSync } from 'node:child_process'

interface CacheEntry {
  branch: string | undefined
  checkedAt: number
}

const cache = new Map<string, CacheEntry>()
const CACHE_TTL_MS = 4_000

function runGit(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

/**
 * Returns the checked-out branch only when cwd is actually inside a Git work
 * tree and HEAD points at a named branch. Claude Code's session metadata can
 * contain a placeholder like "HEAD" for folders that were never initialized as
 * a repository; the UI must not show that as a branch.
 */
export function detectGitBranch(cwd: string | undefined): string | undefined {
  if (!cwd) return undefined
  const key = cwd.toLowerCase()
  const now = Date.now()
  const cached = cache.get(key)
  if (cached && now - cached.checkedAt < CACHE_TTL_MS) return cached.branch

  let branch: string | undefined
  if (runGit(cwd, ['rev-parse', '--is-inside-work-tree']) === 'true') {
    const name = runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (name && name !== 'HEAD') branch = name
  }

  cache.set(key, { branch, checkedAt: now })
  if (cache.size > 200) {
    for (const [cacheKey, entry] of cache) {
      if (now - entry.checkedAt > 60_000) cache.delete(cacheKey)
    }
  }
  return branch
}

export function clearGitBranchCache(): void {
  cache.clear()
}
