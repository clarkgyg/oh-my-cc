/** Canonical-ish key for comparing Windows/POSIX folder paths entered via UI. */
export function workspaceKey(value: string): string {
  return value.trim().replace(/[\\/]+$/, '').toLowerCase()
}

/** Trim trailing separators while keeping the user's original casing/style. */
export function normalizeWorkspacePath(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  const stripped = trimmed.replace(/[\\/]+$/, '')
  return stripped || trimmed
}

/** Deduplicate workspace paths case-insensitively while preserving their order. */
export function mergeWorkspacePaths(...lists: Array<ReadonlyArray<string | null | undefined>>): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const list of lists) {
    for (const item of list) {
      if (typeof item !== 'string') continue
      const path = normalizeWorkspacePath(item)
      if (!path) continue
      const key = workspaceKey(path)
      if (seen.has(key)) continue
      seen.add(key)
      result.push(path)
    }
  }
  return result
}
