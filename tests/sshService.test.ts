import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SshService } from '../src/main/host/sshService.ts'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'omc-ssh-service-'))
}

test('imports concrete ssh config hosts and keeps key authentication', () => {
  const dir = tempDir()
  try {
    const config = path.join(dir, 'config')
    fs.writeFileSync(
      config,
      [
        'Host aliyun',
        '  HostName 203.0.113.10',
        '  User root',
        '  Port 2222',
        `  IdentityFile ${path.join(dir, 'id_ed25519')}`,
        '',
        'Host *',
        '  User nobody',
        '',
        'Host wildcard-*',
        '  HostName ignored',
        '',
      ].join('\n'),
    )
    const service = new SshService(dir, () => undefined)
    const result = service.importSshConfig(config)
    assert.equal(result.imported, 1)
    assert.equal(result.skipped.length, 2)
    const [host] = service.listHosts()
    assert.equal(host.alias, 'aliyun')
    assert.equal(host.host, '203.0.113.10')
    assert.equal(host.port, 2222)
    assert.equal(host.user, 'root')
    assert.equal(host.authKind, 'key')
    assert.equal(host.keyPath, path.join(dir, 'id_ed25519'))
    assert.equal(service.importSshConfig(config).imported, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('host summaries never expose stored secrets and deletion clears them', () => {
  const dir = tempDir()
  try {
    const keyFile = path.join(dir, 'key')
    fs.writeFileSync(keyFile, 'not-a-real-key')
    const service = new SshService(dir, () => undefined)
    service.saveHost({
      alias: 'demo',
      host: 'example.test',
      port: 22,
      user: 'dev',
      authKind: 'password',
      password: 'super-secret-password',
    })
    const summary = service.listHosts()[0]
    assert.equal(summary.hasPassword, true)
    assert.equal(JSON.stringify(summary).includes('super-secret-password'), false)
    const stored = fs.readFileSync(path.join(dir, 'ssh-hosts.json'), 'utf8')
    assert.equal(stored.includes('super-secret-password'), false)
    service.saveHost({
      alias: 'demo',
      host: 'example.test',
      port: 22,
      user: 'dev',
      authKind: 'key',
      keyPath: keyFile,
    })
    assert.equal(service.listHosts()[0].authKind, 'key')
    assert.equal(service.listHosts()[0].hasPassword, false)
    service.deleteHost('demo')
    assert.deepEqual(service.listHosts(), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
