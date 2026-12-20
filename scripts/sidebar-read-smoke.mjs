// UI smoke for sidebar session state indicators: running spinner -> green
// unread dot after a background completion -> gray read dot after selecting,
// including persistence of unread state across a renderer reload.
// Requires an isolated OH_MY_CC_DATA_DIR whose settings allow bypass mode and
// whose lastFolder/workspaces point at .tmp/sidebar-read-ui-cwd. Creates one
// real Claude Code test session; the caller removes it afterwards.

import fs from 'node:fs'
import path from 'node:path'

const port = process.env.OH_MY_CC_CDP_PORT || '9223'
const outDir = path.join(process.cwd(), '.tmp', 'ui-shots')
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
      // execution context can briefly disappear while the renderer reloads
    }
    await sleep(200)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const UNREAD_KEY = 'oh-my-cc:unread-sessions'
const indicatorExpr = (id) => `(() => {
  const item = document.querySelector('.session-item[data-session-id="${id}"]')
  if (!item) return null
  const indicator = item.querySelector('.session-state-indicator')
  return {
    classes: indicator?.className ?? '',
    title: indicator?.getAttribute('title') ?? '',
    hasSpinner: Boolean(item.querySelector('.session-state-spinner')),
    spinnerSpinning: Boolean(item.querySelector('.session-state-spinner.spin')),
    dot: indicator?.querySelector('.session-state-dot')?.className ?? '',
    active: item.classList.contains('is-active'),
  }
})()`

await send('Runtime.enable')
await send('Page.enable')
await waitFor("document.querySelector('.new-session')", 30000, 'new session view')
await sleep(400)
const originalUnread = await evaluate(`window.localStorage.getItem(${JSON.stringify(UNREAD_KEY)})`)
console.log('[read] original unread storage =', JSON.stringify(originalUnread))

// Choose bypass mode so the sleep command runs without another approval click.
await evaluate("document.querySelector('.new-session .mode-menu .mode-trigger').click()")
await waitFor("document.querySelector('.mode-popover')", 5000, 'mode menu')
await evaluate(`(() => {
  const row = [...document.querySelectorAll('.mode-popover .mode-option')].find((b) => b.querySelector('.mode-option-label')?.innerText.includes('绕过权限'))
  if (!row) throw new Error('bypass mode option missing')
  row.click()
  return true
})()`)
await waitFor("document.querySelector('.new-session .mode-trigger')?.innerText.includes('绕过权限')", 5000, 'bypass mode selected')

const prompt = '请用 Bash 工具运行命令 `sleep 6`。命令结束后只回复：完成。不要做别的事。'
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

// Find the new test session by its cwd.
let sessionId = null
for (let i = 0; i < 40; i += 1) {
  const list = await evaluate('window.ohMyCc.listSessions()')
  const hit = list.find((session) => (session.cwd || '').toLowerCase().endsWith('sidebar-read-ui-cwd'))
  if (hit) {
    sessionId = hit.id
    break
  }
  await sleep(150)
}
if (!sessionId) throw new Error('new test session not found')
console.log('[read] test session =', sessionId)
await waitFor(`document.querySelector('.session-item[data-session-id="${sessionId}"]')`, 10000, 'test session in sidebar')
await waitFor(`document.querySelector('.session-item[data-session-id="${sessionId}"] .session-state-indicator.status-running')`, 15000, 'running spinner')
const runningState = await evaluate(indicatorExpr(sessionId))
console.log('[read] running =', JSON.stringify(runningState))
if (!runningState.hasSpinner || !runningState.spinnerSpinning) throw new Error('running session does not show a spinning loader')
if (runningState.title !== '运行中') throw new Error(`running indicator title is ${runningState.title}`)
await shot('33-sidebar-running-spinner')

// Leave the running session (switch to new-session view) so its completion is
// a background completion.
await evaluate("document.querySelector('.new-session-button').click()")
await waitFor("document.querySelector('.new-session')", 5000, 'new session view while background runs')
await waitFor(`document.querySelector('.session-item[data-session-id="${sessionId}"] .session-state-indicator.status-running')`, 5000, 'spinner remains while viewing new session')
console.log('[read] left running session; waiting for background completion')

