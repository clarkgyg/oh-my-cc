import { useMemo, useState, type RefObject } from 'react'
import {
  Bot,
  ChevronDown,
  ChevronRight,
  FileDiff,
  Folder,
  GitBranch,
  ListTodo,
  LoaderCircle,
  Monitor,
  Square,
  SquareTerminal,
  Workflow,
} from 'lucide-react'
import type { BackgroundTaskInfo, SessionDetail, ToolEvent } from '@shared/types'
import { toolLabel } from '@shared/modes'
import { collectChanges } from '../lib/changes'
import { normalizeError } from '../lib/format'

type PanelSection = 'environment' | 'tasks'

function backgroundTaskTypeInfo(task: BackgroundTaskInfo): {
  label: string
  Icon: typeof Folder
} {
  switch (task.taskType) {
    case 'local_bash':
      return { label: '后台命令', Icon: SquareTerminal }
    case 'local_agent':
      return { label: '子代理', Icon: Bot }
    case 'local_workflow':
      return { label: '工作流', Icon: Workflow }
    case 'local_monitor':
    case 'monitor':
      return { label: '监控', Icon: Monitor }
    default:
      return { label: '后台任务', Icon: ListTodo }
  }
}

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
    tasks: false,
  })
  const [stopping, setStopping] = useState<Set<string>>(() => new Set())
  const [panelError, setPanelError] = useState<string | null>(null)

  const changes = useMemo(
    () => collectChanges(detail.events, detail.summary.cwd),
    [detail.events, detail.summary.cwd],
  )
  const totalAdded = changes.reduce((sum, file) => sum + file.added, 0)
  const totalRemoved = changes.reduce((sum, file) => sum + file.removed, 0)
  const runningTools = useMemo(
    () =>
      detail.events.filter(
        (event): event is ToolEvent => event.kind === 'tool' && event.status === 'running',
      ),
    [detail.events],
  )
  const backgroundTasks = detail.info.backgroundTasks ?? []
  const backgroundToolUseIds = new Set(
    backgroundTasks
      .map((task) => task.toolUseId)
      .filter((toolUseId): toolUseId is string => Boolean(toolUseId)),
  )
  const activeTools = runningTools.filter((tool) => !backgroundToolUseIds.has(tool.toolUseId))
  const taskCount = activeTools.length + backgroundTasks.length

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

  return (
    <aside ref={panelRef} id="session-panel" className="session-panel" aria-label="会话面板">
      <section className="session-panel-section">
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

      {taskCount > 0 && (
        <section className="session-panel-section">
          <button
            type="button"
            className="session-panel-section-title"
            aria-expanded={!collapsed.tasks}
            onClick={() => toggle('tasks')}
          >
            <span className="session-panel-section-label">
              任务
              <span className="session-panel-count">{taskCount}</span>
            </span>
            {collapsed.tasks ? (
              <ChevronRight size={13} className="session-panel-chevron" aria-hidden="true" />
            ) : (
              <ChevronDown size={13} className="session-panel-chevron" aria-hidden="true" />
            )}
          </button>
          {!collapsed.tasks && (
            <div className="session-panel-rows">
              {backgroundTasks.map((task) => {
                const { label, Icon } = backgroundTaskTypeInfo(task)
                const isStopping = stopping.has(task.taskId)
                const title = task.description || label
                return (
                  <div
                    key={`background:${task.taskId}`}
                    className="session-panel-row session-panel-row-static"
                    title={`${title}\n${label} · 运行中\n任务 ID：${task.taskId}`}
                  >
                    <span
                      className="session-panel-row-icon session-panel-task-icon"
                      aria-hidden="true"
                    >
                      <LoaderCircle size={14} className="spin" />
                    </span>
                    <span className="session-panel-row-body">{title}</span>
                    <span className="session-panel-row-note session-panel-task-kind">
                      <Icon size={12} aria-hidden="true" />
                      {label}
                    </span>
                    <button
                      type="button"
                      className="session-panel-stop"
                      disabled={isStopping}
                      onClick={() => void stopTask(task.taskId)}
                      aria-label={isStopping ? '正在停止后台任务' : `停止后台任务：${title}`}
                      title={isStopping ? '正在停止…' : '停止后台任务'}
                    >
                      {isStopping ? (
                        <LoaderCircle size={12} className="spin" />
                      ) : (
                        <Square size={10} fill="currentColor" />
                      )}
                    </button>
                  </div>
                )
              })}
              {activeTools.map((tool) => (
                <div key={tool.id} className="session-panel-row session-panel-row-static">
                  <span className="session-panel-row-icon session-panel-task-icon" aria-hidden="true">
                    <LoaderCircle size={14} className="spin" />
                  </span>
                  <span className="session-panel-row-body">{toolLabel(tool.name)}</span>
                  <span className="session-panel-row-note">运行中</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {panelError && (
        <div className="session-panel-error" role="alert">
          {panelError}
        </div>
      )}
    </aside>
  )
}
