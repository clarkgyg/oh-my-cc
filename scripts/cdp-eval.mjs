// Tiny local CDP evaluator for verifying the app's own renderer while it was
// launched with OH_MY_CC_REMOTE_DEBUG_PORT. Usage:
//   node scripts/cdp-eval.mjs "document.title"
//   node scripts/cdp-eval.mjs "(async () => { ...; return value })()"
// The expression is evaluated in the renderer; awaitPromise is enabled.

import fs from 'node:fs'

const port = process.env.OH_MY_CC_CDP_PORT || '9223'
const expression = process.argv[2] ?? fs.readFileSync(0, 'utf8')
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
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (!message.id) return
  const waiter = pending.get(message.id)
  if (!waiter) return
  pending.delete(message.id)
  if (message.error) waiter.reject(new Error(JSON.stringify(message.error)))
  else waiter.resolve(message.result)
})
function send(method, params = {}) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
if (result.exceptionDetails) {
  console.error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  process.exitCode = 1
} else {
  console.log(typeof result.result?.value === 'string' ? result.result.value : JSON.stringify(result.result?.value, null, 2))
}
ws.close()
