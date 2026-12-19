import { useEffect, useMemo, useState } from 'react'
import { FileText, X } from 'lucide-react'
import type { SessionDetail } from '@shared/types'
import { collectChanges } from '../lib/changes'
import { DiffView } from './DiffView'

export function DiffDrawer({
  detail,
  initialPath,
  onClose,
}: {
  detail: SessionDetail
  initialPath?: string
  onClose: () => void
}) {
  const changes = useMemo(
    () => collectChanges(detail.events, detail.summary.cwd),
    [detail.events, detail.summary.cwd],
  )
  const [selected, setSelected] = useState<string | null>(initialPath ?? changes[0]?.path ?? null)

  useEffect(() => {
    if (initialPath) setSelected(initialPath)
  }, [initialPath])

  useEffect(() => {
    if (selected && changes.some((file) => file.path === selected)) return
    setSelected(changes[0]?.path ?? null)
  }, [changes, selected])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const current = changes.find((file) => file.path === selected) ?? changes[0]

  return (
    <>
      <div className="diff-backdrop" onClick={onClose} />
      <aside className="diff-drawer" role="dialog" aria-modal="true" aria-label="文件变更">
        <div className="diff-drawer-head">
          <div>
            <div className="eyebrow">变更</div>
            <h2>本会话的文件改动</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭变更面板">
            <X size={18} />
          </button>
        </div>
        <div className="diff-drawer-body">
          <div className="diff-file-list">
            {changes.length === 0 && <div className="rail-empty">还没有文件改动。</div>}
            {changes.map((file) => (
              <button
                key={file.path}
                type="button"
                className={`diff-file-button ${current?.path === file.path ? 'is-active' : ''}`}
                title={file.path}
                onClick={() => setSelected(file.path)}
              >
                <FileText size={14} />
                <span className="change-path">{file.displayPath}</span>
                <span className="change-counts">
                  <span className="added">+{file.added}</span>
                  <span className="removed">−{file.removed}</span>
                </span>
              </button>
            ))}
          </div>
          <div className="diff-drawer-content">
            {current ? <DiffView file={current} /> : <div className="diff-empty">暂无改动可查看。</div>}
          </div>
        </div>
        <div className="diff-drawer-foot">根据本会话的 Edit / Write 工具记录生成，实际落盘内容以文件为准。</div>
      </aside>
    </>
  )
}