await waitFor(`(() => { const s = window.ohMyCc.listSessions ? null : null; return true })()`, 1000).catch(() => undefined)
let status = 'running'
const started = Date.now()
while (Date.now() - started < 90000) {
  status = await evaluate(`(async () => { const s = (await window.ohMyCc.listSessions()).find((x) => x.id === ${JSON.stringify(sessionId)}); return s?.status ?? 'missing' })()`)
  if (status === 'idle' || status === 'error') break
  await sleep(300)
}
console.log('[read] background session final status =', status)
if (status !== 'idle') throw new Error(`expected idle after background completion, got ${status}`)

await waitFor(`document.querySelector('.session-item[data-session-id="${sessionId}"] .session-state-dot.is-unread')`, 15000, 'green unread dot after background completion')
const unreadState = await evaluate(indicatorExpr(sessionId))
console.log('[read] unread =', JSON.stringify(unreadState))
if (!unreadState.dot.includes('is-unread')) throw new Error('expected unread dot class')
if (unreadState.title !== '已完成，未读') throw new Error(`unread indicator title is ${unreadState.title}`)
if (unreadState.active) throw new Error('background session should not be active')
const unreadStored = await evaluate(`window.localStorage.getItem(${JSON.stringify(UNREAD_KEY)})`)
console.log('[read] unread storage =', unreadStored)
if (!unreadStored || !unreadStored.includes(sessionId)) throw new Error('unread state not persisted locally')
await shot('34-sidebar-unread-dot')

// Unread state survives a renderer reload.
await evaluate('location.reload()').catch(() => undefined)
await sleep(1100)
await waitFor("document.querySelector('.sidebar')", 30000, 'sidebar after reload')
await waitFor(`document.querySelector('.session-item[data-session-id="${sessionId}"] .session-state-dot.is-unread')`, 20000, 'unread dot after reload')
console.log('[read] unread survived reload')
await shot('35-sidebar-unread-after-reload')

// Selecting the unread session marks it as read (gray dot).
await evaluate(`document.querySelector('.session-item[data-session-id="${sessionId}"] .session-main').click()`)
await waitFor("document.querySelector('.session-view')", 10000, 'session view selected')
await waitFor(`document.querySelector('.session-item[data-session-id="${sessionId}"] .session-state-dot.is-read')`, 10000, 'read dot after selecting')
const readState = await evaluate(indicatorExpr(sessionId))
console.log('[read] after selecting =', JSON.stringify(readState))
if (readState.title !== '已读') throw new Error(`read indicator title is ${readState.title}`)
if (readState.active !== true) throw new Error('selected session should be active')
const unreadStoredAfter = await evaluate(`window.localStorage.getItem(${JSON.stringify(UNREAD_KEY)})`)
console.log('[read] storage after select =', unreadStoredAfter)
if (unreadStoredAfter && unreadStoredAfter.includes(sessionId)) throw new Error('unread marker was not removed from storage after reading')
await shot('36-sidebar-read-dot')

// Read state also persists across reload.
await evaluate('location.reload()').catch(() => undefined)
await sleep(1100)
await waitFor(`document.querySelector('.session-item[data-session-id="${sessionId}"] .session-state-dot.is-read')`, 20000, 'read dot after second reload')
console.log('[read] read state survived reload')

// Clean this test session from both app data and Claude Code, and restore the
// previous unread localStorage value for the isolated profile.
await evaluate(`window.ohMyCc.deleteSession(${JSON.stringify(sessionId)})`)
await sleep(700)
await evaluate(`(() => { const value = ${JSON.stringify(originalUnread)}; if (value === null) window.localStorage.removeItem(${JSON.stringify(UNREAD_KEY)}); else window.localStorage.setItem(${JSON.stringify(UNREAD_KEY)}, value); return true })()`)
const listedAfter = await evaluate(`(async () => (await window.ohMyCc.listSessions()).some((s) => s.id === ${JSON.stringify(sessionId)}))()`)
console.log('[read] deleted test session still listed =', listedAfter)
if (listedAfter) throw new Error('test session was not removed')

console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
console.log('[read] PASS')
ws.close()
