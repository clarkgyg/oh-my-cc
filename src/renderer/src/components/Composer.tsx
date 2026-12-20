import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { ArrowUp, FileText, Folder, Paperclip, Square } from 'lucide-react'
import type { FileReferenceCandidate, SlashCommandOption } from '@shared/types'
import { normalizeError } from '../lib/format'
import type { PendingAttachment } from '../lib/attachments'
import { PendingAttachmentTray } from './Attachments'

interface ComposerProps {
  value: string
  onChange: (value: string) => void
  onSend: () => void | Promise<void>
  onStop?: () => void | Promise<void>
  running?: boolean
  sending?: boolean
  placeholder?: string
  autoFocus?: boolean
  disabled?: boolean
  large?: boolean
  footerLeft?: ReactNode
  /** Optional control rendered in the right-hand action row before attachments. */
  contextUsageSlot?: ReactNode
  onCycleMode?: () => void
  attachments?: PendingAttachment[]
  onAddAttachments?: (files: File[]) => void | Promise<void>
  onRemoveAttachment?: (id: string) => void
  /** Current workspace used for @ file references and / slash commands. */
  workspace?: string
}

interface AssistTrigger {
  type: 'mention' | 'command'
  query: string
  start: number
  end: number
  /** The user typed `@"...` (or accepted a path with spaces) and the quote is open. */
  quoted: boolean
}

type AssistItem =
  | { type: 'file'; path: string; kind: FileReferenceCandidate['kind'] }
  | { type: 'command'; command: SlashCommandOption }

interface FileResult {
  cwd: string
  query: string
  candidates: FileReferenceCandidate[]
  error?: string
}

interface CommandCache {
  cwd: string
  commands: SlashCommandOption[]
  error?: string
}

/**
 * Matches the two CLI-style trigger forms:
 *   `/com...`  -> slash command completion (only at the start of the message)
 *   `@src/...` -> workspace file mention (at start or after a non-word character)
 */
function detectTrigger(value: string, caret: number): AssistTrigger | null {
  const safeCaret = Math.max(0, Math.min(caret, value.length))
  const before = value.slice(0, safeCaret)
  // DSH-style quoted mention: @"path with spaces[/more". Only a quote that
  // is still open at the caret activates completion.
  const quoted = /(?:^|[^\w@])@("[^"]*)$/.exec(before)
  if (quoted) {
    const raw = quoted[1]
    const query = raw.slice(1)
    let end = safeCaret
    const close = value.indexOf('"', safeCaret)
    if (close >= 0) {
      const lineEnd = value.indexOf('\n', safeCaret)
      if (lineEnd < 0 || close < lineEnd) end = close + 1
    }
    return { type: 'mention', query, start: safeCaret - raw.length - 1, end, quoted: true }
  }
  let tokenEnd = safeCaret
  while (tokenEnd < value.length && !/\s/.test(value[tokenEnd])) tokenEnd += 1
  if (before.startsWith('/') && !/\s/.test(before)) {
    return { type: 'command', query: before.slice(1), start: 0, end: tokenEnd, quoted: false }
  }
  const mention = /(?:^|[^\w@])@([^\s@]*)$/.exec(before)
  if (mention) {
    const query = mention[1]
    return { type: 'mention', query, start: safeCaret - query.length - 1, end: tokenEnd, quoted: false }
  }
  return null
}

