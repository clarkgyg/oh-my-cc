import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Check, ChevronDown, Cpu } from 'lucide-react'
import type { ModelOption } from '@shared/types'

export function modelDisplayName(model: ModelOption): string {
  if (model.value === 'default') return '跟随本机配置'
  return model.displayName || model.value
}

export function modelDescription(model: ModelOption): string | undefined {
  if (model.value === 'default') {
    const current = /currently\s+([^)]+)/i.exec(model.description ?? '')?.[1]
    return current ? `使用本机 Claude Code 的默认模型（当前：${current}）` : '使用本机 Claude Code 的默认模型'
  }
  return model.description
}

function selectedOption(models: ModelOption[], value?: string, actualModel?: string): ModelOption | undefined {
  const exact = value ? models.find((model) => model.value === value) : undefined
  if (exact) return exact
  // Claude Code's transcript records the resolved model id rather than the
  // menu alias (e.g. `opus`). Match it against each option's resolved id so
  // the current choice is still marked after reading native metadata.
  const wanted = [value, actualModel].filter((item): item is string => Boolean(item))
  if (wanted.length > 0) {
    const matches = models.filter(
      (model) => wanted.includes(model.value) || (model.resolvedModel != null && wanted.includes(model.resolvedModel)),
    )
    return matches.find((model) => model.value === 'default') ?? matches[0]
  }
  return models.find((model) => model.value === 'default')
}

interface ModelMenuProps {
  models: ModelOption[]
  /** Explicitly selected model value from local Claude Code's enumeration. */
  value?: string
  /** Actual resolved model reported by the SDK init event. */
  actualModel?: string
  /** Explicit reasoning effort from the active model's supportedEffortLevels. */
  effort?: string
  /** Effective effort reported by local Claude Code (after model defaults/clamping). */
  appliedEffort?: string
  loading?: boolean
  disabled?: boolean
  onChange: (value: string) => void | Promise<void>
  onEffortChange?: (effort: string | null) => void | Promise<void>
}

export function ModelMenu({
  models,
  value,
  actualModel,
  effort,
  appliedEffort,
  loading = false,
  disabled = false,
  onChange,
  onEffortChange,
}: ModelMenuProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const requested = useMemo(() => (value ? models.find((model) => model.value === value) : undefined), [models, value])
  const active = useMemo(() => selectedOption(models, value, actualModel), [models, value, actualModel])
  const label = loading
    ? '读取模型…'
    : requested
      ? modelDisplayName(requested)
      : actualModel ?? (value || '跟随配置')
  const unavailable = models.length === 0
  const effortLevels = active?.supportedEffortLevels ?? []
  const effortAvailable = Boolean(onEffortChange && active?.supportsEffort !== false && effortLevels.length > 0)
  const activeEffort = effort && effortLevels.includes(effort) ? effort : undefined
  const shownEffort =
    activeEffort ?? (appliedEffort && effortLevels.includes(appliedEffort) ? appliedEffort : undefined)
  const triggerLabel = shownEffort ? `${label} · ${shownEffort}` : label

  const effortIndex = shownEffort ? Math.max(0, effortLevels.indexOf(shownEffort)) : 0
  const [sliderIndex, setSliderIndex] = useState(effortIndex)
  const [sliderDirty, setSliderDirty] = useState(false)
  const levelsKey = effortLevels.join('|')

  // Follow the applied level when it changes outside the slider (menu opens,
  // model switches, or a session update arrives).
  useEffect(() => {
    setSliderIndex(effortIndex)
    setSliderDirty(false)
  }, [effortIndex, levelsKey, open])

  const sliderMax = Math.max(0, effortLevels.length - 1)
  const safeSliderIndex = Math.min(sliderMax, Math.max(0, sliderIndex))
  const sliderLevel = effortLevels[safeSliderIndex] ?? ''
  const sliderFill = sliderMax > 0 ? `${(safeSliderIndex / sliderMax) * 100}%` : '100%'

  const commitEffort = () => {
    if (!sliderDirty) return
    const level = effortLevels[safeSliderIndex]
    setSliderDirty(false)
    if (level) void onEffortChange?.(level)
  }

  return (
    <div className="model-menu" ref={rootRef}>
      <button
        type="button"
        className="mode-trigger model-trigger"
        disabled={disabled || loading || unavailable}
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={triggerLabel}
      >
        <Cpu size={14} />
        <span className="model-trigger-label">{label}</span>
        {shownEffort && (
          <span
            className="model-trigger-effort"
            title={activeEffort ? `推理等级：${activeEffort}` : `模型默认推理等级：${shownEffort}`}
          >
            {shownEffort}
          </span>
        )}
        <ChevronDown size={13} />
      </button>

      {open && (
        <div className="model-popover" role="menu" aria-label="选择模型">
          <div className="model-popover-head">
            <span>模型</span>
            <span>来自本机 Claude Code 配置</span>
          </div>
          {models.map((model) => {
            const isActive = active?.value === model.value
            const description = modelDescription(model)
            return (
              <button
                key={model.value}
                type="button"
                role="menuitemradio"
                aria-checked={isActive}
                className={`model-option ${isActive ? 'is-active' : ''}`}
                onClick={() => {
                  setOpen(false)
                  if (effort && !(model.supportedEffortLevels ?? []).includes(effort)) {
                    void onEffortChange?.(null)
                  }
                  void onChange(model.value)
                }}
              >
                <span className="model-option-text">
                  <span className="model-option-name">
                    {modelDisplayName(model)}
                    {model.value !== 'default' && model.value !== model.displayName && (
                      <span className="model-option-alias">{model.value}</span>
                    )}
                  </span>
                  {description && <span className="model-option-desc">{description}</span>}
                </span>
                {isActive && <Check size={15} />}
              </button>
            )
          })}
          {effortAvailable && (
            <div className="model-effort-section" role="group" aria-label="推理等级">
              <div className="model-effort-head">
                <span>推理等级</span>
                <span>来自本机 Claude Code</span>
              </div>
              <div className="model-effort-slider">
                <input
                  type="range"
                  className="model-effort-range"
                  min={0}
                  max={sliderMax}
                  step={1}
                  value={safeSliderIndex}
                  disabled={disabled || loading}
                  aria-label="推理等级"
                  aria-valuetext={sliderLevel}
                  style={{ '--effort-fill': sliderFill } as CSSProperties}
                  data-effort-slider=""
                  onChange={(event) => {
                    setSliderIndex(Number(event.currentTarget.value))
                    setSliderDirty(true)
                  }}
                  onPointerUp={commitEffort}
                  onKeyUp={commitEffort}
                  onBlur={commitEffort}
                />
                <div className="model-effort-ticks" aria-hidden="true">
                  {effortLevels.map((level, index) => (
                    <span
                      key={level}
                      className={index === safeSliderIndex ? 'is-active' : ''}
                      data-effort-tick={level}
                    >
                      {level}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
