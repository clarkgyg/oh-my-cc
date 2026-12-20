import { useEffect, useRef, useState } from 'react'
import type { ContextUsageInfo } from '@shared/types'
import { normalizeError } from '../lib/format'

const RADIUS = 5.5
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

const ROWS = [
  { key: 'systemTokens', label: '系统提示词', className: 'is-system' },
  { key: 'toolsTokens', label: '工具定义', className: 'is-tools' },
  { key: 'messageTokens', label: '对话消息', className: 'is-messages' },
] as const

function formatTokens(value: number): string {
  const count = Math.max(0, value)
  const scaled = (candidate: number): string =>
    candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10)
  if (count < 1_000) return String(Math.round(count))
  if (count < 1_000_000) return `${scaled(count / 1_000)}K`
  return `${scaled(count / 1_000_000)}M`
}

export function ContextUsageMeter({
  sessionId,
  usage,
}: {
  sessionId: string
  usage?: ContextUsageInfo
}) {
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<ContextUsageInfo | undefined>(usage)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (usage) setSnapshot(usage)
  }, [usage])

  useEffect(() => {
    setOpen(false)
    setError(null)
    setLoading(false)
    setSnapshot(usage)
    // SessionView remounts when switching sessions; this keeps an in-place
    // session change from showing the previous session's context reading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const focusInside = rootRef.current?.contains(document.activeElement) === true
      setOpen(false)
      if (focusInside) triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const load = async (): Promise<void> => {
    setError(null)
    setLoading(true)
    try {
      const next = await window.ohMyCc.getContextUsage(sessionId)
      if (!mountedRef.current) return
      if (next) setSnapshot(next)
      else setError('当前无法读取上下文用量。')
    } catch (loadError) {
      if (mountedRef.current) setError(normalizeError(loadError))
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }

  const toggle = (): void => {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    void load()
  }

  const percent = snapshot ? Math.max(0, Math.round(snapshot.percentage)) : null
  const ringPercent = snapshot ? Math.min(100, Math.max(0, snapshot.percentage)) : 0
  const breakdownTotal = snapshot
    ? snapshot.systemTokens + snapshot.toolsTokens + snapshot.messageTokens
    : 0
  const rawPercent = snapshot ? Math.min(100, Math.max(0, snapshot.percentage)) : 0
  const segments = !snapshot
    ? []
    : breakdownTotal > 0
      ? ROWS.map((row) => ({
          key: row.key,
          className: row.className,
          width: (rawPercent * snapshot[row.key]) / breakdownTotal,
        })).filter((segment) => segment.width > 0)
      : rawPercent > 0
        ? [{ key: 'total', className: 'is-total', width: rawPercent }]
        : []

  return (
    <span ref={rootRef} className="context-meter">
      <button
        ref={triggerRef}
        type="button"
        className={`context-meter-trigger ${open ? 'is-open' : ''}`}
        aria-label={
          percent === null ? '查看上下文使用情况' : `上下文使用情况：已用 ${percent}%`
        }
        aria-haspopup="dialog"
        aria-expanded={open}
        title={percent === null ? '查看上下文使用情况' : `上下文使用情况 · 已用 ${percent}%`}
        onClick={toggle}
      >
        <svg viewBox="0 0 14 14" width="15" height="15" aria-hidden="true">
          <circle className="context-meter-track" cx="7" cy="7" r={RADIUS} />
          <circle
            className="context-meter-fill"
            cx="7"
            cy="7"
            r={RADIUS}
            strokeDasharray={`${(CIRCUMFERENCE * ringPercent) / 100} ${CIRCUMFERENCE}`}
            transform="rotate(-90 7 7)"
          />
        </svg>
        {percent !== null && <span className="context-meter-reading">{percent}%</span>}
      </button>

      {open && (
        <div className="context-meter-panel" role="dialog" aria-label="上下文使用详情">
          {snapshot ? (
            <>
              <div className="context-meter-head">
                <span className="context-meter-headline">上下文已用</span>
                <span className="context-meter-percent">{percent}%</span>
                <span className="context-meter-figures">
                  ~{formatTokens(snapshot.totalTokens)} / {formatTokens(snapshot.maxTokens)}
                </span>
              </div>
              <div
                className="context-meter-bar"
                role="img"
                aria-label={`上下文组成：系统提示词 ${formatTokens(snapshot.systemTokens)}，工具定义 ${formatTokens(snapshot.toolsTokens)}，对话消息 ${formatTokens(snapshot.messageTokens)}`}
              >
                {segments.map((segment) => (
                  <span
                    key={segment.key}
                    className={`context-meter-segment ${segment.className}`}
                    style={{ width: `${segment.width}%` }}
                  />
                ))}
              </div>
              <dl className="context-meter-rows">
                {ROWS.map((row) => (
                  <div key={row.key} className="context-meter-row">
                    <dt>
                      <span
                        className={`context-meter-swatch ${row.className}`}
                        aria-hidden="true"
                      />
                      {row.label}
                    </dt>
                    <dd>~{formatTokens(snapshot[row.key])}</dd>
                  </div>
                ))}
              </dl>
              {loading && <div className="context-meter-status">正在刷新…</div>}
              {error && (
                <div className="context-meter-error-row" role="alert">
                  <span>{error}</span>
                  <button type="button" onClick={() => void load()}>
                    重试
                  </button>
                </div>
              )}
            </>
          ) : loading ? (
            <div className="context-meter-empty">正在读取上下文用量…</div>
          ) : error ? (
            <div className="context-meter-error-row" role="alert">
              <span>{error}</span>
              <button type="button" onClick={() => void load()}>
                重试
              </button>
            </div>
          ) : (
            <div className="context-meter-empty">暂无上下文用量。</div>
          )}
        </div>
      )}
    </span>
  )
}
