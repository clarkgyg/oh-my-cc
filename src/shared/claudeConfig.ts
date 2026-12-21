import type { ClaudeModelSetting, ClaudeRuntimeConfig, ModelOption } from './types'

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max']

export function effortRank(level: string | null | undefined): number {
  if (!level) return -1
  return EFFORT_ORDER.indexOf(level.toLowerCase())
}

export function resolveClaudeTheme(
  theme: string | null | undefined,
  systemPrefersDark: boolean,
): 'light' | 'dark' {
  if (!theme || theme === 'auto') return systemPrefersDark ? 'dark' : 'light'
  return /^dark/i.test(theme) ? 'dark' : 'light'
}

/** Match a model enumeration entry against `modelSettings` keys. */
export function findClaudeModelSetting(
  model: Pick<ModelOption, 'value'> & { resolvedModel?: string },
  config: ClaudeRuntimeConfig | null,
): ClaudeModelSetting | undefined {
  if (!config) return undefined
  const candidates = [model.value, model.resolvedModel, config.model]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .map((value) => value.toLowerCase())
    .filter((value) => value !== 'default')
  for (const [key, setting] of Object.entries(config.modelSettings)) {
    const k = key.toLowerCase()
    if (candidates.some((candidate) => candidate === k || candidate.startsWith(`${k}-`) || k.startsWith(`${candidate}-`))) {
      return setting
    }
  }
  return undefined
}

/** Effective maximum effort for one model: lower of top-level and per-model caps. */
export function maxEffortForModel(
  model: Pick<ModelOption, 'value'> & { resolvedModel?: string },
  config: ClaudeRuntimeConfig | null,
): string | null {
  const top = config?.maxEffortLevel ?? null
  const perModel = findClaudeModelSetting(model, config)?.maxEffortLevel ?? null
  if (top && perModel) return effortRank(top) <= effortRank(perModel) ? top : perModel
  return top ?? perModel
}

export function applyEffortLimitToLevels(
  levels: string[] | undefined,
  model: Pick<ModelOption, 'value'> & { resolvedModel?: string },
  config: ClaudeRuntimeConfig | null,
): string[] | undefined {
  if (!levels) return levels
  const max = maxEffortForModel(model, config)
  const maxRank = effortRank(max)
  if (!max || maxRank < 0) return levels
  return levels.filter((level) => {
    const rank = effortRank(level)
    return rank < 0 || rank <= maxRank
  })
}

/** Pick the highest allowed level that does not exceed the requested/applied effort. */
export function clampEffort(
  effort: string | null | undefined,
  levels: string[] | undefined,
): string | undefined {
  if (!effort) return undefined
  if (!levels || levels.length === 0) return effort
  if (levels.includes(effort)) return effort
  const target = effortRank(effort)
  if (target < 0) return effort
  let best: string | undefined
  let bestRank = -1
  for (const level of levels) {
    const rank = effortRank(level)
    if (rank >= 0 && rank <= target && rank > bestRank) {
      best = level
      bestRank = rank
    }
  }
  return best ?? levels[0]
}

function modelMatchesRule(
  names: string[],
  family: string,
  rule: string,
): boolean {
  const r = rule.trim().toLowerCase()
  if (!r) return false
  if (r === family) return true
  return names.some((name) => name === r || name.startsWith(`${r}-`) || r.startsWith(`${name}-`))
}

function modelAliases(
  model: Pick<ModelOption, 'value'> & { resolvedModel?: string },
  config: ClaudeRuntimeConfig | null,
): string[] {
  const names = new Set<string>()
  for (const name of [model.value, model.resolvedModel]) {
    if (typeof name === 'string' && name) names.add(name.toLowerCase())
  }
  const overrides = config?.modelOverrides ?? {}
  for (const [source, target] of Object.entries(overrides)) {
    if (typeof target === 'string' && names.has(source.toLowerCase())) names.add(target.toLowerCase())
  }
  return [...names]
}

/** Apply availableModels / deniedModels from local Claude settings to an enumeration. */
export function modelAllowedByClaude(
  model: Pick<ModelOption, 'value'> & { resolvedModel?: string },
  config: ClaudeRuntimeConfig | null,
): boolean {
  if (!config) return true
  // Claude's "Default" row is only constrained by available/denied models when
  // enforceAvailableModels is on; otherwise it resolves to the user's default.
  if (model.value === 'default' && !config.enforceAvailableModels) return true
  const family = model.value.toLowerCase()
  const names = modelAliases(model, config)
  if (family === 'default' && config.model) names.push(config.model.toLowerCase())
  if (config.availableModels && config.availableModels.length > 0) {
    if (!config.availableModels.some((rule) => modelMatchesRule(names, family, rule))) return false
  }
  if (config.deniedModels && config.deniedModels.length > 0) {
    if (config.deniedModels.some((rule) => modelMatchesRule(names, family, rule))) return false
  }
  return true
}

/**
 * Apply local Claude Code model settings to the SDK model enumeration:
 * available/denied models, `modelPicker` order and labels, auto-mode
 * availability and per-model effort caps.
 */
export function applyClaudeModelConfig(
  models: ModelOption[],
  config: ClaudeRuntimeConfig | null,
): ModelOption[] {
  if (!config) return models
  let filtered = models.filter((model) => modelAllowedByClaude(model, config))
  if (config.modelPicker && config.modelPicker.length > 0) {
    const ordered: ModelOption[] = []
    const used = new Set<string>()
    for (const row of config.modelPicker) {
      const target = row.model.toLowerCase()
      const match = filtered.find(
        (model) =>
          !used.has(model.value) &&
          (modelAliases(model, config).includes(target) ||
            model.displayName?.toLowerCase() === target),
      )
      if (!match) continue
      used.add(match.value)
      ordered.push({
        ...match,
        displayName: row.label?.trim() || match.displayName,
        ...(row.description?.trim() ? { description: row.description } : {}),
      })
    }
    if (ordered.length > 0) filtered = ordered
  }
  return filtered.map((model) => ({
    ...model,
    ...(model.supportedEffortLevels
      ? {
          supportedEffortLevels: applyEffortLimitToLevels(
            model.supportedEffortLevels,
            model,
            config,
          ),
        }
      : {}),
    ...(model.supportsAutoMode !== undefined
      ? { supportsAutoMode: model.supportsAutoMode && !config.disableAutoMode }
      : {}),
  }))
}
