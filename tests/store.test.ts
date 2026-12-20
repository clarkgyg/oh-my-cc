import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { AppStore, type StoredSessionMeta } from '../src/main/host/store.ts'

test('metadata writes keep a valid backup and recover from a corrupt main file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-my-cc-store-test-'))
  try {
    const store = new AppStore(dir)
    const meta = new Map<string, StoredSessionMeta>([
      ['session-1', { id: 'session-1', cwd: dir, createdAt: 1, updatedAt: 2, title: 'v1' }],
    ])
    store.saveMeta(meta)
    meta.get('session-1')!.title = 'v2'
    store.saveMeta(meta)
    assert.equal(store.loadMeta().get('session-1')?.title, 'v2')

    fs.writeFileSync(path.join(dir, 'sessions.json'), '{broken', 'utf8')
    assert.equal(store.loadMeta().get('session-1')?.title, 'v1')
    assert.equal(
      fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')).length,
      0,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
