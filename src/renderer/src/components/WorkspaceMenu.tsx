import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Folder, FolderOpen, Plus, Search } from 'lucide-react'
import { basename } from '../lib/format'
import { workspaceKey } from '@shared/workspaces'

interface WorkspaceMenuProps {
  workspaces: string[]
  value: string
  onSelect: (path: string) => void | Promise<void>
  onAdd: () => void | Promise<void>
}

export function WorkspaceMenu({ workspaces, value, onSelect, onAdd }: WorkspaceMenuProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus())
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return workspaces
    return workspaces.filter(
      (path) => basename(path).toLowerCase().includes(needle) || path.toLowerCase().includes(needle),
    )
  }, [workspaces, query])

  const currentKey = value ? workspaceKey(value) : ''

  return (
    <div className="workspace-menu" ref={rootRef}>
      <button
        type="button"
        className={`pill-button folder-button ${open ? 'is-open' : ''}`}
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={value || '选择工作区'}
      >
        <FolderOpen size={15} />
        <span className="pill-text">{value ? basename(value) : '选择工作区'}</span>
        <ChevronDown size={13} />
      </button>

      {open && (
        <div className="workspace-popover" role="menu" aria-label="工作区">
          <div className="workspace-search">
            <Search size={14} />
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索工作区"
              aria-label="搜索工作区"
            />
          </div>

          <div className="workspace-list">
            {filtered.length === 0 && <div className="workspace-empty">没有匹配的工作区</div>}
            {filtered.map((path) => {
              const current = workspaceKey(path) === currentKey
              return (
                <button
                  key={path}
                  type="button"
                  role="menuitemradio"
                  aria-checked={current}
                  className={`workspace-option ${current ? 'is-active' : ''}`}
                  title={path}
                  onClick={() => {
                    setOpen(false)
                    void onSelect(path)
                  }}
                >
                  <Folder size={15} />
                  <span className="workspace-text">
                    <span className="workspace-name">{basename(path)}</span>
                    <span className="workspace-path">{path}</span>
                  </span>
                  {current && <Check size={15} />}
                </button>
              )
            })}
          </div>

          <div className="workspace-divider" />
          <button
            type="button"
            role="menuitem"
            className="workspace-add"
            onClick={() => {
              setOpen(false)
              void onAdd()
            }}
          >
            <Plus size={15} />
            <span>添加工作区…</span>
          </button>
        </div>
      )}
    </div>
  )
}
