// UI smoke for collapsible sidebar workspaces. Runs read-only against the local
// session list via the app's opt-in local CDP port. Saves/restores the app's
// collapsed-workspaces localStorage value so the real profile is left intact.

import fs from 'node:fs'
import path from 'node:path'

const port = process.env.OH_MY_CC_CDP_PORT || '9223'
const outDir = path.join(process.cwd(), '.tmp', 'ui-shots')
const KEY = 'oh-my-cc:collapsed-workspaces'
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
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${label}`)
}
const groupStateExpr = (title) => `(() => {
  const group = [...document.querySelectorAll('.session-group')].find((g) => (g.querySelector('.group-title')?.getAttribute('title') ?? '') === ${JSON.stringify(title)})
  if (!group) return null
  const button = group.querySelector('.group-title')
  const iconClass = button?.querySelector('svg')?.getAttribute('class') ?? ''
  return {
    title: ${JSON.stringify(title)},
    expanded: button?.getAttribute('aria-expanded'),
    icon: iconClass.includes('folder-open') ? 'open' : (iconClass.includes('folder') ? 'closed' : 'unknown'),
    sessionCount: group.querySelectorAll('.session-item').length,
    sessions: [...group.querySelectorAll('.session-title')].map((el) => el.innerText),
    controls: button?.getAttribute('aria-controls') ?? null,
    listCount: group.querySelectorAll('.session-group-list').length,
  }
})()`

await send('Runtime.enable')
await send('Page.enable')
await waitFor("document.querySelector('.sidebar') && document.querySelectorAll('.session-group').length > 0", 30000, 'sidebar groups')
await sleep(500)

const original = await evaluate(`window.localStorage.getItem(${JSON.stringify(KEY)})`)
console.log('[collapse] original storage value =', JSON.stringify(original))
const targetTitle = await evaluate(`(() => {
  const groups = [...document.querySelectorAll('.session-group')]
  const projects = groups.find((g) => (g.querySelector('.group-title')?.innerText ?? '').includes('Projects'))
  const chosen = projects ?? groups.find((g) => g.querySelectorAll('.session-item').length > 0) ?? groups[0]
  return chosen?.querySelector('.group-title')?.getAttribute('title') ?? ''
})()`)
if (!targetTitle) throw new Error('no workspace group available')
console.log('[collapse] target workspace =', JSON.stringify(targetTitle))
let state = await evaluate(groupStateExpr(targetTitle))
console.log('[collapse] initial =', JSON.stringify(state))
if (state.expanded !== 'true' || state.icon !== 'open') throw new Error('initial workspace should be expanded with an open folder icon')
if (state.sessionCount === 0) throw new Error('target workspace has no visible sessions')
const initialCount = state.sessionCount
await shot('29-workspace-expanded')

await evaluate(`(() => {
  const group = [...document.querySelectorAll('.session-group')].find((g) => (g.querySelector('.group-title')?.getAttribute('title') ?? '') === ${JSON.stringify(targetTitle)})
  group.querySelector('.group-title').click()
  return true
})()`)
await waitFor(`(() => { const g=[...document.querySelectorAll('.session-group')].find((x)=>(x.querySelector('.group-title')?.getAttribute('title')??'')===${JSON.stringify(targetTitle)}); return g && g.querySelector('.group-title')?.getAttribute('aria-expanded')==='false'; })()`, 5000, 'workspace collapsed')
await sleep(300)
state = await evaluate(groupStateExpr(targetTitle))
console.log('[collapse] collapsed =', JSON.stringify(state), 'localStorage =', await evaluate(`window.localStorage.getItem(${JSON.stringify(KEY)})`))
if (state.icon !== 'closed' || state.sessionCount !== 0 || state.listCount !== 0) throw new Error('collapsed workspace still shows sessions or uses wrong icon')
await shot('30-workspace-collapsed')

// Reload the renderer: collapse state should persist and the closed icon should remain.
await evaluate('location.reload()').catch(() => undefined)
await sleep(1100)
await waitFor("document.querySelector('.sidebar') && document.querySelectorAll('.session-group').length > 0", 30000, 'sidebar after reload')
await sleep(500)
state = await evaluate(groupStateExpr(targetTitle))
console.log('[collapse] after reload =', JSON.stringify(state))
if (state.expanded !== 'false' || state.icon !== 'closed' || state.sessionCount !== 0) throw new Error('collapsed state did not survive renderer reload')
await shot('31-workspace-collapsed-after-reload')

// Expand again; sessions return and the icon switches back to open.
await evaluate(`(() => {
  const group = [...document.querySelectorAll('.session-group')].find((g) => (g.querySelector('.group-title')?.getAttribute('title') ?? '') === ${JSON.stringify(targetTitle)})
  group.querySelector('.group-title').click()
  return true
})()`)
await waitFor(`(() => { const g=[...document.querySelectorAll('.session-group')].find((x)=>(x.querySelector('.group-title')?.getAttribute('title')??'')===${JSON.stringify(targetTitle)}); return g && g.querySelector('.group-title')?.getAttribute('aria-expanded')==='true' && g.querySelectorAll('.session-item').length > 0; })()`, 5000, 'workspace expanded again')
await sleep(300)
state = await evaluate(groupStateExpr(targetTitle))
console.log('[collapse] expanded again =', JSON.stringify(state))
if (state.icon !== 'open' || state.sessionCount !== initialCount) throw new Error('expanding did not restore sessions with open icon')
await shot('32-workspace-expanded-again')

// Restore the real profile's localStorage value after this isolated test.
await evaluate(`(() => { const value = ${JSON.stringify(original)}; if (value === null) window.localStorage.removeItem(${JSON.stringify(KEY)}); else window.localStorage.setItem(${JSON.stringify(KEY)}, value); return window.localStorage.getItem(${JSON.stringify(KEY)}); })()`)
console.log('[collapse] restored storage value =', JSON.stringify(await evaluate(`window.localStorage.getItem(${JSON.stringify(KEY)})`)))
console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
console.log('[collapse] PASS')
ws.close()
