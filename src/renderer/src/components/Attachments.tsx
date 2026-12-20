import { File, FileText, Image as ImageIcon, Paperclip, X } from 'lucide-react'
import type { AttachmentKind, UserAttachment } from '@shared/attachments'
import type { PendingAttachment } from '../lib/attachments'
import { formatAttachmentSize } from '../lib/attachments'

const KIND_LABELS: Record<AttachmentKind, string> = {
  image: '图片',
  pdf: 'PDF',
  text: '文本',
  file: '文件',
}

export function AttachmentKindIcon({ kind, size = 14 }: { kind: AttachmentKind; size?: number }) {
  if (kind === 'image') return <ImageIcon size={size} aria-hidden="true" />
  if (kind === 'text' || kind === 'pdf') return <FileText size={size} aria-hidden="true" />
  if (kind === 'file') return <File size={size} aria-hidden="true" />
  return <Paperclip size={size} aria-hidden="true" />
}

export function PendingAttachmentTray({
  attachments,
  onRemove,
  disabled = false,
}: {
  attachments: PendingAttachment[]
  onRemove: (id: string) => void
  disabled?: boolean
}) {
  if (attachments.length === 0) return null
  return (
    <div className="attachment-tray" aria-label="待发送的附件">
      {attachments.map((attachment) => {
        const { info } = attachment
        const meta = [KIND_LABELS[info.kind], formatAttachmentSize(info.size)].filter(Boolean).join(' · ')
        return (
          <div className="attachment-chip" key={info.id} title={`${info.name}${meta ? ` · ${meta}` : ''}`}>
            {attachment.previewUrl ? (
              <img className="attachment-chip-thumb" src={attachment.previewUrl} alt="" />
            ) : (
              <span className={`attachment-chip-icon kind-${info.kind}`}>
                <AttachmentKindIcon kind={info.kind} size={15} />
              </span>
            )}
            <span className="attachment-chip-text">
              <span className="attachment-chip-name">{info.name}</span>
              <span className="attachment-chip-size">{meta}</span>
            </span>
            <button
              type="button"
              className="attachment-chip-remove"
              disabled={disabled}
              aria-label={`移除附件 ${info.name}`}
              title="移除附件"
              onClick={() => onRemove(info.id)}
            >
              <X size={12} />
            </button>
          </div>
        )
      })}
    </div>
  )
}

export function SentAttachments({ attachments }: { attachments: UserAttachment[] }) {
  if (attachments.length === 0) return null
  return (
    <div className="user-attachments" aria-label="已发送的附件">
      {attachments.map((attachment) => (
        <span
          key={attachment.id}
          className={`user-attachment kind-${attachment.kind}`}
          title={`${attachment.name}${attachment.size != null ? ` · ${formatAttachmentSize(attachment.size)}` : ''}`}
        >
          <AttachmentKindIcon kind={attachment.kind} size={12} />
          <span className="user-attachment-name">{attachment.name}</span>
        </span>
      ))}
    </div>
  )
}
