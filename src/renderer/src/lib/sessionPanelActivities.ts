import type { BackgroundTaskInfo, ToolEvent, UiEvent } from '@shared/types'

export type PanelActivityStatus = 'running' | 'done' | 'failed'

/** One row in the session panel's activity sections. */
export interface PanelActivityItem {
  id: string
  status: PanelActivityStatus
  text: string
  /** Epoch ms: start time for running items, end time for settled items. */
  time?: number
  /** Background task id when this row can be stopped. */
  taskId?: string
  /** Human type label for background tasks (后台命令, 工作流, 监控...). */
  kindLabel?: string
}

export const ACTIVITY_FOLD_LIMIT = 4
export const ACTIVITY_FOLD_THRESHOLD = 10
const MIN_FOLD_HIDDEN = 2

function firstLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function inputText(event: ToolEvent, key: string): string {
  const value = event.input[key]
  return typeof value === 'string' ? value : ''
}

function normaliseStartedAt(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  // The SDK's background task payload is not strongly typed for start_time;
  // tolerate both Unix seconds and milliseconds.
  return value < 1_000_000_000_000 ? value * 1_000 : value
}

export function isSubagentTask(task: BackgroundTaskInfo): boolean {
  return task.taskType === 'local_agent' || task.taskType === 'agent' || Boolean(task.subagentType)
}

export function backgroundTaskKindLabel(taskType: string): string {
  switch (taskType) {
    case 'local_bash':
      return '后台命令'
    case 'local_agent':
      return '子智能体'
    case 'local_workflow':
      return '工作流'
    case 'local_monitor':
    case 'monitor':
      return '监控'
    default:
      return '后台任务'
  }
}

function subagentText(event: ToolEvent): string {
  const description = firstLine(inputText(event, 'description'))
  if (description) return description
  const type = firstLine(inputText(event, 'subagent_type')) || firstLine(inputText(event, 'name'))
  if (type) return type
  const prompt = firstLine(inputText(event, 'prompt'))
  if (prompt) return prompt.length > 120 ? `${prompt.slice(0, 120)}…` : prompt
  return '子智能体'
}

