import { useEffect, useMemo, useState, type RefObject } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FileDiff,
  Folder,
  GitBranch,
  LoaderCircle,
  Square,
} from 'lucide-react'
import type { BackgroundTaskInfo, SessionDetail } from '@shared/types'
import { collectChanges } from '../lib/changes'
import { normalizeError, relativeTime } from '../lib/format'
import {
  deriveBackgroundActivities,
  deriveSubagentActivities,
  foldActivityItems,
  formatActivityDuration,
  selectAutoCollapsedSections,
  type PanelActivityItem,
} from '../lib/sessionPanelActivities'

type PanelSection = 'environment' | 'subagents' | 'background'
type ActivitySectionId = Exclude<PanelSection, 'environment'>

const EMPTY_BACKGROUND_TASKS: BackgroundTaskInfo[] = []

function splitWorkingDirectory(cwd: string): { name: string; parent: string } {
  const trimmed = cwd.trim()
  if (!trimmed) return { name: '未设置工作目录', parent: '' }
  if (trimmed === '/' || /^[A-Za-z]:[\\/]$/.test(trimmed)) return { name: trimmed, parent: '' }
  const withoutTrailing = trimmed.replace(/[\\/]+$/, '')
  const separator = Math.max(withoutTrailing.lastIndexOf('\\'), withoutTrailing.lastIndexOf('/'))
  if (separator < 0) return { name: withoutTrailing || trimmed, parent: '' }
  const name = withoutTrailing.slice(separator + 1) || trimmed
  let parent = withoutTrailing.slice(0, separator)
  if (/^[A-Za-z]:$/.test(parent)) parent += withoutTrailing[separator]
  return { name, parent }
}

