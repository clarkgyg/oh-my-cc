import { useMemo, useState } from 'react'
import Anser from 'anser'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Globe,
  LoaderCircle,
  Pencil,
  Search,
  Terminal,
  Wrench,
} from 'lucide-react'
import type { ToolEvent } from '@shared/types'
import { toolLabel } from '@shared/modes'
import { displayPath, formatDuration, truncate } from '../lib/format'
import { collectChanges } from '../lib/changes'
import { CodeBlock } from './CodeBlock'
import { DiffView } from './DiffView'

function stringInput(input: Record<string, unknown>, key: string): string {
  return typeof input[key] === 'string' ? (input[key] as string) : ''
}

function toolSummary(event: ToolEvent, cwd?: string): string {
  const { name, input } = event
  switch (name) {
    case 'Bash':
      return truncate(stringInput(input, 'command'), 140)
    case 'Edit':
    case 'Write':
    case 'Read':
    case 'NotebookEdit':
      return displayPath(stringInput(input, 'file_path'), cwd)
    case 'Glob':
      return stringInput(input, 'pattern')
    case 'Grep': {
      const pattern = stringInput(input, 'pattern')
      const path = stringInput(input, 'path')
      return `${pattern}${path ? ' · ' + displayPath(path, cwd) : ''}`
    }
    case 'WebFetch':
      return truncate(stringInput(input, 'url'), 120)
    case 'WebSearch':
      return truncate(stringInput(input, 'query'), 120)
    case 'Task':
    case 'Agent':
      return truncate(stringInput(input, 'description') || stringInput(input, 'prompt'), 120)
    case 'Skill':
      return stringInput(input, 'skill') || stringInput(input, 'name')
    default:
      return truncate(JSON.stringify(input), 120)
  }
}

function ToolIcon({ name }: { name: string }) {
  if (name === 'Bash') return <Terminal size={15} />
  if (name === 'Edit' || name === 'Write' || name === 'NotebookEdit') return <Pencil size={15} />
  if (name === 'Read' || name === 'Glob' || name === 'Grep') return name === 'Read' ? <FileText size={15} /> : <Search size={15} />
  if (name === 'WebFetch' || name === 'WebSearch') return <Globe size={15} />
  return <Wrench size={15} />
}

function ansiToHtml(text: string): string {
  try {
    return Anser.ansiToHtml(Anser.escapeForHtml(text))
  } catch {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
}

export function ToolCard({ event, cwd }: { event: ToolEvent; cwd?: string }) {
  const [expanded, setExpanded] = useState(event.status === 'error')
  const preview = useMemo(() => {
    if (event.name !== 'Edit' && event.name !== 'Write') return null
    return collectChanges([event], cwd)[0] ?? null
  }, [event, cwd])
  const outputHtml = useMemo(
    () => (event.result != null ? ansiToHtml(event.result) : ''),
    [event.result],
  )

  const running = event.status === 'running'
  const summary = toolSummary(event, cwd)
  const showDiff = preview && preview.patch.trim().length > 0
  const isWriteLike = event.name === 'Edit' || event.name === 'Write'

  return (
    <div className={`tool-card status-${event.status} ${expanded ? 'is-open' : ''}`}>
      <button
        type="button"
        className="tool-head"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
      >
        <span className="tool-chevron">
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
        <span className="tool-icon">
          <ToolIcon name={event.name} />
        </span>
        <span className="tool-title">
          <span className="tool-name">{toolLabel(event.name)}</span>
          {summary && <span className="tool-detail">{summary}</span>}
        </span>
        {event.elapsedMs != null && !running && (
          <span className="tool-elapsed">{formatDuration(event.elapsedMs)}</span>
        )}
        <span className="tool-status">
          {running ? (
            <LoaderCircle size={15} className="spin" />
          ) : event.status === 'error' ? (
            <AlertCircle size={15} />
          ) : (
            <CheckCircle2 size={15} />
          )}
        </span>
      </button>

      {expanded && (
        <div className="tool-body">
          {event.parentToolUseId && <div className="tool-subnote">子代理调用</div>}
          {isWriteLike && showDiff && <DiffView file={preview} />}
          {!showDiff && (
            <div className="tool-section">
              <div className="tool-section-label">输入</div>
              {event.name === 'Bash' ? (
                <CodeBlock code={stringInput(event.input, 'command')} language="bash" compact />
              ) : (
                <CodeBlock code={JSON.stringify(event.input, null, 2)} language="json" compact />
              )}
            </div>
          )}
          {running && (
            <div className="tool-running-line">
              <LoaderCircle size={13} className="spin" /> 正在执行…
            </div>
          )}
          {event.result != null && (
            <div className="tool-section">
              <div className="tool-section-label">
                {event.resultIsError ? '错误输出' : '输出'}
              </div>
              <div
                className={`tool-output ansi-output ${event.resultIsError ? 'is-error' : ''}`}
                dangerouslySetInnerHTML={{ __html: outputHtml || '<span class="muted">（没有输出）</span>' }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
