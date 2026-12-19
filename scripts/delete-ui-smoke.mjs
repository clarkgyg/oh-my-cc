// UI smoke for the session delete flow and branch visibility, driven through
// the app's own opt-in local CDP port. Uses an isolated OH_MY_CC_DATA_DIR and
// a non-Git working folder. Creates one real test session and deletes it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const port = process.env.OH_MY_CC_CDP_PORT || '9223'
const outDir = path.join(process.cwd(), '.tmp', 'ui-shots')
const dataDir = process.env.OH_MY_CC_DATA_DIR || path.join(process.cwd(), '.tmp', 'delete-ui-data')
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
async function waitFor(expression, timeoutMs = 60000, label = expression) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      if (await evaluate(`Boolean(${expression})`)) return
    } catch {
      // context can briefly disappear while the renderer reloads
    }
    await sleep(300)
  }
  throw new Error(`Timed out waiting for ${label}`)
}
function findTranscript(sessionId) {
  const projectsDir = path.join(os.homedir(), '.claude', 'projects')
  if (!fs.existsSync(projectsDir)) return null
  const stack = [projectsDir]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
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

await send('Runtime.enable')
await send('Page.enable')
await waitFor("document.querySelector('.new-session')", 30000, 'new session view')
await sleep(500)

const prompt = '请只回复：待删除测试。不要调用任何工具。'
await evaluate(`(() => {
  const ta = document.querySelector('.new-session .composer-input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, ${JSON.stringify(prompt)})
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`)
await sleep(200)
await evaluate("document.querySelector('.new-session .send-button').click()")
await waitFor("document.querySelector('.session-view')", 15000, 'session view')
await waitFor("document.querySelector('.result-row') && !document.querySelector('.header-status-running') && !document.querySelector('.header-status-awaiting_permission')", 90000, 'test turn finished')
await sleep(700)

const sessions = await evaluate('window.ohMyCc.listSessions()')
const target = [...sessions].filter((session) => (session.cwd || '').toLowerCase().endsWith('delete-ui-cwd')).sort((a, b) => b.updatedAt - a.updatedAt)[0]
if (!target) throw new Error('new test session not found in session list')
const sessionId = target.id
console.log('[delete-ui] session', sessionId, 'title=', target.title, 'cwd=', target.cwd)

const branchUi = await evaluate(`(() => ({
  headerBranchChips: document.querySelectorAll('.session-header .branch-chip').length,
  railBranchRows: [...document.querySelectorAll('.details-rail .rail-key')].filter((el) => el.textContent.includes('分支')).length,
  headerText: document.querySelector('.session-header')?.innerText ?? ''
}))()`)
console.log('[branch] non-Git session UI =', JSON.stringify(branchUi))
if (branchUi.headerBranchChips !== 0 || branchUi.railBranchRows !== 0) throw new Error('branch is still shown for a non-Git folder')
await shot('19-non-git-session-no-branch')

// Open the "..." menu on the active session and verify the Delete entry.
await evaluate("document.querySelector('.session-item.is-active .session-more').click()")
await waitFor("document.querySelector('.session-menu')", 5000, 'session menu')
await sleep(200)
await shot('20-session-menu-with-delete')
const menuItems = await evaluate("[...document.querySelectorAll('.session-menu button')].map((b) => b.innerText.trim())")
console.log('[delete-ui] menu items =', JSON.stringify(menuItems))
if (!menuItems.some((label) => label === '删除')) throw new Error('delete menu item missing')
await evaluate("document.querySelector('.session-menu .danger-menu-item').click()")
await waitFor("document.querySelector('.danger-modal')", 5000, 'delete confirmation')
await sleep(250)
await shot('21-delete-confirm')
console.log('--- delete confirmation ---')
console.log((await evaluate("document.querySelector('.danger-modal').innerText")).slice(0, 700))

const transcriptBefore = findTranscript(sessionId)
const appEventsBefore = path.join(dataDir, 'events', `${sessionId}.jsonl`)
console.log('[delete-ui] before: transcript=', Boolean(transcriptBefore), 'appEvents=', fs.existsSync(appEventsBefore))
if (!transcriptBefore) throw new Error('transcript not found before delete')

await evaluate("document.querySelector('.danger-modal .danger-button').click()")
await waitFor("!document.querySelector('.danger-modal')", 15000, 'delete confirmation closed')
await waitFor("document.querySelector('.new-session')", 15000, 'returned to new session view')
await sleep(800)
await shot('22-after-delete')

const after = await evaluate('window.ohMyCc.listSessions()')
const stillListed = after.some((session) => session.id === sessionId)
const transcriptAfter = findTranscript(sessionId)
const appEventsAfter = fs.existsSync(appEventsBefore)
const metaContains = fs.existsSync(path.join(dataDir, 'sessions.json')) && fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8').includes(sessionId)
console.log('[delete-ui] after: listed=', stillListed, 'transcript=', Boolean(transcriptAfter), 'appEvents=', appEventsAfter, 'metaContains=', metaContains)
if (stillListed) throw new Error('deleted session is still in listSessions')
if (transcriptAfter) throw new Error('Claude Code transcript still exists after delete')
if (appEventsAfter) throw new Error('app event log still exists after delete')
if (metaContains) throw new Error('app metadata still contains deleted session')
if (!(await evaluate("Boolean(document.querySelector('.new-session'))"))) throw new Error('did not return to new session view')

console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
console.log('[delete-ui] PASS')
ws.close()
