import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, GitBranch, Plus, Search } from 'lucide-react'
import type { CreateSessionWorktreeInput, GitWorkspaceInfo } from '@shared/types'

function labelOf(value: string): string {
  return value === 'HEAD' ? '当前 HEAD' : value
}

function validateBranchName(name: string, info: GitWorkspaceInfo): string | null {
  if (
    !name ||
    name.startsWith('-') ||
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.endsWith('.') ||
    name.endsWith('.lock') ||
    name.includes('\\') ||
    name.includes('..') ||
    name.includes('@{') ||
    name.includes('//') ||
    /\s/.test(name) ||
    /[\u0000-\u001f~^:?*[\]\\]/.test(name)
  ) {
    return '分支名称不符合 Git 命名规则。'
  }
  if (info.localBranches.includes(name)) return `分支「${name}」已存在，请换一个名称。`
  return null
}

function BranchRow({
  value,
  selected,
  tag,
  prefix,
  onPick,
}: {
  value: string
  selected: boolean
  tag?: string
  prefix?: string
  onPick: (value: string) => void
}) {
  return (
    <button
      type="button"
      className={`worktree-branch-row ${selected ? 'is-selected' : ''}`}
      aria-pressed={selected}
      onClick={() => onPick(value)}
    >
      <GitBranch size={14} className="worktree-branch-row-icon" aria-hidden="true" />
      <span className="worktree-branch-row-name">
        {prefix && <span className="worktree-branch-prefix">{prefix}</span>}
        {value.slice(prefix ? prefix.length : 0)}
      </span>
      {tag && <span className="worktree-branch-tag">{tag}</span>}
      {selected && <Check size={14} className="worktree-branch-check" aria-hidden="true" />}
    </button>
  )
}

