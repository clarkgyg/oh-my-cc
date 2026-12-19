import { useMemo, useState } from 'react'
import {
  Check,
  ChevronDown,
  Cpu,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react'
import type { SdkPermissionMode, SessionDetail, UiPermissionMode } from '@shared/types'
import { useAppStore } from '../store'
import { basename } from '../lib/format'
import { Composer } from './Composer'
import { DetailsRail } from './DetailsRail'
import { DiffDrawer } from './DiffDrawer'
import { ModeMenu, nextEnabledMode } from './ModeMenu'
import { Timeline } from './Timeline'

export function SessionView({ detail }: { detail: SessionDetail }) {
  const settings = useAppStore((state) => state.settings)
  const sendMessage = useAppStore((state) => state.sendMessage)
  const interrupt = useAppStore((state) => state.interrupt)
  const setMode = useAppStore((state) => state.setMode)
  const setModel = useAppStore((state) => state.setModel)

  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [railOpen, setRailOpen] = useState(true)
  const [diffOpen, setDiffOpen] = useState(false)
  const [diffPath, setDiffPath] = useState<string | undefined>(undefined)
  const [modelOpen, setModelOpen] = useState(false)

  const summary = detail.summary
  const info = detail.info
  const currentMode = (info.permissionMode ?? summary.permissionMode ?? 'default') as SdkPermissionMode
  const currentUiMode = (currentMode === 'dontAsk' ? 'default' : currentMode) as UiPermissionMode
  const modelLabel =
    info.models?.find((model) => model.value === info.model)?.displayName ?? info.model ?? '跟随配置'
  const running = summary.status === 'running' || summary.status === 'awaiting_permission'

  const send = async () => {
    if (sending || !text.trim()) return
    setSending(true)
    await sendMessage(text.trim())
    setText('')
    setSending(false)
  }

  const openDiff = (path?: string) => {
    setDiffPath(path)
    setDiffOpen(true)
  }

  const statusLabel =
    summary.status === 'running'
      ? '运行中'
      : summary.status === 'awaiting_permission'
        ? '等待审批'
        : summary.status === 'error'
          ? '出错'
          : ''

  const modelOptions = useMemo(() => info.models ?? [], [info.models])

  return (
    <div className="session-view">
      <header className="session-header">
        <div className="session-header-main">
          <h1 className="session-heading" title={summary.title}>
            {summary.title}
          </h1>
          <div className="session-header-meta">
            <button
              type="button"
              className="path-chip"
              title={summary.cwd}
              onClick={() => void window.ohMyCc.openPath(summary.cwd)}
            >
              <FolderOpen size={13} />
              <span>{basename(summary.cwd)}</span>
            </button>
            {summary.gitBranch && (
              <span className="branch-chip" title={`Git 分支：${summary.gitBranch}`}>
                <GitBranch size={12} /> {summary.gitBranch}
              </span>
            )}
            {statusLabel && (
              <span className={`header-status header-status-${summary.status}`}>
                {summary.status === 'running' && <LoaderCircle size={12} className="spin" />}
                {statusLabel}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={() => setRailOpen((value) => !value)}
          title={railOpen ? '隐藏会话详情' : '显示会话详情'}
          aria-label={railOpen ? '隐藏会话详情' : '显示会话详情'}
        >
          {railOpen ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}
        </button>
      </header>

      <div className="session-workspace">
        <div className="session-center">
          <Timeline detail={detail} />
          <div className="composer-wrap">
            <Composer
              value={text}
              onChange={setText}
              onSend={send}
              onStop={interrupt}
              running={running}
              sending={sending}
              placeholder={running ? '运行中，可以继续输入纠正指令…' : '继续对话…'}
              onCycleMode={() =>
                void setMode(nextEnabledMode(currentUiMode, settings.allowBypassPermissions, info.autoModeSupported))
              }
              footerLeft={
                <>
                  <ModeMenu
                    value={currentMode}
                    onChange={(mode) => setMode(mode)}
                    allowBypass={settings.allowBypassPermissions}
                    autoSupported={info.autoModeSupported}
                  />
                  <div className="model-menu">
                    <button
                      type="button"
                      className="mode-trigger model-trigger"
                      disabled={modelOptions.length === 0}
                      onClick={() => setModelOpen((value) => !value)}
                      title={info.model ?? '跟随本机 Claude Code 配置'}
                    >
                      <Cpu size={14} />
                      <span className="model-trigger-label">{modelLabel}</span>
                      <ChevronDown size={13} />
                    </button>
                    {modelOpen && (
                      <>
                        <div className="menu-backdrop" onClick={() => setModelOpen(false)} />
                        <div className="model-popover" role="menu" aria-label="选择模型">
                          {modelOptions.map((model) => {
                            const active = model.value === info.model
                            return (
                              <button
                                key={model.value}
                                type="button"
                                role="menuitemradio"
                                aria-checked={active}
                                className={`model-option ${active ? 'is-active' : ''}`}
                                onClick={() => {
                                  setModelOpen(false)
                                  void setModel(model.value)
                                }}
                              >
                                <span className="model-option-text">
                                  <span className="model-option-name">{model.displayName}</span>
                                  {model.description && <span className="model-option-desc">{model.description}</span>}
                                </span>
                                {active && <Check size={15} />}
                              </button>
                            )
                          })}
                        </div>
                      </>
                    )}
                  </div>
                </>
              }
            />
          </div>
        </div>

        {railOpen && <DetailsRail detail={detail} onOpenDiff={openDiff} />}
      </div>

      {diffOpen && (
        <DiffDrawer detail={detail} initialPath={diffPath} onClose={() => setDiffOpen(false)} />
      )}
    </div>
  )
}
