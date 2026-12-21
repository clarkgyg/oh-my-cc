import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  ArchiveRestore,
  FileText,
  RotateCcw,
  Settings as SettingsIcon,
  Trash2,
  X,
} from 'lucide-react'
import type { SessionSummary } from '@shared/types'
import { useAppStore } from '../store'
import { basename, relativeTime } from '../lib/format'
import { requestExpandWorkspace } from '../lib/workspaceEvents'
import { DeleteSessionDialog } from './DeleteSessionDialog'

type SettingsSection = 'general' | 'archive'

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const settings = useAppStore((state) => state.settings)
  const runtime = useAppStore((state) => state.runtime)
  const appVersion = useAppStore((state) => state.appVersion)
  const sessions = useAppStore((state) => state.sessions)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const archiveSession = useAppStore((state) => state.archiveSession)
  const deleteSession = useAppStore((state) => state.deleteSession)
  const toast = useAppStore((state) => state.toast)

  const [section, setSection] = useState<SettingsSection>('general')
  const [pathInput, setPathInput] = useState(settings.claudeExecutablePath ?? '')
  const [savingPath, setSavingPath] = useState(false)
  const [savingToggle, setSavingToggle] = useState(false)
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
      if (event.key === 'Escape' && !deleteTarget) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose, deleteTarget])

  const savePath = async () => {
    setSavingPath(true)
    await updateSettings({ claudeExecutablePath: pathInput.trim() || null })
    setSavingPath(false)
  }

  const toggleBypass = async (checked: boolean) => {
    setSavingToggle(true)
    await updateSettings({ allowBypassPermissions: checked })
    setSavingToggle(false)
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
                      <span>{runtime.claudeVersion}</span>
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
                      checked={settings.allowBypassPermissions}
                      disabled={savingToggle}
                      onChange={(event) => void toggleBypass(event.target.checked)}
                    />
                    <span>
                      <span className="toggle-title">允许选择“绕过权限”模式</span>
                      <span className="toggle-desc">
                        关闭时，模式菜单里的“绕过权限”不可选。开启后仍会在切换时弹出一次风险确认。
                      </span>
                    </span>
                  </label>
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
                  <div className="setting-row setting-row-inline">
                    <span>版本</span>
                    <span>{appVersion}</span>
                  </div>
                  <p className="muted">
                    oh-my-cc 仅在本机使用。会话记录保存在应用数据目录；Claude Code 自己的会话与配置仍由本机 Claude Code 管理。
                  </p>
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
