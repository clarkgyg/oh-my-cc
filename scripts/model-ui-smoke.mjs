// UI smoke for the local model enumeration picker. Creates one real test
// session in an isolated app data directory; the caller should delete it after
// the optional fresh-process historical check.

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
      // execution context can briefly disappear while the window reloads
    }
    await sleep(300)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

await send('Runtime.enable')
await send('Page.enable')
await waitFor("document.querySelector('.new-session')", 30000, 'new session view')
await waitFor("document.querySelector('.new-session .model-trigger') && !document.querySelector('.new-session .model-trigger').disabled", 30000, 'model catalog loaded in new session view')
await sleep(300)

const cwd = await evaluate('document.querySelector(\'.new-session .folder-button\')?.getAttribute(\'title\')')
console.log('[model-ui] cwd =', cwd)
const catalog = await evaluate(`window.ohMyCc.getModelCatalog(${JSON.stringify(cwd)})`)
console.log('[model-ui] catalog entries =', catalog.length)
for (const model of catalog) console.log('  -', model.value, '|', model.displayName, '| resolved=', model.resolvedModel ?? '')
if (catalog.length < 2) throw new Error('local model catalog is unexpectedly small')
const chosen = catalog.find((model) => model.value !== 'default' && model.value !== model.displayName) ?? catalog.find((model) => model.value !== 'default') ?? catalog[0]
console.log('[model-ui] chosen for new session =', chosen.value, chosen.displayName)

await evaluate("document.querySelector('.new-session .model-trigger').click()")
await waitFor("document.querySelector('.model-popover')", 5000, 'new session model menu')
await sleep(250)
await shot('23-new-session-model-menu')
const newMenuOptions = await evaluate("[...document.querySelectorAll('.model-popover .model-option')].map((el) => ({ name: el.querySelector('.model-option-name')?.innerText ?? '', active: el.classList.contains('is-active') }))")
console.log('[model-ui] new-session menu options =', JSON.stringify(newMenuOptions))
const chosenIndex = catalog.findIndex((model) => model.value === chosen.value)
await evaluate(`document.querySelectorAll('.model-popover .model-option')[${chosenIndex}].click()`)
await sleep(400)
const expectedLabel = chosen.displayName || chosen.value
const labelAfterPick = await evaluate("document.querySelector('.new-session .model-trigger-label')?.innerText")
console.log('[model-ui] new session label after pick =', JSON.stringify(labelAfterPick), 'expected =', JSON.stringify(expectedLabel))
if (labelAfterPick !== expectedLabel) throw new Error('new session model label did not update to the chosen option')
await shot('24-new-session-model-picked')

const prompt = '请只回复：模型测试完成。不要调用任何工具。'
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
await sleep(600)
await waitFor("document.querySelector('.session-view .model-trigger') && !document.querySelector('.session-view .model-trigger').disabled", 15000, 'active session model picker enabled')

const sessions = await evaluate('window.ohMyCc.listSessions()')
const target = [...sessions].filter((session) => (session.cwd || '').toLowerCase().endsWith('model-ui-cwd')).sort((a, b) => b.updatedAt - a.updatedAt)[0]
if (!target) throw new Error('new test session not found')
console.log('[model-ui] created session =', target.id, 'requestedModel =', target.requestedModel, 'model =', target.model)
if (target.requestedModel !== chosen.value) throw new Error(`requestedModel was not persisted: ${target.requestedModel} != ${chosen.value}`)
const labelInSession = await evaluate("document.querySelector('.session-view .model-trigger-label')?.innerText")
console.log('[model-ui] active session label =', JSON.stringify(labelInSession))
if (labelInSession !== expectedLabel) throw new Error('active session label does not reflect the chosen model')

await evaluate("document.querySelector('.session-view .model-trigger').click()")
await waitFor("document.querySelector('.model-popover')", 5000, 'active session model menu')
await sleep(250)
await shot('25-active-session-model-menu')
const activeOptions = await evaluate("[...document.querySelectorAll('.model-popover .model-option')].map((el) => ({ name: el.querySelector('.model-option-name')?.innerText ?? '', active: el.classList.contains('is-active') }))")
console.log('[model-ui] active-session menu options =', JSON.stringify(activeOptions))
if (activeOptions.length !== catalog.length) throw new Error('active session menu does not show the full local catalog')
const activeIndex = activeOptions.findIndex((option) => option.active)
if (activeIndex !== chosenIndex) throw new Error(`active model row mismatch: ${activeIndex} != ${chosenIndex}`)
await evaluate("document.querySelector('.session-view .model-trigger').click()")

console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
console.log('[model-ui] PASS')
ws.close()
