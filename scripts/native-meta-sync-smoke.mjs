// Two-phase smoke for Claude Code-native metadata, run against an isolated
// OH_MY_CC_DATA_DIR whose workspace is .tmp/native-sync-cwd. It creates one
// real Claude Code test session, and removes it at the end of phase "pending".
//   NATIVE_TEST_PHASE=sync    -> create session; check native hints/pruning;
//                               rename via app and via SDK; archive via app and
//                               via SDK; set unsent model/mode selections.
//   NATIVE_TEST_PHASE=pending -> after restarting the app: check selections
//                               survive; clean up test session.
// Run with the app's opt-in local CDP port. Does not modify real sessions.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const phase = process.env.NATIVE_TEST_PHASE || 'sync'
const port = process.env.OH_MY_CC_CDP_PORT || '9223'
const dataDir = process.env.OH_MY_CC_DATA_DIR || path.join(process.cwd(), '.tmp', 'native-sync-data')
const cwdSuffix = 'native-sync-cwd'
const cwd = path.join(process.cwd(), '.tmp', cwdSuffix)
const outDir = path.join(process.cwd(), '.tmp', 'ui-shots')
const stateFile = path.join(process.cwd(), '.tmp', 'native-sync-state.json')
const COLLAPSE_KEY = 'oh-my-cc:collapsed-workspaces'
const LEGACY_ID = '67a63fd3-a574-4497-b1bc-3f6d57158129'
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = targets.find((target) => target.type === 'page' && target.url.includes('index.html'))
if (!page) throw new Error('renderer page not found')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})
let seq = 0
const pending = new Map()
const browserErrors = []
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id) {
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)))
    else waiter.resolve(message.result)
  } else if (message.method === 'Runtime.exceptionThrown') {
    browserErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
  } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    browserErrors.push(message.params.args.map((a) => a.value ?? a.description ?? '').join(' '))
  }
})
function send(method, params = {}) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result?.value
}
async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  const file = path.join(outDir, `${name}.png`)
  fs.writeFileSync(file, Buffer.from(data, 'base64'))
  console.log('[shot]', path.relative(process.cwd(), file))
}
async function waitFor(expression, timeoutMs = 30000, label = expression) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      if (await evaluate(`Boolean(${expression})`)) return
    } catch {
      // execution context can briefly disappear while the renderer reloads
    }
    await sleep(200)
  }
  throw new Error(`Timed out waiting for ${label}`)
}
function sdkJson(args, input) {
  const script = [
    "import * as sdk from '@anthropic-ai/claude-agent-sdk';",
    'const [action, id, dir, value] = JSON.parse(process.argv[1]);',
    'const options = dir ? { dir } : undefined;',
    "if (action === 'info') { const info = await sdk.getSessionInfo(id, options); console.log(JSON.stringify(info ?? null)); }",
    "if (action === 'rename') { await sdk.renameSession(id, value, options); const info = await sdk.getSessionInfo(id, options); console.log(JSON.stringify(info ?? null)); }",
    "if (action === 'archive') { await sdk.archiveSession(id, options); const info = await sdk.getSessionInfo(id, options); console.log(JSON.stringify(info ?? null)); }",
    "if (action === 'unarchive') { await sdk.unarchiveSession(id, options); const info = await sdk.getSessionInfo(id, options); console.log(JSON.stringify(info ?? null)); }",
  ].join(' ')
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(args), input ?? ''], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 30000,
  })
  return JSON.parse(out.trim().split(/\r?\n/).pop())
}
function findTranscript(sessionId) {
  const projectsDir = path.join(os.homedir(), '.claude', 'projects')
  if (!fs.existsSync(projectsDir)) return null
  for (const project of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    if (!project.isDirectory()) continue
    const candidate = path.join(projectsDir, project.name, `${sessionId}.jsonl`)
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}
const readMeta = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'))
const listSessions = () => evaluate('window.ohMyCc.listSessions()')

async function bootstrapAndWait(checkExpression, timeoutMs = 15000, label = 'host refresh') {
  await evaluate('window.ohMyCc.bootstrap()')
  await waitFor(checkExpression, timeoutMs, label)
  await sleep(300)
}

await send('Runtime.enable')
await send('Page.enable')
await waitFor("document.querySelector('.sidebar') && document.querySelectorAll('.session-item').length > 0", 30000, 'sidebar')
await sleep(600)
const originalCollapsed = await evaluate(`window.localStorage.getItem(${JSON.stringify(COLLAPSE_KEY)})`)
console.log('[sync] phase =', phase, '| collapse state saved')

if (phase === 'sync') {
  // Expand all collapsed groups so UI interactions are deterministic.
  await evaluate(`(() => { for (const b of document.querySelectorAll('.session-group .group-title[aria-expanded="false"]')) b.click(); return true })()`)
  await sleep(250)

  // Create a real test conversation in the isolated workspace.
  const prompt = '请只回复：元数据测试完成。不要调用任何工具。'
  await evaluate(`(() => {
    const ta = document.querySelector('.new-session .composer-input')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, ${JSON.stringify(prompt)})
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await sleep(250)
  await evaluate("document.querySelector('.new-session .send-button').click()")
  await waitFor("document.querySelector('.session-view')", 15000, 'new session view')
  await waitFor("document.querySelector('.result-row')", 90000, 'first turn finished')
  await sleep(700)

  const sessions = await listSessions()
  const created = sessions.find((session) => (session.cwd || '').toLowerCase() === cwd.toLowerCase())
  assert.ok(created, 'new test session must be listed')
  const id = created.id
  console.log('[sync] test session =', id)
  fs.writeFileSync(stateFile, JSON.stringify({ id, cwd }, null, 2), 'utf8')

  // Wait for the post-result native refresh to populate model/mode hints and
  // prune the pending local selections.
  let summary = created
  for (let i = 0; i < 50; i += 1) {
    summary = (await listSessions()).find((session) => session.id === id)
    if (summary?.requestedModel && summary?.permissionMode) break
    await sleep(200)
  }
  console.log('[sync] summary after native refresh =', JSON.stringify({
    title: summary.title,
    requestedModel: summary.requestedModel,
    model: summary.model,
    permissionMode: summary.permissionMode,
    archived: summary.archived,
  }))
  assert.equal(summary.requestedModel, 'deepseek-v4-1-flash-261214[1m]')
  assert.equal(summary.permissionMode, 'default')
  assert.equal('totalCostUsd' in summary, false)
  assert.equal('costUsd' in summary, false)

  const metaAfterTurn = readMeta()
  const entry = metaAfterTurn[id]
  console.log('[sync] sessions.json entry after first turn:', JSON.stringify(entry))
  assert.ok(entry)
  assert.deepEqual(Object.keys(entry).sort(), ['createdAt', 'cwd', 'id', 'started', 'updatedAt'])
  for (const key of ['requestedModel', 'requestedModelAt', 'permissionMode', 'permissionModeAt', 'title', 'customTitle', 'archived', 'totalCostUsd', 'lastPrompt']) {
    assert.equal(key in entry, false, `${key} should be pruned once Claude Code records it`)
  }

  // Check the first turn in the UI no longer shows a cost figure.
  const resultRows = await evaluate("[...document.querySelectorAll('.result-row')].map((el) => el.innerText)")
  console.log('[sync] result rows =', JSON.stringify(resultRows))
  assert.equal(resultRows.some((line) => line.includes('$')), false, 'result rows must not show a price')
  await shot('46-native-new-session-no-cost')

  // --- rename through the app: goes into Claude Code's transcript ---
  await evaluate(`window.ohMyCc.renameSession(${JSON.stringify(id)}, '应用改名')`)
  await waitFor(`document.querySelector('.session-item[data-session-id="${id}"] .session-title')?.innerText === '应用改名'`, 5000, 'app rename in sidebar')
  let info = sdkJson(['info', id, cwd])
  console.log('[sync] SDK info after app rename:', JSON.stringify({ customTitle: info?.customTitle, archived: info?.archived }))
  assert.equal(info?.customTitle, '应用改名')
  assert.equal('customTitle' in readMeta()[id], false, 'successful rename must not create a local customTitle copy')
  const transcriptAfterAppRename = fs.readFileSync(findTranscript(id), 'utf8')
  assert.ok(transcriptAfterAppRename.includes('"type":"custom-title"') && transcriptAfterAppRename.includes('"customTitle":"应用改名"'))

  // --- rename from the "terminal" (SDK directly): app must show the native value ---
  sdkJson(['rename', id, cwd, '终端改名'])
  await bootstrapAndWait(`document.querySelector('.session-item[data-session-id="${id}"] .session-title')?.innerText === '终端改名'`, 15000, 'terminal rename reflected')
  console.log('[sync] terminal rename reflected; sessions.json has customTitle =', 'customTitle' in readMeta()[id])
  assert.equal('customTitle' in readMeta()[id], false)
  await shot('47-native-terminal-rename')

  // --- archive through the app: goes into Claude Code's archive record ---
  await evaluate(`window.ohMyCc.setArchived(${JSON.stringify(id)}, true)`)
  await waitFor(`!document.querySelector('.session-item[data-session-id="${id}"]')`, 5000, 'app archive hides session')
  info = sdkJson(['info', id, cwd])
  console.log('[sync] SDK info after app archive:', JSON.stringify({ customTitle: info?.customTitle, archived: info?.archived }))
  assert.equal(info?.archived, true)
  assert.equal('archived' in readMeta()[id], false, 'successful archive must not create a local archived copy')
  assert.equal((await listSessions()).find((s) => s.id === id)?.archived, true)

  // --- unarchive from the "terminal": app must show it again ---
  sdkJson(['unarchive', id, cwd])
  await bootstrapAndWait(`document.querySelector('.session-item[data-session-id="${id}"]')`, 15000, 'terminal unarchive reflected')
  assert.equal((await listSessions()).find((s) => s.id === id)?.archived, false)
  assert.equal('archived' in readMeta()[id], false)

  // --- archive from the "terminal": app must hide it without a local copy ---
  sdkJson(['archive', id, cwd])
  await bootstrapAndWait(`!document.querySelector('.session-item[data-session-id="${id}"]')`, 15000, 'terminal archive reflected')
  assert.equal((await listSessions()).find((s) => s.id === id)?.archived, true)
  assert.equal('archived' in readMeta()[id], false)

  // --- restore through the app: native unarchive ---
  await evaluate(`window.ohMyCc.setArchived(${JSON.stringify(id)}, false)`)
  await waitFor(`document.querySelector('.session-item[data-session-id="${id}"]')`, 5000, 'app restore shows session')
  info = sdkJson(['info', id, cwd])
  assert.equal(info?.archived, false)
  assert.equal('archived' in readMeta()[id], false)
  console.log('[sync] both app<->terminal rename/archive directions passed')

  // --- pending model/mode choices (not yet sent) must remain app-local ---
  await evaluate(`document.querySelector('.session-item[data-session-id="${id}"] .session-main').click()`)
  await waitFor("document.querySelector('.session-view')", 10000, 'test session view')
  await evaluate(`window.ohMyCc.setModel(${JSON.stringify(id)}, 'haiku')`)
  await evaluate(`window.ohMyCc.setPermissionMode(${JSON.stringify(id)}, 'plan')`)
  await sleep(600)
  summary = (await listSessions()).find((s) => s.id === id)
  console.log('[sync] live summary after pending choices:', JSON.stringify({ requestedModel: summary.requestedModel, permissionMode: summary.permissionMode }))
  assert.equal(summary.requestedModel, 'haiku')
  assert.equal(summary.permissionMode, 'plan')
  const pendingEntry = readMeta()[id]
  console.log('[sync] persisted pending selections:', JSON.stringify(pendingEntry))
  assert.equal(pendingEntry.requestedModel, 'haiku')
  assert.equal(typeof pendingEntry.requestedModelAt, 'number')
  assert.equal(pendingEntry.permissionMode, 'plan')
  assert.equal(typeof pendingEntry.permissionModeAt, 'number')
  // Native transcript still has the old values; nothing was sent.
  const infoAfterChoices = sdkJson(['info', id, cwd])
  console.log('[sync] SDK info before any new turn:', JSON.stringify({ customTitle: infoAfterChoices?.customTitle, archived: infoAfterChoices?.archived }))
  await shot('48-native-pending-selections')
  await evaluate(`(() => { const value = ${JSON.stringify(originalCollapsed)}; if (value === null) localStorage.removeItem(${JSON.stringify(COLLAPSE_KEY)}); else localStorage.setItem(${JSON.stringify(COLLAPSE_KEY)}, value); return true })()`)
  console.log('[sync] phase sync DONE; restart the app keeping the same data dir')
} else if (phase === 'pending') {
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  const { id } = state
  // After a cold start, pending local model/mode must still beat older native hints.
  let summary = null
  for (let i = 0; i < 60; i += 1) {
    summary = (await listSessions()).find((s) => s.id === id)
    if (summary?.requestedModel === 'haiku' && summary?.permissionMode === 'plan') break
    await sleep(250)
  }
  console.log('[pending] cold-start summary:', JSON.stringify({
    title: summary?.title,
    requestedModel: summary?.requestedModel,
    permissionMode: summary?.permissionMode,
    model: summary?.model,
  }))
  assert.equal(summary?.requestedModel, 'haiku', 'unsent model selection must survive restart')
  assert.equal(summary?.permissionMode, 'plan', 'unsent permission mode must survive restart')
  const entry = readMeta()[id]
  assert.equal(entry.requestedModel, 'haiku')
  assert.equal(entry.permissionMode, 'plan')
  // Native SDK record still has no knowledge of the unsent choices.
  const info = sdkJson(['info', id, cwd])
  assert.equal(info?.customTitle, '终端改名')
  assert.equal(info?.archived, false)

  // Show the session and confirm menus display pending choices.
  await evaluate(`(() => { for (const b of document.querySelectorAll('.session-group .group-title[aria-expanded="false"]')) b.click(); return true })()`)
  await waitFor(`document.querySelector('.session-item[data-session-id="${id}"]')`, 5000, 'test session visible after restart')
  await evaluate(`document.querySelector('.session-item[data-session-id="${id}"] .session-main').click()`)
  await waitFor("document.querySelector('.session-view .mode-trigger')?.innerText.includes('计划模式')", 10000, 'pending plan mode shown')
  await waitFor("document.querySelector('.session-view .model-trigger')?.innerText.length > 0", 20000, 'model catalog loaded')
  const label = await evaluate("document.querySelector('.session-view .model-trigger')?.innerText ?? ''")
  console.log('[pending] model trigger =', JSON.stringify(label))
  assert.ok(label.includes('deepseek-v4-1-flash-261214'), 'pending haiku choice should resolve to its display name')
  await shot('49-native-pending-after-restart')

  // Cleanup: delete the test session through the app (physical removal) and
  // restore the user's collapse state.
  const deleted = await evaluate(`window.ohMyCc.deleteSession(${JSON.stringify(id)})`)
  await sleep(800)
  const listed = (await listSessions()).some((s) => s.id === id)
  assert.equal(listed, false, 'test session must be removed')
  assert.equal(findTranscript(id), null, 'test transcript must be removed')
  assert.equal(id in readMeta(), false, 'test metadata must be removed')
  await evaluate(`(() => { const value = ${JSON.stringify(originalCollapsed)}; if (value === null) localStorage.removeItem(${JSON.stringify(COLLAPSE_KEY)}); else localStorage.setItem(${JSON.stringify(COLLAPSE_KEY)}, value); return true })()`)
  console.log('[pending] test session cleaned up')
} else {
  throw new Error(`unknown NATIVE_TEST_PHASE: ${phase}`)
}

console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
console.log('[sync] PASS', phase)
ws.close()
