/** Extract a semantic version from `claude --version` output. */
export function parseClaudeVersion(raw: string | null | undefined): string | null {
  if (!raw) return null
  const match = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(raw)
  return match ? match[0] : null
}

interface ParsedVersion {
  core: number[]
  prerelease: string | null
}

function parseVersion(value: string): ParsedVersion | null {
  const clean = parseClaudeVersion(value)
  if (!clean) return null
  const [main, ...rest] = clean.split('-')
  const core = main.split('.').map((part) => Number(part))
  if (core.length !== 3 || core.some((part) => !Number.isFinite(part))) return null
  return { core, prerelease: rest.length > 0 ? rest.join('-') : null }
}

/** Positive when `left` is newer than `right`, negative when older. */
export function compareClaudeVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return 0
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] - b.core[index]
  }
  if (a.prerelease === b.prerelease) return 0
  if (a.prerelease === null) return 1
  if (b.prerelease === null) return -1
  return a.prerelease < b.prerelease ? -1 : 1
}

export function isClaudeUpdateAvailable(
  latest: string | null | undefined,
  current: string | null | undefined,
): boolean {
  if (!latest || !current) return false
  return compareClaudeVersions(latest, current) > 0
}
