import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  FileText,
  Monitor,
  Moon,
  RotateCcw,
  Settings as SettingsIcon,
  ShieldCheck,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import type { ClaudeDefaultPermissionModeSetting, SdkPermissionMode, SessionSummary } from '@shared/types'
import { modeLabel, PERMISSION_MODES } from '@shared/modes'
import { useAppStore } from '../store'
import { basename, normalizeError, relativeTime } from '../lib/format'
import { requestExpandWorkspace } from '../lib/workspaceEvents'
import { DeleteSessionDialog } from './DeleteSessionDialog'
import { ModeIcon } from './ModeMenu'

type SettingsSection = 'general' | 'archive'

const THEME_OPTIONS: Array<{
  id: 'light' | 'dark' | 'auto'
  label: string
  icon: typeof Sun
}> = [
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
  { id: 'auto', label: '跟随系统', icon: Monitor },
]

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const settings = useAppStore((state) => state.settings)
  const runtime = useAppStore((state) => state.runtime)
  const appVersion = useAppStore((state) => state.appVersion)
  const sessions = useAppStore((state) => state.sessions)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const archiveSession = useAppStore((state) => state.archiveSession)
  const deleteSession = useAppStore((state) => state.deleteSession)
  const toast = useAppStore((state) => state.toast)
  const defaultPermissionRevision = useAppStore((state) => state.defaultPermissionRevision)
  const bumpDefaultPermissionRevision = useAppStore((state) => state.bumpDefaultPermissionRevision)
  const claudeConfig = useAppStore((state) => state.claudeConfig)
  const claudeUpdate = useAppStore((state) => state.claudeUpdate)
  const claudeUpdateBusy = useAppStore((state) => state.claudeUpdateBusy)
  const checkClaudeUpdate = useAppStore((state) => state.checkClaudeUpdate)
  const updateClaudeCli = useAppStore((state) => state.updateClaudeCli)

  const [section, setSection] = useState<SettingsSection>('general')
  const [pathInput, setPathInput] = useState(settings.claudeExecutablePath ?? '')
  const [savingPath, setSavingPath] = useState(false)
  const [savingBypass, setSavingBypass] = useState(false)
  const [savingTheme, setSavingTheme] = useState(false)
  const [cliUpdateLog, setCliUpdateLog] = useState('')
  const [cliUpdateError, setCliUpdateError] = useState<string | null>(null)
  const [claudeDefaultMode, setClaudeDefaultMode] = useState<SdkPermissionMode>('default')
  const [savedClaudeDefaultMode, setSavedClaudeDefaultMode] = useState<SdkPermissionMode>('default')
  const [claudeDefaultMeta, setClaudeDefaultMeta] = useState<{
    configured: boolean
    error?: string
  } | null>(null)
  const [savingDefaultMode, setSavingDefaultMode] = useState(false)
  const savedDefaultModeRef = useRef<SdkPermissionMode>('default')
  const selectedDefaultModeRef = useRef<SdkPermissionMode>('default')
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const modeMenuRef = useRef<HTMLDivElement>(null)
  const permissionMenuRef = useRef<HTMLDivElement>(null)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SessionSummary | null>(null)
  const [deleting, setDeleting] = useState(false)

  const archivedSessions = useMemo(
    () =>
      sessions
        .filter((session) => session.archived === true)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions],
  )

  useEffect(() => {
    setPathInput(settings.claudeExecutablePath ?? '')
  }, [settings.claudeExecutablePath])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleteTarget && !modeMenuOpen) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose, deleteTarget, modeMenuOpen])

  useEffect(() => {
    if (!modeMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(event.target as Node)) {
        setModeMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setModeMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    // The menu overlays the content below the trigger; scroll the settings
    // body just enough to reveal the whole panel when it extends past the
    // visible area. (scrollIntoView ignores absolutely positioned children
    // whose overflow is clipped by the scroller.)
    const frame = requestAnimationFrame(() => {
      const menu = permissionMenuRef.current
      const scroller = menu?.closest('.settings-body') as HTMLElement | null
      if (!menu || !scroller) return
      const menuRect = menu.getBoundingClientRect()
      const scrollerRect = scroller.getBoundingClientRect()
      const margin = 12
      let delta = 0
      if (menuRect.bottom > scrollerRect.bottom - margin) {
        delta = menuRect.bottom - (scrollerRect.bottom - margin)
      } else if (menuRect.top < scrollerRect.top + margin) {
        delta = menuRect.top - (scrollerRect.top + margin)
      }
      if (delta !== 0) scroller.scrollTop += delta
    })
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [modeMenuOpen])

  const savePath = async () => {
    setSavingPath(true)
    await updateSettings({ claudeExecutablePath: pathInput.trim() || null })
    setSavingPath(false)
  }

  const toggleBypass = async (checked: boolean) => {
    if (savingBypass) return
    setSavingBypass(true)
    try {
      await window.ohMyCc.setClaudeBypassPermission(checked)
      bumpDefaultPermissionRevision()
      await useAppStore.getState().refreshClaudeConfig()
      toast(checked ? '已在本机 Claude Code 配置中启用绕过权限' : '已在本机 Claude Code 配置中关闭绕过权限', 'success')
    } catch (error) {
      toast(normalizeError(error), 'error')
    } finally {
      setSavingBypass(false)
    }
  }

  const themeChoice: 'light' | 'dark' | 'auto' =
    !claudeConfig?.theme || claudeConfig.theme === 'auto'
      ? 'auto'
      : /^dark/i.test(claudeConfig.theme)
        ? 'dark'
        : 'light'

  const selectTheme = async (choice: 'light' | 'dark' | 'auto') => {
    if (savingTheme || !claudeConfig || choice === themeChoice) return
    setSavingTheme(true)
    try {
      await window.ohMyCc.setClaudeTheme(choice)
      bumpDefaultPermissionRevision()
      await useAppStore.getState().refreshClaudeConfig()
    } catch (error) {
      toast(normalizeError(error), 'error')
    } finally {
      setSavingTheme(false)
    }
  }

  const manualCheckClaudeUpdate = async () => {
    setCliUpdateError(null)
    setCliUpdateLog('')
    const status = await checkClaudeUpdate()
    if (!status) return
    if (!status.ok) {
      toast(status.error ?? '检查更新失败', 'error')
    } else if (status.updateAvailable) {
      toast(`发现新版本 ${status.latestVersion}`, 'info')
    } else {
      toast(`已是最新版本 ${status.latestVersion ?? status.currentVersion ?? ''}`.trim(), 'success')
    }
  }

  const manualUpdateClaudeCli = async () => {
    setCliUpdateError(null)
    setCliUpdateLog('')
    const result = await updateClaudeCli()
    if (!result) return
    if (result.output) setCliUpdateLog(result.output)
    if (!result.ok) {
      const message = result.error ?? (result.output || 'Claude Code CLI 更新失败。')
      setCliUpdateError(message)
      toast(message, 'error')
    } else if (result.status.error) {
      toast(result.status.error, 'info')
    } else {
      toast('Claude Code CLI 更新完成', 'success')
    }
  }

  const cliUpdateStatusText = (() => {
    if (claudeUpdateBusy === 'update') return '正在更新…'
    if (claudeUpdateBusy === 'check') return '正在检查更新…'
    if (!claudeUpdate) return '尚未检查'
    if (!claudeUpdate.ok) return claudeUpdate.error ?? '检查更新失败'
    if (!claudeUpdate.currentVersion) {
      return claudeUpdate.latestVersion
        ? `无法识别当前版本，最新版 ${claudeUpdate.latestVersion}`
        : '无法识别当前版本'
    }
    if (claudeUpdate.updateAvailable) {
      return `有新版本 ${claudeUpdate.latestVersion}（当前 ${claudeUpdate.currentVersion}）`
    }
    return `已是最新版本 ${claudeUpdate.latestVersion ?? claudeUpdate.currentVersion}`
  })()
  const cliVersionLabel = runtime.claudeVersion
    ? runtime.claudeVersion.replace(/\s*\(Claude Code\)\s*$/i, '')
    : null
  const cliInstallMethodLabel = !claudeUpdate
    ? '尚未检测'
    : claudeUpdate.installMethod === 'winget'
      ? 'WinGet'
      : claudeUpdate.installMethod === 'npm'
        ? 'npm 全局安装'
        : claudeUpdate.installMethod === 'native'
          ? '官方原生安装'
          : '自动（CLI 自带更新）'
  const cliUpdaterTitle =
    claudeUpdate?.installMethod === 'winget'
      ? '将运行 winget upgrade Anthropic.ClaudeCode'
      : '将运行 claude update'
  const cliUpdateTone = claudeUpdateBusy
    ? 'busy'
    : !claudeUpdate
      ? 'busy'
      : !claudeUpdate.ok
        ? 'error'
        : !claudeUpdate.currentVersion
          ? 'warn'
          : claudeUpdate.updateAvailable
            ? 'update'
            : 'ok'

  const applyLocalDefaultMode = useCallback(
    (state: ClaudeDefaultPermissionModeSetting) => {
      const previousSaved = savedDefaultModeRef.current
      const wasDirty = selectedDefaultModeRef.current !== previousSaved
      savedDefaultModeRef.current = state.mode
      setSavedClaudeDefaultMode(state.mode)
      setClaudeDefaultMeta({ configured: state.configured, ...(state.error ? { error: state.error } : {}) })
      if (!wasDirty) {
        selectedDefaultModeRef.current = state.mode
        setClaudeDefaultMode(state.mode)
      }
      // An external edit changed the local Claude default: let the
      // new-session screen refresh its default too.
      if (state.mode !== previousSaved) bumpDefaultPermissionRevision()
    },
    [bumpDefaultPermissionRevision],
  )

  const refreshLocalDefaultMode = useCallback(async () => {
    try {
      applyLocalDefaultMode(await window.ohMyCc.getClaudeDefaultPermissionMode())
    } catch (error) {
      setClaudeDefaultMeta({ configured: false, error: normalizeError(error) })
    }
  }, [applyLocalDefaultMode])

  useEffect(() => {
    void refreshLocalDefaultMode()
  }, [refreshLocalDefaultMode, defaultPermissionRevision])

  useEffect(() => {
    const timer = window.setInterval(() => void refreshLocalDefaultMode(), 2000)
    const onFocus = () => void refreshLocalDefaultMode()
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [refreshLocalDefaultMode])

  const defaultModeDirty = claudeDefaultMode !== savedClaudeDefaultMode
  const allowBypass = claudeConfig?.allowBypass ?? false
  const bypassDisabled = claudeConfig?.bypassDisabled ?? false
  const defaultModeNeedsBypass = claudeDefaultMode === 'bypassPermissions' && !allowBypass

  const selectDefaultMode = (next: SdkPermissionMode) => {
    selectedDefaultModeRef.current = next
    setClaudeDefaultMode(next)
    setModeMenuOpen(false)
  }

  const saveDefaultPermissionMode = async () => {
    if (savingDefaultMode || !defaultModeDirty || defaultModeNeedsBypass) return
    setSavingDefaultMode(true)
    try {
      const saved = await window.ohMyCc.setClaudeDefaultPermissionMode(claudeDefaultMode)
      savedDefaultModeRef.current = saved.mode
      selectedDefaultModeRef.current = saved.mode
      setSavedClaudeDefaultMode(saved.mode)
      setClaudeDefaultMode(saved.mode)
      setClaudeDefaultMeta({ configured: saved.configured, ...(saved.error ? { error: saved.error } : {}) })
      bumpDefaultPermissionRevision()
      toast('默认权限已保存到本机 Claude Code 设置', 'success')
    } catch (error) {
      toast(normalizeError(error), 'error')
    } finally {
      setSavingDefaultMode(false)
    }
  }

  const openLogDirectory = async () => {
    try {
      const error = await window.ohMyCc.openLogDirectory()
      if (error) toast(`无法打开日志目录：${error}`, 'error')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const restoreSession = async (session: SessionSummary) => {
    if (restoringId) return
    setRestoringId(session.id)
    const ok = await archiveSession(session.id, false)
    setRestoringId(null)
    if (!ok) return
    // The workspace may have been collapsed (or hidden while empty); make
    // sure the restored session is visible in the left workspace list.
    requestExpandWorkspace(session.cwd)
  }

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    const ok = await deleteSession(deleteTarget.id)
    setDeleting(false)
    if (ok) setDeleteTarget(null)
  }

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !deleteTarget) onClose()
      }}
    >
      <div className="modal-card settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="设置导航">
            <div className="settings-nav-title">设置</div>
            <button
              type="button"
              className={`settings-nav-item ${section === 'general' ? 'is-active' : ''}`}
              aria-current={section === 'general' ? 'page' : undefined}
              onClick={() => setSection('general')}
            >
              <SettingsIcon size={16} />
              <span>本机设置</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${section === 'archive' ? 'is-active' : ''}`}
              aria-current={section === 'archive' ? 'page' : undefined}
              onClick={() => setSection('archive')}
            >
              <Archive size={16} />
              <span>归档管理</span>
              {archivedSessions.length > 0 && (
                <span className="settings-nav-badge">{archivedSessions.length}</span>
              )}
            </button>
          </nav>

          <div className="settings-content">
            <div className="settings-head">
              <div>
                <div className="eyebrow">设置</div>
                <h2 id="settings-title">{section === 'general' ? '本机设置' : '归档管理'}</h2>
              </div>
              <button type="button" className="icon-button" onClick={onClose} aria-label="关闭设置">
                <X size={18} />
              </button>
            </div>

            {section === 'general' ? (
              <div className="settings-body">
                <section className="settings-section">
                  <h3>Claude Code</h3>
                  <p className="muted">
                    应用通过 Agent SDK 驱动本机已安装的 Claude Code。登录、模型和配置都由它管理，这里不保存任何账号凭据。
                  </p>
                  <div className="setting-row">
                    <span>可执行文件</span>
                    <code className="setting-value" title={runtime.claudePath ?? ''}>
                      {runtime.claudePath ?? '未找到'}
                    </code>
                  </div>
                  {runtime.claudeVersion && (
                    <div className="setting-row setting-row-inline">
                      <span>版本</span>
                      <span>{cliVersionLabel}</span>
                    </div>
                  )}
                  {claudeConfig?.outputStyle && (
                    <div className="setting-row setting-row-inline">
                      <span>输出风格</span>
                      <span>{claudeConfig.outputStyle}</span>
                    </div>
                  )}
                  {claudeConfig?.language && (
                    <div className="setting-row setting-row-inline">
                      <span>回复语言</span>
                      <span>{claudeConfig.language}</span>
                    </div>
                  )}
                  {claudeConfig?.alwaysThinkingEnabled !== null &&
                    claudeConfig?.alwaysThinkingEnabled !== undefined && (
                      <div className="setting-row setting-row-inline">
                        <span>始终思考</span>
                        <span>{claudeConfig.alwaysThinkingEnabled ? '开启' : '关闭'}</span>
                      </div>
                    )}
                  {claudeConfig?.fastMode !== null && claudeConfig?.fastMode !== undefined && (
                    <div className="setting-row setting-row-inline">
                      <span>快速模式</span>
                      <span>{claudeConfig.fastMode ? '开启' : '关闭'}</span>
                    </div>
                  )}
                  {runtime.error && <div className="inline-error">{runtime.error}</div>}
                  <label className="field-label" htmlFor="claude-exe-path">
                    手动指定 claude.exe 路径（留空则自动探测）
                  </label>
                  <input
                    id="claude-exe-path"
                    className="text-input"
                    value={pathInput}
                    onChange={(event) => setPathInput(event.target.value)}
                    placeholder="例如 C:\Users\你\.local\bin\claude.exe"
                    spellCheck={false}
                  />
                  <div className="field-actions">
                    <button type="button" className="primary-button small" disabled={savingPath} onClick={() => void savePath()}>
                      {savingPath ? '正在保存…' : '保存路径'}
                    </button>
                  </div>
                </section>

                <section className="settings-section">
                  <h3>权限</h3>
                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={allowBypass}
                      disabled={savingBypass || bypassDisabled}
                      onChange={(event) => void toggleBypass(event.target.checked)}
                    />
                    <span>
                      <span className="toggle-title">允许选择“绕过权限”模式</span>
                      <span className="toggle-desc">
                        状态来自本机 Claude Code 配置的 <code>skipDangerousModePermissionPrompt</code>；勾选或取消会写入该设置。关闭时模式菜单里的“绕过权限”不可选。
                      </span>
                    </span>
                  </label>
                  {bypassDisabled && (
                    <p className="muted">
                      本机 Claude Code 已禁用“绕过权限”模式（<code>permissions.disableBypassPermissionsMode = disable</code>）。
                    </p>
                  )}
                  <div className="default-permission-field">
                    <div className="default-permission-row">
                      <span id="default-permission-label" className="default-permission-label">
                        默认会话权限
                      </span>
                      <div className="settings-mode-menu" ref={modeMenuRef}>
                        <div className="settings-select-wrap">
                          <span className="settings-select-icon" aria-hidden="true">
                            {claudeDefaultMode === 'dontAsk' ? (
                              <ShieldCheck size={15} strokeWidth={1.8} />
                            ) : (
                              <ModeIcon mode={claudeDefaultMode} size={15} />
                            )}
                          </span>
                          <button
                            type="button"
                            id="default-permission-mode"
                            className="settings-select settings-select-trigger"
                            aria-haspopup="listbox"
                            aria-expanded={modeMenuOpen}
                            aria-controls="default-permission-mode-menu"
                            aria-labelledby="default-permission-label default-permission-mode"
                            disabled={savingDefaultMode}
                            onClick={() => setModeMenuOpen((open) => !open)}
                          >
                            <span className="settings-select-value">{modeLabel(claudeDefaultMode)}</span>
                          </button>
                          <ChevronDown
                            size={15}
                            strokeWidth={2}
                            className="settings-select-chevron"
                            aria-hidden="true"
                          />
                        </div>
                        {modeMenuOpen && (
                          <div
                            id="default-permission-mode-menu"
                            ref={permissionMenuRef}
                            className="settings-permission-menu"
                            role="listbox"
                            aria-labelledby="default-permission-label"
                          >
                            {PERMISSION_MODES.map((item) => {
                              const active = item.id === claudeDefaultMode
                              const bypassLocked =
                                item.id === 'bypassPermissions' && !allowBypass
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  role="option"
                                  aria-selected={active}
                                  className={`mode-option ${active ? 'is-active' : ''}`}
                                  onClick={() => selectDefaultMode(item.id)}
                                >
                                  <span className="mode-option-icon">
                                    <ModeIcon mode={item.id} size={20} />
                                  </span>
                                  <span className="mode-option-text">
                                    <span className="mode-option-label">
                                      {item.label}
                                      {bypassLocked && <span className="mode-lock">需先启用</span>}
                                    </span>
                                    <span className="mode-option-desc">{item.description}</span>
                                  </span>
                                  {active && <Check size={16} className="mode-check" />}
                                </button>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                    <p className="muted">
                      修改并保存会写入本机 Claude Code 用户设置（默认 <code>~/.claude/settings.json</code>）的 <code>permissions.defaultMode</code>；在外部修改该文件时，这里也会自动更新。新的会话会以此作为默认权限，Claude Code 项目级/本地设置仍可能覆盖它。
                    </p>
                    {claudeDefaultMeta?.error && <div className="inline-error">{claudeDefaultMeta.error}</div>}
                    {claudeDefaultMeta && !claudeDefaultMeta.error && !claudeDefaultMeta.configured && (
                      <p className="muted">本机 Claude Code 用户设置中尚未显式配置默认权限，当前显示为“手动批准”。</p>
                    )}
                    {defaultModeNeedsBypass && (
                      <p className="muted">保存前请先开启上方“允许选择‘绕过权限’模式”（会写入本机 Claude Code 配置）。</p>
                    )}
                    <div className="field-actions">
                      <button
                        type="button"
                        className="primary-button small"
                        disabled={!defaultModeDirty || savingDefaultMode || defaultModeNeedsBypass}
                        onClick={() => void saveDefaultPermissionMode()}
                      >
                        {savingDefaultMode ? '正在保存…' : '保存默认权限'}
                      </button>
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <h3>外观</h3>
                  <div className="theme-options-title">界面主题</div>
                  <div className="theme-options" role="radiogroup" aria-label="界面主题">
                    {THEME_OPTIONS.map((option) => {
                      const Icon = option.icon
                      const active = themeChoice === option.id
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`theme-option ${active ? 'is-active' : ''}`}
                          disabled={savingTheme || !claudeConfig}
                          onClick={() => void selectTheme(option.id)}
                        >
                          <Icon size={20} strokeWidth={1.8} aria-hidden="true" />
                          <span>{option.label}</span>
                        </button>
                      )
                    })}
                  </div>
                  <p className="muted theme-options-hint">
                    主题取本机 Claude Code 配置的 <code>theme</code>；选择会写入 <code>~/.claude/settings.json</code>，在外部修改该配置时也会自动同步。
                  </p>
                </section>

                <section className="settings-section">
                  <h3>日志</h3>
                  <p className="muted">
                    主进程关键事件会按天写入应用数据目录下的 <code>logs</code>（启动、会话与运行时、SSH、存储、崩溃等，不含消息正文和凭据），单个文件超过 5 MB 会自动轮转，最多保留 30 天。
                  </p>
                  <div className="field-actions">
                    <button type="button" className="primary-button small" onClick={() => void openLogDirectory()}>
                      打开日志目录
                    </button>
                  </div>
                </section>

                <section className="settings-section">
                  <h3>关于</h3>
                  <div className="about-card">
                    <div className="about-head">
                      <div className="about-brand-row">
                        <span className="about-brand-name">oh-my-cc</span>
                        <span className="about-version-pill">v{appVersion}</span>
                      </div>
                      <p className="about-desc">
                        仅在本机使用。会话记录保存在应用数据目录；Claude Code 自己的会话与配置仍由本机 Claude Code 管理。
                      </p>
                    </div>
                    <div className="about-divider" />
                    <div className="about-cli-head">
                      <div className="about-cli-title">
                        <Terminal size={15} strokeWidth={1.8} aria-hidden="true" />
                        <span>Claude Code CLI</span>
                      </div>
                      <div className="about-cli-actions">
                        <button
                          type="button"
                          className="ghost-button small"
                          disabled={claudeUpdateBusy !== null}
                          onClick={() => void manualCheckClaudeUpdate()}
                        >
                          {claudeUpdateBusy === 'check' ? '检查中…' : '检查更新'}
                        </button>
                        {claudeUpdate?.ok && claudeUpdate.updateAvailable && (
                          <button
                            type="button"
                            className="primary-button small"
                            title={cliUpdaterTitle}
                            disabled={claudeUpdateBusy !== null || !runtime.claudePath}
                            onClick={() => void manualUpdateClaudeCli()}
                          >
                            {claudeUpdateBusy === 'update'
                              ? '更新中…'
                              : `更新到 ${claudeUpdate.latestVersion ?? ''}`.trim()}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="about-cli-meta">
                      <span className="about-cli-version">{cliVersionLabel ?? '未找到'}</span>
                      <span className="about-meta-sep">·</span>
                      <span>{cliInstallMethodLabel}</span>
                    </div>
                    <div className={`about-status is-${cliUpdateTone}`} role="status" aria-atomic="true">
                      <span className="about-status-dot" aria-hidden="true" />
                      <span>{cliUpdateStatusText}</span>
                    </div>
                    {cliUpdateError && <div className="inline-error">{cliUpdateError}</div>}
                    {cliUpdateLog && <pre className="cli-update-log">{cliUpdateLog}</pre>}
                  </div>
                </section>
              </div>
            ) : (
              <div className="settings-body archive-body">
                <p className="archive-intro">
                  已归档的会话不会显示在左侧工作区中。你可以把它还原回工作区，或彻底删除它在本机的记录和 Claude Code 转录。
                </p>
                {archivedSessions.length === 0 ? (
                  <div className="archive-empty">
                    <Archive size={30} strokeWidth={1.4} />
                    <div>还没有归档的会话</div>
                    <div className="archive-empty-hint">在左侧会话的“…”菜单中选择“归档”即可移到这里。</div>
                  </div>
                ) : (
                  <div className="archive-list">
                    {archivedSessions.map((session) => (
                      <div className="archive-row" key={session.id} data-archive-id={session.id}>
                        <span className="archive-row-icon">
                          <FileText size={16} />
                        </span>
                        <div className="archive-row-main">
                          <div className="archive-row-title" title={session.title}>
                            {session.title}
                          </div>
                          <div className="archive-row-meta">
                            <span title={session.cwd}>{basename(session.cwd) || '未知工作区'}</span>
                            <span>·</span>
                            <span>{relativeTime(session.updatedAt)}归档</span>
                          </div>
                        </div>
                        <div className="archive-row-actions">
                          <button
                            type="button"
                            className="archive-action is-restore"
                            disabled={restoringId === session.id || deleting}
                            onClick={() => void restoreSession(session)}
                          >
                            {restoringId === session.id ? (
                              <ArchiveRestore size={14} className="spin" />
                            ) : (
                              <RotateCcw size={14} />
                            )}
                            {restoringId === session.id ? '还原中…' : '还原'}
                          </button>
                          <button
                            type="button"
                            className="archive-action is-delete"
                            disabled={restoringId !== null || deleting}
                            onClick={() => setDeleteTarget(session)}
                          >
                            <Trash2 size={14} /> 删除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {deleteTarget && (
        <DeleteSessionDialog
          session={deleteTarget}
          deleting={deleting}
          onCancel={() => {
            if (!deleting) setDeleteTarget(null)
          }}
          onConfirm={() => void confirmDelete()}
        />
      )}
    </div>,
    document.body,
  )
}
