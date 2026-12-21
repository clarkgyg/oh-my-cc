import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  ClaudeWorktreeSettings,
  CreateSessionWorktreeInput,
  GitRemoteInfo,
  GitWorkspaceInfo,
} from '../../shared/types'
import { logDebug, logInfo, logWarn } from './logger'

interface CacheEntry {
  branch: string | undefined
  checkedAt: number
  pending?: Promise<string | undefined>
}

const cache = new Map<string, CacheEntry>()
const CACHE_TTL_MS = 4_000
const WORKTREE_POOL = path.join('.agents', 'worktrees')

interface GitResult {
  ok: boolean
  stdout: string
  stderr: string
  status: number | null
}

function runGitResult(cwd: string, args: string[], timeout = 8_000): Promise<GitResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        'git',
        ['-C', cwd, ...args],
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
          maxBuffer: 32 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          const out = typeof stdout === 'string' ? stdout.trim() : ''
          const err = typeof stderr === 'string' ? stderr.trim() : ''
          const failure = error instanceof Error ? error.message : ''
          const code = error ? (error as { code?: unknown }).code : 0
          if (error) {
            const killed = (error as { killed?: boolean }).killed === true || code === 'ETIMEDOUT'
            const fields = {
              cwd,
              args: args.slice(0, 3),
              timeoutMs: timeout,
              status: typeof code === 'number' ? code : null,
              detail: (err || failure).slice(0, 300),
            }
            if (killed) logWarn('git', 'git command timed out', fields)
            else logDebug('git', 'git command failed', fields)
          }
          resolve({
            ok: !error,
            stdout: out,
            stderr: err || failure,
            status: typeof code === 'number' ? code : null,
          })
        },
      )
    } catch (error) {
      logDebug('git', 'failed to launch git', {
        cwd,
        args: args.slice(0, 3),
        error: error instanceof Error ? error.message : String(error),
      })
      resolve({
        ok: false,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        status: null,
      })
    }
  })
}

async function gitOutput(cwd: string, args: string[], timeout = 8_000): Promise<string | null> {
  const result = await runGitResult(cwd, args, timeout)
  return result.ok ? result.stdout : null
}

/**
 * Returns the checked-out branch only when cwd is actually inside a Git work
 * tree and HEAD points at a named branch. Claude Code's session metadata can
 * contain a placeholder like "HEAD" for folders that were never initialized as
 * a repository; the UI must not show that as a branch.
 */
export async function detectGitBranch(cwd: string | undefined): Promise<string | undefined> {
  if (!cwd) return undefined
  const key = cwd.toLowerCase()
  const now = Date.now()
  const cached = cache.get(key)
  if (cached && now - cached.checkedAt < CACHE_TTL_MS) return cached.branch
  if (cached?.pending) return cached.pending
  const pending = (async () => {
    let branch: string | undefined
    if ((await gitOutput(cwd, ['rev-parse', '--is-inside-work-tree'], 3_000)) === 'true') {
      const name = await gitOutput(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], 3_000)
      if (name && name !== 'HEAD') branch = name
    }
    cache.set(key, { branch, checkedAt: Date.now() })
    logDebug('git', 'branch probe', { cwd, branch: branch ?? null })
    return branch
  })()
  cache.set(key, { branch: cached?.branch, checkedAt: cached?.checkedAt ?? 0, pending })
  try {
    return await pending
  } finally {
    const current = cache.get(key)
    if (current?.pending === pending) delete current.pending
  }
}

export function clearGitBranchCache(): void {
  cache.clear()
}

/** A safe display label such as `owner/repo`, stripped of credentials. */
export function gitRepositoryLabel(url: string): string {
  const value = url.trim().replace(/\.git$/i, '')
  const scp = /^[^@\s/]+@[^:\s/]+:(.+)$/.exec(value)
  if (scp) return scp[1].replace(/^\/+/, '').replace(/\\/g, '/')
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'file:') return parsed.pathname.replace(/^\/+/, '')
    const pathname = decodeURIComponent(parsed.pathname).replace(/^\/+/, '')
    if (pathname) return pathname.replace(/\\/g, '/')
  } catch {
    // Not a URL (for example a local path remote); fall through.
  }
  const normalized = value.replace(/\\/g, '/')
  const lastSlash = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf(':'))
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) || normalized : normalized
}