function rankCommands(commands: SlashCommandOption[], query: string): SlashCommandOption[] {
  const q = query.trim().toLowerCase().replace(/^\//, '')
  if (!q) return commands.slice(0, 60)
  const scored: Array<{ command: SlashCommandOption; score: number; index: number }> = []
  commands.forEach((command, index) => {
    const name = command.name.toLowerCase()
    const aliases = (command.aliases ?? []).map((alias) => alias.toLowerCase())
    let score = 99
    if (name.startsWith(q)) score = 0
    else if (aliases.some((alias) => alias.startsWith(q))) score = 1
    else if (name.includes(q)) score = 2
    else if (aliases.some((alias) => alias.includes(q))) score = 3
    if (score < 99) scored.push({ command, score, index })
  })
  scored.sort((a, b) => a.score - b.score || a.index - b.index)
  return scored.slice(0, 60).map((item) => item.command)
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  running = false,
  sending = false,
  placeholder = '给 Claude 布置任务…',
  autoFocus = false,
  disabled = false,
  large = false,
  footerLeft,
  contextUsageSlot,
  onCycleMode,
  attachments = [],
  onAddAttachments,
  onRemoveAttachment,
  workspace,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const assistMenuRef = useRef<HTMLDivElement>(null)

  const [caret, setCaret] = useState(0)
  const [focused, setFocused] = useState(false)
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [fileResult, setFileResult] = useState<FileResult | null>(null)
  const [commandCache, setCommandCache] = useState<CommandCache | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const [commandLoading, setCommandLoading] = useState(false)

  const workspaceKey = workspace?.trim() ?? ''
  const commandWorkspaceKey = workspaceKey || '__home__'
  const rawTrigger = focused && !disabled ? detectTrigger(value, caret) : null
  const triggerKey = rawTrigger
    ? `${rawTrigger.type}:${rawTrigger.quoted ? 'q' : 'p'}:${rawTrigger.start}:${rawTrigger.end}:${rawTrigger.query}`
    : null
  const trigger = rawTrigger && triggerKey !== dismissedKey ? rawTrigger : null
  const mentionOpen = trigger?.type === 'mention'
  const mentionQuery = trigger?.type === 'mention' ? trigger.query : null
  const commandOpen = trigger?.type === 'command'
  const menuOpen = Boolean(trigger)

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 286)}px`
  }, [value])

  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus()
  }, [autoFocus])

  useEffect(() => {
    setActiveIndex(0)
  }, [triggerKey])

  // Query the session cwd for each mention token, like DSH's file-reference
  // provider: empty/slash queries are live directory listings; bare fragments
  // search the bounded workspace index.
  useEffect(() => {
    if (!mentionOpen || !workspaceKey || mentionQuery === null) return
    let cancelled = false
    setFileLoading(true)
    window.ohMyCc
      .listFileReferences(workspaceKey, mentionQuery)
      .then((candidates) => {
        if (!cancelled) setFileResult({ cwd: workspaceKey, query: mentionQuery, candidates })
      })
      .catch((error) => {
        if (!cancelled) {
          setFileResult({ cwd: workspaceKey, query: mentionQuery, candidates: [], error: normalizeError(error) })
        }
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [mentionOpen, workspaceKey, mentionQuery])

  // Lazily fetch the local Claude Code slash-command catalog on first "/".
  useEffect(() => {
    if (!commandOpen) return
    if (commandCache?.cwd === commandWorkspaceKey) return
    let cancelled = false
    setCommandLoading(true)
    window.ohMyCc
      .listSlashCommands(workspaceKey || undefined)
      .then((commands) => {
        if (!cancelled) setCommandCache({ cwd: commandWorkspaceKey, commands })
      })
      .catch((error) => {
        if (!cancelled) setCommandCache({ cwd: commandWorkspaceKey, commands: [], error: normalizeError(error) })
      })
      .finally(() => {
        if (!cancelled) setCommandLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [commandOpen, workspaceKey, commandWorkspaceKey, commandCache?.cwd])

  const fileResultsFor =
    fileResult?.cwd === workspaceKey && fileResult.query === mentionQuery ? fileResult : null
  const commandsForWorkspace = commandCache?.cwd === commandWorkspaceKey ? commandCache : null

  const suggestions = useMemo<AssistItem[]>(() => {
    if (!trigger) return []
    if (trigger.type === 'mention') {
      if (!workspaceKey || !fileResultsFor || fileResultsFor.error) return []
      return fileResultsFor.candidates.map((candidate) => ({
        type: 'file' as const,
        path: candidate.path,
        kind: candidate.kind,
      }))
    }
    if (!commandsForWorkspace || commandsForWorkspace.error) return []
    return rankCommands(commandsForWorkspace.commands, trigger.query).map((command) => ({
      type: 'command' as const,
      command,
    }))
  }, [trigger, workspaceKey, fileResultsFor, commandsForWorkspace])

  const currentIndex = suggestions.length > 0 ? Math.min(activeIndex, suggestions.length - 1) : 0

  useEffect(() => {
    if (!menuOpen) return
    const el = assistMenuRef.current?.querySelector<HTMLElement>(`[data-assist-index="${currentIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [menuOpen, currentIndex, suggestions.length])

  const hasDraft = value.trim().length > 0 || attachments.length > 0
  const canSend = hasDraft && !sending && !disabled
  // DSH-style primary action: while running and the draft is empty the single
  // trailing button is Stop; as soon as there is text (or attachments) it
  // becomes Send so a correction can be queued without stopping the turn.
  const primaryStops = Boolean(running && onStop && !hasDraft)

  const submit = () => {
    if (!canSend) return
    void onSend()
  }

  const acceptSuggestion = (item: AssistItem) => {
    if (!trigger) return
    let token: string
    let keepOpen = false
    if (item.type === 'file') {
      const isDirectory = item.kind === 'directory'
      const target = isDirectory ? `${item.path}/` : item.path
      const quoted = trigger.quoted || /\s/.test(target)
      if (isDirectory) {
        token = quoted ? `@"${target}` : `@${target}`
        keepOpen = true
      } else {
        token = quoted ? `@"${target}"` : `@${target}`
      }
    } else {
      token = `/${item.command.name}`
    }
    const prefix = value.slice(0, trigger.start)
    const tailRaw = value.slice(trigger.end)
    const tail = tailRaw.replace(/^\s+/, '')
    // A directory keeps the mention open so the next listing descends into
    // it; a file (or slash command) completes the token and adds a space.
    const inserted = keepOpen ? token : `${token} `
    const rest = keepOpen && tail ? ` ${tail}` : tail
    const insertedWithRest = `${inserted}${rest}`
    const next = `${prefix}${insertedWithRest}`
    const cursor = prefix.length + inserted.length
    onChange(next)
    setCaret(cursor)
    setDismissedKey(null)
    setActiveIndex(0)
    window.requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(cursor, cursor)
    })
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const composing = event.nativeEvent.isComposing
    if (!composing && menuOpen && triggerKey) {
      if (event.key === 'ArrowDown' && suggestions.length > 0) {
        event.preventDefault()
        setActiveIndex((currentIndex + 1) % suggestions.length)
        return
      }
      if (event.key === 'ArrowUp' && suggestions.length > 0) {
        event.preventDefault()
        setActiveIndex((currentIndex - 1 + suggestions.length) % suggestions.length)
        return
      }
      if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault()
        if (suggestions.length > 0) acceptSuggestion(suggestions[currentIndex])
        return
      }
      if (event.key === 'Enter' && !event.shiftKey && suggestions.length > 0) {
        event.preventDefault()
        acceptSuggestion(suggestions[currentIndex])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setDismissedKey(triggerKey)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !composing) {
      event.preventDefault()
      submit()
    } else if (event.key === 'Tab' && event.shiftKey) {
      event.preventDefault()
      onCycleMode?.()
    }
  }

  let assistMessage = ''
  if (trigger?.type === 'mention') {
    if (!workspaceKey) assistMessage = '请先选择工作区'
    else if (fileLoading && !fileResultsFor) assistMessage = '正在读取工作区文件…'
    else if (fileResultsFor?.error) assistMessage = fileResultsFor.error
    else if (!fileResultsFor) assistMessage = '正在读取工作区文件…'
    else if (suggestions.length === 0) assistMessage = '没有匹配的工作区文件'
  } else if (trigger?.type === 'command') {
    if (commandLoading && !commandsForWorkspace) assistMessage = '正在读取本机命令列表…'
    else if (commandsForWorkspace?.error) assistMessage = commandsForWorkspace.error
    else if (!commandsForWorkspace) assistMessage = '正在读取本机命令列表…'
    else if (suggestions.length === 0) assistMessage = '没有匹配的斜杠命令'
  }

  return (
    <div className={`composer ${large ? 'is-large' : ''}`}>
      {menuOpen && (
        <div
          ref={assistMenuRef}
          className="assist-menu"
          role="listbox"
          aria-label={trigger?.type === 'mention' ? '引用工作区文件' : '选择斜杠命令'}
        >
          <div className="assist-head">
            <span>{trigger?.type === 'mention' ? '引用工作区文件' : '斜杠命令 · 来自本机 Claude Code'}</span>
            <span className="assist-hint">↑↓ 选择 · Enter/Tab 填入 · Esc 关闭</span>
          </div>
          {assistMessage ? (
            <div className="assist-empty">{assistMessage}</div>
          ) : suggestions.length === 0 ? (
            <div className="assist-empty">{trigger?.type === 'mention' ? '没有匹配的工作区文件' : '没有匹配的斜杠命令'}</div>
          ) : (
            suggestions.map((item, index) => {
              const active = index === currentIndex
              if (item.type === 'file') {
                const isDirectory = item.kind === 'directory'
                const slash = item.path.lastIndexOf('/')
                const directory = slash >= 0 ? item.path.slice(0, slash + 1) : ''
                const basename = item.path.slice(slash + 1)
                return (
                  <button
                    key={`file:${item.kind}:${item.path}`}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-assist-index={index}
                    data-file-kind={item.kind}
                    className={`assist-row ${active ? 'is-active' : ''}`}
                    title={isDirectory ? `${item.path}/` : item.path}
                    onMouseEnter={() => setActiveIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => acceptSuggestion(item)}
                  >
                    {isDirectory ? (
                      <Folder size={14} className="assist-icon" aria-hidden="true" />
                    ) : (
                      <FileText size={14} className="assist-icon" aria-hidden="true" />
                    )}
                    <span className="assist-file-path">
                      <span className="assist-file-dir">{directory}</span>
                      <span className="assist-file-name">{isDirectory ? `${basename}/` : basename}</span>
                    </span>
                  </button>
                )
              }
              return (
                <button
                  key={`command:${item.command.name}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-assist-index={index}
                  className={`assist-row assist-row-command ${active ? 'is-active' : ''}`}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => acceptSuggestion(item)}
                >
                  <span className="assist-command-line">
                    <span className="assist-command-name">/{item.command.name}</span>
                    {item.command.argumentHint && (
                      <span className="assist-command-args">{item.command.argumentHint}</span>
                    )}
                  </span>
                  {item.command.description && (
                    <span className="assist-command-desc">{item.command.description}</span>
                  )}
                </button>
              )
            })
          )}
        </div>
      )}
      <input
        ref={fileInputRef}
        className="attachment-input"
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          if (files.length > 0) void onAddAttachments?.(files)
        }}
      />
      <PendingAttachmentTray
        attachments={attachments}
        onRemove={(id) => onRemoveAttachment?.(id)}
        disabled={sending}
      />
      <textarea
        ref={textareaRef}
        className="composer-input"
        value={value}
        rows={1}
        placeholder={placeholder}
        disabled={disabled}
        onFocus={(event) => {
          setFocused(true)
          setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length)
        }}
        onBlur={() => setFocused(false)}
        onClick={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
        onChange={(event) => {
          setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length)
          onChange(event.currentTarget.value)
        }}
        onKeyDown={handleKeyDown}
        aria-label="消息输入框"
      />
      <div className="composer-footer">
        <div className="composer-left">{footerLeft}</div>
        <div className="composer-right">
          {contextUsageSlot}
          {onAddAttachments && (
            <button
              type="button"
              className="attach-button"
              disabled={disabled || sending}
              onClick={() => fileInputRef.current?.click()}
              title="上传附件"
              aria-label="上传附件"
            >
              <Paperclip size={16} />
            </button>
          )}
          {primaryStops ? (
            <button
              type="button"
              className="stop-button"
              onClick={() => void onStop?.()}
              title="停止当前任务"
              aria-label="停止当前任务"
            >
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              className="send-button"
              disabled={!canSend}
              onClick={submit}
              title={running ? '发送纠正指令（不打断当前动作）' : '发送'}
              aria-label={running ? '发送纠正指令' : '发送'}
            >
              <ArrowUp size={17} strokeWidth={2.2} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
