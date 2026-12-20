// UI smoke for sidebar workspace grouping. Runs against the real local Claude
// Code session list (read-only) through the app's opt-in local CDP port.
// Expects an isolated OH_MY_CC_DATA_DIR whose settings already include the
// canonical workspace spelling "E:\\Projects".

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
await waitFor("document.querySelector('.sidebar') && document.querySelectorAll('.session-group').length > 0", 30000, 'sidebar groups')
await sleep(500)

const info = await evaluate(`(async () => {
  const sessions = await window.ohMyCc.listSessions()
  const norm = (value) => (value || '').replace(/[\\\\/]+$/, '').toLowerCase()
  const expected = sessions.filter((s) => !s.archived && norm(s.cwd) === 'e:\\\\projects').length
  const groups = [...document.querySelectorAll('.session-group')].map((group) => ({
    title: group.querySelector('.group-title')?.innerText.trim() ?? '',
    path: group.querySelector('.group-title')?.getAttribute('title') ?? '',
    count: group.querySelectorAll('.session-item').length,
    sessions: [...group.querySelectorAll('.session-title')].map((el) => el.innerText),
  }))
  return { expected, groups }
})()`)
console.log('[sidebar-group] raw cwd variants expected for Projects =', info.expected)
for (const group of info.groups) {
  console.log('[sidebar-group]', JSON.stringify({ title: group.title, path: group.path, count: group.count }))
}
const projectsGroups = info.groups.filter((group) => group.path.replace(/[\\/]+$/, '').toLowerCase() === 'e:\\projects')
console.log('[sidebar-group] Projects groups =', projectsGroups.length, 'sessions =', projectsGroups.map((g) => g.count))
if (info.expected < 2) throw new Error('fixture no longer has two case-variant Projects sessions to validate against')
if (projectsGroups.length !== 1) throw new Error(`expected one merged Projects group, found ${projectsGroups.length}`)
if (projectsGroups[0].count !== info.expected) throw new Error(`merged Projects group has ${projectsGroups[0].count} sessions, expected ${info.expected}`)
if (projectsGroups[0].path !== 'E:\\Projects') throw new Error(`canonical workspace spelling was not used: ${projectsGroups[0].path}`)
const allGroupPaths = info.groups.map((group) => group.path.replace(/[\\/]+$/, '').toLowerCase()).filter((item) => item !== '(unknown)')
if (new Set(allGroupPaths).size !== allGroupPaths.length) throw new Error('duplicate workspace groups still exist')

const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
const file = path.join(outDir, '28-sidebar-grouped-workspace.png')
fs.writeFileSync(file, Buffer.from(data, 'base64'))
console.log('[shot]', path.relative(process.cwd(), file))
console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
console.log('[sidebar-group] PASS')
ws.close()
