export function basename(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '')
  const parts = normalized.split(/[\\/]/)
  return parts[parts.length - 1] || normalized || '未命名项目'
}

export function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/')
}

export function displayPath(filePath: string, cwd?: string): string {
  const file = normalizeSlashes(filePath)
  if (cwd) {
    const root = normalizeSlashes(cwd).replace(/\/+$/, '')
    if (file.toLowerCase().startsWith((root + '/').toLowerCase())) {
      return file.slice(root.length + 1)
    }
  }
  return file
}

export function relativeTime(timestamp: number): string {
  if (!timestamp) return ''
  const diff = Date.now() - timestamp
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(timestamp)
}

export function formatDuration(ms?: number): string {
  if (ms == null) return ''
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`
  return `${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`
}

export function formatCost(cost?: number): string {
  if (cost == null) return ''
  if (cost < 0.01) return `$${cost.toFixed(4)}`
  return `$${cost.toFixed(2)}`
}

export function truncate(text: string, max = 80): string {
  if (text.length <= max) return text
  return text.slice(0, max) + '…'
}

export function normalizeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '').trim()
}