async function remoteInfo(root: string, name: string): Promise<GitRemoteInfo> {
  const [url, listed] = await Promise.all([
    gitOutput(root, ['remote', 'get-url', name], 4_000),
    gitOutput(root, ['for-each-ref', '--format=%(refname:short)', `refs/remotes/${name}`]),
  ])
  const branches = [
    ...new Set(
      (listed ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith(`${name}/`))
        .map((line) => line.slice(name.length + 1))
        .filter((branch) => branch && branch !== 'HEAD'),
    ),
  ].sort((a, b) => a.localeCompare(b))
  return { name, url: url ?? '', repository: gitRepositoryLabel(url ?? ''), branches }
}

/** Read the Git state used by the New Session branch/worktree controls. */
export async function getGitWorkspaceInfo(cwd: string): Promise<GitWorkspaceInfo> {
  const empty: GitWorkspaceInfo = { isGit: false, localBranches: [], remotes: [] }
  if (!cwd) return empty
  try {
    if (!fs.statSync(cwd).isDirectory()) return empty
  } catch {
    return empty
  }
  const inside = await runGitResult(cwd, ['rev-parse', '--is-inside-work-tree'], 4_000)
  if (!inside.ok || inside.stdout !== 'true') {
    logDebug('git', 'workspace probe', { cwd, isGit: false })
    return empty
  }
  const rootRaw = await gitOutput(cwd, ['rev-parse', '--show-toplevel'], 4_000)
  if (!rootRaw) {
    logDebug('git', 'workspace probe', { cwd, isGit: false })
    return empty
  }
  const root = path.resolve(rootRaw)
  const branch = (await gitOutput(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 4_000)) ?? undefined
  const commit = (await gitOutput(cwd, ['rev-parse', '--short', 'HEAD'], 4_000)) ?? undefined
  const localRaw = (await gitOutput(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])) ?? ''
  const localBranches = [...new Set(localRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))]
  const remoteNames = ((await gitOutput(root, ['remote'], 4_000)) ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const remotes = (await Promise.all(remoteNames.map((name) => remoteInfo(root, name)))).sort((a, b) => {
    if (a.name === 'origin' && b.name !== 'origin') return -1
    if (b.name === 'origin' && a.name !== 'origin') return 1
    return a.name.localeCompare(b.name)
  })
  logDebug('git', 'workspace probe', {
    cwd,
    isGit: true,
    root,
    branch: branch ?? null,
    detached: !branch,
    localBranches: localBranches.length,
    remotes: remotes.length,
  })
  return {
    isGit: true,
    root,
    ...(branch ? { currentBranch: branch } : { detached: true }),
    ...(commit ? { commit } : {}),
    localBranches,
    remotes,
  }
}

export interface CreatedWorktree {
  cwd: string
  branch: string
  base: string
}

/**
 * Translate local Claude Code `worktree.baseRef` into a base the UI can show
 * in the branch picker: `fresh` prefers origin's main/master branch (clean
 * tree), `head` uses the current local branch/HEAD.
 */
export function resolveWorktreeDefaultBase(
  info: GitWorkspaceInfo,
  baseRef?: 'fresh' | 'head',
): string {
  const current = info.currentBranch ?? 'HEAD'
  if (baseRef === 'head') return current
  const remotes = [...info.remotes].sort((left, right) => {
    const leftOrigin = left.name === 'origin' ? 0 : 1
    const rightOrigin = right.name === 'origin' ? 0 : 1
    return leftOrigin - rightOrigin
  })
  for (const remote of remotes) {
    for (const candidate of ['main', 'master']) {
      if (remote.branches.includes(candidate)) return `${remote.name}/${candidate}`
    }
  }
  for (const remote of remotes) {
    if (remote.branches.length > 0) return `${remote.name}/${remote.branches[0]}`
  }
  return current
}

async function validateNewBranch(root: string, branch: string): Promise<void> {
  if (
    !branch ||
    branch.startsWith('-') ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.endsWith('.') ||
    branch.endsWith('.lock') ||
    branch.includes('\\') ||
    branch.includes('..') ||
    branch.includes('@{') ||
    branch.includes('//') ||
    /\s/.test(branch) ||
    /[\u0000-\u001f~^:?*[]/.test(branch)
  ) {
    throw new Error(`分支名称「${branch}」不符合 Git 命名规则。`)
  }
  const checked = await runGitResult(root, ['check-ref-format', '--branch', branch], 4_000)
  if (!checked.ok) throw new Error(`分支名称「${branch}」不符合 Git 命名规则。`)
  const exists = await runGitResult(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], 4_000)
  if (exists.ok) throw new Error(`分支「${branch}」已存在，请换一个名称。`)
}

