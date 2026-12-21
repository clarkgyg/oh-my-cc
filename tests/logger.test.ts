import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AppLogger } from '../src/main/host/logger.ts'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'omc-logger-'))
}

test('logger filters levels, redacts secrets and serializes errors', () => {
  const dir = tempDir()
  try {
    const now = new Date(2026, 11, 21, 10, 30, 0)
    const logger = new AppLogger({ dir, level: 'info', now: () => now })
    logger.debug('runtime', 'debug-hidden', { detail: 'not written' })
    logger.info('startup', 'hello', {
      password: 'hunter2-secret',
      nested: { token: 'tok_123456789' },
      note: 'Authorization: Bearer abcdef123456789',
      count: 3,
      usage: { total: 123, input: 100, output: 23 },
    })
    logger.error('sdk', 'request failed', new Error('bad key sk-abcdefghijklmnop'), {
      code: 'E_TEST',
      retry: false,
    })
    const file = path.join(dir, 'main-2026-12-21.log')
    assert.equal(fs.existsSync(file), true)
    const text = fs.readFileSync(file, 'utf8')
    assert.equal(text.includes('debug-hidden'), false)
    assert.equal(text.includes('hunter2-secret'), false)
    assert.equal(text.includes('tok_123456789'), false)
    assert.equal(text.includes('abcdef123456789'), false)
    assert.equal(text.includes('sk-abcdefghijklmnop'), false)
    assert.ok(text.includes('[REDACTED]'))
    assert.ok(text.includes('"count":3'))
    assert.ok(text.includes('"usage":{"total":123,"input":100,"output":23}'))
    assert.ok(text.includes('ERROR [sdk] request failed'))
    assert.ok(text.includes('"code":"E_TEST"'))
    assert.ok(text.includes('"name":"Error"'))
    assert.ok(text.includes('INFO  [startup] hello'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('logger rotates the day file by size', () => {
  const dir = tempDir()
  try {
    const now = new Date(2026, 11, 21, 12, 0, 0)
    const logger = new AppLogger({ dir, level: 'info', maxFileBytes: 200, now: () => now })
    for (let index = 0; index < 8; index += 1) {
      logger.info('rotate', `message-${index}-${'x'.repeat(30)}`, { index })
    }
    const files = fs.readdirSync(dir).filter((name) => name.startsWith('main-2026-12-21'))
    assert.ok(files.length > 1, `expected rotation, got ${files.join(', ')}`)
    assert.ok(files.includes('main-2026-12-21.log'))
    assert.ok(files.includes('main-2026-12-21.1.log'))
    for (const name of files) {
      assert.ok(fs.statSync(path.join(dir, name)).size <= 200, `${name} exceeded the limit`)
    }
    const combined = files.map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('')
    for (let index = 0; index < 8; index += 1) assert.ok(combined.includes(`message-${index}-`))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('logger keeps at most 30 calendar days and prunes on day rollover', () => {
  const dir = tempDir()
  try {
    const now = new Date(2026, 11, 21, 9, 0, 0)
    for (const name of [
      'main-2026-11-20.log',
      'main-2026-11-21.log',
      'main-2026-11-22.log',
      'main-2026-12-01.2.log',
      'main-2026-12-21.log',
      'main-2026-12-21.1.log',
      'unrelated.log',
      'notes.txt',
    ]) {
      fs.writeFileSync(path.join(dir, name), 'old\n')
    }
    const logger = new AppLogger({ dir, retentionDays: 30, now: () => now })
    const afterStartup = fs.readdirSync(dir).sort()
    assert.deepEqual(afterStartup, [
      'main-2026-11-22.log',
      'main-2026-12-01.2.log',
      'main-2026-12-21.1.log',
      'main-2026-12-21.log',
      'notes.txt',
      'unrelated.log',
    ])
    // Crossing into a new day triggers another cleanup: the old December file
    // is now outside the window and a new day file is created.
    const mutableNow = { value: now }
    const rolling = new AppLogger({ dir, retentionDays: 30, now: () => mutableNow.value })
    mutableNow.value = new Date(2027, 0, 20, 9, 0, 0)
    rolling.info('test', 'new day')
    const afterRollover = fs.readdirSync(dir).sort()
    assert.equal(afterRollover.includes('main-2027-01-20.log'), true)
    assert.equal(afterRollover.includes('main-2026-12-01.2.log'), false)
    assert.equal(afterRollover.includes('main-2026-11-22.log'), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
