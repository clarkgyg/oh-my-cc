// End-to-end interrupt smoke for the built app via its own local CDP port.
// Sends a harmless 20-second sleep command, approves it, then clicks Stop.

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
      // execution context can briefly disappear while reloading
    }
    await sleep(300)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

await send('Runtime.enable')
await send('Page.enable')
await waitFor("document.querySelector('.session-view')", 10000, 'session view')
await waitFor("!document.querySelector('.permission-card') && !document.querySelector('.header-status-running')", 30000, 'idle session')

const prompt = '请用 Bash 工具运行命令 `echo interrupt > interrupt-test.txt; sleep 20`，等命令结束后只回复：睡醒了。不要做别的事。'
await evaluate(`(() => {
  const ta = document.querySelector('.session-view .composer-input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, ${JSON.stringify(prompt)})
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`)
await sleep(200)
await evaluate("document.querySelector('.session-view .send-button').click()")
await waitFor("document.querySelector('.permission-card')", 90000, 'bash permission card')
await sleep(300)
await shot('16-bash-permission')
console.log('--- bash permission text ---')
console.log((await evaluate("document.querySelector('.permission-card').innerText")).slice(0, 900))

await evaluate(`(() => {
  const card = document.querySelector('.permission-card')
  const btn = [...card.querySelectorAll('button')].find((b) => b.textContent.includes('允许一次'))
  if (!btn) throw new Error('allow button missing')
  btn.click()
  return true
})()`)
await waitFor("document.querySelector('.tool-card.status-running')", 30000, 'running tool card')
await waitFor("!document.querySelector('.permission-card')", 10000, 'permission card gone')
await sleep(600)
await shot('17-tool-running')
console.log('--- running tool text ---')
console.log((await evaluate("document.querySelector('.tool-card.status-running')?.innerText ?? '(no running tool card)'")).slice(0, 500))

const hasStop = await evaluate("Boolean(document.querySelector('.stop-button'))")
console.log('[stop] stop button present=', hasStop)
if (!hasStop) throw new Error('stop button missing while running')
await evaluate("document.querySelector('.stop-button').click()")
await waitFor("!document.querySelector('.header-status-running') && !document.querySelector('.header-status-awaiting_permission')", 30000, 'status idle after interrupt')
await sleep(700)
await shot('18-interrupted')
const state = await evaluate(`(() => ({
  status: document.querySelector('.session-view .mode-trigger')?.innerText ?? '',
  runningCards: document.querySelectorAll('.tool-card.status-running').length,
  toolStatuses: [...document.querySelectorAll('.tool-card')].map((el) => el.className),
  resultRows: [...document.querySelectorAll('.result-row')].map((el) => el.innerText),
  errorCards: [...document.querySelectorAll('.error-card')].map((el) => el.innerText),
  lastText: document.querySelector('.timeline-inner')?.innerText.slice(-700) ?? ''
}))()`)
console.log(JSON.stringify(state, null, 2))
console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
if (state.runningCards !== 0) {
  console.log('[interrupt] WARNING: a tool card is still marked running after interrupt')
} else {
  console.log('[interrupt] PASS: status returned to idle and no tool card is left running')
}
ws.close()
