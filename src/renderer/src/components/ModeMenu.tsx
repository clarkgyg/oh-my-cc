import { useEffect, useRef, useState, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Code, FileText, Hand, ShieldAlert, Unplug, Zap } from 'lucide-react'
import { PERMISSION_MODES, modeLabel } from '@shared/modes'
import type { SdkPermissionMode, UiPermissionMode } from '@shared/types'
import { useAppStore } from '../store'

const MODE_ICONS: Record<UiPermissionMode, ComponentType<{ size?: number; strokeWidth?: number }>> = {
  default: Hand,
  acceptEdits: Code,
  plan: FileText,
  auto: Zap,
  bypassPermissions: Unplug,
}

export function ModeIcon({ mode, size = 18 }: { mode: UiPermissionMode; size?: number }) {
  const Icon = MODE_ICONS[mode]
  return <Icon size={size} strokeWidth={1.7} />
}

export function nextEnabledMode(
  current: UiPermissionMode,
  allowBypass: boolean,
  autoSupported?: boolean,
): UiPermissionMode {
  const enabled = PERMISSION_MODES.filter(
    (mode) =>
      (mode.id !== 'bypassPermissions' || allowBypass) &&
      !(mode.id === 'auto' && autoSupported === false),
  )
  const index = enabled.findIndex((mode) => mode.id === current)
  return enabled[(index + 1) % enabled.length]?.id ?? 'default'
}

interface ModeMenuProps {
  value: SdkPermissionMode | undefined
  onChange: (mode: UiPermissionMode) => void | Promise<void>
  allowBypass: boolean
  /** Local Claude settings set `permissions.disableBypassPermissionsMode: disable`. */
  bypassDisabled?: boolean
  autoSupported?: boolean
  disabled?: boolean
}

export function ModeMenu({
  value,
  onChange,
  allowBypass,
  bypassDisabled = false,
  autoSupported,
  disabled,
}: ModeMenuProps) {
  const [open, setOpen] = useState(false)
  const [confirmingBypass, setConfirmingBypass] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const current = (value && value !== 'dontAsk' ? value : 'default') as UiPermissionMode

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

  const selectMode = async (mode: UiPermissionMode) => {
    if (mode === 'auto' && autoSupported === false) return
    if (mode === 'bypassPermissions' && bypassDisabled) return
    if (mode === 'bypassPermissions' && !allowBypass) {
      setError(null)
      setOpen(false)
      setConfirmingBypass(true)
      return
    }
    setOpen(false)
    await onChange(mode)
  }

  const enableBypass = async () => {
    setBusy(true)
    setError(null)
    try {
      await window.ohMyCc.setClaudeBypassPermission(true)
      useAppStore.getState().bumpDefaultPermissionRevision()
      void useAppStore.getState().refreshClaudeConfig()
      setConfirmingBypass(false)
      await onChange('bypassPermissions')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mode-menu" ref={rootRef}>
      <button
        type="button"
        className="mode-trigger"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        title="切换权限模式（Shift+Tab）"
      >
        <ModeIcon mode={current} size={15} />
        <span>{modeLabel(value)}</span>
        <ChevronDown size={13} />
      </button>

      {open && (
        <div className="mode-popover" role="menu" aria-label="权限模式">
          <div className="mode-popover-head">
            <span>模式</span>
            <span className="mode-shortcut">⇧ + Tab 切换</span>
          </div>
          {PERMISSION_MODES.map((mode) => {
            const autoDisabled = mode.id === 'auto' && autoSupported === false
            const bypassLocked = mode.id === 'bypassPermissions' && !allowBypass
            const bypassUnavailable = mode.id === 'bypassPermissions' && bypassDisabled
            const active = mode.id === current
            return (
              <button
                key={mode.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                disabled={autoDisabled || bypassUnavailable}
                className={`mode-option ${active ? 'is-active' : ''} ${autoDisabled || bypassUnavailable ? 'is-disabled' : ''}`}
                onClick={() => void selectMode(mode.id)}
              >
                <span className="mode-option-icon">
                  <ModeIcon mode={mode.id} size={20} />
                </span>
                <span className="mode-option-text">
                  <span className="mode-option-label">
                    {mode.label}
                    {bypassUnavailable ? (
                      <span className="mode-lock">本机已禁用</span>
                    ) : (
                      bypassLocked && <span className="mode-lock">需先启用</span>
                    )}
                  </span>
                  <span className="mode-option-desc">
                    {bypassUnavailable
                      ? '本机 Claude Code 已禁用绕过权限模式'
                      : autoDisabled
                        ? '当前模型或本机 Claude 设置不允许自动模式'
                        : mode.description}
                  </span>
                </span>
                {active && <Check size={16} className="mode-check" />}
              </button>
            )
          })}
        </div>
      )}

      {confirmingBypass &&
        createPortal(
          <div
            className="modal-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !busy) setConfirmingBypass(false)
            }}
          >
            <div className="modal-card danger-modal" role="dialog" aria-modal="true" aria-labelledby="bypass-title">
              <div className="danger-icon">
                <ShieldAlert size={22} />
              </div>
              <h2 id="bypass-title">启用“绕过权限”？</h2>
              <p>
                  “绕过权限”模式下，Claude 会直接执行命令，<strong>连危险命令也不再询问</strong>。
                只建议在隔离的沙箱或虚拟机里使用。
              </p>
              <p className="muted">
                  启用后会写入本机 Claude Code 配置（skipDangerousModePermissionPrompt），Claude Code 本身也不再显示这项危险确认；你随时可以切回手动批准或接受编辑。
              </p>
              {error && <div className="inline-error">{error}</div>}
              <div className="modal-actions">
                <button type="button" className="ghost-button" disabled={busy} onClick={() => setConfirmingBypass(false)}>
                  取消
                </button>
                <button type="button" className="danger-button" disabled={busy} onClick={() => void enableBypass()}>
                  {busy ? '正在启用…' : '启用并切换'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
