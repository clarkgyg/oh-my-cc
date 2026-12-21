import type { SdkPermissionMode, UiPermissionMode } from './types'

export interface PermissionModeDef {
  id: UiPermissionMode
  label: string
  description: string
}

/**
 * Mirrors the five entries in the Claude Code desktop mode menu, in the same
 * order. Behaviour always comes from Claude Code itself; these strings are
 * only display copy.
 */
export const PERMISSION_MODES: PermissionModeDef[] = [
  {
    id: 'default',
    label: '手动批准',
    description: '编辑文件和执行大多数命令前先询问',
  },
  {
    id: 'acceptEdits',
    label: '接受编辑',
    description: '自动编辑和删除项目文件，其他命令仍会询问',
  },
  {
    id: 'plan',
    label: '计划模式',
    description: '先探索并给出计划，再开始编辑',
  },
  {
    id: 'auto',
    label: '自动',
    description: '自动执行判断为低风险的操作，拦截其余操作，很少询问',
  },
  {
    id: 'bypassPermissions',
    label: '绕过权限',
    description: '连危险命令也直接执行，不再询问',
  },
]

export const MODE_BY_ID = Object.fromEntries(
  PERMISSION_MODES.map((mode) => [mode.id, mode]),
) as Record<UiPermissionMode, PermissionModeDef>

/** Every mode Claude Code accepts for `permissions.defaultMode`. */
export const SDK_PERMISSION_MODES: SdkPermissionMode[] = [
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'bypassPermissions',
  'dontAsk',
]

export function isSdkPermissionMode(value: unknown): value is SdkPermissionMode {
  return typeof value === 'string' && (SDK_PERMISSION_MODES as string[]).includes(value)
}

export function modeLabel(mode: SdkPermissionMode | undefined): string {
  if (!mode) return '手动批准'
  if (mode === 'dontAsk') return '仅预批准'
  return MODE_BY_ID[mode]?.label ?? mode
}

/**
 * Map the default permission mode from local Claude Code settings onto a mode
 * that this app's five-entry permission menu can actually select.
 */
export function resolveDefaultUiPermissionMode(
  rawMode: SdkPermissionMode | null | undefined,
  allowBypass: boolean,
): { mode: SdkPermissionMode; fallbackReason?: 'bypass-locked' } {
  if (!rawMode) return { mode: 'default' }
  if (rawMode === 'bypassPermissions' && !allowBypass) {
    return { mode: 'default', fallbackReason: 'bypass-locked' }
  }
  return { mode: rawMode }
}

export const TOOL_LABELS: Record<string, string> = {
  Bash: '运行命令',
  BashOutput: '查看命令输出',
  Read: '读取文件',
  Edit: '编辑文件',
  Write: '写入文件',
  Glob: '查找文件',
  Grep: '搜索内容',
  WebFetch: '获取网页',
  WebSearch: '搜索网页',
  Task: '子任务',
  Agent: '子任务',
  NotebookEdit: '编辑笔记本',
  TodoWrite: '更新待办',
  Skill: '调用技能',
  ToolSearch: '查找工具',
  ExitPlanMode: '计划已就绪',
  EnterPlanMode: '进入计划模式',
  AskUserQuestion: '询问用户',
  ListMcpResourcesTool: '列出 MCP 资源',
  ReadMcpResourceTool: '读取 MCP 资源',
  SendMessage: '发送消息',
  Monitor: '监控任务',
  TaskStop: '停止任务',
}

export function toolLabel(name: string): string {
  if (TOOL_LABELS[name]) return TOOL_LABELS[name]
  if (name.startsWith('mcp__')) {
    const parts = name.split('__')
    return parts.length >= 3 ? `MCP · ${parts.slice(1).join(' / ')}` : name
  }
  return name
}
