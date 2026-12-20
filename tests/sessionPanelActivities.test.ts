import assert from 'node:assert/strict'
import test from 'node:test'
import type { BackgroundTaskInfo, ToolEvent } from '../src/shared/types.ts'
import {
  deriveBackgroundActivities,
  deriveSubagentActivities,
  foldActivityItems,
  formatActivityDuration,
  groupActivityItems,
  selectAutoCollapsedSections,
} from '../src/renderer/src/lib/sessionPanelActivities.ts'

const T = 1_700_000_000_000

function toolEvent(overrides: Partial<ToolEvent>): ToolEvent {
  return {
    id: 'event-1',
    kind: 'tool',
    toolUseId: 'tool-1',
    name: 'Task',
    input: { description: '审查主进程' },
    status: 'running',
    timestamp: T,
    ...overrides,
  }
}

function backgroundTask(overrides: Partial<BackgroundTaskInfo>): BackgroundTaskInfo {
  return {
    taskId: 'task-1',
    taskType: 'local_bash',
    description: 'Start-Sleep -Seconds 15',
    startedAt: T,
    ...overrides,
  }
}

test('subagents combine Task/Agent events with live local_agent tasks without duplicates', () => {
  const events = [
    toolEvent({ id: 'run-1', toolUseId: 'live-tool', input: { description: '审查渲染器' } }),
    toolEvent({
      id: 'done-1',
      toolUseId: 'done-tool',
      name: 'Agent',
      input: { description: '审查主进程' },
      status: 'done',
      timestamp: T + 2_000,
      elapsedMs: 3_000,
    }),
  ]
  const tasks = [
    backgroundTask({
      taskId: 'bg-agent',
      taskType: 'local_agent',
      toolUseId: 'live-tool',
      description: '审查渲染器',
      subagentType: 'general-purpose',
    }),
  ]
  const items = deriveSubagentActivities(events, tasks)
  assert.deepEqual(
    items.map((item) => ({ text: item.text, status: item.status, taskId: item.taskId, time: item.time })),
    [
      { text: '审查渲染器', status: 'running', taskId: 'bg-agent', time: T },
      { text: '审查主进程', status: 'done', taskId: undefined, time: T + 5_000 },
    ],
  )
})

test('background section excludes subagents and keeps job kinds', () => {
  const tasks = [
    backgroundTask({ taskId: 'agent', taskType: 'local_agent', description: '子任务' }),
    backgroundTask({ taskId: 'shell', taskType: 'local_bash', description: 'npm test' }),
    backgroundTask({
      taskId: 'flow',
      taskType: 'local_workflow',
      description: '工作流运行',
      startedAt: T + 1_000,
    }),
  ]
  const items = deriveBackgroundActivities(tasks)
  assert.deepEqual(
    items.map((item) => ({ text: item.text, kind: item.kindLabel, taskId: item.taskId })),
    [
      { text: 'npm test', kind: '后台命令', taskId: 'shell' },
      { text: '工作流运行', kind: '工作流', taskId: 'flow' },
    ],
  )
})

test('fold selection follows DSH budget and hides up to four active rows', () => {
  const jobs = Array.from({ length: 12 }, (_, index) =>
    backgroundTask({ taskId: `job-${index}`, startedAt: T + index * 1_000 }),
  )
  const background = deriveBackgroundActivities(jobs)
  const sections = [{ id: 'background', items: background }]
  assert.deepEqual([...selectAutoCollapsedSections(sections)], ['background'])
  const folded = foldActivityItems(background, true, false)
  assert.equal(folded.foldable, true)
  assert.equal(folded.shown.length, 4)
  assert.equal(folded.hiddenCount, 8)
  assert.equal(foldActivityItems(background, true, true).shown.length, 12)
  assert.equal(selectAutoCollapsedSections([{ id: 'background', items: background.slice(0, 2) }]).size, 0)
})

test('grouping separates ongoing from settled and duration formatting is compact', () => {
  const items = [
    { id: 'done', status: 'done' as const, text: 'done', time: 2_000 },
    { id: 'run', status: 'running' as const, text: 'run', time: 1_000 },
  ]
  const { ongoing, settled } = groupActivityItems(items)
  assert.deepEqual(ongoing.map((item) => item.id), ['run'])
  assert.deepEqual(settled.map((item) => item.id), ['done'])
  assert.equal(formatActivityDuration(467_000), '7分47秒')
})
