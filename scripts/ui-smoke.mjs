// UI smoke test for the built app using its own opt-in Chrome DevTools Protocol
// port (OH_MY_CC_REMOTE_DEBUG_PORT). No OS-level input or screenshots are used.
// Run against an app started with isolated OH_MY_CC_DATA_DIR.

import fs from 'node:fs'
import path from 'node:path'

const port = process.env.OH_MY_CC_CDP_PORT || '9223'
const outDir = path.join(process.cwd(), '.tmp', 'ui-shots')
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function findPage() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json`)
      const targets = await response.json()
      const page = targets.find((target) => target.type === 'page' && target.url.includes('index.html'))
      if (page?.webSocketDebuggerUrl) return page
    } catch {
      // App not listening yet.
    }
    await sleep(500)
  }
  throw new Error(`No renderer page found on CDP port ${port}`)
}

const page = await findPage()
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
    return
  }
  if (message.method === 'Runtime.exceptionThrown') {
    const details = message.params.exceptionDetails
    browserErrors.push(`exception: ${details.exception?.description ?? details.text}`)
  } else if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
    browserErrors.push(`console.${message.params.type}: ${message.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`)
  } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
    browserErrors.push(`log: ${message.params.entry.text}`)
  }
})

function send(method, params = {}) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(expression, awaitPromise = true) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })
  if (result.exceptionDetails) {
    throw new Error('evaluate failed: ' + (result.exceptionDetails.exception?.description ?? result.exceptionDetails.text))
  }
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
  let lastError = null
  while (Date.now() - started < timeoutMs) {
    try {
      if (await evaluate(`Boolean(${expression})`)) return
      lastError = null
    } catch (error) {
      lastError = error
    }
    await sleep(300)
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? ': ' + lastError.message : ''}`)
}

await send('Runtime.enable')
await send('Page.enable')
await send('Log.enable')

await waitFor("document.querySelector('.new-session')", 30000, 'new session view')
await sleep(600)
await shot('01-new-session')
console.log('--- new session text ---')
console.log((await evaluate('document.body.innerText')).slice(0, 900))

await evaluate("document.querySelector('.new-session .mode-trigger').click()")
await waitFor("document.querySelector('.mode-popover')", 5000, 'mode popover')
await sleep(200)
await shot('02-mode-menu')
console.log('mode options:', await evaluate("[...document.querySelectorAll('.mode-popover .mode-option-label')].map(e=>e.innerText).join(' | ')"))
await evaluate("document.querySelector('.new-session .mode-trigger').click()")

const prompt = '请用 Write 工具在当前目录创建 ui-hello.txt，内容为“你好，oh-my-cc”。创建后只回复：已创建。'
await evaluate(`(() => {
  const ta = document.querySelector('.new-session .composer-input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, ${JSON.stringify(prompt)})
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return ta.value
})()`)
await sleep(250)
await shot('03-new-session-filled')
if (await evaluate("document.querySelector('.new-session .send-button').disabled")) throw new Error('send button is disabled after filling text')
await evaluate("document.querySelector('.new-session .send-button').click()")
await waitFor("document.querySelector('.session-view')", 15000, 'session view')
await sleep(250)
await shot('04-session-running')

await waitFor("document.querySelector('.permission-card')", 90000, 'permission card')
await sleep(300)
await shot('05-permission')
console.log('--- permission card text ---')
console.log((await evaluate("document.querySelector('.permission-card').innerText")).slice(0, 1200))

// Renderer reload while a permission request is pending. The host must keep the
// pending request and restore it when the session is selected again.
await evaluate('location.reload()').catch(() => undefined)
await sleep(1200)
await waitFor("document.querySelector('.sidebar') && document.querySelectorAll('.session-item').length > 0", 30000, 'sidebar after reload')
await shot('06-after-reload')
const picked = await evaluate(`(() => {
  const items = [...document.querySelectorAll('.session-item')]
  const item = items.find((el) => el.querySelector('.status-awaiting_permission')) || items[0]
  if (!item) return null
  item.querySelector('.session-main').click()
  return item.innerText
})()`)
console.log('[picked after reload]', JSON.stringify(picked))
await waitFor("document.querySelector('.permission-card')", 20000, 'permission card after reload')
await sleep(300)
await shot('07-permission-after-reload')
console.log('[reload] pending permission restored after renderer reload')

await evaluate(`(() => {
  const card = document.querySelector('.permission-card')
  const btn = [...card.querySelectorAll('button')].find((b) => b.textContent.includes('允许一次'))
  if (!btn) throw new Error('allow button missing')
  btn.click()
  return true
})()`)
await waitFor("!document.querySelector('.permission-card')", 15000, 'permission resolved')
await waitFor("document.querySelector('.result-row') && !document.querySelector('.header-status-running') && !document.querySelector('.header-status-awaiting_permission')", 90000, 'turn finished')
await sleep(500)
await shot('08-done')
console.log('--- done text tail ---')
console.log((await evaluate('document.body.innerText')).slice(-1400))

const createdFile = path.join(process.cwd(), '.tmp', 'ui-smoke-cwd', 'ui-hello.txt')
console.log('[file] exists=', fs.existsSync(createdFile), fs.existsSync(createdFile) ? JSON.stringify(fs.readFileSync(createdFile, 'utf8')) : '')
if (!fs.existsSync(createdFile)) throw new Error('expected file was not created')

