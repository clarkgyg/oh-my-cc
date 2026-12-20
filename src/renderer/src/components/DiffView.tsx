import type { ChangeFile } from '../lib/changes'
import { parsePatch } from '../lib/diffPatch'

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