export function WorktreeBar({
  cwd,
  onChange,
}: {
  cwd: string
  onChange: (request: CreateSessionWorktreeInput | null) => void
}) {
  const [info, setInfo] = useState<GitWorkspaceInfo | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [base, setBase] = useState('HEAD')
  const [newBranch, setNewBranch] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [naming, setNaming] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let alive = true
    setInfo(null)
    setEnabled(false)
    setBase('HEAD')
    setNewBranch('')
    setMenuOpen(false)
    setQuery('')
    setNaming(false)
    setNameDraft('')
    setNameError(null)
    onChange(null)
    window.ohMyCc
      .getGitWorkspaceInfo(cwd)
      .then((next) => {
        if (!alive) return
        setInfo(next)
        if (next.isGit) setBase(next.defaultWorktreeBase ?? next.currentBranch ?? 'HEAD')
      })
      .catch(() => {
        if (alive) setInfo({ isGit: false, localBranches: [], remotes: [] })
      })
    return () => {
      alive = false
    }
  }, [cwd, onChange])

  useEffect(() => {
    if (!info?.isGit || !enabled) {
      onChange(null)
      return
    }
    onChange({ base, ...(newBranch ? { branch: newBranch } : {}) })
  }, [info, enabled, base, newBranch, onChange])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      setMenuOpen(false)
      setNaming(false)
      setQuery('')
      setNameError(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      const focusInside = rootRef.current?.contains(document.activeElement) === true
      setMenuOpen(false)
      setNaming(false)
      setQuery('')
      setNameError(null)
      if (focusInside) triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen || naming) return
    searchRef.current?.focus()
  }, [menuOpen, naming])

  useEffect(() => {
    if (menuOpen && naming) nameRef.current?.focus()
  }, [menuOpen, naming])

  if (!info?.isGit) return null

  const currentBase = info.currentBranch ?? 'HEAD'
  const defaultBase = info.defaultWorktreeBase ?? currentBase
  const currentLabel = info.currentBranch ?? `未在分支上${info.commit ? ` · ${info.commit}` : ''}`
  const needle = query.trim().toLowerCase()
  const matches = (name: string) => !needle || name.toLowerCase().includes(needle)
  const named = newBranch !== ''
  const triggerLabel = named ? `新分支 ${newBranch}，基于 ${labelOf(base)}` : `基于 ${labelOf(base)}`

  const toggleMenu = () => {
    setMenuOpen((open) => {
      if (!open) {
        setQuery('')
        setNaming(false)
        setNameError(null)
      }
      return !open
    })
  }

  const pickBase = (value: string) => {
    setBase(value)
    setMenuOpen(false)
    setQuery('')
    setNaming(false)
    setNameError(null)
  }

  const toggleWorktree = (checked: boolean) => {
    setEnabled(checked)
    setMenuOpen(false)
    setQuery('')
    setNaming(false)
    setNameError(null)
    setBase(defaultBase)
    setNewBranch('')
  }

  const openNaming = () => {
    setNameDraft(newBranch)
    setNameError(null)
    setNaming(true)
  }

  const applyName = () => {
    const next = nameDraft.trim()
    const validation = validateBranchName(next, info)
    if (validation) {
      setNameError(validation)
      return
    }
    setNewBranch(next)
    setNaming(false)
    setNameError(null)
    setMenuOpen(false)
    setQuery('')
  }

  const useAutoName = () => {
    setNewBranch('')
    setNaming(false)
    setNameError(null)
    setQuery('')
  }

  // Keep grouped rows in menu order: current branch, other local branches,
  // then each remote (showing the repository name from its URL).
  const pinned: ReactNode[] = []
  if (info.currentBranch && matches(info.currentBranch)) {
    pinned.push(
      <BranchRow
        key={`current:${info.currentBranch}`}
        value={info.currentBranch}
        selected={base === info.currentBranch}
        tag="当前分支"
        onPick={pickBase}
      />,
    )
  } else if (!info.currentBranch && info.detached && matches('HEAD')) {
    pinned.push(
      <BranchRow
        key="current:HEAD"
        value="HEAD"
        selected={base === 'HEAD'}
        tag="当前分支"
        onPick={pickBase}
      />,
    )
  }
  const localRows = info.localBranches.filter(
    (branch) => branch !== info.currentBranch && matches(branch),
  )
  const remoteGroups = info.remotes
    .map((remote) => ({
      ...remote,
      visibleBranches: remote.branches.filter(
        (branch) => matches(branch) || matches(`${remote.name}/${branch}`),
      ),
    }))
    .filter((remote) => remote.visibleBranches.length > 0 || (!needle && remote.branches.length === 0))
  const empty = pinned.length === 0 && localRows.length === 0 && remoteGroups.length === 0

  return (
    <div
      ref={rootRef}
      className="worktree-controls"
      data-worktree-controls=""
    >
      {enabled ? (
        <button
          ref={triggerRef}
          type="button"
          className="worktree-base-trigger"
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-label={triggerLabel}
          title={named ? `新分支 ${newBranch}，基于 ${labelOf(base)}` : '选择基础分支或新建分支'}
          onClick={toggleMenu}
        >
          <GitBranch size={14} aria-hidden="true" />
          {named ? (
            <>
              <span className="worktree-new-name">{newBranch}</span>
              <span className="worktree-base-label"> · 基于 {labelOf(base)}</span>
            </>
          ) : (
            <span className="worktree-base-label">基于 {labelOf(base)}</span>
          )}
          <ChevronDown size={12} className={menuOpen ? 'is-open' : undefined} aria-hidden="true" />
        </button>
      ) : (
        <span className="worktree-current" title={`当前分支：${currentLabel}`}>
          <GitBranch size={14} aria-hidden="true" />
          <span>{currentLabel}</span>
        </span>
      )}
      <label
        className="worktree-toggle"
        title="在独立的工作树中运行本会话：发送后基于所选分支新建分支，修改和提交不影响项目目录"
      >
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => toggleWorktree(event.currentTarget.checked)}
        />
        <span>新建工作树</span>
      </label>

      {enabled && menuOpen && (
        <div className="worktree-menu" role="dialog" aria-label="选择基础分支">
          <div className="worktree-search">
            <Search size={14} aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              placeholder="搜索分支"
              aria-label="搜索分支"
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setMenuOpen(false)
                  setNaming(false)
                  setQuery('')
                  setNameError(null)
                  triggerRef.current?.focus()
                }
              }}
            />
          </div>
          <div className="worktree-menu-scroll">
            {pinned.length > 0 && <div className="worktree-branch-group">{pinned}</div>}
            {localRows.length > 0 && (
              <div className="worktree-branch-group">
                <div className="worktree-group-label">本地分支</div>
                {localRows.map((branch) => (
                  <BranchRow
                    key={`local:${branch}`}
                    value={branch}
                    selected={base === branch}
                    onPick={pickBase}
                  />
                ))}
              </div>
            )}
            {remoteGroups.map((remote) => (
              <div className="worktree-branch-group" key={`remote:${remote.name}`}>
                <div className="worktree-group-label worktree-remote-label">
                  <span>远程 · {remote.name}</span>
                  {remote.repository && (
                    <span className="worktree-repository" title={remote.repository}>
                      {remote.repository}
                    </span>
                  )}
                </div>
                {remote.visibleBranches.length > 0 ? (
                  remote.visibleBranches.map((branch) => {
                    const value = `${remote.name}/${branch}`
                    return (
                      <BranchRow
                        key={`remote:${value}`}
                        value={value}
                        prefix={`${remote.name}/`}
                        selected={base === value}
                        onPick={pickBase}
                      />
                    )
                  })
                ) : (
                  <div className="worktree-remote-empty">暂无远程分支（先执行 git fetch）</div>
                )}
              </div>
            ))}
            {empty && <div className="worktree-empty">没有匹配的分支</div>}
          </div>

          {naming ? (
            <div className="worktree-name-form">
              <div className="worktree-name-form-title">新分支名称</div>
              <div className="worktree-name-input-row">
                <input
                  ref={nameRef}
                  value={nameDraft}
                  placeholder="例如 feature/my-branch"
                  aria-label="新分支名称"
                  aria-invalid={Boolean(nameError)}
                  onChange={(event) => {
                    setNameDraft(event.currentTarget.value)
                    setNameError(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      applyName()
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      event.stopPropagation()
                      setNaming(false)
                      setNameError(null)
                    }
                  }}
                />
                <button
                  type="button"
                  className="worktree-name-confirm"
                  disabled={!nameDraft.trim()}
                  onClick={applyName}
                >
                  确定
                </button>
              </div>
              <div className="worktree-name-actions">
                <span>基于 {labelOf(base)} 创建</span>
                <button type="button" className="worktree-text-button" onClick={useAutoName}>
                  自动命名
                </button>
                <button
                  type="button"
                  className="worktree-text-button"
                  onClick={() => {
                    setNaming(false)
                    setNameError(null)
                  }}
                >
                  取消
                </button>
              </div>
              {nameError && (
                <div className="worktree-name-error" role="alert">
                  {nameError}
                </div>
              )}
            </div>
          ) : (
            <button type="button" className="worktree-name-entry" onClick={openNaming}>
              <span className="worktree-name-entry-label">
                <Plus size={14} aria-hidden="true" />
                指定新分支名称…
              </span>
              <span className={named ? 'worktree-name-entry-value is-named' : 'worktree-name-entry-value'}>
                {named ? newBranch : '自动命名'}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
