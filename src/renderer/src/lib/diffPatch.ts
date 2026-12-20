export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'meta' | 'hunk'
  text: string
}

/**
 * Parse one or more unified patches produced by the `diff` package.
 *
 * File headers are only recognized before the first hunk of each patch, so an
 * added line whose source starts with `++` (render: `+++...`) or a removed line
 * whose source starts with `--` (render: `----...`) is still shown as content.
 */
export function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = []
  let inHunk = false
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('Index:')) {
      inHunk = false
      continue
    }
    if (raw.startsWith('====')) {
      inHunk = false
      continue
    }
    if (!inHunk) {
      if (raw.startsWith('--- ') || raw.startsWith('+++ ')) {
        lines.push({ kind: 'meta', text: raw })
        continue
      }
      if (raw.startsWith('@@')) {
        inHunk = true
        lines.push({ kind: 'hunk', text: raw })
        continue
      }
      if (!raw.trim()) continue
      lines.push({ kind: 'meta', text: raw })
      continue
    }
    if (raw.startsWith('@@')) {
      lines.push({ kind: 'hunk', text: raw })
    } else if (raw.startsWith('+')) {
      lines.push({ kind: 'add', text: raw })
    } else if (raw.startsWith('-')) {
      lines.push({ kind: 'del', text: raw })
    } else {
      lines.push({ kind: 'ctx', text: raw })
    }
  }
  return lines
}