function compareActivityItems(left: PanelActivityItem, right: PanelActivityItem): number {
  const activeLeft = left.status === 'running' ? 0 : 1
  const activeRight = right.status === 'running' ? 0 : 1
  if (activeLeft !== activeRight) return activeLeft - activeRight
  if (left.status === 'running') {
    const time = (left.time ?? 0) - (right.time ?? 0)
    if (time !== 0) return time
  } else {
    const time = (right.time ?? 0) - (left.time ?? 0)
    if (time !== 0) return time
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function sortActivities(items: PanelActivityItem[]): PanelActivityItem[] {
  return [...items].sort(compareActivityItems)
}

/**
 * Subagents shown by the session panel. DSH reads its subagent catalog; the
 * OMC host exposes the equivalent work through Claude Code's Task/Agent tool
 * events plus live `local_agent` background tasks.
 */
export function deriveSubagentActivities(
  events: readonly UiEvent[],
  backgroundTasks: readonly BackgroundTaskInfo[],
): PanelActivityItem[] {
  const subagentTasks = backgroundTasks.filter(isSubagentTask)
  const backgroundToolUseIds = new Set(
    subagentTasks.map((task) => task.toolUseId).filter((id): id is string => Boolean(id)),
  )
  const items: PanelActivityItem[] = []
  for (const task of subagentTasks) {
    items.push({
      id: `background-agent:${task.taskId}`,
      status: 'running',
      text: firstLine(task.description) || firstLine(task.subagentType ?? '') || '子智能体',
      time: normaliseStartedAt(task.startedAt),
      taskId: task.taskId,
    })
  }
  for (const event of events) {
    if (event.kind !== 'tool' || (event.name !== 'Task' && event.name !== 'Agent')) continue
    if (backgroundToolUseIds.has(event.toolUseId)) continue
    const status: PanelActivityStatus =
      event.status === 'running' ? 'running' : event.status === 'error' ? 'failed' : 'done'
    items.push({
      id: `tool:${event.id}`,
      status,
      text: subagentText(event),
      time:
        event.status === 'running'
          ? event.timestamp
          : event.timestamp + Math.max(0, event.elapsedMs ?? 0),
    })
  }
  return sortActivities(items)
}

/** Background jobs shown by the session panel (subagents have their own section). */
export function deriveBackgroundActivities(
  backgroundTasks: readonly BackgroundTaskInfo[],
): PanelActivityItem[] {
  const items: PanelActivityItem[] = []
  for (const task of backgroundTasks) {
    if (isSubagentTask(task)) continue
    const kindLabel = backgroundTaskKindLabel(task.taskType)
    items.push({
      id: `background:${task.taskId}`,
      status: 'running',
      text: firstLine(task.description) || firstLine(task.summary ?? '') || kindLabel,
      time: normaliseStartedAt(task.startedAt),
      taskId: task.taskId,
      kindLabel,
    })
  }
  return sortActivities(items)
}

export function groupActivityItems(items: readonly PanelActivityItem[]): {
  ongoing: PanelActivityItem[]
  settled: PanelActivityItem[]
} {
  const ongoing: PanelActivityItem[] = []
  const settled: PanelActivityItem[] = []
  for (const item of items) {
    if (item.status === 'running') ongoing.push(item)
    else settled.push(item)
  }
  ongoing.sort(compareActivityItems)
  settled.sort(compareActivityItems)
  return { ongoing, settled }
}

/**
 * Port of DSH's auto-fold selection: when more than `maxVisible` activity
 * rows are shown across the visible activity sections, collapse eligible
 * sections (hiding at least two rows) in ascending hidden-row weight order
 * until the visible budget is met.
 */
export function selectAutoCollapsedSections(
  sections: readonly { readonly id: string; readonly items: readonly PanelActivityItem[] }[],
  maxVisible = ACTIVITY_FOLD_THRESHOLD,
): ReadonlySet<string> {
  let visible = 0
  const candidates: Array<{ id: string; index: number; weight: number; hidden: number }> = []
  sections.forEach((section, index) => {
    visible += section.items.length
    const { ongoing, settled } = groupActivityItems(section.items)
    const defaultShown = Math.min(ongoing.length, ACTIVITY_FOLD_LIMIT)
    const hidden = section.items.length - defaultShown
    if (hidden < MIN_FOLD_HIDDEN) return
    candidates.push({
      id: section.id,
      index,
      weight: ongoing.length - defaultShown + settled.length,
      hidden,
    })
  })
  const collapsed = new Set<string>()
  if (visible <= maxVisible) return collapsed
  candidates.sort((left, right) => left.weight - right.weight || right.index - left.index)
  for (const candidate of candidates) {
    if (visible <= maxVisible) break
    collapsed.add(candidate.id)
    visible -= candidate.hidden
  }
  return collapsed
}

export interface FoldedActivityItems {
  shown: PanelActivityItem[]
  foldable: boolean
  hiddenCount: number
}

/** Apply one activity section's folded state, matching DSH's default of up to four active rows. */
export function foldActivityItems(
  items: readonly PanelActivityItem[],
  folded: boolean,
  expanded: boolean,
): FoldedActivityItems {
  const { ongoing, settled } = groupActivityItems(items)
  const ordered = [...ongoing, ...settled]
  const defaultShown = Math.min(ongoing.length, ACTIVITY_FOLD_LIMIT)
  const hiddenCount = ordered.length - defaultShown
  const foldable = folded && hiddenCount >= MIN_FOLD_HIDDEN
  return {
    shown: foldable && !expanded ? ordered.slice(0, defaultShown) : ordered,
    foldable,
    hiddenCount,
  }
}

/** Compact activity duration in at most two units, e.g. 7分47秒. */
export function formatActivityDuration(ms: number): string {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1_000)
  const seconds = totalSeconds % 60
  const totalMinutes = Math.floor(totalSeconds / 60)
  const minutes = totalMinutes % 60
  const totalHours = Math.floor(totalMinutes / 60)
  const hours = totalHours % 24
  const days = Math.floor(totalHours / 24)
  if (days > 0) return `${days}天${hours}小时`
  if (totalHours > 0) return `${hours}小时${minutes}分`
  if (totalMinutes > 0) return `${minutes}分${seconds}秒`
  return `${seconds}秒`
}
