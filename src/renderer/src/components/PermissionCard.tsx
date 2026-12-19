import { useMemo, useState } from 'react'
import { AlertTriangle, ShieldAlert } from 'lucide-react'
import type { PendingPermission, ToolEvent } from '@shared/types'
import { toolLabel } from '@shared/modes'
import { displayPath } from '../lib/format'
import { collectChanges } from '../lib/changes'
import { useAppStore } from '../store'
import { CodeBlock } from './CodeBlock'
import { DiffView } from './DiffView'
import { Markdown } from './Markdown'

function textInput(input: Record<string, unknown>, key: string): string {
  return typeof input[key] === 'string' ? (input[key] as string) : ''
}

export function PermissionCard({ pending, cwd }: { pending: PendingPermission; cwd?: string }) {
  const respondPermission = useAppStore((state) => state.respondPermission)
  const [busy, setBusy] = useState<'allow' | 'allow_always' | 'deny' | null>(null)

  const isPlan = pending.toolName === 'ExitPlanMode'
  const isEdit = pending.toolName === 'Edit' || pending.toolName === 'Write'
  const preview = useMemo(() => {
    if (!isEdit) return null
    const synthetic: ToolEvent = {
      id: 'permission-preview',
      kind: 'tool',
      toolUseId: 'permission-preview',
      name: pending.toolName,
      input: pending.input,
      status: 'done',
      timestamp: 0,
    }
    return collectChanges([synthetic], cwd)[0] ?? null
  }, [isEdit, pending.input, pending.toolName, cwd])

  const planText = isPlan
    ? typeof pending.input.plan === 'string'
      ? pending.input.plan
      : JSON.stringify(pending.input, null, 2)
    : ''

  const canAlways = !isPlan && (pending.suggestions?.length ?? 0) > 0
  const title = isPlan
    ? '计划已就绪'
    : `${toolLabel(pending.toolName)} · 需要你的批准`
  const subtitle = isPlan
    ? '请审阅下面的计划。批准后 Claude 将继续执行。'
    : pending.description || pending.decisionReason || 'Claude 想执行这个操作，需要你的确认。'

  const decide = async (decision: 'allow' | 'allow_always' | 'deny') => {
    if (busy) return
    setBusy(decision)
    try {
      await respondPermission(pending.id, decision)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className={`permission-card ${isPlan ? 'is-plan' : ''}`} role="group" aria-label="权限审批">
      <div className="permission-head">
        <span className="permission-icon">
          <ShieldAlert size={18} />
        </span>
        <div className="permission-heading">
          <div className="permission-title">{title}</div>
          <div className="permission-sub">{subtitle}</div>
        </div>
      </div>

      {pending.autoModeUnchecked && (
        <div className="permission-warning">
          <AlertTriangle size={14} />
          自动模式的安全检查没有运行，这次操作需要你亲自确认。
        </div>
      )}

      <div className="permission-body">
        {isPlan && (
          <div className="plan-preview">
            <Markdown text={planText} />
          </div>
        )}

        {pending.toolName === 'Bash' && (
          <>
            <CodeBlock code={textInput(pending.input, 'command')} language="bash" compact />
            {cwd && (
              <div className="permission-meta-line">
                工作目录 <code>{cwd}</code>
              </div>
            )}
            {pending.blockedPath && (
              <div className="permission-meta-line">
                涉及路径 <code>{pending.blockedPath}</code>
              </div>
            )}
          </>
        )}

        {isEdit && (
          <>
            <div className="permission-meta-line">
              文件 <code>{displayPath(textInput(pending.input, 'file_path'), cwd)}</code>
            </div>
            {preview ? (
              <div className="permission-diff">
                <DiffView file={preview} />
              </div>
            ) : (
              <CodeBlock code={JSON.stringify(pending.input, null, 2)} language="json" compact />
            )}
          </>
        )}

        {!isPlan && !isEdit && pending.toolName !== 'Bash' && (
          <CodeBlock code={JSON.stringify(pending.input, null, 2)} language="json" compact />
        )}
      </div>

      <div className="permission-actions">
        <button type="button" className="ghost-button danger-text" disabled={busy !== null} onClick={() => void decide('deny')}>
          {busy === 'deny' ? '正在拒绝…' : isPlan ? '拒绝计划' : '拒绝'}
        </button>
        <span className="flex-spacer" />
        {canAlways && (
          <button
            type="button"
            className="ghost-button"
            disabled={busy !== null}
            onClick={() => void decide('allow_always')}
            title="按 Claude Code 给出的规则记住这个选择，之后同类操作不再询问"
          >
            {busy === 'allow_always' ? '正在允许…' : '始终允许'}
          </button>
        )}
        <button
          type="button"
          className="primary-button"
          disabled={busy !== null}
          onClick={() => void decide('allow')}
          autoFocus={!pending.defaultToNo}
        >
          {busy === 'allow' ? '正在允许…' : isPlan ? '批准计划' : '允许一次'}
        </button>
      </div>
      <div className="permission-foot">等待你的决定，不会自动超时</div>
    </div>
  )
}
