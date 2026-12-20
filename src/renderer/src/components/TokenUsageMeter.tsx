import { useEffect, useRef, useState } from 'react'
import { Database } from 'lucide-react'
import type { TokenUsageInfo } from '@shared/types'
import { normalizeError } from '../lib/format'

/** Compact token count: 517 / 12.2K / 517K / 1.2M, matching DSH's stats pills. */
function formatCompactTokens(value: number): string {
  const count = Math.max(0, value)
  const scaled = (candidate: number): string =>
    candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10)
  if (count < 1_000) return String(Math.round(count))
  if (count < 1_000_000) return `${scaled(count / 1_000)}K`
  return `${scaled(count / 1_000_000)}M`
}

function formatExactTokens(value: number): string {
  return Math.round(Math.max(0, value)).toLocaleString('en-US')
}

function cacheHitPercent(usage: TokenUsageInfo): string | null {
  const promptTokens =
    usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  if (promptTokens <= 0) return null
  if (usage.cacheReadTokens <= 0) return '0'
  if (usage.cacheReadTokens >= promptTokens) return '100'
  const percentage = (usage.cacheReadTokens / promptTokens) * 100
  if (percentage < 99.5) return String(Math.round(percentage))
  // DSH keeps a near-total partial hit from rounding up to a misleading 100%.
  for (let digits = 1; digits <= 4; digits += 1) {
    const rounded = Number(percentage.toFixed(digits))
    if (rounded < 100) {
      return rounded.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '')
    }
  }
  return '99.9999'
}

export function TokenUsageMeter({
  sessionId,
  usage,
}: {
  sessionId: string
  usage?: TokenUsageInfo
}) {
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<TokenUsageInfo | undefined>(usage)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const mountedRef = useRef(true)
  const requestRef = useRef(0)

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
    requestRef.current += 1
    setOpen(false)
    setError(null)
    setLoading(false)
    setSnapshot(usage)
    // DSH keeps the token reading visible without a click. Load the historical
    // transcript total on mount (or when the session changes) unless the host
    // already pushed a live reading. SessionView may be reused while switching
    // sessions; never show the previous session's totals for the new one.
    if (!usage) void load()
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
    const requestId = ++requestRef.current
    setError(null)
    setLoading(true)
    try {
      const next = await window.ohMyCc.getTokenUsage(sessionId)
      if (!mountedRef.current || requestId !== requestRef.current) return
      if (next) setSnapshot(next)
      else {
        setSnapshot({
          uncachedInputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          updatedAt: Date.now(),
        })
      }
    } catch (loadError) {
      if (mountedRef.current && requestId === requestRef.current) setError(normalizeError(loadError))
    } finally {
      if (mountedRef.current && requestId === requestRef.current) setLoading(false)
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

  const hasUsage = Boolean(snapshot && snapshot.totalTokens > 0)
  const hit = snapshot && hasUsage ? cacheHitPercent(snapshot) : null
  const triggerText =
    hasUsage && snapshot
      ? hit !== null
        ? `${formatCompactTokens(snapshot.totalTokens)} tok · 缓存命中 ${hit}%`
        : `${formatCompactTokens(snapshot.totalTokens)} tok`
      : 'Token 用量'

  return (
    <span ref={rootRef} className="token-meter">
      <button
        ref={triggerRef}
        type="button"
        className={`token-meter-trigger ${open ? 'is-open' : ''}`}
        aria-label={hasUsage ? triggerText : '查看 Token 用量'}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={hasUsage ? triggerText : '查看 Token 用量'}
        onClick={toggle}
      >
        <Database size={14} aria-hidden="true" />
        <span className="token-meter-reading">{triggerText}</span>
      </button>

      {open && (
        <div className="token-meter-panel" role="dialog" aria-label="Token 用量">
          {hasUsage && snapshot ? (
            <>
              <div className="token-meter-title">
                <span className="token-meter-title-label">
                  <Database size={14} aria-hidden="true" />
                  Token 用量
                </span>
                <span className="token-meter-title-value">
                  {formatExactTokens(snapshot.totalTokens)} tok
                </span>
              </div>
              <div className="token-meter-rule" aria-hidden="true" />
              <dl className="token-meter-details">
                {hit !== null && (
                  <>
                    <dt>缓存命中</dt>
                    <dd>{hit}%</dd>
                  </>
                )}
                <dt>未缓存输入</dt>
                <dd>{formatExactTokens(snapshot.uncachedInputTokens)} tok</dd>
                <dt>缓存读取</dt>
                <dd>{formatExactTokens(snapshot.cacheReadTokens)} tok</dd>
                {snapshot.cacheWriteTokens !== 0 && (
                  <>
                    <dt>缓存写入</dt>
                    <dd>{formatExactTokens(snapshot.cacheWriteTokens)} tok</dd>
                  </>
                )}
                <dt>输出</dt>
                <dd>{formatExactTokens(snapshot.outputTokens)} tok</dd>
              </dl>
              {loading && <div className="token-meter-status">正在刷新…</div>}
              {error && (
                <div className="token-meter-error-row" role="alert">
                  <span>{error}</span>
                  <button type="button" onClick={() => void load()}>
                    重试
                  </button>
                </div>
              )}
            </>
          ) : loading ? (
            <div className="token-meter-empty">正在读取 Token 用量…</div>
          ) : error ? (
            <div className="token-meter-error-row" role="alert">
              <span>{error}</span>
              <button type="button" onClick={() => void load()}>
                重试
              </button>
            </div>
          ) : (
            <div className="token-meter-empty">暂无 Token 用量。</div>
          )}
        </div>
      )}
    </span>
  )
}
