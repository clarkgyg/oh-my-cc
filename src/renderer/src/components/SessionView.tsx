import { useEffect, useRef, useState } from 'react'
import {
  GitBranch,
  List,
  LoaderCircle,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react'
import type { ModelOption, SdkPermissionMode, SessionDetail, UiPermissionMode } from '@shared/types'
import { useAppStore } from '../store'
import { normalizeError } from '../lib/format'
import { toAttachmentPayload } from '../lib/attachments'
import { usePendingAttachments } from '../lib/usePendingAttachments'
import { Composer } from './Composer'
import { ContextUsageMeter } from './ContextUsageMeter'
import { DetailsRail } from './DetailsRail'
import { DiffDrawer } from './DiffDrawer'
import { ModeMenu, nextEnabledMode } from './ModeMenu'
import { ModelMenu } from './ModelMenu'
import { Timeline } from './Timeline'
import { SessionPanel } from './SessionPanel'
import { TokenUsageMeter } from './TokenUsageMeter'

export function SessionView({ detail }: { detail: SessionDetail }) {
  const settings = useAppStore((state) => state.settings)
  const sendMessage = useAppStore((state) => state.sendMessage)
  const interrupt = useAppStore((state) => state.interrupt)
  const setMode = useAppStore((state) => state.setMode)
  const setModel = useAppStore((state) => state.setModel)
  const setEffort = useAppStore((state) => state.setEffort)
  const toast = useAppStore((state) => state.toast)

  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [railOpen, setRailOpen] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const panelRef = useRef<HTMLElement>(null)
  const panelToggleRef = useRef<HTMLButtonElement>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const [diffPath, setDiffPath] = useState<string | undefined>(undefined)
  const [catalog, setCatalog] = useState<ModelOption[]>(detail.info.models ?? [])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [defaultEffort, setDefaultEffort] = useState<string | undefined>(undefined)
  const { attachments, addFiles, removeAttachment, clearAttachments } = usePendingAttachments(toast)

  const summary = detail.summary
  const info = detail.info
  const requestedEffort = info.requestedEffort ?? summary.requestedEffort
  const currentMode = (info.permissionMode ?? summary.permissionMode ?? 'default') as SdkPermissionMode
  const currentUiMode = (currentMode === 'dontAsk' ? 'default' : currentMode) as UiPermissionMode
  const running = summary.status === 'running' || summary.status === 'awaiting_permission'

  useEffect(() => {
    if (!panelOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (panelRef.current?.contains(target) || panelToggleRef.current?.contains(target)) return
      setPanelOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const focusInside = panelRef.current?.contains(document.activeElement) === true
      setPanelOpen(false)
      if (focusInside) panelToggleRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [panelOpen])

  useEffect(() => {
    let alive = true
    setModelsLoading(true)
    window.ohMyCc
      .getModelCatalog(summary.cwd)
      .then((models) => {
        if (!alive) return
        // The catalog endpoint reads the full local enumeration for this
        // folder. The runtime's supportedModels() list can be shorter once a
        // specific model has been requested, so merge both without dropping
        // any entry reported by either source.
        const merged = [...models]
        for (const model of detail.info.models ?? []) {
          if (!merged.some((item) => item.value === model.value)) merged.push(model)
        }
        setCatalog(merged)
      })
      .catch((error) => {
        if (alive) toast(normalizeError(error), 'error')
      })
      .finally(() => {
        if (alive) setModelsLoading(false)
      })
    return () => {
      alive = false
    }
  }, [summary.cwd, detail.info.models, toast])

  // A session without an explicit effort has no `info.effort` until its
  // runtime reports one. Read the local default so the slider starts at the
  // level Claude Code will actually use instead of falling back to `low`.
  useEffect(() => {
    let alive = true
    setDefaultEffort(undefined)
    if (!summary.cwd || requestedEffort) {
      return () => {
        alive = false
      }
    }
    window.ohMyCc
      .getDefaultEffort(summary.cwd)
      .then((value) => {
        if (alive) setDefaultEffort(value ?? undefined)
      })
      .catch(() => {
        // The slider simply waits for the runtime's applied effort.
      })
    return () => {
      alive = false
    }
  }, [summary.cwd, requestedEffort])

  const send = async () => {
    if (sending || (!text.trim() && attachments.length === 0)) return
    setSending(true)
    const ok = await sendMessage(
      text.trim(),
      attachments.map(toAttachmentPayload),
    )
    if (ok) {
      setText('')
      clearAttachments()
    }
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

  return (
    <div className="session-view">
      <header className="session-header">
        <div className="session-header-main">
          <h1 className="session-heading" title={summary.title}>
            {summary.title}
          </h1>
          <div className="session-header-meta">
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
        <div className="session-header-actions">
          <button
            ref={panelToggleRef}
            type="button"
            className={`icon-button session-panel-toggle ${panelOpen ? 'is-open' : ''}`}
            onClick={() => setPanelOpen((value) => !value)}
            title={panelOpen ? '隐藏会话面板' : '显示会话面板'}
            aria-label={panelOpen ? '隐藏会话面板' : '显示会话面板'}
            aria-expanded={panelOpen}
            aria-controls={panelOpen ? 'session-panel' : undefined}
          >
            <List size={18} />
          </button>
          <button
            type="button"
            className="icon-button sidebar-toggle"
            onClick={() => setRailOpen((value) => !value)}
            title={railOpen ? '隐藏侧边栏' : '显示侧边栏'}
            aria-label={railOpen ? '隐藏侧边栏' : '显示侧边栏'}
          >
            {railOpen ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}
          </button>
          {panelOpen && (
            <SessionPanel
              detail={detail}
              panelRef={panelRef}
              onOpenChanges={() => {
                setRailOpen(true)
                setPanelOpen(false)
              }}
            />
          )}
        </div>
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
              workspace={summary.cwd}
              placeholder={running ? '运行中，可以继续输入纠正指令…' : '继续对话…'}
              attachments={attachments}
              onAddAttachments={addFiles}
              onRemoveAttachment={removeAttachment}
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
                  <ModelMenu
                    models={catalog}
                    value={info.requestedModel ?? summary.requestedModel}
                    actualModel={info.model ?? summary.model}
                    effort={requestedEffort}
                    appliedEffort={info.effort ?? defaultEffort}
                    loading={modelsLoading}
                    onChange={(model) => void setModel(model)}
                    onEffortChange={(effort) => void setEffort(effort)}
                  />
                </>
              }
              contextUsageSlot={
                <>
                  <TokenUsageMeter sessionId={detail.summary.id} usage={info.tokenUsage} />
                  <ContextUsageMeter sessionId={detail.summary.id} usage={info.contextUsage} />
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
