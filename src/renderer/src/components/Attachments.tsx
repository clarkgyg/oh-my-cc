import { useRef, useState } from 'react'
import { File, FileText, Image as ImageIcon, Paperclip, X } from 'lucide-react'
import type { AttachmentKind, UserAttachment } from '@shared/attachments'
import type { PendingAttachment } from '../lib/attachments'
import { formatAttachmentSize } from '../lib/attachments'
import { ImageLightbox } from './ImageLightbox'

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

interface LightboxState {
  src: string
  alt: string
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
  const [preview, setPreview] = useState<LightboxState | null>(null)

  if (attachments.length === 0) return null
  return (
    <>
      <div className="attachment-tray" aria-label="待发送的附件">
        {attachments.map((attachment) => {
          const { info } = attachment
          const imageSource =
            info.kind === 'image' ? attachment.previewUrl ?? info.previewDataUrl : undefined
          if (imageSource) {
            return (
              <div className="attachment-image-tile" key={info.id}>
                <button
                  type="button"
                  className="attachment-image-button"
                  title="查看原图"
                  aria-label="查看原图"
                  onClick={() => setPreview({ src: imageSource, alt: '图片预览' })}
                >
                  <img src={imageSource} alt="图片附件缩略图" draggable={false} />
                </button>
                <button
                  type="button"
                  className="attachment-image-remove"
                  disabled={disabled}
                  aria-label="移除图片"
                  title="移除图片"
                  onClick={() => onRemove(info.id)}
                >
                  <X size={12} />
                </button>
              </div>
            )
          }
          const meta = [KIND_LABELS[info.kind], formatAttachmentSize(info.size)].filter(Boolean).join(' · ')
          return (
            <div className="attachment-chip" key={info.id} title={`${info.name}${meta ? ` · ${meta}` : ''}`}>
              <span className={`attachment-chip-icon kind-${info.kind}`}>
                <AttachmentKindIcon kind={info.kind} size={15} />
              </span>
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
      {preview && (
        <ImageLightbox src={preview.src} alt={preview.alt} onClose={() => setPreview(null)} />
      )}
    </>
  )
}

export function SentAttachments({ attachments }: { attachments: UserAttachment[] }) {
  const [preview, setPreview] = useState<LightboxState | null>(null)
  const previewRequestRef = useRef(0)

  if (attachments.length === 0) return null

  const openImagePreview = (attachment: UserAttachment) => {
    if (!attachment.previewDataUrl && !attachment.path) return
    const requestId = ++previewRequestRef.current
    setPreview({ src: attachment.previewDataUrl ?? '', alt: '图片预览' })
    if (!attachment.path) return
    void window.ohMyCc
      .readImageAttachment(attachment.path)
      .then((original) => {
        if (!original || requestId !== previewRequestRef.current) return
        setPreview({ src: original, alt: '图片预览' })
      })
      .catch(() => undefined)
  }

  const closePreview = () => {
    previewRequestRef.current += 1
    setPreview(null)
  }

  return (
    <>
      <div className="user-attachments" aria-label="已发送的附件">
        {attachments.map((attachment) => {
          const hasImageThumb = attachment.kind === 'image' && Boolean(attachment.previewDataUrl)
          if (hasImageThumb) {
            return (
              <button
                key={attachment.id}
                type="button"
                className="user-attachment-image"
                title="查看原图"
                aria-label="查看原图"
                onClick={() => openImagePreview(attachment)}
              >
                <img src={attachment.previewDataUrl} alt="图片附件缩略图" draggable={false} />
              </button>
            )
          }
          return (
            <span
              key={attachment.id}
              className={`user-attachment kind-${attachment.kind}`}
              title={`${attachment.name}${attachment.size != null ? ` · ${formatAttachmentSize(attachment.size)}` : ''}`}
            >
              <AttachmentKindIcon kind={attachment.kind} size={12} />
              <span className="user-attachment-name">{attachment.name}</span>
            </span>
          )
        })}
      </div>
      {preview && <ImageLightbox src={preview.src} alt={preview.alt} onClose={closePreview} />}
    </>
  )
}
