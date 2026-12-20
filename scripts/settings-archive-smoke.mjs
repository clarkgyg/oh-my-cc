// UI smoke for the redesigned settings dialog (left navigation: 本机设置 /
// 归档管理) and archive management (restore + physical delete).
// Runs through the app's opt-in local CDP port against an isolated
// OH_MY_CC_DATA_DIR whose settings point at .tmp/settings-archive-cwd.
// Creates one real Claude Code test session, archives it, restores it, archives
// it again and deletes it physically via the archive UI; asserts files are gone.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const port = process.env.OH_MY_CC_CDP_PORT || '9223'
const outDir = path.join(process.cwd(), '.tmp', 'ui-shots')
const dataDir = process.env.OH_MY_CC_DATA_DIR || path.join(process.cwd(), '.tmp', 'settings-archive-data')
const cwdSuffix = 'settings-archive-cwd'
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
async function openSettings() {
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.sidebar-footer .sidebar-foot-button')].find((b) => b.textContent.includes('设置'))
    if (!button) throw new Error('settings button missing')
    button.click()
    return true
  })()`)
  await waitFor("document.querySelector('.settings-modal')", 5000, 'settings modal')
  await sleep(250)
}
async function closeSettings() {
  await evaluate("document.querySelector('.settings-head .icon-button').click()")
  await waitFor("!document.querySelector('.settings-modal')", 5000, 'settings closed')
}
async function selectSection(label) {
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.settings-nav-item')].find((b) => b.querySelector('span')?.innerText.trim() === ${JSON.stringify(label)})
    if (!button) throw new Error('nav item missing: ' + ${JSON.stringify(label)})
    button.click()
    return true
  })()`)
  await waitFor(`document.querySelector('.settings-head h2')?.innerText === ${JSON.stringify(label)}`, 5000, `section ${label}`)
  await sleep(200)
}
async function archiveViaSidebar(sessionId) {
  await evaluate(`(() => {
    const item = document.querySelector('.session-item[data-session-id="${sessionId}"]')
    if (!item) throw new Error('session item missing for archive')
    item.querySelector('.session-more').click()
    return true
  })()`)
  await waitFor("document.querySelector('.session-menu')", 5000, 'session menu')
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.session-menu button')].find((b) => b.innerText.trim() === '归档')
    if (!btn) throw new Error('archive menu item missing')
    btn.click()
    return true
  })()`)
  const started = Date.now()
  while (Date.now() - started < 10000) {
    const archived = await evaluate(`(async () => { const s = (await window.ohMyCc.listSessions()).find((x) => x.id === ${JSON.stringify(sessionId)}); return s?.archived === true })()`)
    if (archived) break
    await sleep(150)
  }
  await waitFor(`!document.querySelector('.session-item[data-session-id="${sessionId}"]')`, 5000, 'archived session hidden from sidebar')
}

await send('Runtime.enable')
await send('Page.enable')
await waitFor("document.querySelector('.sidebar')", 30000, 'sidebar')
await waitFor("document.querySelector('.new-session, .session-view')", 30000, 'main view')
await sleep(500)

// 1) Settings dialog: left navigation with exactly two entries.
await openSettings()
const nav = await evaluate(`(() => ({
  items: [...document.querySelectorAll('.settings-nav-item')].map((b) => b.querySelector('span')?.innerText.trim() ?? ''),
  active: document.querySelector('.settings-nav-item.is-active span')?.innerText.trim() ?? '',
  heading: document.querySelector('.settings-head h2')?.innerText ?? '',
  hasGeneralSections: [...document.querySelectorAll('.settings-section h3')].map((h) => h.innerText),
  archiveRows: document.querySelectorAll('.archive-row').length,
}))()`)
console.log('[settings] nav =', JSON.stringify(nav))
if (JSON.stringify(nav.items) !== JSON.stringify(['本机设置', '归档管理'])) throw new Error('settings left nav items mismatch')
if (nav.active !== '本机设置' || nav.heading !== '本机设置') throw new Error('general section should be active by default')
if (!nav.hasGeneralSections.includes('Claude Code') || !nav.hasGeneralSections.includes('权限')) throw new Error('general settings content missing')
await shot('37-settings-general')

await selectSection('归档管理')
const empty = await evaluate(`(() => ({
  heading: document.querySelector('.settings-head h2')?.innerText ?? '',
  emptyText: document.querySelector('.archive-empty')?.innerText ?? '',
  rows: document.querySelectorAll('.archive-row').length,
}))()`)
console.log('[settings] archive empty state =', JSON.stringify(empty))
if (!empty.emptyText.includes('还没有归档的会话')) throw new Error('archive empty state text missing')
if (empty.rows !== 0) throw new Error('archive list should be empty in a fresh isolated data dir')
await shot('38-settings-archive-empty')
await closeSettings()

// 2) Create a real test session in the isolated workspace.
const prompt = '请只回复：归档测试完成。不要调用任何工具。'
await waitFor("document.querySelector('.new-session')", 10000, 'new session view')
await evaluate(`(() => {
  const ta = document.querySelector('.new-session .composer-input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, ${JSON.stringify(prompt)})
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`)
await sleep(250)
await evaluate("document.querySelector('.new-session .send-button').click()")
await waitFor("document.querySelector('.session-view')", 15000, 'session view')
await waitFor("document.querySelector('.result-row') && !document.querySelector('.header-status-running') && !document.querySelector('.header-status-awaiting_permission')", 90000, 'test turn finished')
await sleep(600)

let sessionId = null
for (let i = 0; i < 40; i += 1) {
  const list = await evaluate('window.ohMyCc.listSessions()')
  const hit = list.find((session) => (session.cwd || '').toLowerCase().endsWith(cwdSuffix))
  if (hit) {
    sessionId = hit.id
    break
  }
  await sleep(150)
}
if (!sessionId) throw new Error('test session not found')
const testCwd = path.join(process.cwd(), '.tmp', cwdSuffix)
const title = await evaluate(`(async () => (await window.ohMyCc.listSessions()).find((x) => x.id === ${JSON.stringify(sessionId)})?.title ?? '')()`)
console.log('[settings] test session =', sessionId, 'title =', title)
const transcriptBefore = findTranscript(sessionId)
if (!transcriptBefore) throw new Error('transcript not found before archive')

// 3) Archive it from the sidebar session menu.
await archiveViaSidebar(sessionId)
console.log('[settings] archived via sidebar; item hidden from sidebar')

// 4) Open settings → 归档管理: the archived session must be listed.
await sleep(400)
await openSettings()
const badge = await evaluate("[...document.querySelectorAll('.settings-nav-item')].find((b) => b.querySelector('span')?.innerText.trim() === '归档管理')?.querySelector('.settings-nav-badge')?.innerText ?? null")
console.log('[settings] archive badge =', JSON.stringify(badge))
if (badge !== '1') throw new Error('archive nav badge should show 1')
await selectSection('归档管理')
await waitFor(`document.querySelector('.archive-row[data-archive-id="${sessionId}"]')`, 5000, 'archived session row')
const row = await evaluate(`(() => {
  const row = document.querySelector('.archive-row[data-archive-id="${sessionId}"]')
  return {
    title: row.querySelector('.archive-row-title')?.innerText ?? '',
    meta: row.querySelector('.archive-row-meta')?.innerText ?? '',
    actions: [...row.querySelectorAll('.archive-action')].map((b) => b.innerText.trim()),
  }
})()`)
console.log('[settings] archive row =', JSON.stringify(row))
if (row.title !== title) throw new Error('archive row title mismatch')
if (!row.meta.includes('settings-archive-cwd')) throw new Error('archive row workspace name missing')
if (JSON.stringify(row.actions) !== JSON.stringify(['还原', '删除'])) throw new Error('archive row actions mismatch: ' + JSON.stringify(row.actions))
// Wait for the archive toast to dismiss before a clean screenshot.
for (let i = 0; i < 40 && (await evaluate("document.querySelectorAll('.toast').length > 0")); i += 1) await sleep(200)
await shot('39-settings-archive-list')

// 5) Restore: row should disappear, the session returns to the sidebar
//    workspace and its workspace group is expanded.
await evaluate(`document.querySelector('.archive-row[data-archive-id="${sessionId}"] .archive-action.is-restore').click()`)
await waitFor(`!document.querySelector('.archive-row[data-archive-id="${sessionId}"]')`, 10000, 'archive row removed after restore')
await waitFor("document.querySelector('.archive-empty')", 5000, 'archive empty after restore')
const restored = await evaluate(`(async () => {
  const s = (await window.ohMyCc.listSessions()).find((x) => x.id === ${JSON.stringify(sessionId)})
  const item = document.querySelector('.session-item[data-session-id="${sessionId}"]')
  const group = [...document.querySelectorAll('.session-group')].find((g) => (g.querySelector('.group-title')?.getAttribute('title') ?? '').toLowerCase() === ${JSON.stringify(testCwd.toLowerCase())})
  return {
    archived: s?.archived,
    inSidebar: Boolean(item),
    groupExpanded: group?.querySelector('.group-title')?.getAttribute('aria-expanded') ?? null,
    modalStillOpen: Boolean(document.querySelector('.settings-modal')),
    activeNav: document.querySelector('.settings-nav-item.is-active span')?.innerText.trim() ?? '',
  }
})()`)
console.log('[settings] after restore =', JSON.stringify(restored))
if (restored.archived !== false) throw new Error('host did not mark session unarchived')
if (!restored.inSidebar) throw new Error('restored session did not appear in sidebar')
if (restored.groupExpanded !== 'true') throw new Error('restored session workspace group is not expanded')
if (!restored.modalStillOpen || restored.activeNav !== '归档管理') throw new Error('settings dialog should stay on archive section after restore')
await shot('40-settings-archive-restored')
await closeSettings()
await shot('41-sidebar-restored-session')

// 6) Archive again and physically delete from archive management.
await archiveViaSidebar(sessionId)
await sleep(300)
await openSettings()
await selectSection('归档管理')
await waitFor(`document.querySelector('.archive-row[data-archive-id="${sessionId}"]')`, 5000, 'archived session row again')
await evaluate(`document.querySelector('.archive-row[data-archive-id="${sessionId}"] .archive-action.is-delete').click()`)
await waitFor("document.querySelector('.danger-modal')", 5000, 'delete confirmation')
await sleep(250)
await shot('42-archive-delete-confirm')
const confirmText = await evaluate("document.querySelector('.danger-modal')?.innerText ?? ''")
if (!confirmText.includes('彻底删除这个会话') || !confirmText.includes(title.slice(0, 8))) {
  console.log('[settings] confirm text =', confirmText.slice(0, 300))
}
const eventsBefore = path.join(dataDir, 'events', `${sessionId}.jsonl`)
console.log('[settings] before archive delete: transcript=', Boolean(findTranscript(sessionId)), 'appEvents=', fs.existsSync(eventsBefore))
await evaluate("document.querySelector('.danger-backdrop .danger-button').click()")
await waitFor("!document.querySelector('.danger-modal')", 15000, 'delete confirmation closed')
await waitFor(`!document.querySelector('.archive-row[data-archive-id="${sessionId}"]')`, 10000, 'archive row removed after delete')
await sleep(700)
const afterDelete = await evaluate(`(async () => ({
  listed: (await window.ohMyCc.listSessions()).some((x) => x.id === ${JSON.stringify(sessionId)}),
  inSidebar: Boolean(document.querySelector('.session-item[data-session-id="${sessionId}"]')),
  emptyArchive: Boolean(document.querySelector('.archive-empty')),
  modalStillOpen: Boolean(document.querySelector('.settings-modal')),
}))()`)
const transcriptAfter = findTranscript(sessionId)
const eventsAfter = fs.existsSync(eventsBefore)
const metaFile = path.join(dataDir, 'sessions.json')
const metaContains = fs.existsSync(metaFile) && fs.readFileSync(metaFile, 'utf8').includes(sessionId)
console.log('[settings] after archive delete =', JSON.stringify(afterDelete), 'transcript=', Boolean(transcriptAfter), 'appEvents=', eventsAfter, 'metaContains=', metaContains)
if (afterDelete.listed || afterDelete.inSidebar) throw new Error('physically deleted session is still listed')
if (!afterDelete.emptyArchive || !afterDelete.modalStillOpen) throw new Error('archive view should stay open and show empty state after delete')
if (transcriptAfter) throw new Error('Claude Code transcript still exists after archive delete')
if (eventsAfter) throw new Error('app event log still exists after archive delete')
if (metaContains) throw new Error('app metadata still contains deleted session')
await shot('43-settings-archive-after-delete')
await closeSettings()

console.log('[browser errors]', browserErrors.length)
for (const line of browserErrors.slice(0, 5)) console.log(' -', line.slice(0, 400))
console.log('[settings] PASS')
ws.close()