export function SessionPanel({
  detail,
  panelRef,
  onOpenChanges,
}: {
  detail: SessionDetail
  panelRef: RefObject<HTMLElement | null>
  onOpenChanges: () => void
}) {
  const [collapsed, setCollapsed] = useState<Record<PanelSection, boolean>>({
    environment: false,
    subagents: false,
    background: false,
  })
  const [expanded, setExpanded] = useState<Record<ActivitySectionId, boolean>>({
    subagents: false,
    background: false,
  })
  const [stopping, setStopping] = useState<Set<string>>(() => new Set())
  const [panelError, setPanelError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const changes = useMemo(
    () => collectChanges(detail.events, detail.summary.cwd),
    [detail.events, detail.summary.cwd],
  )
  const totalAdded = changes.reduce((sum, file) => sum + file.added, 0)
  const totalRemoved = changes.reduce((sum, file) => sum + file.removed, 0)
  const backgroundTasks = detail.info.backgroundTasks ?? EMPTY_BACKGROUND_TASKS
  const subagentActivities = useMemo(
    () => deriveSubagentActivities(detail.events, backgroundTasks),
    [detail.events, backgroundTasks],
  )
  const backgroundActivities = useMemo(
    () => deriveBackgroundActivities(backgroundTasks),
    [backgroundTasks],
  )
  const hasRunningActivity =
    subagentActivities.some((item) => item.status === 'running') ||
    backgroundActivities.some((item) => item.status === 'running')

  useEffect(() => {
    if (!hasRunningActivity) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [hasRunningActivity])

  const activitySections = useMemo(() => {
    const sections: Array<{ id: ActivitySectionId; items: PanelActivityItem[] }> = []
    if (!collapsed.subagents && subagentActivities.length > 0) {
      sections.push({ id: 'subagents', items: subagentActivities })
    }
    if (!collapsed.background && backgroundActivities.length > 0) {
      sections.push({ id: 'background', items: backgroundActivities })
    }
    return sections
  }, [collapsed.subagents, collapsed.background, subagentActivities, backgroundActivities])
  const autoCollapsed = useMemo(
    () => selectAutoCollapsedSections(activitySections),
    [activitySections],
  )

  const cwd = detail.summary.cwd
  const directory = splitWorkingDirectory(cwd)
  const branch = detail.summary.gitBranch
  const showLocalChanges = Boolean(branch) || changes.length > 0

  const toggle = (section: PanelSection) => {
    setCollapsed((previous) => ({ ...previous, [section]: !previous[section] }))
  }

  const stopTask = async (taskId: string) => {
    setPanelError(null)
    setStopping((previous) => new Set(previous).add(taskId))
    try {
      await window.ohMyCc.stopBackgroundTask(detail.summary.id, taskId)
    } catch (error) {
      setPanelError(normalizeError(error))
    } finally {
      setStopping((previous) => {
        const next = new Set(previous)
        next.delete(taskId)
        return next
      })
    }
  }

  const renderActivityRow = (item: PanelActivityItem) => {
    const running = item.status === 'running'
    const isStopping = item.taskId != null && stopping.has(item.taskId)
    const taskId = item.taskId
    const timeLabel =
      item.time == null
        ? ''
        : running
          ? formatActivityDuration(now - item.time)
          : relativeTime(item.time)
    const statusLabel = running ? '运行中' : item.status === 'failed' ? '失败' : '已完成'
    const title = [
      item.text,
      `${statusLabel}${item.kindLabel ? ` · ${item.kindLabel}` : ''}`,
      taskId ? `任务 ID：${taskId}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    return (
      <div
        key={item.id}
        className={`session-panel-row session-panel-row-static session-panel-activity is-${item.status}`}
        title={title}
      >
        <span
          className={`session-panel-row-icon ${running ? 'session-panel-task-icon' : ''}`}
          aria-hidden="true"
        >
          {running ? (
            <LoaderCircle size={14} className="spin" />
          ) : item.status === 'failed' ? (
            <AlertCircle size={14} />
          ) : (
            <CheckCircle2 size={14} />
          )}
        </span>
        <span className="session-panel-row-body">{item.text}</span>
        {timeLabel && <span className="session-panel-row-note">{timeLabel}</span>}
        {taskId && (
          <button
            type="button"
            className="session-panel-stop"
            disabled={isStopping}
            onClick={() => void stopTask(taskId)}
            aria-label={isStopping ? '正在停止后台任务' : `停止后台任务：${item.text}`}
            title={isStopping ? '正在停止…' : '停止后台任务'}
          >
            {isStopping ? (
              <LoaderCircle size={12} className="spin" />
            ) : (
              <Square size={10} fill="currentColor" />
            )}
          </button>
        )}
      </div>
    )
  }

  const renderActivitySection = (
    id: ActivitySectionId,
    title: string,
    items: PanelActivityItem[],
  ) => {
    const folded = autoCollapsed.has(id)
    const { shown, foldable } = foldActivityItems(items, folded, expanded[id])
    return (
      <section className="session-panel-section" data-session-panel-section={id}>
        <button
          type="button"
          className="session-panel-section-title"
          aria-expanded={!collapsed[id]}
          onClick={() => toggle(id)}
        >
          <span className="session-panel-section-label">
            {title}
            <span className="session-panel-count">{items.length}</span>
          </span>
          {collapsed[id] ? (
            <ChevronRight size={13} className="session-panel-chevron" aria-hidden="true" />
          ) : (
            <ChevronDown size={13} className="session-panel-chevron" aria-hidden="true" />
          )}
        </button>
        {!collapsed[id] && (
          <div className="session-panel-rows">
            {shown.map(renderActivityRow)}
            {foldable && (
              <div className="session-panel-fold-row">
                <button
                  type="button"
                  className="session-panel-fold-button"
                  aria-expanded={expanded[id]}
                  onClick={() =>
                    setExpanded((previous) => ({ ...previous, [id]: !previous[id] }))
                  }
                >
                  {expanded[id] ? (
                    <ChevronUp size={13} aria-hidden="true" />
                  ) : (
                    <ChevronDown size={13} aria-hidden="true" />
                  )}
                  <span>{expanded[id] ? '收起' : '展开'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    )
  }

  return (
    <aside ref={panelRef} id="session-panel" className="session-panel" aria-label="会话面板">
      <section className="session-panel-section" data-session-panel-section="environment">
        <button
          type="button"
          className="session-panel-section-title"
          aria-expanded={!collapsed.environment}
          onClick={() => toggle('environment')}
        >
          <span className="session-panel-section-label">环境</span>
          {collapsed.environment ? (
            <ChevronRight size={13} className="session-panel-chevron" aria-hidden="true" />
          ) : (
            <ChevronDown size={13} className="session-panel-chevron" aria-hidden="true" />
          )}
        </button>
        {!collapsed.environment && (
          <div className="session-panel-rows">
            {cwd ? (
              <button
                type="button"
                className="session-panel-row"
                title={`工作目录\n${cwd}`}
                onClick={() => {
                  void window.ohMyCc.openPath(cwd)
                }}
              >
                <span className="session-panel-row-icon" aria-hidden="true">
                  <Folder size={16} />
                </span>
                <span className="session-panel-row-body">
                  <span className="session-panel-project-name">{directory.name}</span>
                  {directory.parent && (
                    <span className="session-panel-project-parent"> · {directory.parent}</span>
                  )}
                </span>
              </button>
            ) : (
              <div className="session-panel-row session-panel-row-static">
                <span className="session-panel-row-icon" aria-hidden="true">
                  <Folder size={16} />
                </span>
                <span className="session-panel-row-body">未设置工作目录</span>
              </div>
            )}
            {branch && (
              <div
                className="session-panel-row session-panel-row-static"
                title={`当前分支：${branch}`}
              >
                <span className="session-panel-row-icon" aria-hidden="true">
                  <GitBranch size={16} />
                </span>
                <span className="session-panel-row-body session-panel-branch-name">{branch}</span>
                <span className="session-panel-row-note">项目目录</span>
              </div>
            )}
            {showLocalChanges && (
              <button
                type="button"
                className="session-panel-row"
                title={
                  changes.length > 0
                    ? `本地变更 · ${changes.length} 个文件，新增 ${totalAdded} 行，删除 ${totalRemoved} 行`
                    : '本地变更'
                }
                onClick={onOpenChanges}
              >
                <span className="session-panel-row-icon" aria-hidden="true">
                  <FileDiff size={16} />
                </span>
                <span className="session-panel-row-body">
                  {changes.length > 0 ? `本地变更 · ${changes.length} 个文件` : '本地变更'}
                </span>
                {changes.length > 0 && (
                  <span className="session-panel-diff">
                    <span className="session-panel-diff-added">+{totalAdded}</span>
                    <span className="session-panel-diff-removed">−{totalRemoved}</span>
                  </span>
                )}
              </button>
            )}
          </div>
        )}
      </section>

      {subagentActivities.length > 0 &&
        renderActivitySection('subagents', '子智能体', subagentActivities)}
      {backgroundActivities.length > 0 &&
        renderActivitySection('background', '后台任务', backgroundActivities)}

      {panelError && (
        <div className="session-panel-error" role="alert">
          {panelError}
        </div>
      )}
    </aside>
  )
}
