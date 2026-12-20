import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Folder,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react'
import type { SessionStatus, SessionSummary } from '@shared/types'
import { mergeWorkspacePaths } from '@shared/workspaces'
import { useAppStore } from '../store'
import { basename, relativeTime } from '../lib/format'
import { groupSessionsByWorkspace } from '../lib/workspaceGroups'
import { collapsedWorkspaceKey, EXPAND_WORKSPACE_EVENT } from '../lib/workspaceEvents'
import { BrandMark } from './BrandMark'
import { DeleteSessionDialog } from './DeleteSessionDialog'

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

export function Sidebar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const sessions = useAppStore((state) => state.sessions)
  const selectedId = useAppStore((state) => state.selectedId)
  const sshViewOpen = useAppStore((state) => state.sshViewOpen)
  const openSshPanel = useAppStore((state) => state.openSshPanel)
  const selectSession = useAppStore((state) => state.selectSession)
  const renameSession = useAppStore((state) => state.renameSession)
  const archiveSession = useAppStore((state) => state.archiveSession)
  const deleteSession = useAppStore((state) => state.deleteSession)
  const settingsWorkspaces = useAppStore((state) => state.settings.workspaces)
  const settingsLastFolder = useAppStore((state) => state.settings.lastFolder)
  const unreadSessions = useAppStore((state) => state.unreadSessions)

  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchCloseTimerRef = useRef<number | null>(null)
  const [menuId, setMenuId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<SessionSummary | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Set<string>>(readCollapsedWorkspaces)

  useEffect(() => {
    if (!searchOpen) return
    const frame = window.requestAnimationFrame(() => searchInputRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [searchOpen])

  const closeSearch = () => {
    if (searchCloseTimerRef.current !== null) {
      window.clearTimeout(searchCloseTimerRef.current)
      searchCloseTimerRef.current = null
    }
    setSearchOpen(false)
    setQuery('')
  }

  useEffect(
    () => () => {
      if (searchCloseTimerRef.current !== null) {
        window.clearTimeout(searchCloseTimerRef.current)
      }
    },
    [],
  )

  const canonicalWorkspaces = useMemo(
    () => mergeWorkspacePaths(settingsWorkspaces, settingsLastFolder ? [settingsLastFolder] : []),
    [settingsWorkspaces, settingsLastFolder],
  )

  const groups = useMemo(() => {
    const filtered = sessions.filter((session) => {
      // Archived sessions live in 设置 → 归档管理 and are not shown in the
      // sidebar workspace list until they are restored.
      if (session.archived) return false
      if (!query.trim()) return true
      const needle = query.trim().toLowerCase()
      return session.title.toLowerCase().includes(needle) || session.cwd.toLowerCase().includes(needle)
    })
    return groupSessionsByWorkspace(filtered, canonicalWorkspaces)
  }, [sessions, query, canonicalWorkspaces])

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
    const key = collapsedWorkspaceKey(selected.cwd)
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

  useEffect(() => {
    // Settings → 归档管理 dispatches this after restoring a session so its
    // workspace is visible again even if it was collapsed before.
    const onExpandWorkspace = (event: Event) => {
      const key = (event as CustomEvent<string>).detail
      if (typeof key !== 'string') return
      setCollapsedWorkspaces((previous) => {
        if (!previous.has(key)) return previous
        const next = new Set(previous)
        next.delete(key)
        return next
      })
    }
    window.addEventListener(EXPAND_WORKSPACE_EVENT, onExpandWorkspace)
    return () => window.removeEventListener(EXPAND_WORKSPACE_EVENT, onExpandWorkspace)
  }, [])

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
        <BrandMark className="brand-mark" />
        <div className="brand-text">
          <div className="brand-name">oh-my-cc</div>
          <div className="brand-sub">Claude Code 本地工作台</div>
        </div>
      </div>

      <div className="workspace-heading-row sidebar-section-heading">
        <h2 className="workspace-heading">功能区</h2>
      </div>

      <button
        type="button"
        className={`new-session-button ${selectedId === null && !sshViewOpen ? 'is-active' : ''}`}
        onClick={() => void selectSession(null)}
      >
        <Plus size={16} />
        <span>新建会话</span>
      </button>

      <button
        type="button"
        className={`ssh-entry-button ${sshViewOpen ? 'is-active' : ''}`}
        onClick={openSshPanel}
        title="SSH 主机、终端、文件传输与端口转发"
      >
        <SquareTerminal size={16} />
        <span>SSH</span>
        <span className="ssh-entry-hint">主机 · 终端 · 文件</span>
      </button>

      <div className={`workspace-heading-row ${searchOpen ? 'is-searching' : ''}`}>
        {searchOpen ? (
          <div className="workspace-search-row">
            <Search size={15} aria-hidden="true" />
            <input
              ref={searchInputRef}
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索会话名称"
              aria-label="搜索会话名称"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  closeSearch()
                }
              }}
              onBlur={() => {
                if (searchCloseTimerRef.current !== null) {
                  window.clearTimeout(searchCloseTimerRef.current)
                }
                // Only an empty search collapses on blur. A query that still
                // has characters stays visible with its filtered results.
                if (query.length > 0) return
                searchCloseTimerRef.current = window.setTimeout(() => {
                  searchCloseTimerRef.current = null
                  if (document.activeElement === searchInputRef.current) return
                  if ((searchInputRef.current?.value.length ?? 0) > 0) return
                  closeSearch()
                }, 120)
              }}
            />
            <button
              type="button"
              className="workspace-search-close"
              onClick={closeSearch}
              aria-label="关闭搜索"
              title="关闭搜索"
            >
              <X size={15} />
            </button>
          </div>
        ) : (
          <>
            <h2 className="workspace-heading">工作区</h2>
            <button
              type="button"
              className="workspace-search-trigger"
              onClick={() => setSearchOpen(true)}
              aria-label="搜索会话"
              title="搜索会话"
            >
              <Search size={16} />
            </button>
          </>
        )}
      </div>

      <div className="session-scroll">
        {groups.length === 0 && (
          <div className="sidebar-empty">
            {query ? '没有匹配的会话。' : '还没有会话，点击上方开始一个。'}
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
                      <span className="session-title-row">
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
                        {!editing && (
                          <span className="session-meta">
                            {session.status !== 'idle' ? (
                              <span className={`status-text status-text-${session.status}`}>
                                {STATUS_TEXT[session.status]}
                              </span>
                            ) : (
                              <span>{relativeTime(session.updatedAt)}</span>
                            )}
                          </span>
                        )}
                      </span>
                      {session.gitBranch && (
                        <span className="session-branch" title={`Git 分支：${session.gitBranch}`}>
                          <GitBranch size={11} aria-hidden="true" />
                          <span className="session-branch-name">{session.gitBranch}</span>
                        </span>
                      )}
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
                          disabled={session.status === 'running' || session.status === 'awaiting_permission'}
                          title={
                            session.status === 'running' || session.status === 'awaiting_permission'
                              ? '会话正在运行，请先停止后再归档'
                              : undefined
                          }
                          onClick={() => {
                            setMenuId(null)
                            void archiveSession(session.id, true)
                          }}
                        >
                          <Archive size={14} /> 归档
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
