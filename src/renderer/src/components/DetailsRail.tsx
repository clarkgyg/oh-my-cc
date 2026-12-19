import { useMemo } from 'react'
import { ChevronRight, FileText, GitBranch, LoaderCircle } from 'lucide-react'
import type { SessionDetail, ToolEvent } from '@shared/types'
import { modeLabel, toolLabel } from '@shared/modes'
import { basename } from '../lib/format'
import { collectChanges } from '../lib/changes'

export function DetailsRail({
  detail,
  onOpenDiff,
}: {
  detail: SessionDetail
  onOpenDiff: (path?: string) => void
}) {
  const changes = useMemo(
    () => collectChanges(detail.events, detail.summary.cwd),
    [detail.events, detail.summary.cwd],
  )
  const totalAdded = changes.reduce((sum, file) => sum + file.added, 0)
  const totalRemoved = changes.reduce((sum, file) => sum + file.removed, 0)
  const runningTools = detail.events.filter(
    (event): event is ToolEvent => event.kind === 'tool' && event.status === 'running',
  )
  const info = detail.info
  const modelName = info.models?.find((model) => model.value === info.model)?.displayName ?? info.model
  const mcpServers = info.mcpServers ?? []
  const connected = mcpServers.filter((server) => server.status === 'connected').length

  return (
    <aside className="details-rail" aria-label="会话详情">
      <section className="rail-card">
        <div className="rail-title">环境</div>
        <div className="rail-row">
          <span className="rail-key">工作目录</span>
          <button
            type="button"
            className="rail-link"
            title={detail.summary.cwd}
            onClick={() => void window.ohMyCc.openPath(detail.summary.cwd)}
          >
            {basename(detail.summary.cwd) || '未设置'}
          </button>
        </div>
        <div className="rail-path" title={detail.summary.cwd}>
          {detail.summary.cwd}
        </div>
        {detail.summary.gitBranch && (
          <div className="rail-row">
            <span className="rail-key">
              <GitBranch size={13} /> 分支
            </span>
            <span className="rail-value">{detail.summary.gitBranch}</span>
          </div>
        )}
        <div className="rail-row">
          <span className="rail-key">模型</span>
          <span className="rail-value rail-value-ellipsis" title={info.model}>
            {modelName ?? '跟随配置'}
          </span>
        </div>
        {info.claudeCodeVersion && (
          <div className="rail-row">
            <span className="rail-key">Claude Code</span>
            <span className="rail-value">{info.claudeCodeVersion}</span>
          </div>
        )}
        {mcpServers.length > 0 && (
          <div className="rail-row">
            <span className="rail-key">MCP</span>
            <span className="rail-value">
              {connected} / {mcpServers.length} 已连接
            </span>
          </div>
        )}
      </section>

      <section className="rail-card">
        <div className="rail-title">
          <span>变更</span>
          {changes.length > 0 && (
            <span className="rail-counts">
              <span className="added">+{totalAdded}</span>
              <span className="removed">−{totalRemoved}</span>
            </span>
          )}
        </div>
        {changes.length === 0 ? (
          <div className="rail-empty">还没有文件改动。</div>
        ) : (
          <>
            <div className="change-list">
              {changes.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  className="change-row"
                  title={file.path}
                  onClick={() => onOpenDiff(file.path)}
                >
                  <FileText size={14} />
                  <span className="change-path">{file.displayPath}</span>
                  <span className="change-counts">
                    <span className="added">+{file.added}</span>
                    <span className="removed">−{file.removed}</span>
                  </span>
                </button>
              ))}
            </div>
            <button type="button" className="rail-more" onClick={() => onOpenDiff()}>
              查看全部改动 <ChevronRight size={13} />
            </button>
          </>
        )}
      </section>

      <section className="rail-card">
        <div className="rail-title">任务</div>
        {runningTools.length === 0 ? (
          <div className="rail-empty">当前没有正在运行的工具。</div>
        ) : (
          <div className="task-list">
            {runningTools.map((tool) => (
              <div key={tool.id} className="task-row">
                <LoaderCircle size={13} className="spin" />
                <span>{toolLabel(tool.name)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rail-card rail-card-muted">
        <div className="rail-title">权限</div>
        <div className="rail-empty">
          当前：{modeLabel(info.permissionMode ?? detail.summary.permissionMode)}。可在输入框下方切换模式。
        </div>
      </section>
    </aside>
  )
}
