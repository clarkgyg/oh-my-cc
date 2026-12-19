import type { ChangeFile } from '../lib/changes'

interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'meta' | 'hunk'
  text: string
}

function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = []
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('Index:') || raw.startsWith('====')) continue
    if (raw.startsWith('---') || raw.startsWith('+++')) {
      lines.push({ kind: 'meta', text: raw })
    } else if (raw.startsWith('@@')) {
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

export function DiffView({ file }: { file: ChangeFile }) {
  const lines = parsePatch(file.patch)
  return (
    <div className="diff-view">
      <div className="diff-file-head">
        <span className="diff-file-path">{file.displayPath}</span>
        <span className="diff-counts">
          <span className="added">+{file.added}</span>
          <span className="removed">−{file.removed}</span>
        </span>
      </div>
      <pre className="diff-code">
        {lines.map((line, index) => (
          <div key={index} className={`diff-line ${line.kind}`}>
            {line.text || ' '}
          </div>
        ))}
      </pre>
    </div>
  )
}