const opened = await evaluate(`(() => { const b = document.querySelector('.rail-more'); if (!b) return false; b.click(); return true })()`)
if (opened) {
  await waitFor("document.querySelector('.diff-drawer')", 5000, 'diff drawer')
  await sleep(350)
  await shot('09-diff-drawer')
  console.log('--- diff drawer text ---')
  console.log((await evaluate("document.querySelector('.diff-drawer').innerText")).slice(0, 900))
  await evaluate("document.querySelector('.diff-drawer .icon-button').click()")
} else {
  console.log('[diff] no .rail-more button found')
}

await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').click()")
await waitFor("document.querySelector('.mode-popover')", 5000, 'session mode popover')
await sleep(200)
await shot('10-session-mode-menu')
console.log('active mode options:', await evaluate("[...document.querySelectorAll('.mode-popover .mode-option-label')].map(e=>e.innerText).join(' | ')"))
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.mode-popover .mode-option')].find((b) => b.querySelector('.mode-option-label')?.innerText.includes('计划模式'))
  if (!btn) throw new Error('plan option missing')
  btn.click()
  return true
})()`)
await sleep(800)
console.log('[mode] after choosing plan:', await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').innerText"))
await shot('11-plan-mode')

await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').click()")
await waitFor("document.querySelector('.mode-popover')", 5000, 'session mode popover again')
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.mode-popover .mode-option')].find((b) => b.querySelector('.mode-option-label')?.innerText.includes('手动批准'))
  if (!btn) throw new Error('manual option missing')
  btn.click()
  return true
})()`)
await sleep(600)
console.log('[mode] after choosing manual:', await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').innerText"))

// Auto mode: the menu always shows it; whether the backend accepts it depends
// on the configured model. Either outcome must leave the UI in a truthful state.
await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').click()")
await waitFor("document.querySelector('.mode-popover')", 5000, 'mode popover for auto')
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.mode-popover .mode-option')].find((b) => b.querySelector('.mode-option-label')?.innerText.trim() === '自动')
  if (!btn) throw new Error('auto option missing')
  btn.click()
  return true
})()`)
await sleep(1200)
const autoResult = await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').innerText")
const autoToast = await evaluate("[...document.querySelectorAll('.toast-message')].map((e) => e.innerText).join(' | ')")
console.log('[mode] after choosing auto:', JSON.stringify(autoResult), 'toast=', JSON.stringify(autoToast))
await shot('12-auto-mode')
if (!autoResult.includes('自动')) {
  console.log('[mode] auto was rejected by the backend; returning to manual')
  await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').click()")
  await waitFor("document.querySelector('.mode-popover')", 5000, 'mode popover after auto')
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.mode-popover .mode-option')].find((b) => b.querySelector('.mode-option-label')?.innerText.includes('手动批准'))
    if (!btn) throw new Error('manual option missing')
    btn.click()
    return true
  })()`)
  await sleep(700)
}

// Bypass is locked until enabled; the menu opens a danger confirmation and
// enabling it is a real settings change in this isolated data directory.
await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').click()")
await waitFor("document.querySelector('.mode-popover')", 5000, 'mode popover for bypass')
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.mode-popover .mode-option')].find((b) => b.querySelector('.mode-option-label')?.innerText.includes('绕过权限'))
  if (!btn) throw new Error('bypass option missing')
  btn.click()
  return true
})()`)
await waitFor("document.querySelector('.danger-modal')", 5000, 'bypass confirmation')
await sleep(250)
await shot('13-bypass-confirm')
console.log('--- bypass confirm ---')
console.log((await evaluate("document.querySelector('.danger-modal').innerText")).slice(0, 600))
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.danger-modal button')].find((b) => b.textContent.includes('启用并切换'))
  if (!btn) throw new Error('enable bypass button missing')
  btn.click()
  return true
})()`)
await waitFor("!document.querySelector('.danger-modal')", 10000, 'bypass dialog closed')
await sleep(1500)
console.log('[mode] after enabling bypass:', await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').innerText"))
await shot('14-bypass-mode')

// Return to manual before opening settings.
await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').click()")
await waitFor("document.querySelector('.mode-popover')", 5000, 'mode popover after bypass')
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.mode-popover .mode-option')].find((b) => b.querySelector('.mode-option-label')?.innerText.includes('手动批准'))
  if (!btn) throw new Error('manual option missing after bypass')
  btn.click()
  return true
})()`)
await sleep(800)
console.log('[mode] after bypass back to manual:', await evaluate("document.querySelector('.session-view .mode-menu .mode-trigger').innerText"))

// Settings dialog: check it renders and turn the bypass setting back off.
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.sidebar-foot-button')].find((b) => b.textContent.includes('设置'))
  if (!btn) throw new Error('settings button missing')
  btn.click()
  return true
})()`)
await waitFor("document.querySelector('.settings-modal')", 5000, 'settings modal')
await sleep(250)
await shot('15-settings')
console.log('--- settings text ---')
console.log((await evaluate("document.querySelector('.settings-modal').innerText")).slice(0, 900))
const bypassChecked = await evaluate("document.querySelector('.settings-modal .toggle-row input[type=checkbox]').checked")
console.log('[settings] bypass enabled checkbox =', bypassChecked)
if (bypassChecked) {
  await evaluate("document.querySelector('.settings-modal .toggle-row input[type=checkbox]').click()")
  await sleep(1000)
}
await evaluate("document.querySelector('.settings-modal .settings-head .icon-button').click()")
await waitFor("!document.querySelector('.settings-modal')", 5000, 'settings closed')

console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 10)) console.log(' -', line.slice(0, 500))
console.log('[ui-smoke] PASS')
ws.close()
