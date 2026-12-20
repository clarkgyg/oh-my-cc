import { memo, useEffect, useRef } from 'react'
import { AlertCircle, CheckCircle2, Info, Sparkles } from 'lucide-react'
import type { SessionDetail, StreamingDraft, UiEvent } from '@shared/types'
import { formatDuration } from '../lib/format'
import { Markdown } from './Markdown'
import { PermissionCard } from './PermissionCard'
import { ToolCard } from './ToolCard'
import { SentAttachments } from './Attachments'

function ThinkingBlock({ text, live = false }: { text: string; live?: boolean }) {
  return (
    <details className={`thinking-block ${live ? 'is-live' : ''}`} open={live}>
      <summary>
        <Sparkles size={13} />
        {live ? '正在思考…' : '思考过程'}
        <span className="thinking-size">{text.length} 字</span>
      </summary>
      <div className="thinking-text">{text}</div>
    </details>
  )
}

function StreamingView({ draft }: { draft: StreamingDraft }) {
  const hasText = draft.text.trim().length > 0
  const hasThinking = draft.thinking.trim().length > 0
  const preparingTool = Boolean(draft.toolName) && !hasText
  return (
    <div className="event event-streaming">
      {hasThinking && <ThinkingBlock text={draft.thinking} live={!hasText} />}
      {hasText && (
        <div className="event-assistant">
          <div className="assistant-avatar">
            <Sparkles size={14} />
          </div>
          <div className="assistant-content">
            <Markdown text={draft.text} />
            <span className="stream-caret" aria-hidden="true" />
          </div>
        </div>
      )}
      {preparingTool && (
        <div className="streaming-tool-line">
          <Sparkles size={13} className="spin-slow" /> 正在准备调用 {draft.toolName}…
        </div>
      )}
    </div>
  )
}

function ThinkingWaiting() {
  return (
    <div className="event event-thinking event-thinking-waiting" role="status" aria-live="polite">
      <div className="thinking-waiting">
        <Sparkles size={13} className="thinking-waiting-sparkle" aria-hidden="true" />
        <span>正在思考</span>
        <span className="thinking-waiting-dots" aria-hidden="true">
          <span className="thinking-waiting-dot" />
          <span className="thinking-waiting-dot" />
          <span className="thinking-waiting-dot" />
        </span>
      </div>
    </div>
  )
}

const EventView = memo(function EventView({ event, cwd }: { event: UiEvent; cwd?: string }) {
  switch (event.kind) {
    case 'user':
      return (
        <div className="event event-user">
          <div className="user-bubble">
            {event.attachments && event.attachments.length > 0 && (
              <SentAttachments attachments={event.attachments} />
            )}
            {event.text && <div className="user-bubble-text">{event.text}</div>}
          </div>
        </div>
      )
    case 'assistant':
      return (
        <div className="event event-assistant">
          <div className="assistant-avatar">
            <Sparkles size={14} />
          </div>
          <div className="assistant-content">
            {event.parentToolUseId && <div className="subagent-tag">子代理</div>}
            <Markdown text={event.text} />
          </div>
        </div>
      )
    case 'thinking':
      return (
        <div className="event event-thinking">
          <ThinkingBlock text={event.text} />
        </div>
      )
    case 'tool':
      return (
        <div className="event event-tool">
          <ToolCard event={event} cwd={cwd} />
        </div>
      )
    case 'error':
      return (
        <div className="event event-error">
          <div className="error-card">
            <AlertCircle size={17} />
            <div>
              <div className="error-title">出错了</div>
              <div className="error-message">{event.message}</div>
            </div>
          </div>
        </div>
      )
    case 'notice':
      return (
        <div className={`event event-notice tone-${event.tone ?? 'info'}`}>
          <Info size={14} /> {event.message}
        </div>
      )
    case 'result': {
      if (event.isError) return null
      return (
        <div className="event event-result">
          <div className="result-row">
            <CheckCircle2 size={13} />
            <span>本轮完成</span>
            {event.durationMs != null && <span>{formatDuration(event.durationMs)}</span>}
          </div>
        </div>
      )
    }
    default:
      return null
  }
})

export function Timeline({ detail }: { detail: SessionDetail }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)

  useEffect(() => {
    stickRef.current = true
    const id = window.requestAnimationFrame(() => {
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    })
    return () => window.cancelAnimationFrame(id)
  }, [detail.summary.id])

  useEffect(() => {
    if (!stickRef.current) return
    const id = window.requestAnimationFrame(() => {
      const el = scrollRef.current
      if (el) el.scrollTop = el.scrollHeight
    })
    return () => window.cancelAnimationFrame(id)
  }, [
    detail.events.length,
    detail.streaming?.text.length,
    detail.streaming?.thinking.length,
    detail.streaming?.toolInput?.length,
    detail.pendingPermissions.length,
    detail.summary.status,
  ])

  const pendingCount = detail.pendingPermissions.length
  const hasVisibleStreaming = Boolean(
    detail.streaming &&
      (detail.streaming.text.trim().length > 0 ||
        detail.streaming.thinking.trim().length > 0 ||
        detail.streaming.toolName),
  )
  const hasRunningTool = detail.events.some(
    (event) => event.kind === 'tool' && event.status === 'running',
  )
  const lastEvent = detail.events[detail.events.length - 1]
  const showWaiting =
    detail.summary.status === 'running' &&
    pendingCount === 0 &&
    !hasVisibleStreaming &&
    !hasRunningTool &&
    lastEvent?.kind !== 'result' &&
    lastEvent?.kind !== 'error'

  return (
    <div
      className="timeline"
      ref={scrollRef}
      onScroll={() => {
        const el = scrollRef.current
        if (!el) return
        stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
      }}
    >
      <div className="timeline-inner">
        {detail.events.length === 0 && !detail.streaming && pendingCount === 0 && (
          <div className="timeline-empty">发送消息，开始这段会话。</div>
        )}
        {detail.events.map((event) => (
          <EventView key={event.id} event={event} cwd={detail.summary.cwd} />
        ))}
        {hasVisibleStreaming && detail.streaming && <StreamingView draft={detail.streaming} />}
        {showWaiting && <ThinkingWaiting />}
        {pendingCount > 0 && (
          <div className="pending-permissions">
            {pendingCount > 1 && <div className="pending-count">有 {pendingCount} 个请求等待审批</div>}
            {detail.pendingPermissions.map((pending) => (
              <PermissionCard key={pending.id} pending={pending} cwd={detail.summary.cwd} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
