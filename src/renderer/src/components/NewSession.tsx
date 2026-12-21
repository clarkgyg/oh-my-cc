import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import type {
  ClaudeRuntimeConfig,
  CreateSessionWorktreeInput,
  ModelOption,
  SdkPermissionMode,
} from '@shared/types'
import { applyClaudeModelConfig, clampEffort } from '@shared/claudeConfig'
import { resolveDefaultUiPermissionMode } from '@shared/modes'
import { mergeWorkspacePaths } from '@shared/workspaces'
import { useAppStore } from '../store'
import { basename, normalizeError } from '../lib/format'
import { toAttachmentPayload } from '../lib/attachments'
import { usePendingAttachments } from '../lib/usePendingAttachments'
import { Composer } from './Composer'
import { ModeMenu, nextEnabledMode } from './ModeMenu'
import { ModelMenu } from './ModelMenu'
import { WorkspaceMenu } from './WorkspaceMenu'
import { WorktreeBar } from './WorktreeBar'

export function NewSession() {
  const settings = useAppStore((state) => state.settings)
  const sessions = useAppStore((state) => state.sessions)
  const runtime = useAppStore((state) => state.runtime)
  const createSession = useAppStore((state) => state.createSession)
  const toast = useAppStore((state) => state.toast)
  const defaultPermissionRevision = useAppStore((state) => state.defaultPermissionRevision)

  const [cwd, setCwd] = useState(
    () =>
      sessions.find((session) => !session.archived && session.cwd)?.cwd ??
      sessions.find((session) => session.cwd)?.cwd ??
      '',
  )
  const [mode, setMode] = useState<SdkPermissionMode>('default')
  // Once the user picks a mode explicitly, later default-mode fetches must not overwrite it.
  const modeTouchedRef = useRef(false)
  const [model, setModel] = useState<string | undefined>(undefined)
  const [effort, setEffort] = useState<string | undefined>(undefined)
  const [defaultEffort, setDefaultEffort] = useState<string | undefined>(undefined)
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [claudeConfig, setClaudeConfig] = useState<ClaudeRuntimeConfig | null>(null)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [worktree, setWorktree] = useState<CreateSessionWorktreeInput | null>(null)
  const { attachments, addFiles, removeAttachment, clearAttachments } = usePendingAttachments(toast)
  const handleWorktreeChange = useCallback(
    (next: CreateSessionWorktreeInput | null) => setWorktree(next),
    [],
  )

  const workspaces = useMemo(
    () =>
      mergeWorkspacePaths(
        sessions.map((session) => session.cwd),
        cwd ? [cwd] : [],
      ),
    [sessions, cwd],
  )

  useEffect(() => {
    let alive = true
    setModel(undefined)
    setEffort(undefined)
    setDefaultEffort(undefined)
    setModels([])
    modeTouchedRef.current = false
    setMode('default')
    if (!cwd) {
      setModelsLoading(false)
      return () => {
        alive = false
      }
    }
    setModelsLoading(true)
    window.ohMyCc
      .getModelCatalog(cwd)
      .then((list) => {
        if (alive) setModels(list)
      })
      .catch((error) => {
        if (alive) {
          setModels([])
          toast(normalizeError(error), 'error')
        }
      })
      .finally(() => {
        if (alive) setModelsLoading(false)
      })
    return () => {
      alive = false
    }
  }, [cwd, toast])

  // Everything the composer shows as "default" comes from local Claude Code
  // settings for the selected workspace. A revision bump means those settings
  // changed on disk, so refresh without clobbering a manual permission pick.
  useEffect(() => {
    let alive = true
    if (!cwd) return () => { alive = false }
    window.ohMyCc
      .getClaudeRuntimeConfig(cwd)
      .then((config) => {
        if (!alive) return
        setClaudeConfig(config)
        setDefaultEffort(config.effort ?? undefined)
        if (!alive || modeTouchedRef.current) return
        const result = resolveDefaultUiPermissionMode(config.defaultPermissionMode, config.allowBypass)
        setMode(result.mode)
        if (result.fallbackReason === 'bypass-locked') {
          toast(
            '本机 Claude Code 配置的默认权限是“绕过权限”，但本机 Claude Code 尚未确认启用该模式；当前先使用“手动批准”。可在权限菜单中确认启用。',
            'info',
          )
        }
      })
      .catch(() => {
        // Keep the manual-approval fallback when the local default cannot be read.
      })
    return () => {
      alive = false
    }
  }, [cwd, defaultPermissionRevision, toast])

  const allowBypass = claudeConfig?.allowBypass ?? false
  const bypassDisabled = claudeConfig?.bypassDisabled ?? false
  const shownModels = useMemo(
    () => applyClaudeModelConfig(models, claudeConfig),
    [models, claudeConfig],
  )
  const activeModel = useMemo(
    () => (model ? shownModels.find((item) => item.value === model) : undefined),
    [shownModels, model],
  )
  const autoSupported =
    claudeConfig?.disableAutoMode === true
      ? false
      : activeModel?.supportsAutoMode === false
        ? false
        : undefined
  const appliedEffort = clampEffort(
    claudeConfig?.effort ?? defaultEffort,
    activeModel?.supportedEffortLevels,
  )

  const pickFolder = async () => {
    try {
      const chosen = await window.ohMyCc.chooseFolder()
      if (chosen) {
        setCwd(chosen)
        setWorktree(null)
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const selectWorkspace = (path: string) => {
    setCwd(path)
    setWorktree(null)
  }

  const send = async () => {
    if (sending) return
    if (!cwd) {
      toast('请先选择工作区。', 'info')
      return
    }
    if (!text.trim() && attachments.length === 0) return
    setSending(true)
    const id = await createSession({
      cwd,
      // No explicit pick: let the main process resolve the local Claude default
      // (avoids a race when the user sends before the default mode fetch finishes).
      ...(modeTouchedRef.current ? { permissionMode: mode } : {}),
      model,
      ...(effort ? { effort } : {}),
      text: text.trim(),
      attachments: attachments.map(toAttachmentPayload),
      ...(worktree ? { worktree } : {}),
    })
    if (id) {
      setText('')
      clearAttachments()
    }
    setSending(false)
  }

  return (
    <div className="new-session">
      <div className="new-session-hero">
        <div className="hero-mark">
          <Sparkles size={24} strokeWidth={1.6} />
        </div>
        <h1>今天想让 Claude 做点什么？</h1>
        <p>本地运行，直接使用你本机的 Claude Code 与配置。</p>
      </div>

      {(!runtime.claudePath || runtime.error) && (
        <div className="runtime-warning">
          {runtime.error ?? '没有找到可用的 Claude Code 可执行文件。请打开左下角设置指定 claude.exe。'}
        </div>
      )}

      <div className="new-composer-wrap">
        <div className="new-composer-toolbar">
          <WorkspaceMenu
            workspaces={workspaces}
            value={cwd}
            onSelect={selectWorkspace}
            onAdd={pickFolder}
          />
          {cwd && (
            <WorktreeBar key={cwd} cwd={cwd} onChange={handleWorktreeChange} />
          )}
        </div>
        <Composer
          value={text}
          onChange={setText}
          onSend={send}
          sending={sending}
          workspace={cwd || undefined}
          autoFocus
          large
          placeholder="描述你想完成的任务…"
          onCycleMode={() => {
            modeTouchedRef.current = true
            setMode(nextEnabledMode(mode === 'dontAsk' ? 'default' : mode, allowBypass, autoSupported))
          }}
          attachments={attachments}
          onAddAttachments={addFiles}
          onRemoveAttachment={removeAttachment}
          footerLeft={
            <>
              <ModeMenu
                value={mode}
                onChange={(next) => {
                  modeTouchedRef.current = true
                  setMode(next)
                }}
                allowBypass={allowBypass}
                bypassDisabled={bypassDisabled}
                autoSupported={autoSupported}
              />
              <ModelMenu
                models={shownModels}
                value={model}
                actualModel={claudeConfig?.model ?? undefined}
                effort={effort}
                appliedEffort={appliedEffort}
                loading={modelsLoading}
                disabled={!cwd}
                onChange={(next) => setModel(next)}
                onEffortChange={(next) => setEffort(next ?? undefined)}
              />
            </>
          }
        />
      </div>
    </div>
  )
}
