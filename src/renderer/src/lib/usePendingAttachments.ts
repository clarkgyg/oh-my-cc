import { useCallback, useEffect, useRef, useState } from 'react'
import {
  MAX_ATTACHMENTS,
  prepareFileAttachment,
  releaseAttachmentPreview,
  type PendingAttachment,
} from './attachments'
import type { ToastItem } from '../store'

export function usePendingAttachments(
  toast: (message: string, tone?: ToastItem['tone']) => void,
): {
  attachments: PendingAttachment[]
  addFiles: (files: File[]) => Promise<void>
  removeAttachment: (id: string) => void
  clearAttachments: () => void
} {
  const [attachments, setAttachments] = useState<PendingAttachment[]>([])
  const currentRef = useRef<PendingAttachment[]>([])

  useEffect(() => {
    currentRef.current = attachments
  }, [attachments])

  useEffect(
    () => () => {
      for (const attachment of currentRef.current) releaseAttachmentPreview(attachment)
      currentRef.current = []
    },
    [],
  )

  const addFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return
      const results = await Promise.allSettled(files.map((file) => prepareFileAttachment(file)))
      const prepared: PendingAttachment[] = []
      const errors: string[] = []
      for (const result of results) {
        if (result.status === 'fulfilled') prepared.push(result.value)
        else errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason))
      }
      const room = Math.max(0, MAX_ATTACHMENTS - currentRef.current.length)
      if (prepared.length > room) errors.push(`一条消息最多添加 ${MAX_ATTACHMENTS} 个附件。`)
      const accepted = prepared.slice(0, room)
      for (const extra of prepared.slice(room)) releaseAttachmentPreview(extra)
      if (accepted.length > 0) {
        // Update the ref immediately so a second picker action in the same tick
        // still respects the per-message limit.
        currentRef.current = [...currentRef.current, ...accepted]
        setAttachments((previous) => [...previous, ...accepted])
      }
      if (errors.length > 0) toast(errors.join('\n'), 'error')
    },
    [toast],
  )

  const removeAttachment = useCallback((id: string) => {
    const target = currentRef.current.find((attachment) => attachment.info.id === id)
    if (!target) return
    releaseAttachmentPreview(target)
    currentRef.current = currentRef.current.filter((attachment) => attachment.info.id !== id)
    setAttachments((previous) => previous.filter((attachment) => attachment.info.id !== id))
  }, [])

  const clearAttachments = useCallback(() => {
    for (const attachment of currentRef.current) releaseAttachmentPreview(attachment)
    currentRef.current = []
    setAttachments([])
  }, [])

  return { attachments, addFiles, removeAttachment, clearAttachments }
}
