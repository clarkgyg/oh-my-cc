import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowUp, Paperclip, Square } from 'lucide-react'
import type { PendingAttachment } from '../lib/attachments'
import { PendingAttachmentTray } from './Attachments'

interface ComposerProps {
  value: string
  onChange: (value: string) => void
  onSend: () => void | Promise<void>
  onStop?: () => void | Promise<void>
  running?: boolean
  sending?: boolean
  placeholder?: string
  autoFocus?: boolean
  disabled?: boolean
  large?: boolean
  footerLeft?: ReactNode
  onCycleMode?: () => void
  attachments?: PendingAttachment[]
  onAddAttachments?: (files: File[]) => void | Promise<void>
  onRemoveAttachment?: (id: string) => void
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  running = false,
  sending = false,
  placeholder = '给 Claude 布置任务…',
  autoFocus = false,
  disabled = false,
  large = false,
  footerLeft,
  onCycleMode,
  attachments = [],
  onAddAttachments,
  onRemoveAttachment,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [value])

  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus()
  }, [autoFocus])

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !sending && !disabled

  const submit = () => {
    if (!canSend) return
    void onSend()
  }

  return (
    <div className={`composer ${large ? 'is-large' : ''}`}>
      <input
        ref={fileInputRef}
        className="attachment-input"
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          if (files.length > 0) void onAddAttachments?.(files)
        }}
      />
      <PendingAttachmentTray
        attachments={attachments}
        onRemove={(id) => onRemoveAttachment?.(id)}
        disabled={sending}
      />
      <textarea
        ref={textareaRef}
        className="composer-input"
        value={value}
        rows={1}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submit()
          } else if (event.key === 'Tab' && event.shiftKey) {
            event.preventDefault()
            onCycleMode?.()
          }
        }}
        aria-label="消息输入框"
      />
      <div className="composer-footer">
        <div className="composer-left">{footerLeft}</div>
        <div className="composer-right">
          {onAddAttachments && (
            <button
              type="button"
              className="attach-button"
              disabled={disabled || sending}
              onClick={() => fileInputRef.current?.click()}
              title="上传附件"
              aria-label="上传附件"
            >
              <Paperclip size={16} />
            </button>
          )}
          {running && onStop && (
            <button
              type="button"
              className="stop-button"
              onClick={() => void onStop()}
              title="停止当前任务"
              aria-label="停止当前任务"
            >
              <Square size={13} fill="currentColor" />
            </button>
          )}
          <button
            type="button"
            className="send-button"
            disabled={!canSend}
            onClick={submit}
            title={running ? '发送纠正指令（不打断当前动作）' : '发送'}
            aria-label={running ? '发送纠正指令' : '发送'}
          >
            <ArrowUp size={17} strokeWidth={2.2} />
          </button>
        </div>
      </div>
    </div>
  )
}
