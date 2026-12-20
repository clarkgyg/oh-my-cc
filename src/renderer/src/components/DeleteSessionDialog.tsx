import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Trash2 } from 'lucide-react'
import type { SessionSummary } from '@shared/types'

export function DeleteSessionDialog({
  session,
  deleting,
  onCancel,
  onConfirm,
}: {
  session: SessionSummary
  deleting: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleting) {
        event.stopPropagation()
        onCancel()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [deleting, onCancel])

  const active = session.status === 'running' || session.status === 'awaiting_permission'

  return createPortal(
    <div
      className="modal-backdrop danger-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !deleting) onCancel()
      }}
    >
      <div className="modal-card danger-modal" role="dialog" aria-modal="true" aria-labelledby="delete-session-title">
        <div className="danger-icon">
          <Trash2 size={20} />
        </div>
        <h2 id="delete-session-title">彻底删除这个会话？</h2>
        <p>
          将永久删除会话「{session.title}」在本应用里的记录，以及本机 Claude Code 的会话转录（包括子代理记录）。
          <strong>此操作不可撤销。</strong>
        </p>
        {active && <p className="muted">这个会话当前正在运行，请先点击输入框旁的停止按钮，等状态变为空闲后再删除。</p>}
        <div className="delete-target">
          <span>工作目录</span>
          <code>{session.cwd}</code>
        </div>
        <div className="modal-actions">
          <button type="button" className="ghost-button" disabled={deleting} onClick={onCancel}>
            取消
          </button>
          <button type="button" className="danger-button" disabled={deleting || active} onClick={onConfirm}>
            {deleting ? '正在删除…' : '彻底删除'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
