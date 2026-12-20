// Host-level smoke for physical session deletion. Uses an isolated app data
// directory and creates (then deletes) one real Claude Code test session.
// Run with `pnpm exec tsx scripts/delete-smoke.ts`.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getSessionInfo, listSessions } from '@anthropic-ai/claude-agent-sdk'
import { SessionManager } from '../src/main/host/SessionManager'
import { resolveClaude } from '../src/main/host/claude'
import type { HostEvent } from '../src/shared/types'

const root = process.cwd()
const dataDir = path.join(root, '.tmp', 'delete-smoke-data')
const cwd = path.join(root, '.tmp', 'delete-smoke-cwd')
fs.rmSync(dataDir, { recursive: true, force: true })
fs.mkdirSync(cwd, { recursive: true })

const claude = await resolveClaude(null)
if (!claude.path) throw new Error(claude.error)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function findTranscript(sessionId: string): string | null {
  const projectsDir = path.join(os.homedir(), '.claude', 'projects')
  if (!fs.existsSync(projectsDir)) return null
  const stack = [projectsDir]
  while (stack.length > 0) {
    const dir = stack.pop() as string
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile() && entry.name === `${sessionId}.jsonl`) return full
    }
  }
  return null
}

let manager = new SessionManager({
  dataDir,
  getClaudeExe: () => claude.path,
  broadcast: (_event: HostEvent) => undefined,
})

try {
  await manager.bootstrap()
  const created = await manager.createSession({
    cwd,
    permissionMode: 'default',
    text: '请只回复两个字：待删。不要调用任何工具。',
  })
  const id = created.summary.id
  console.log('[delete] created', id)

  const started = Date.now()
  while (Date.now() - started < 90_000) {
    const detail = await manager.getDetail(id)
    if (detail.summary.status === 'idle' && detail.events.some((event) => event.kind === 'result')) break
    if (detail.summary.status === 'error') throw new Error('test session entered error state')
    await sleep(250)
  }
  await sleep(400)

  const transcript = findTranscript(id)
  const eventsFile = path.join(dataDir, 'events', `${id}.jsonl`)
  const metaFile = path.join(dataDir, 'sessions.json')
  console.log('[delete] before: transcript exists=', Boolean(transcript), 'events exists=', fs.existsSync(eventsFile))
  if (!transcript) throw new Error('Claude Code transcript was not found before delete')
  if (!fs.existsSync(eventsFile)) throw new Error('app event log was not found before delete')
  if (!fs.readFileSync(metaFile, 'utf8').includes(id)) throw new Error('meta does not contain session before delete')
  if (!(await getSessionInfo(id, { dir: cwd }))) throw new Error('SDK session info missing before delete')

  await manager.deleteSession(id)
  await sleep(500)

  const transcriptAfter = findTranscript(id)
  console.log('[delete] after: transcript exists=', Boolean(transcriptAfter), 'events exists=', fs.existsSync(eventsFile))
  if (transcriptAfter) throw new Error('Claude Code transcript still exists after delete')
  if (fs.existsSync(eventsFile)) throw new Error('app event log still exists after delete')
  if (fs.readFileSync(metaFile, 'utf8').includes(id)) throw new Error('meta still contains deleted session')
  if (await getSessionInfo(id, { dir: cwd })) throw new Error('SDK still reports deleted session')
  const sdkSessions = await listSessions({ dir: cwd, limit: 50 })
  if (sdkSessions.some((session) => session.sessionId === id)) throw new Error('listSessions still returns deleted session')
  const detailAfter = await manager.getDetail(id).then(() => 'exists').catch(() => 'missing')
  if (detailAfter !== 'missing') throw new Error('manager still serves deleted session detail')

  // A deleted session must not come back after a fresh manager reads the store.
  manager.disposeAll()
  manager = new SessionManager({ dataDir, getClaudeExe: () => claude.path, broadcast: () => undefined })
  await manager.bootstrap()
  if (manager.listSessions().some((session) => session.id === id)) throw new Error('deleted session returned after restart')

  console.log('[delete] PASS')
} catch (error) {
  console.error('[delete] FAIL', error)
  process.exitCode = 1
} finally {
  manager.disposeAll()
}
