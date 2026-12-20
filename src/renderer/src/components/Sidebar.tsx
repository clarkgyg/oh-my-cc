import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  ArchiveRestore,
  Folder,
  FolderOpen,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react'
import type { SessionStatus, SessionSummary } from '@shared/types'
import { mergeWorkspacePaths, workspaceKey } from '@shared/workspaces'
import { useAppStore } from '../store'
import { basename, relativeTime } from '../lib/format'
import { groupSessionsByWorkspace } from '../lib/workspaceGroups'

const STATUS_TEXT: Record<SessionStatus, string> = {
  idle: '',
  running: '运行中',
  awaiting_permission: '等待审批',
  error: '出错',
}

const COLLAPSED_WORKSPACES_KEY = 'oh-my-cc:collapsed-workspaces'

function readCollapsedWorkspaces(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_WORKSPACES_KEY)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((item): item is string => typeof item === 'string'))
  } catch {
    return new Set()
  }
}

function DeleteSessionDialog({
  session,
  deleting,
  onCancel,
  onConfirm,
}: {
  session: SessionSummary
  deleting: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleting) onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [deleting, onCancel])

  const active = session.status === 'running' || session.status === 'awaiting_permission'

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !deleting) onCancel()
      }}
    >
      <div className="modal-card danger-modal" role="dialog" aria-modal="true" aria-labelledby="delete-session-title">
        <div className="danger-icon">
          <Trash2 size={20} />
        </div>
        <h2 id="delete-session-title">彻底删除这个会话？</h2>
        <p>
          将永久删除会话「{session.title}」在本应用里的记录，以及本机 Claude Code 的会话转录（包括子代理记录）。
          <strong>此操作不可撤销。</strong>
        </p>
        {active && <p className="muted">这个会话当前正在运行，请先点击输入框旁的停止按钮，等状态变为空闲后再删除。</p>}
        <div className="delete-target">
          <span>工作目录</span>
          <code>{session.cwd}</code>
        </div>
        <div className="modal-actions">
          <button type="button" className="ghost-button" disabled={deleting} onClick={onCancel}>
            取消
          </button>
          <button type="button" className="danger-button" disabled={deleting || active} onClick={onConfirm}>
            {deleting ? '正在删除…' : '彻底删除'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function Sidebar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const sessions = useAppStore((state) => state.sessions)
  const selectedId = useAppStore((state) => state.selectedId)
  const selectSession = useAppStore((state) => state.selectSession)
  const renameSession = useAppStore((state) => state.renameSession)
  const archiveSession = useAppStore((state) => state.archiveSession)
  const deleteSession = useAppStore((state) => state.deleteSession)
  const settingsWorkspaces = useAppStore((state) => state.settings.workspaces)
  const settingsLastFolder = useAppStore((state) => state.settings.lastFolder)
  const unreadSessions = useAppStore((state) => state.unreadSessions)

  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [menuId, setMenuId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<SessionSummary | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Set<string>>(readCollapsedWorkspaces)

  const archivedCount = sessions.filter((session) => session.archived).length
  const canonicalWorkspaces = useMemo(
    () => mergeWorkspacePaths(settingsWorkspaces, settingsLastFolder ? [settingsLastFolder] : []),
    [settingsWorkspaces, settingsLastFolder],
  )

  const groups = useMemo(() => {
    const filtered = sessions.filter((session) => {
      if (Boolean(session.archived) !== showArchived) return false
      if (!query.trim()) return true
      const needle = query.trim().toLowerCase()
      return session.title.toLowerCase().includes(needle) || session.cwd.toLowerCase().includes(needle)
    })
    return groupSessionsByWorkspace(filtered, canonicalWorkspaces)
  }, [sessions, query, showArchived, canonicalWorkspaces])

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_WORKSPACES_KEY, JSON.stringify([...collapsedWorkspaces]))
    } catch {
      // Collapse state is a convenience; storage can be unavailable.
    }
  }, [collapsedWorkspaces])

  useEffect(() => {
    if (!selectedId) return
    const selected = sessions.find((session) => session.id === selectedId)
    if (!selected) return
    const key = selected.cwd.trim() ? workspaceKey(selected.cwd) : '(unknown)'
    setCollapsedWorkspaces((previous) => {
      if (!previous.has(key)) return previous
      const next = new Set(previous)
      next.delete(key)
      return next
    })
    // Only react to selecting a different session; collapsing the active
    // workspace manually must stay collapsed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId])

  const toggleWorkspace = (key: string) => {
    setMenuId(null)
    setCollapsedWorkspaces((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const startRename = (session: SessionSummary) => {
    setMenuId(null)
    setEditingId(session.id)
    setEditValue(session.title)
  }

  const commitRename = async (session: SessionSummary) => {
    const value = editValue.trim()
    setEditingId(null)
    if (value && value !== session.title) await renameSession(session.id, value)
  }

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    const ok = await deleteSession(deleteTarget.id)
    setDeleting(false)
    if (ok) setDeleteTarget(null)
  }

  return (
    <aside className="sidebar" aria-label="会话侧边栏">
      <div className="brand">
        <div className="brand-mark">cc</div>
        <div className="brand-text">
          <div className="brand-name">oh-my-cc</div>
          <div className="brand-sub">Claude Code 本地工作台</div>
        </div>
      </div>

      <button
        type="button"
        className={`new-session-button ${selectedId === null ? 'is-active' : ''}`}
        onClick={() => void selectSession(null)}
      >
        <Plus size={16} />
        <span>新建会话</span>
      </button>

      <div className="sidebar-search">
        <Search size={14} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索会话"
          aria-label="搜索会话"
        />
        {query && (
          <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="清除搜索">
            <X size={13} />
          </button>
        )}
      </div>

      <div className="session-scroll">
        {groups.length === 0 && (
          <div className="sidebar-empty">
            {showArchived ? '还没有归档的会话。' : query ? '没有匹配的会话。' : '还没有会话，点击上方开始一个。'}
          </div>
        )}
        {groups.map((group, groupIndex) => {
          const expanded = query.trim().length > 0 || !collapsedWorkspaces.has(group.key)
          const listId = `workspace-sessions-${groupIndex}`
          return (
          <div className="session-group" key={group.key}>
            <button
              type="button"
              className={`group-title ${expanded ? 'is-expanded' : 'is-collapsed'}`}
              title={group.cwd}
              aria-expanded={expanded}
              aria-controls={expanded ? listId : undefined}
              onClick={() => toggleWorkspace(group.key)}
            >
              {expanded ? (
                <FolderOpen size={14} aria-hidden="true" />
              ) : (
                <Folder size={14} aria-hidden="true" />
              )}
              <span>{group.cwd === '(unknown)' ? '未知项目' : basename(group.cwd)}</span>
            </button>
            {expanded && (
            <div id={listId} className="session-group-list">
            {group.list.map((session) => {
              const active = session.id === selectedId
              const editing = editingId === session.id
              const unread = Boolean(unreadSessions[session.id])
              const running = session.status === 'running'
              const awaiting = session.status === 'awaiting_permission'
              const indicatorTitle = running
                ? '运行中'
                : awaiting
                  ? '等待审批'
                  : session.status === 'error'
                    ? '出错'
                    : unread
                      ? '已完成，未读'
                      : '已读'
              return (
                <div
                  key={session.id}
                  className={`session-item ${active ? 'is-active' : ''}`}
                  data-session-id={session.id}
                >
                  <button
                    type="button"
                    className="session-main"
                    onClick={() => void selectSession(session.id)}
                    title={session.title}
                  >
                    <span
                      className={`session-state-indicator status-${session.status} ${unread ? 'is-unread' : ''}`}
                      title={indicatorTitle}
                      aria-label={indicatorTitle}
                      role="img"
                    >
                      {running || awaiting ? (
                        <LoaderCircle size={14} className={`session-state-spinner ${awaiting ? 'is-permission' : ''} spin`} />
                      ) : (
                        <span
                          className={`session-state-dot ${
                            session.status === 'error'
                              ? 'is-error'
                              : unread
                                ? 'is-unread'
                                : 'is-read'
                          }`}
                        />
                      )}
                    </span>
                    <span className="session-text">
                      {editing ? (
                        <input
                          className="rename-input"
                          autoFocus
                          value={editValue}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => setEditValue(event.target.value)}
                          onBlur={() => void commitRename(session)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              void commitRename(session)
                            } else if (event.key === 'Escape') {
                              setEditingId(null)
                            }
                          }}
                          aria-label="会话标题"
                        />
                      ) : (
                        <span className="session-title">{session.title}</span>
                      )}
                      <span className="session-meta">
                        {session.status !== 'idle' ? (
                          <span className={`status-text status-text-${session.status}`}>{STATUS_TEXT[session.status]}</span>
                        ) : (
                          <span>{relativeTime(session.updatedAt)}</span>
                        )}
                        {session.archived && <span> · 已归档</span>}
                      </span>
                    </span>
                  </button>

                  {!editing && (
                    <button
                      type="button"
                      className="session-more"
                      aria-label="会话操作"
                      onClick={(event) => {
                        event.stopPropagation()
                        setMenuId((current) => (current === session.id ? null : session.id))
                      }}
                    >
                      <MoreHorizontal size={15} />
                    </button>
                  )}

                  {menuId === session.id && (
                    <>
                      <div className="menu-backdrop" onClick={() => setMenuId(null)} />
                      <div className="session-menu" role="menu">
                        <button type="button" role="menuitem" onClick={() => startRename(session)}>
                          <Pencil size={14} /> 重命名
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenuId(null)
                            void archiveSession(session.id, !session.archived)
                          }}
                        >
                          {session.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                          {session.archived ? '取消归档' : '归档'}
                        </button>
                        <div className="menu-separator" role="separator" />
                        <button
                          type="button"
                          role="menuitem"
                          className="danger-menu-item"
                          onClick={() => {
                            setMenuId(null)
                            setDeleteTarget(session)
                          }}
                        >
                          <Trash2 size={14} /> 删除
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )
            })}
            </div>
            )}
          </div>
          )
        })}
      </div>

      <div className="sidebar-footer">
        {archivedCount > 0 && (
          <button
            type="button"
            className={`sidebar-foot-button ${showArchived ? 'is-active' : ''}`}
            onClick={() => setShowArchived((value) => !value)}
          >
            {showArchived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
            <span>{showArchived ? '返回活跃会话' : `已归档 (${archivedCount})`}</span>
          </button>
        )}
        <button type="button" className="sidebar-foot-button" onClick={onOpenSettings}>
          <Settings size={15} />
          <span>设置</span>
        </button>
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
    </aside>
  )
}