/**
 * Create a new branch and a linked worktree for a new Session. The worktree
 * pool lives under `.agents/worktrees` inside the selected repository and
 * carries a self-ignoring `.gitignore`, mirroring DSH's layout. The returned
 * directory becomes the new Session's working directory.
 */
export async function createSessionWorktree(
  cwd: string,
  request: CreateSessionWorktreeInput,
  sessionId: string,
  claudeWorktree?: ClaudeWorktreeSettings | null,
): Promise<CreatedWorktree> {
  const info = await getGitWorkspaceInfo(cwd)
  if (!info.isGit || !info.root) {
    throw new Error('所选工作区不是 Git 仓库，无法新建工作树。')
  }
  const root = info.root
  const base = (request.base || info.currentBranch || 'HEAD').trim()
  let baseRef: string | undefined
  if (base === 'HEAD') baseRef = 'HEAD'
  else if (info.localBranches.includes(base)) baseRef = `refs/heads/${base}`
  else {
    for (const remote of info.remotes) {
      if (remote.branches.some((branch) => `${remote.name}/${branch}` === base)) {
        baseRef = `refs/remotes/${base}`
        break
      }
    }
  }
  if (!baseRef) throw new Error(`基础分支「${base}」不存在，请重新选择。`)

  const branch =
    request.branch?.trim() ||
    `oh-my-cc-${sessionId.slice(0, 8).toLowerCase()}-${randomBytes(2).toString('hex')}`
  await validateNewBranch(root, branch)

  const pool = path.join(root, WORKTREE_POOL)
  const destination = path.resolve(pool, ...branch.split('/'))
  const relative = path.relative(pool, destination)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('分支名称对应的创建工作树目录无效。')
  }
  if (fs.existsSync(destination)) {
    throw new Error(`工作树目录已存在：${destination}`)
  }

  try {
    fs.mkdirSync(pool, { recursive: true })
    const ignorePath = path.join(pool, '.gitignore')
    if (!fs.existsSync(ignorePath)) fs.writeFileSync(ignorePath, '*\n', { flag: 'wx' })
    fs.mkdirSync(path.dirname(destination), { recursive: true })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`无法准备 worktree 目录：${reason}`)
  }

  const added = await runGitResult(
    root,
    ['worktree', 'add', '-b', branch, destination, baseRef],
    60_000,
  )
  if (!added.ok) {
    const detail =
      added.stderr
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(-1)[0] || 'git worktree add 执行失败。'
    logWarn('git', 'failed to create a worktree', {
      root,
      base: baseRef,
      branch,
      detail: detail.slice(0, 300),
    })
    throw new Error(`创建工作树失败：${detail}`)
  }

  const sparsePaths = claudeWorktree?.sparsePaths ?? []
  if (sparsePaths.length > 0) {
    const sparse = await runGitResult(
      destination,
      ['sparse-checkout', 'set', '--cone', ...sparsePaths],
      30_000,
    )
    if (!sparse.ok) {
      logWarn('git', 'failed to apply local Claude sparsePaths to the new worktree', {
        destination,
        sparsePaths: sparsePaths.length,
        detail: (sparse.stderr || sparse.stdout).slice(0, 300),
      })
    }
  }

  for (const raw of claudeWorktree?.symlinkDirectories ?? []) {
    const relative = raw.trim().replace(/\\/g, '/')
    if (!relative || path.isAbsolute(relative)) continue
    const resolvedRelative = path.resolve(root, relative)
    const inside = path.relative(root, resolvedRelative)
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) continue
    const source = path.join(root, inside)
    const target = path.join(destination, inside)
    try {
      if (!fs.statSync(source).isDirectory() || fs.existsSync(target)) continue
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      logWarn('git', 'failed to symlink a directory configured by local Claude worktree settings', {
        relative,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  clearGitBranchCache()
  logInfo('git', 'worktree created', { root, branch, base: baseRef, cwd: destination })
  return { cwd: destination, branch, base }
}
