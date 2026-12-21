import assert from 'node:assert/strict'
import test from 'node:test'
import type { ClaudeRuntimeConfig, ModelOption } from '../src/shared/types.ts'
import {
  applyClaudeModelConfig,
  clampEffort,
  resolveClaudeTheme,
} from '../src/shared/claudeConfig.ts'
import { resolveWorktreeDefaultBase } from '../src/main/host/git.ts'

function config(overrides: Partial<ClaudeRuntimeConfig> = {}): ClaudeRuntimeConfig {
  return {
    cwd: 'C:\\project',
    model: 'claude-opus-4-6',
    effort: 'high',
    defaultPermissionMode: null,
    maxEffortLevel: null,
    modelSettings: {},
    disableAutoMode: false,
    bypassDisabled: false,
    allowBypass: false,
    theme: 'auto',
    outputStyle: null,
    language: null,
    prefersReducedMotion: null,
    alwaysThinkingEnabled: null,
    fastMode: null,
    respectGitignore: true,
    fileSuggestion: null,
    worktree: null,
    modelPicker: null,
    availableModels: null,
    deniedModels: null,
    enforceAvailableModels: false,
    modelOverrides: {},
    ...overrides,
  }
}

const models: ModelOption[] = [
  {
    value: 'default',
    displayName: 'Default',
    resolvedModel: 'claude-opus-4-6',
    supportsAutoMode: true,
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    value: 'sonnet',
    displayName: 'Sonnet',
    resolvedModel: 'claude-sonnet-4-6',
    supportsAutoMode: true,
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
]

test('model settings filter, reorder and relabel the Claude model catalog', () => {
  const filtered = applyClaudeModelConfig(
    models,
    config({ availableModels: ['opus', 'sonnet'], deniedModels: ['sonnet'] }),
  )
  assert.deepEqual(filtered.map((model) => model.value), ['default'])
  const picker = applyClaudeModelConfig(
    models,
    config({
      modelPicker: [
        { model: 'sonnet', label: 'Sonnet（本地）', description: '描述' },
        { model: 'default', label: 'Opus（本地）' },
      ],
    }),
  )
  assert.deepEqual(picker.map((model) => model.value), ['sonnet', 'default'])
  assert.equal(picker[0].displayName, 'Sonnet（本地）')
  assert.equal(picker[0].description, '描述')
  assert.equal(picker[1].displayName, 'Opus（本地）')
  const overridden = applyClaudeModelConfig(
    models,
    config({
      modelOverrides: { 'claude-opus-4-6': 'arn:aws:bedrock:opus' },
      modelPicker: [{ model: 'arn:aws:bedrock:opus', label: 'Opus（Bedrock）' }],
    }),
  )
  assert.deepEqual(overridden.map((model) => model.value), ['default'])
  assert.equal(overridden[0].displayName, 'Opus（Bedrock）')
})

test('maxEffortLevel and per-model caps limit effort levels; clamp lowers applied effort', () => {
  const capped = applyClaudeModelConfig(
    models,
    config({ maxEffortLevel: 'high', modelSettings: { 'claude-sonnet-4-6': { maxEffortLevel: 'medium' } } }),
  )
  assert.deepEqual(capped[0].supportedEffortLevels, ['low', 'medium', 'high'])
  assert.deepEqual(capped[1].supportedEffortLevels, ['low', 'medium'])
  assert.equal(clampEffort('max', capped[0].supportedEffortLevels), 'high')
  assert.equal(clampEffort('xhigh', capped[1].supportedEffortLevels), 'medium')
})

test('disableAutoMode removes auto-mode support and theme helpers map Claude theme', () => {
  const disabled = applyClaudeModelConfig(models, config({ disableAutoMode: true }))
  assert.equal(disabled.every((model) => model.supportsAutoMode === false), true)
  assert.equal(resolveClaudeTheme('dark', false), 'dark')
  assert.equal(resolveClaudeTheme('light-ansi', true), 'light')
  assert.equal(resolveClaudeTheme('auto', true), 'dark')
  assert.equal(resolveClaudeTheme('auto', false), 'light')
})

test('worktree.baseRef maps fresh to origin default branch and head to current branch', () => {
  const info = {
    isGit: true,
    currentBranch: 'feature/local',
    localBranches: ['main', 'feature/local'],
    remotes: [
      { name: 'upstream', url: '', repository: '', branches: ['develop'] },
      { name: 'origin', url: '', repository: '', branches: ['dev', 'main'] },
    ],
  }
  assert.equal(resolveWorktreeDefaultBase(info, 'fresh'), 'origin/main')
  assert.equal(resolveWorktreeDefaultBase(info, 'head'), 'feature/local')
  assert.equal(resolveWorktreeDefaultBase({ ...info, remotes: [] }, 'fresh'), 'feature/local')
  assert.equal(
    resolveWorktreeDefaultBase(
      { ...info, remotes: [{ name: 'origin', url: '', repository: '', branches: ['dev'] }] },
      'fresh',
    ),
    'origin/dev',
  )
})
