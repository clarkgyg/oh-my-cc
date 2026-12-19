import { createTwoFilesPatch } from 'diff'
import type { UiEvent } from '@shared/types'
import { displayPath, normalizeSlashes } from './format'

export interface ChangeFile {
  path: string
  displayPath: string
  added: number
  removed: number
  edits: number
  patch: string
}

function countPatchLines(patch: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) added += 1
    else if (line.startsWith('-')) removed += 1
  }
  return { added, removed }
}

function safePatch(path: string, oldText: string, newText: string): string {
  try {
    return createTwoFilesPatch(path, path, oldText, newText, '', '', { context: 3 })
  } catch {
    return `--- ${path}\n+++ ${path}\n`
  }
}

/**
 * Derive a reviewable change list from successful Edit / Write tool calls in
 * this session's normalized transcript. This is intentionally tool-derived for
 * the first version; a later version can upgrade it to a real git diff.
 */
export function collectChanges(events: UiEvent[], cwd?: string): ChangeFile[] {
  const byPath = new Map<string, ChangeFile>()
  for (const event of events) {
    if (event.kind !== 'tool' || event.status !== 'done') continue
    let file: string | undefined
    let oldText = ''
    let newText = ''
    if (event.name === 'Edit') {
      if (typeof event.input.file_path !== 'string') continue
      file = event.input.file_path
      oldText = typeof event.input.old_string === 'string' ? event.input.old_string : ''
      newText = typeof event.input.new_string === 'string' ? event.input.new_string : ''
    } else if (event.name === 'Write') {
      if (typeof event.input.file_path !== 'string') continue
      file = event.input.file_path
      newText = typeof event.input.content === 'string' ? event.input.content : ''
    } else {
      continue
    }
    if (!file) continue
    const key = normalizeSlashes(file).toLowerCase()
    const shown = displayPath(file, cwd)
    const patch = safePatch(shown, oldText, newText)
    const counts = countPatchLines(patch)
    const existing = byPath.get(key)
    if (existing) {
      existing.added += counts.added
      existing.removed += counts.removed
      existing.edits += 1
      existing.patch += '\n' + patch
    } else {
      byPath.set(key, {
        path: file,
        displayPath: shown,
        added: counts.added,
        removed: counts.removed,
        edits: 1,
        patch,
      })
    }
  }
  return [...byPath.values()]
}
