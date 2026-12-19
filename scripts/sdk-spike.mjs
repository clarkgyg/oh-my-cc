// Step 0 spike: prove that the local Claude Code install can be driven through
// the official Agent SDK before we build the UI around it.
//
// Usage:
//   node scripts/sdk-spike.mjs              one-shot text turn
//   node scripts/sdk-spike.mjs --permissions  ask for a harmless write approval
//   node scripts/sdk-spike.mjs --streaming    keep one query alive for 2 turns
//
// The script deliberately logs raw event shapes to .tmp/spike-events.jsonl so
// the host event normalizer can be written against observed data.

import { query } from '@anthropic-ai/claude-agent-sdk'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

function findClaude() {
  if (process.env.OH_MY_CC_CLAUDE_EXE) return process.env.OH_MY_CC_CLAUDE_EXE
  const candidates = []
  try {
    const found = execFileSync('where.exe', ['claude'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    for (const shim of found.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
      if (shim.toLowerCase().endsWith('.exe')) candidates.push(shim)
      const dir = path.dirname(shim)
      candidates.push(
        path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
        path.join(dir, '..', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
      )
    }
  } catch {
    // Fall through to the native-installer location.
  }
  candidates.push(path.join(os.homedir(), '.local', 'bin', 'claude.exe'))
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0]
}

const CLAUDE_EXE = findClaude()

const cwd = path.resolve(process.env.OH_MY_CC_SPIKE_CWD || process.cwd())
const tmpDir = path.join(cwd, '.tmp')
fs.mkdirSync(tmpDir, { recursive: true })
const logPath = path.join(tmpDir, 'spike-events.jsonl')
fs.writeFileSync(logPath, '')

const args = new Set(process.argv.slice(2))
const mode = args.has('--permissions') ? 'permissions' : args.has('--streaming') ? 'streaming' : 'oneshot'

console.log(`[spike] mode=${mode} exe=${CLAUDE_EXE} exists=${fs.existsSync(CLAUDE_EXE)} cwd=${cwd}`)

const baseOptions = {
  cwd,
  pathToClaudeCodeExecutable: CLAUDE_EXE,
  includePartialMessages: true,
  settingSources: ['user', 'project', 'local'],
  permissionMode: 'default',
  stderr: (line) => console.error('[stderr]', line.trimEnd()),
}

function record(message) {
  fs.appendFileSync(logPath, JSON.stringify(message) + '\n')
  if (message.type === 'stream_event') {
    const ev = message.event
    if (ev.type === 'content_block_delta') {
      const d = ev.delta
      const piece = d.text ?? d.thinking ?? d.partial_json ?? ''
      if (piece) process.stdout.write(`[delta:${d.type}] ${String(piece).slice(0, 80)}\n`)
    }
    return
  }
  if (message.type === 'assistant') {
    const blocks = (message.message?.content ?? []).map((b) => {
      if (b.type === 'text') return { type: 'text', text: b.text.slice(0, 120) }
      if (b.type === 'thinking') return { type: 'thinking', len: (b.thinking || '').length }
      if (b.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, input: b.input }
      return { type: b.type }
    })
    console.log('[assistant]', message.uuid?.slice(0, 8), 'msgId=', message.message?.id?.slice(-8), JSON.stringify(blocks).slice(0, 500))
    return
  }
  if (message.type === 'user') {
    const content = message.message?.content
    if (typeof content === 'string') {
      console.log('[user]', JSON.stringify(content.slice(0, 120)))
    } else if (Array.isArray(content)) {
      console.log('[user]', JSON.stringify(content.map((b) => (b.type === 'tool_result' ? { type: b.type, tool_use_id: b.tool_use_id, is_error: b.is_error, len: typeof b.content === 'string' ? b.content.length : 'non-string' } : b.type))).slice(0, 400))
    }
    return
  }
  if (message.type === 'result') {
    console.log('[result]', JSON.stringify({ subtype: message.subtype, is_error: message.is_error, result: typeof message.result === 'string' ? message.result.slice(0, 200) : message.result, num_turns: message.num_turns, duration_ms: message.duration_ms, total_cost_usd: message.total_cost_usd, permission_denials: message.permission_denials }))
    return
  }
  if (message.type === 'system') {
    console.log('[system]', message.subtype, JSON.stringify(message).slice(0, 500))
    return
  }
  console.log('[other]', message.type, message.subtype ?? '', JSON.stringify(message).slice(0, 300))
}

async function runOneshot() {
  const q = query({ prompt: '请只回复四个字：链路正常。不要调用任何工具。', options: baseOptions })
  let sawResult = false
  for await (const message of q) {
    record(message)
    if (message.type === 'result') sawResult = true
  }
  console.log('[spike] oneshot finished, sawResult=', sawResult)
}

async function runPermissions() {
  // Ask for a write inside a temp scratch folder so the approval round-trip is
  // harmless. Manual mode should surface canUseTool before the write.
  const scratch = path.join(tmpDir, 'permission-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  let approved = false
  const options = {
    ...baseOptions,
    cwd: scratch,
    canUseTool: async (toolName, input, opts) => {
      console.log('[canUseTool]', toolName, JSON.stringify(input).slice(0, 500), 'suggestions=', JSON.stringify(opts.suggestions)?.slice(0, 300))
      if (toolName === 'Write' && !approved) {
        approved = true
        console.log('[canUseTool] allowing once')
        return { behavior: 'allow', updatedInput: input }
      }
      console.log('[canUseTool] denying')
      return { behavior: 'deny', message: '用户在 spike 中拒绝了这个操作' }
    },
  }
  const q = query({
    prompt: `请用 Write 工具在当前目录创建 hello.txt，内容为 "hello from oh-my-cc"。创建后只回复"已创建"。`,
    options,
  })
  for await (const message of q) {
    record(message)
    if (message.type === 'result') break
  }
  console.log('[spike] permissions finished, file exists=', fs.existsSync(path.join(scratch, 'hello.txt')))
}

async function runStreaming() {
  // Long-lived query with a push queue. This mirrors the host Session actor.
  const pending = []
  let wake = null
  let closed = false
  const input = {
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (pending.length) return Promise.resolve({ value: pending.shift(), done: false })
          if (closed) return Promise.resolve({ value: undefined, done: true })
          return new Promise((resolve) => { wake = resolve })
        },
        return() { closed = true; return Promise.resolve({ value: undefined, done: true }) },
      }
    },
  }
  function push(text) {
    const msg = { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }
    pending.push(msg)
    if (wake) { const w = wake; wake = null; w({ value: pending.shift(), done: false }) }
  }
  const q = query({ prompt: input, options: { ...baseOptions, includePartialMessages: false } })
  let sessionId = null
  let resolveResult
  let resultPromise = new Promise((r) => { resolveResult = r })

  const pump = (async () => {
    for await (const message of q) {
      record(message)
      if (message.type === 'system' && message.subtype === 'init') {
        sessionId = message.session_id
        console.log('[spike] sessionId=', sessionId)
      }
      if (message.type === 'result') resolveResult(message)
    }
  })()

  await new Promise((r) => setTimeout(r, 1500))
  push('请只回复：第一轮。不要调用工具。')
  await Promise.race([resultPromise, new Promise((r) => setTimeout(r, 60000))])
  console.log('[spike] first result done')
  resultPromise = new Promise((r) => { resolveResult = r })
  push('请只回复：第二轮。不要调用工具。')
  await Promise.race([resultPromise, new Promise((r) => setTimeout(r, 60000))])
  console.log('[spike] second result done')
  console.log('[spike] interrupt() test: ', typeof q.interrupt)
  closed = true
  q.close?.()
  if (wake) wake({ value: undefined, done: true })
  await Promise.race([pump, new Promise((r) => setTimeout(r, 5000))])
  console.log('[spike] streaming finished')
}

try {
  if (mode === 'permissions') await runPermissions()
  else if (mode === 'streaming') await runStreaming()
  else await runOneshot()
  console.log('[spike] log:', logPath)
} catch (error) {
  console.error('[spike] FAILED:', error)
  process.exitCode = 1
}
