import { workspaceKey } from '@shared/workspaces'

export const EXPAND_WORKSPACE_EVENT = 'oh-my-cc:expand-workspace'

/** Key used by Sidebar's collapse state for a workspace path. */
export function collapsedWorkspaceKey(cwd: string): string {
  const trimmed = cwd.trim()
  return trimmed ? workspaceKey(trimmed) : '(unknown)'
}

/** Ask the sidebar to expand the workspace with this cwd (e.g. after restore). */
export function requestExpandWorkspace(cwd: string): void {
  window.dispatchEvent(new CustomEvent(EXPAND_WORKSPACE_EVENT, { detail: collapsedWorkspaceKey(cwd) }))
}
