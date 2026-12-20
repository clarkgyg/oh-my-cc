import type { SessionSummary } from '../../../shared/types'
import { mergeWorkspacePaths, normalizeWorkspacePath, workspaceKey } from '../../../shared/workspaces'

export interface WorkspaceGroup {
  key: string
  /** Display path for this workspace (canonical spelling from settings when available). */
  cwd: string
  list: SessionSummary[]
  latest: number
}

/**
 * Group sessions by workspace, treating path casing and trailing separators as
 * the same workspace on Windows. A workspace's display spelling prefers the
 * path already stored in settings (workspaces / lastFolder), so sessions with
 * cwd "e:\\Projects" and "E:\\Projects" end up under one "Projects" group.
 */
export function groupSessionsByWorkspace(
  sessions: SessionSummary[],
  canonicalWorkspaces: ReadonlyArray<string | null | undefined> = [],
): WorkspaceGroup[] {
  const canonical = new Map<string, string>()
  for (const path of mergeWorkspacePaths(canonicalWorkspaces)) {
    canonical.set(workspaceKey(path), path)
  }

  const grouped = new Map<string, WorkspaceGroup>()
  for (const session of sessions) {
    const raw = normalizeWorkspacePath(session.cwd)
    const key = raw ? workspaceKey(raw) : '(unknown)'
    let group = grouped.get(key)
    if (!group) {
      group = {
        key,
        cwd: raw ? (canonical.get(key) ?? raw) : '(unknown)',
        list: [],
        latest: 0,
      }
      grouped.set(key, group)
    }
    group.list.push(session)
    group.latest = Math.max(group.latest, session.updatedAt)
  }

  return [...grouped.values()]
    .map((group) => ({
      ...group,
      list: [...group.list].sort((a, b) => b.updatedAt - a.updatedAt),
    }))
    .sort((a, b) => b.latest - a.latest)
}
