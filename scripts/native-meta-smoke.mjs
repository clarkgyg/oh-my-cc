// Verifies the migration to Claude Code-native session metadata and cost removal.
// Runs read-only against the real local Claude Code session list, using an
// isolated OH_MY_CC_DATA_DIR whose legacy sessions.json was copied from the
// app's real data before the migration. Does not send prompts or modify native
// session metadata.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const port = process.env.OH_MY_CC_CDP_PORT || '9223'
const dataDir = process.env.OH_MY_CC_DATA_DIR || path.join(process.cwd(), '.tmp', 'native-meta-data')
const outDir = path.join(process.cwd(), '.tmp', 'ui-shots')
const LEGACY_ID = '67a63fd3-a574-4497-b1bc-3f6d57158129'
const APP_ID = 'a944806b-df74-4564-afa2-6ab3fe4e9464'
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
const readMeta = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8'))

await send('Runtime.enable')
await send('Page.enable')
await waitFor("document.querySelector('.sidebar') && document.querySelectorAll('.session-item').length > 0", 30000, 'sidebar sessions')
await sleep(800)
// The isolated app shares Chromium localStorage with the real dev app. Save
// the user's workspace collapse state, expand groups needed by this test, and
// restore it before finishing.
const originalCollapsed = await evaluate("window.localStorage.getItem('oh-my-cc:collapsed-workspaces')")
await evaluate(`(() => {
  for (const button of document.querySelectorAll('.session-group .group-title[aria-expanded="false"]')) button.click()
  return true
})()`)
await waitFor(`document.querySelector('.session-item[data-session-id="${LEGACY_ID}"]') && document.querySelector('.session-item[data-session-id="${APP_ID}"]')`, 5000, 'real sessions visible after expanding workspaces')
await sleep(250)

// 1) Legacy sessions.json is reduced to app-only fallbacks; cost fields are gone.
const meta = readMeta()
console.log('[native] sessions.json keys per entry:')
for (const [id, entry] of Object.entries(meta)) console.log('  ', id.slice(0, 8), Object.keys(entry).join(','))
for (const entry of Object.values(meta)) {
  assert.equal('totalCostUsd' in entry, false, 'cost must be removed from sessions.json')
  assert.equal('lastPrompt' in entry, false, 'unused lastPrompt must be removed from sessions.json')
}
for (const id of [LEGACY_ID, APP_ID]) {
  const entry = meta[id]
  assert.ok(entry, `legacy metadata for ${id} must still exist as a bare fallback/cache record`)
  assert.equal(entry.customTitle, undefined, 'native customTitle must not be duplicated locally')
  assert.equal(entry.archived, undefined, 'native archive state must not be duplicated locally')
  assert.equal(entry.title, undefined, 'native title summary replaces the provisional local title')
  assert.equal(entry.requestedModel, undefined, 'legacy local requestedModel is superseded by the transcript')
  assert.equal(entry.permissionMode, undefined, 'legacy local permissionMode is superseded by the transcript')
  assert.equal(entry.model, undefined, 'legacy local model is superseded by the transcript')
}
console.log('[native] legacy local copies cleaned')

// 2) Host summaries are materialized from Claude Code's own data.
const sessions = await evaluate('window.ohMyCc.listSessions()')
const legacy = sessions.find((session) => session.id === LEGACY_ID)
const appSession = sessions.find((session) => session.id === APP_ID)
assert.ok(legacy && appSession, 'both real sessions should be listed')
for (const [label, session] of [['67a63fd3', legacy], ['a944806b', appSession]]) {
  console.log(`[native] ${label} summary:`, JSON.stringify({
    title: session.title,
    requestedModel: session.requestedModel,
    model: session.model,
    permissionMode: session.permissionMode,
    archived: session.archived,
    keys: Object.keys(session).sort().join(','),
  }))
  assert.equal(session.requestedModel, 'deepseek-v4-1-flash-261214[1m]')
  assert.equal(session.permissionMode, 'bypassPermissions')
  assert.equal('totalCostUsd' in session, false)
  assert.equal('costUsd' in session, false)
  assert.equal('lastPrompt' in session, false)
}
assert.equal(legacy.title, 'context7 MCP 全局安装')
assert.equal(appSession.title, '这是一条测试消息')
assert.equal(appSession.archived, false)

// 3) Selecting an untouched terminal session shows native title, model and mode.
await evaluate(`document.querySelector('.session-item[data-session-id="${LEGACY_ID}"] .session-main').click()`)
await waitFor("document.querySelector('.session-view')", 10000, 'session view')
await waitFor("document.querySelector('.session-heading')?.innerText.includes('context7 MCP 全局安装')", 10000, 'native title in header')
await waitFor("(() => { const t = document.querySelector('.session-view .model-trigger'); return t && t.innerText.includes('deepseek-v4-1-flash-261214'); })()", 20000, 'native requested model in model menu')
await waitFor("document.querySelector('.session-view .mode-trigger')?.innerText.includes('绕过权限')", 10000, 'native permission mode in mode menu')
const ui = await evaluate(`(() => ({
  heading: document.querySelector('.session-heading')?.innerText ?? '',
  modelTrigger: document.querySelector('.session-view .model-trigger')?.innerText ?? '',
  modeTrigger: document.querySelector('.session-view .mode-trigger')?.innerText ?? '',
  modeTriggers: document.querySelectorAll('.session-view .mode-trigger').length,
  costNodes: [...document.querySelectorAll('.event-result *')].filter((el) => /\\$\\d/.test(el.textContent ?? '')).length,
  resultRowText: [...document.querySelectorAll('.result-row')].slice(-3).map((el) => el.innerText),
}))()`)
console.log('[native] UI after selecting terminal session:', JSON.stringify(ui))
assert.equal(ui.costNodes, 0, 'timeline must not render a cost figure')
assert.equal(ui.resultRowText.some((line) => line.includes('$')), false, 'result rows must no longer include a price')
await shot('44-native-metadata-terminal-session')

// 4) Opening the app-created session strips costUsd from its old cached events.
const eventsFile = path.join(dataDir, 'events', `${APP_ID}.jsonl`)
const hadCostBefore = fs.existsSync(eventsFile) && fs.readFileSync(eventsFile, 'utf8').includes('costUsd')
await evaluate(`document.querySelector('.session-item[data-session-id="${APP_ID}"] .session-main').click()`)
await waitFor("document.querySelector('.session-heading')?.innerText === '这是一条测试消息'", 10000, 'second session view')
await sleep(700)
const hasCostAfter = fs.readFileSync(eventsFile, 'utf8').includes('costUsd')
console.log('[native] cached event costUsd before=', hadCostBefore, 'after=', hasCostAfter)
assert.equal(hasCostAfter, false, 'legacy event cache must be rewritten without costUsd')
const updatedAgain = readMeta()
assert.equal('totalCostUsd' in (updatedAgain[APP_ID] ?? {}), false)
await shot('45-native-metadata-app-session')

// Restore the user's own sidebar collapse state in the shared renderer profile.
await evaluate(`(() => { const value = ${JSON.stringify(originalCollapsed)}; if (value === null) window.localStorage.removeItem('oh-my-cc:collapsed-workspaces'); else window.localStorage.setItem('oh-my-cc:collapsed-workspaces', value); return true })()`)
console.log('[native] restored collapse state =', originalCollapsed)
console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
console.log('[native] PASS')
ws.close()
