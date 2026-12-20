// UI smoke for the new-session workspace dropdown, driven through the app's
// opt-in local CDP port. Requires an isolated OH_MY_CC_DATA_DIR whose settings
// contain two workspaces ending in ws-ui-cwd-a and ws-ui-cwd-b.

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
async function waitFor(expression, timeoutMs = 30000, label = expression) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      if (await evaluate(`Boolean(${expression})`)) return
    } catch {
      // context can briefly disappear while the renderer reloads
    }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

await send('Runtime.enable')
await send('Page.enable')
await waitFor("document.querySelector('.new-session')", 30000, 'new session view')
await waitFor("document.querySelector('.new-session .folder-button')", 5000, 'workspace trigger')
await sleep(400)

const triggerBefore = await evaluate("document.querySelector('.new-session .folder-button .pill-text')?.innerText")
console.log('[workspace-ui] trigger before =', JSON.stringify(triggerBefore))
if (triggerBefore !== 'ws-ui-cwd-a') throw new Error(`unexpected initial workspace: ${triggerBefore}`)

const before = await evaluate('window.ohMyCc.getSettings()')
console.log('[workspace-ui] workspaces in settings =', JSON.stringify(before.workspaces))

// Clicking the dropdown trigger must open our menu, not the native folder dialog.
await evaluate("document.querySelector('.new-session .folder-button').click()")
await waitFor("document.querySelector('.workspace-popover')", 5000, 'workspace popover')
await sleep(300)
await shot('26-workspace-dropdown')
const menu = await evaluate(`(() => ({
  names: [...document.querySelectorAll('.workspace-popover .workspace-name')].map((el) => el.innerText),
  paths: [...document.querySelectorAll('.workspace-popover .workspace-option')].map((el) => el.getAttribute('title')),
  active: [...document.querySelectorAll('.workspace-popover .workspace-option.is-active')].map((el) => el.getAttribute('title')),
  hasSearch: Boolean(document.querySelector('.workspace-popover .workspace-search input')),
  addLabel: document.querySelector('.workspace-popover .workspace-add')?.innerText.trim() ?? '',
  sessionCount: document.querySelectorAll('.session-item').length
}))()`)
console.log('[workspace-ui] menu names =', JSON.stringify(menu.names))
console.log('[workspace-ui] menu paths =', JSON.stringify(menu.paths))
console.log('[workspace-ui] active =', JSON.stringify(menu.active), 'hasSearch=', menu.hasSearch, 'add=', JSON.stringify(menu.addLabel))
if (!menu.paths.some((p) => p && p.endsWith('ws-ui-cwd-a'))) throw new Error('current workspace missing from menu')
if (!menu.paths.some((p) => p && p.endsWith('ws-ui-cwd-b'))) throw new Error('second workspace missing from menu')
if (!menu.paths.some((p) => p && (p.includes('oh-my-cc') || p.toLowerCase().includes('projects')))) {
  console.log('[workspace-ui] NOTE: no session-derived workspace path found in the menu for this fixture')
}
if (!menu.hasSearch) throw new Error('workspace search input missing')
if (menu.addLabel !== '添加工作区…') throw new Error(`unexpected add label: ${menu.addLabel}`)
if (!menu.active.some((p) => p && p.endsWith('ws-ui-cwd-a'))) throw new Error('current workspace is not marked active')

// Search filters the workspace list.
await evaluate(`(() => {
  const input = document.querySelector('.workspace-popover .workspace-search input')
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  setter.call(input, 'ws-ui-cwd-b')
  input.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`)
await sleep(350)
const filtered = await evaluate("[...document.querySelectorAll('.workspace-popover .workspace-option')].map((el) => el.getAttribute('title'))")
console.log('[workspace-ui] filtered =', JSON.stringify(filtered))
if (filtered.length !== 1 || !filtered[0].endsWith('ws-ui-cwd-b')) throw new Error('workspace search did not filter correctly')

// Choose workspace B; the picker should close, the trigger and meta update, and
// lastFolder should persist without creating a session.
await evaluate("document.querySelector('.workspace-popover .workspace-option').click()")
await waitFor("!document.querySelector('.workspace-popover')", 5000, 'workspace popover closed')
await sleep(900)
const after = await evaluate(`(async () => ({
  trigger: document.querySelector('.new-session .folder-button .pill-text')?.innerText,
  meta: document.querySelector('.new-composer-meta')?.innerText ?? '',
  settings: await window.ohMyCc.getSettings(),
  sessions: (await window.ohMyCc.listSessions()).length,
  toasts: [...document.querySelectorAll('.toast-message')].map((el) => el.innerText)
}))()`)
console.log('[workspace-ui] trigger after =', JSON.stringify(after.trigger), 'settings.lastFolder =', JSON.stringify(after.settings.lastFolder))
console.log('[workspace-ui] workspaces saved =', JSON.stringify(after.settings.workspaces))
console.log('[workspace-ui] sessions before/after =', menu.sessionCount, after.sessions, 'toasts=', JSON.stringify(after.toasts))
if (after.trigger !== 'ws-ui-cwd-b') throw new Error('trigger did not update to selected workspace')
if (!after.meta.includes('ws-ui-cwd-b')) throw new Error('composer meta did not update to selected workspace')
if (!after.settings.lastFolder || !after.settings.lastFolder.endsWith('ws-ui-cwd-b')) throw new Error('lastFolder was not persisted')
if (after.sessions !== menu.sessionCount) throw new Error('selecting a workspace unexpectedly changed the session count')

// Reopen: B must be marked active.
await evaluate("document.querySelector('.new-session .folder-button').click()")
await waitFor("document.querySelector('.workspace-popover')", 5000, 'workspace popover reopened')
await sleep(250)
await shot('27-workspace-selected')
const activeAfter = await evaluate("[...document.querySelectorAll('.workspace-popover .workspace-option.is-active')].map((el) => el.getAttribute('title'))")
console.log('[workspace-ui] active after =', JSON.stringify(activeAfter))
if (activeAfter.length !== 1 || !activeAfter[0].endsWith('ws-ui-cwd-b')) throw new Error('selected workspace is not marked active')
await evaluate("document.querySelector('.workspace-popover .workspace-search input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
await sleep(300)
if (await evaluate("Boolean(document.querySelector('.workspace-popover'))")) throw new Error('Escape did not close the workspace menu')

console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
console.log('[workspace-ui] PASS')
ws.close()
