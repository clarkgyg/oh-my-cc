// Host-level smoke test without Electron: exercises SessionManager against the
// real local Claude Code via the Agent SDK. Run with `pnpm exec tsx scripts/host-smoke.ts`.

import fs from 'node:fs'
import path from 'node:path'
import { SessionManager } from '../src/main/host/SessionManager'
import { resolveClaude } from '../src/main/host/claude'
import type { HostEvent, SessionDetail } from '../src/shared/types'

const root = process.cwd()
const dataDir = path.join(root, '.tmp', 'host-smoke-data')
const cwd = path.join(root, '.tmp', 'host-smoke-cwd')
fs.rmSync(dataDir, { recursive: true, force: true })
fs.mkdirSync(cwd, { recursive: true })
fs.writeFileSync(path.join(cwd, 'README.md'), '# smoke test\n')

const claude = await resolveClaude(null)
if (!claude.path) throw new Error(claude.error)
console.log('[smoke] claude', claude.version, claude.path)

const events: HostEvent[] = []
const manager = new SessionManager({
  dataDir,
  getClaudeExe: () => claude.path,
  broadcast: (event) => {
    events.push(event)
    if (event.type === 'session:upsert') {
      console.log('[summary]', event.session.status, event.session.title.slice(0, 40), 'mode=', event.session.permissionMode, 'model=', event.session.model)
    } else if (event.type === 'session:event') {
      const e = event.event
      if (e.kind === 'assistant') console.log('[assistant]', e.text.slice(0, 120))
      else if (e.kind === 'tool') console.log('[tool]', e.name, e.status, JSON.stringify(e.input).slice(0, 100))
      else if (e.kind === 'result') console.log('[result]', e.subtype, e.isError, e.durationMs, e.costUsd)
      else if (e.kind === 'error') console.log('[error]', e.message.slice(0, 300))
      else if (e.kind === 'user') console.log('[user]', e.text.slice(0, 80))
    } else if (event.type === 'session:permissions') {
      console.log('[permissions]', event.pending.map((p) => p.toolName))
    } else if (event.type === 'sessions') {
      console.log('[sessions]', event.sessions.length)
    }
  },
  notify: (kind, title, body) => console.log('[notify]', kind, title, body),
})

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForIdle(sessionId: string, timeoutMs = 90_000): Promise<SessionDetail> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const detail = await manager.getDetail(sessionId)
    const last = detail.events[detail.events.length - 1]
    if (detail.summary.status === 'idle' && last?.kind === 'result') return detail
    if (detail.summary.status === 'error') throw new Error('session entered error state: ' + JSON.stringify(detail.events.slice(-2)))
    if (detail.pendingPermissions.length > 0) {
      console.log('[smoke] approving pending permission(s)')
      for (const p of detail.pendingPermissions) {
        await manager.respondPermission(sessionId, p.id, p.toolName === 'ExitPlanMode' ? 'allow' : 'deny')
      }
    }
    await sleep(250)
  }
  throw new Error('timeout waiting for idle')
}

try {
  const initial = await manager.bootstrap()
  console.log('[smoke] bootstrap sessions', initial.length)

  const created = await manager.createSession({
    cwd,
    permissionMode: 'default',
    text: '请只回复四个字：主链路正常。不要调用任何工具。',
  })
  const id = created.summary.id
  console.log('[smoke] created', id, 'status', created.summary.status)
  let detail = await waitForIdle(id)
  const assistantText = detail.events.filter((e) => e.kind === 'assistant').map((e) => (e as any).text).join('')
  console.log('[smoke] first turn assistant=', JSON.stringify(assistantText), 'events=', detail.events.length, 'model=', detail.info.model, 'models=', detail.info.models?.length)
  if (!assistantText.includes('主链路正常')) throw new Error('unexpected assistant reply: ' + assistantText)
  if (detail.summary.status !== 'idle') throw new Error('not idle after first turn')

  // Second turn on the same live query.
  await manager.sendMessage(id, '请只回复：第二轮正常。不要调用任何工具。')
  detail = await waitForIdle(id)
  const assistantText2 = detail.events.filter((e) => e.kind === 'assistant').map((e) => (e as any).text).join('')
  console.log('[smoke] second turn events=', detail.events.length, 'assistant contains 第二轮正常=', assistantText2.includes('第二轮正常'))

  // Switch to plan mode through the SDK, then back.
  const actualPlan = await manager.setPermissionMode(id, 'plan')
  console.log('[smoke] setPermissionMode(plan) ->', actualPlan)
  const actualManual = await manager.setPermissionMode(id, 'default')
  console.log('[smoke] setPermissionMode(default) ->', actualManual)

  // Persistence + resume after a fresh manager instance (new process would do the same).
  manager.disposeAll()
  await sleep(500)
  const manager2 = new SessionManager({
    dataDir,
    getClaudeExe: () => claude.path,
    broadcast: (event) => {
      if (event.type === 'session:event' && event.event.kind === 'assistant') console.log('[resume assistant]', event.event.text.slice(0, 100))
    },
  })
  await manager2.bootstrap()
  const restored = await manager2.getDetail(id)
  console.log('[smoke] restored events=', restored.events.length, 'status=', restored.summary.status, 'title=', restored.summary.title)
  await manager2.sendMessage(id, '请只回复：恢复成功。不要调用任何工具。')
  const started = Date.now()
  let resumedOk = false
  while (Date.now() - started < 90_000) {
    const d = await manager2.getDetail(id)
    const last = d.events[d.events.length - 1]
    if (last?.kind === 'result' && d.summary.status === 'idle') {
      const text = d.events.filter((e) => e.kind === 'assistant').slice(-2).map((e) => (e as any).text).join('')
      console.log('[smoke] resumed reply=', JSON.stringify(text.slice(-120)))
      resumedOk = text.includes('恢复成功')
      break
    }
    if (d.summary.status === 'error') throw new Error('resume error: ' + JSON.stringify(d.events.slice(-2)))
    await sleep(250)
  }
  if (!resumedOk) throw new Error('resume reply not seen')
  manager2.disposeAll()
  console.log('[smoke] PASS')
} catch (error) {
  console.error('[smoke] FAIL', error)
  manager.disposeAll()
  process.exitCode = 1
}
