import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import type { CreateSessionWorktreeInput, ModelOption, SdkPermissionMode } from '@shared/types'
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
  const updateSettings = useAppStore((state) => state.updateSettings)
  const toast = useAppStore((state) => state.toast)
  const defaultPermissionRevision = useAppStore((state) => state.defaultPermissionRevision)

  const [cwd, setCwd] = useState(settings.lastFolder ?? settings.workspaces[0] ?? '')
  const [mode, setMode] = useState<SdkPermissionMode>('default')
  // Once the user picks a mode explicitly, later default-mode fetches must not overwrite it.
  const modeTouchedRef = useRef(false)
  const [model, setModel] = useState<string | undefined>(undefined)
  const [effort, setEffort] = useState<string | undefined>(undefined)
  const [defaultEffort, setDefaultEffort] = useState<string | undefined>(undefined)
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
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
        settings.workspaces,
        settings.lastFolder ? [settings.lastFolder] : [],
        sessions.map((session) => session.cwd),
        cwd ? [cwd] : [],
      ),
    [settings.workspaces, settings.lastFolder, sessions, cwd],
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
      .getDefaultEffort(cwd)
      .then((value) => {
        if (alive) setDefaultEffort(value ?? undefined)
      })
      .catch(() => {
        // The default effort is only a slider starting position.
      })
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

  // Default permission follows the local Claude Code settings for this workspace.
  // A revision bump means the settings file changed, so refresh without
  // clobbering a mode the user just picked manually in the composer.
  useEffect(() => {
    let alive = true
    if (!cwd) return () => { alive = false }
    window.ohMyCc
      .getDefaultPermissionMode(cwd)
      .then((result) => {
        if (!alive || modeTouchedRef.current) return
        setMode(result.mode)
        if (result.fallbackReason === 'bypass-locked') {
          toast(
            '本机 Claude Code 配置的默认权限是“绕过权限”，但应用设置尚未开启该模式；当前先使用“手动批准”。可在权限菜单中确认启用。',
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
    void updateSettings({ lastFolder: path })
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
            setMode(nextEnabledMode(mode === 'dontAsk' ? 'default' : mode, settings.allowBypassPermissions))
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
                allowBypass={settings.allowBypassPermissions}
              />
              <ModelMenu
                models={models}
                value={model}
                effort={effort}
                appliedEffort={defaultEffort}
                loading={modelsLoading}
                disabled={!cwd}
                onChange={(next) => setModel(next)}
                onEffortChange={(next) => setEffort(next ?? undefined)}
              />
            </>
          }
        />
        <div className="new-composer-meta">
          <span>{cwd ? cwd : '尚未选择工作区'}</span>
          <span className="dot-separator">·</span>
          <span>{runtime.claudeVersion ? `Claude Code ${runtime.claudeVersion.replace(/\s*\(Claude Code\)\s*$/i, '')}` : 'Claude Code 未就绪'}</span>
          <span className="dot-separator">·</span>
          <span>模型与默认权限来自本机 Claude Code 配置</span>
        </div>
      </div>
    </div>
  )
}
