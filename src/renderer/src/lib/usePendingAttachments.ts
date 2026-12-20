import { useCallback, useEffect, useRef, useState } from 'react'
import {
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  formatAttachmentSize,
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
      const errors: string[] = []
      const addError = (message: string) => {
        if (!errors.includes(message)) errors.push(message)
      }
      const maxCountMessage = `一条消息最多添加 ${MAX_ATTACHMENTS} 个附件。`
      const maxTotalMessage = `一条消息的附件总大小不能超过 ${formatAttachmentSize(MAX_TOTAL_ATTACHMENT_BYTES)}。`
      const existing = currentRef.current
      const room = Math.max(0, MAX_ATTACHMENTS - existing.length)
      if (files.length > room) addError(maxCountMessage)
      const candidates = files.slice(0, room)
      // Check the total budget before reading files so an over-budget picker
      // action does not allocate giant base64 strings first.
      let plannedBytes = existing.reduce((sum, attachment) => sum + (attachment.info.size ?? 0), 0)
      const withinBudget: File[] = []
      let budgetHit = false
      for (const file of candidates) {
        if (plannedBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
          budgetHit = true
          continue
        }
        plannedBytes += file.size
        withinBudget.push(file)
      }
      if (budgetHit) addError(maxTotalMessage)
      // Prepare at most two files at a time to cap the transient memory of
      // large images/PDFs.
      const results: PromiseSettledResult<PendingAttachment>[] = new Array(withinBudget.length)
      let nextIndex = 0
      const worker = async () => {
        while (nextIndex < withinBudget.length) {
          const index = nextIndex
          nextIndex += 1
          try {
            results[index] = { status: 'fulfilled', value: await prepareFileAttachment(withinBudget[index]) }
          } catch (reason) {
            results[index] = { status: 'rejected', reason }
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(2, withinBudget.length) }, () => worker()),
      )
      const prepared: PendingAttachment[] = []
      for (const result of results) {
        if (result.status === 'fulfilled') prepared.push(result.value)
        else errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason))
      }
      // Re-check against the latest state: another picker action may have
      // completed while these files were being prepared.
      let currentCount = currentRef.current.length
      let currentBytes = currentRef.current.reduce(
        (sum, attachment) => sum + (attachment.info.size ?? 0),
        0,
      )
      const accepted: PendingAttachment[] = []
      for (const attachment of prepared) {
        const size = attachment.info.size ?? 0
        if (currentCount >= MAX_ATTACHMENTS) {
          addError(maxCountMessage)
          releaseAttachmentPreview(attachment)
          continue
        }
        if (currentBytes + size > MAX_TOTAL_ATTACHMENT_BYTES) {
          addError(maxTotalMessage)
          releaseAttachmentPreview(attachment)
          continue
        }
        accepted.push(attachment)
        currentCount += 1
        currentBytes += size
      }
      if (accepted.length > 0) {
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
