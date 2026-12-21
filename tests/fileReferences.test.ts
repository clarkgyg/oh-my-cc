import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import {
  clearFileReferenceIndexForTests,
  listFileReferences,
} from '../src/main/host/workspaceFiles.ts'

function fixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-my-cc-ref-test-'))
  const write = (relative: string, body = 'x') => {
    const file = path.join(root, ...relative.split('/'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body, 'utf8')
  }
  write('README.md')
  write('.env')
  write('.hidden-dir/secret.txt')
  write('node_modules/pkg/index.js')
  write('src/index.ts')
  write('src/utils/format.ts')
  write('docs/prd.md')
  write('visible/note.txt')
  write('.gitignore', 'docs/prd.md\n')
  clearFileReferenceIndexForTests()
  return root
}

test('empty @ lists root entries like DSH, keeps directories and hides dot paths', async () => {
  const root = fixture()
  try {
    const result = await listFileReferences(root, '')
    assert.deepEqual(result, [
      { path: 'docs', kind: 'directory' },
      { path: 'src', kind: 'directory' },
      { path: 'visible', kind: 'directory' },
      { path: 'README.md', kind: 'file' },
    ])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('slash query lists one directory and ignores .gitignore', async () => {
  const root = fixture()
  try {
    assert.deepEqual(await listFileReferences(root, 'docs/'), [
      { path: 'docs/prd.md', kind: 'file' },
    ])
    assert.deepEqual(await listFileReferences(root, 'src/'), [
      { path: 'src/utils', kind: 'directory' },
      { path: 'src/index.ts', kind: 'file' },
    ])
    assert.deepEqual(await listFileReferences(root, 'node_modules/'), [])
    assert.deepEqual(await listFileReferences(root, 'node_modules'), [])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('bare fuzzy query searches the index, directories included, dot paths opt-in', async () => {
  const root = fixture()
  try {
    assert.deepEqual(await listFileReferences(root, 'README'), [
      { path: 'README.md', kind: 'file' },
    ])
    assert.deepEqual(await listFileReferences(root, 'sr'), [
      { path: 'src', kind: 'directory' },
      { path: 'src/utils', kind: 'directory' },
      { path: 'src/index.ts', kind: 'file' },
      { path: 'src/utils/format.ts', kind: 'file' },
      { path: 'docs/prd.md', kind: 'file' },
    ])
    assert.ok(!(await listFileReferences(root, 'secret')).some((item) => item.path.includes('.hidden-dir')))
    assert.deepEqual(await listFileReferences(root, '.hidden'), [
      { path: '.hidden-dir', kind: 'directory' },
      { path: '.hidden-dir/secret.txt', kind: 'file' },
    ])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('respectGitignore (Claude Code default true) hides ignored files', async () => {
  const root = fixture()
  try {
    execFileSync('git', ['init', '-q', root])
    clearFileReferenceIndexForTests()
    assert.deepEqual(await listFileReferences(root, 'docs/'), [])
    assert.deepEqual(await listFileReferences(root, 'prd'), [])
    assert.deepEqual(await listFileReferences(root, 'docs/', { respectGitignore: false }), [
      { path: 'docs/prd.md', kind: 'file' },
    ])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a Claude fileSuggestion command replaces built-in candidates', async () => {
  const root = fixture()
  try {
    const script = path.join(root, 'suggest.cjs')
    fs.writeFileSync(script, "process.stdout.write('src/index.ts\\nREADME.md\\n')")
    const result = await listFileReferences(root, 'index', {
      fileSuggestion: { type: 'command', command: `"${process.execPath}" "${script}"` },
    })
    assert.deepEqual(result, [{ path: 'src/index.ts', kind: 'file' }])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
