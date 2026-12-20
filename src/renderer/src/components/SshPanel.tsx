import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  Download,
  File,
  Folder,
  LoaderCircle,
  Network,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Server,
  Square,
  SquareTerminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type {
  SshAuthKind,
  SshDirectoryEntry,
  SshDirectoryListing,
  SshExecResult,
  SshHostInput,
  SshHostSummary,
  SshTerminalEvent,
  SshTunnelInfo,
} from '@shared/types'
import { normalizeError } from '../lib/format'
import { useAppStore } from '../store'

type SshTab = 'hosts' | 'terminal' | 'files' | 'tunnels' | 'cluster'

const TABS: Array<{ id: SshTab; label: string }> = [
  { id: 'hosts', label: '主机' },
  { id: 'terminal', label: '终端' },
  { id: 'files', label: '文件传输' },
  { id: 'tunnels', label: '隧道' },
  { id: 'cluster', label: '集群' },
]

const AUTH_LABEL: Record<SshAuthKind, string> = {
  key: '密钥',
  password: '密码',
  agent: 'SSH Agent',
}

function errorText(error: unknown): string {
  return normalizeError(error)
}

function formatBytes(value?: number): string {
  if (value === undefined) return ''
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
  return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

function posixParent(value: string): string | undefined {
  const trimmed = value.replace(/\/+$/, '')
  if (!trimmed || trimmed === '/') return undefined
  const index = trimmed.lastIndexOf('/')
  return index <= 0 ? '/' : trimmed.slice(0, index)
}

function posixJoin(dir: string, name: string): string {
  return `${dir.replace(/\/+$/, '')}/${name}`
}

interface TerminalTab {
  id: string
  alias: string
}

export function SshPanel() {
  const toast = useAppStore((state) => state.toast)
  const [tab, setTab] = useState<SshTab>('hosts')
  const [hosts, setHosts] = useState<SshHostSummary[]>([])
  const [hostsLoading, setHostsLoading] = useState(true)
  const [hostsError, setHostsError] = useState<string | null>(null)
  const [terminalTabs, setTerminalTabs] = useState<TerminalTab[]>([])
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null)

  const refreshHosts = useCallback(async () => {
    setHostsError(null)
    try {
      setHosts(await window.ohMyCc.listSshHosts())
    } catch (error) {
      setHostsError(errorText(error))
    } finally {
      setHostsLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshHosts()
  }, [refreshHosts])

  const openTerminal = (alias: string) => {
    const id = crypto.randomUUID()
    setTerminalTabs((previous) => [...previous, { id, alias }])
    setActiveTerminalId(id)
    setTab('terminal')
  }

  const closeTerminalTab = (id: string) => {
    setTerminalTabs((previous) => {
      const next = previous.filter((item) => item.id !== id)
      if (activeTerminalId === id) setActiveTerminalId(next[next.length - 1]?.id ?? null)
      return next
    })
  }

  const renderTab = () => {
    if (tab === 'hosts') {
      return <HostsTab hosts={hosts} loading={hostsLoading} error={hostsError} refresh={refreshHosts} onConnect={openTerminal} toast={toast} />
    }
    if (tab === 'terminal') {
      return (
        <TerminalTabView
          hosts={hosts}
          tabs={terminalTabs}
          activeId={activeTerminalId}
          onActivate={setActiveTerminalId}
          onOpen={openTerminal}
          onClose={closeTerminalTab}
        />
      )
    }
    if (tab === 'files') return <FilesTab hosts={hosts} toast={toast} />
    if (tab === 'tunnels') return <TunnelsTab hosts={hosts} />
    return <ClusterTab hosts={hosts} />
  }

  return (
    <div className="ssh-workspace">
      <header className="ssh-header">
        <div className="ssh-header-title">
          <span className="ssh-header-icon" aria-hidden="true">
            <SquareTerminal size={22} />
          </span>
          <div>
            <h1>SSH 工作台</h1>
            <p>远程主机、终端、SFTP 文件传输、端口转发与集群执行</p>
          </div>
        </div>
        <button type="button" className="ssh-icon-button" onClick={() => void refreshHosts()} title="刷新主机">
          <RefreshCw size={15} />
        </button>
      </header>

      <nav className="ssh-tabs" role="tablist" aria-label="SSH 功能">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`ssh-tab ${tab === item.id ? 'is-active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.id === 'hosts' && hosts.length > 0 && <span className="ssh-tab-count">{hosts.length}</span>}
            {item.id === 'terminal' && terminalTabs.length > 0 && (
              <span className="ssh-tab-count">{terminalTabs.length}</span>
            )}
          </button>
        ))}
      </nav>

      <div className="ssh-body">
        {tab !== 'terminal' && hostsError && <div className="ssh-error-banner">{hostsError}</div>}
        {renderTab()}
      </div>
    </div>
  )
}

const EMPTY_HOST_FORM: SshHostInput = {
  alias: '',
  host: '',
  port: 22,
  user: 'root',
  authKind: 'key',
  keyPath: '~/.ssh/id_ed25519',
  agentPath: '',
  description: '',
  password: '',
  passphrase: '',
}

function HostForm({
  initial,
  onCancel,
  onSaved,
}: {
  initial?: SshHostSummary
  onCancel: () => void
  onSaved: () => void
}) {
  const [form, setForm] = useState<SshHostInput>(() =>
    initial
      ? {
          alias: initial.alias,
          host: initial.host,
          port: initial.port,
          user: initial.user,
          authKind: initial.authKind,
          keyPath: initial.keyPath ?? '',
          agentPath: initial.agentPath ?? '',
          description: initial.description ?? '',
          password: '',
          passphrase: '',
        }
      : { ...EMPTY_HOST_FORM },
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = <K extends keyof SshHostInput>(key: K, value: SshHostInput[K]) =>
    setForm((previous) => ({ ...previous, [key]: value }))

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await window.ohMyCc.saveSshHost({
        ...form,
        port: Number(form.port) || 22,
        ...(form.password ? { password: form.password } : {}),
        ...(form.passphrase ? { passphrase: form.passphrase } : {}),
      })
      onSaved()
    } catch (saveError) {
      setError(errorText(saveError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="ssh-modal-backdrop" onPointerDown={(event) => event.target === event.currentTarget && onCancel()}>
      <form className="ssh-modal" onSubmit={submit} role="dialog" aria-modal="true" aria-label={initial ? '编辑 SSH 主机' : '添加 SSH 主机'}>
        <div className="ssh-modal-header">
          <h2>{initial ? `编辑主机 · ${initial.alias}` : '添加 SSH 主机'}</h2>
          <button type="button" className="ssh-icon-button" onClick={onCancel} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="ssh-form-grid">
          <label>
            别名
            <input value={form.alias} onChange={(event) => set('alias', event.target.value)} placeholder="例如 aliyun" disabled={Boolean(initial)} required />
          </label>
          <label>
            主机地址
            <input value={form.host} onChange={(event) => set('host', event.target.value)} placeholder="IP 或域名" required />
          </label>
          <label>
            端口
            <input type="number" min={1} max={65535} value={form.port} onChange={(event) => set('port', Number(event.target.value))} />
          </label>
          <label>
            用户名
            <input value={form.user} onChange={(event) => set('user', event.target.value)} required />
          </label>
          <label className="ssh-form-wide">
            认证方式
            <select value={form.authKind} onChange={(event) => set('authKind', event.target.value as SshAuthKind)}>
              <option value="key">私钥文件</option>
              <option value="password">密码</option>
              <option value="agent">SSH Agent</option>
            </select>
          </label>
          {form.authKind === 'key' && (
            <>
              <label className="ssh-form-wide">
                私钥路径
                <input value={form.keyPath ?? ''} onChange={(event) => set('keyPath', event.target.value)} placeholder="~/.ssh/id_ed25519" />
              </label>
              <label className="ssh-form-wide">
                私钥口令（可选）
                <input type="password" value={form.passphrase ?? ''} onChange={(event) => set('passphrase', event.target.value)} placeholder={initial?.hasPassphrase ? '留空保持现有口令' : '未加密则留空'} />
              </label>
            </>
          )}
          {form.authKind === 'password' && (
            <label className="ssh-form-wide">
              密码
              <input type="password" value={form.password ?? ''} onChange={(event) => set('password', event.target.value)} placeholder={initial?.hasPassword ? '留空保持现有密码' : '输入密码'} />
            </label>
          )}
          {form.authKind === 'agent' && (
            <label className="ssh-form-wide">
              Agent 端点（可选）
              <input value={form.agentPath ?? ''} onChange={(event) => set('agentPath', event.target.value)} placeholder="默认 SSH_AUTH_SOCK，Windows 为 OpenSSH agent 管道" />
            </label>
          )}
          <label className="ssh-form-wide">
            备注（可选）
            <input value={form.description ?? ''} onChange={(event) => set('description', event.target.value)} />
          </label>
        </div>
        {error && <div className="ssh-form-error">{error}</div>}
        <div className="ssh-modal-footer">
          <button type="button" className="ssh-button" onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="ssh-button is-primary" disabled={saving}>
            {saving ? '保存中…' : '保存主机'}
          </button>
        </div>
      </form>
    </div>
  )
}

function HostsTab({
  hosts,
  loading,
  error,
  refresh,
  onConnect,
  toast,
}: {
  hosts: SshHostSummary[]
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
  onConnect: (alias: string) => void
  toast: (message: string, tone?: 'error' | 'info' | 'success') => void
}) {
  const [editing, setEditing] = useState<SshHostSummary | null>(null)
  const [adding, setAdding] = useState(false)
  const [testing, setTesting] = useState<string | null>(null)
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; message: string }>>({})
  const [importing, setImporting] = useState(false)

  const importConfig = async () => {
    setImporting(true)
    try {
      const result = await window.ohMyCc.importSshConfig()
      toast(
        result.imported > 0
          ? `已从 ~/.ssh/config 导入 ${result.imported} 个主机${result.skipped.length ? `，跳过 ${result.skipped.length} 项` : ''}`
          : `没有导入新主机${result.skipped.length ? `：${result.skipped.slice(0, 3).join('、')}` : ''}`,
        result.imported > 0 ? 'success' : 'info',
      )
      await refresh()
    } catch (importError) {
      toast(errorText(importError), 'error')
    } finally {
      setImporting(false)
    }
  }

  const test = async (alias: string) => {
    setTesting(alias)
    try {
      const result = await window.ohMyCc.testSshHost(alias)
      setTestResults((previous) => ({ ...previous, [alias]: { ok: result.ok, message: result.message } }))
    } catch (testError) {
      setTestResults((previous) => ({ ...previous, [alias]: { ok: false, message: errorText(testError) } }))
    } finally {
      setTesting(null)
    }
  }

  const remove = async (host: SshHostSummary) => {
    if (!window.confirm(`删除 SSH 主机「${host.alias}」？已建立的连接、终端和隧道会被关闭。`)) return
    try {
      await window.ohMyCc.deleteSshHost(host.alias)
      await refresh()
    } catch (removeError) {
      toast(errorText(removeError), 'error')
    }
  }

  return (
    <div className="ssh-tab-page">
      <div className="ssh-toolbar">
        <button type="button" className="ssh-button is-primary" onClick={() => setAdding(true)}>
          <Plus size={14} /> 添加主机
        </button>
        <button type="button" className="ssh-button" onClick={() => void importConfig()} disabled={importing}>
          {importing ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />} 从 ~/.ssh/config 导入
        </button>
        <span className="ssh-toolbar-spacer" />
        <button type="button" className="ssh-button" onClick={() => void refresh()}>
          <RefreshCw size={14} /> 刷新
        </button>
      </div>
      {loading ? (
        <div className="ssh-empty"><LoaderCircle className="spin" size={18} /> 正在读取 SSH 主机…</div>
      ) : error ? (
        <div className="ssh-error-card"><AlertCircle size={16} /> {error}</div>
      ) : hosts.length === 0 ? (
        <div className="ssh-empty-card">
          <Server size={26} />
          <h3>还没有 SSH 主机</h3>
          <p>点击“从 ~/.ssh/config 导入”读取现有别名，或手动添加主机。配置仅保存在本机。</p>
        </div>
      ) : (
        <div className="ssh-host-list">
          {hosts.map((host) => {
            const result = testResults[host.alias]
            return (
              <div className="ssh-host-card" key={host.alias}>
                <div className="ssh-host-main">
                  <span className="ssh-host-glyph"><Server size={18} /></span>
                  <div className="ssh-host-info">
                    <div className="ssh-host-line">
                      <strong>{host.alias}</strong>
                      <span className="ssh-chip">{AUTH_LABEL[host.authKind]}</span>
                      {host.description && <span className="ssh-host-desc">{host.description}</span>}
                    </div>
                    <div className="ssh-host-target">{host.user}@{host.host}:{host.port}</div>
                    {result && (
                      <div className={`ssh-test-result ${result.ok ? 'is-ok' : 'is-error'}`}>
                        {result.ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />} {result.message}
                      </div>
                    )}
                  </div>
                </div>
                <div className="ssh-host-actions">
                  <button type="button" className="ssh-button is-primary" onClick={() => onConnect(host.alias)}>
                    <SquareTerminal size={14} /> 连接
                  </button>
                  <button type="button" className="ssh-button" onClick={() => void test(host.alias)} disabled={testing === host.alias}>
                    {testing === host.alias ? <LoaderCircle size={14} className="spin" /> : <Network size={14} />} 测试
                  </button>
                  <button type="button" className="ssh-icon-button" title="编辑" onClick={() => setEditing(host)}>
                    <Pencil size={14} />
                  </button>
                  <button type="button" className="ssh-icon-button is-danger" title="删除" onClick={() => void remove(host)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {adding && (
        <HostForm
          onCancel={() => setAdding(false)}
          onSaved={() => {
            setAdding(false)
            void refresh()
          }}
        />
      )}
      {editing && (
        <HostForm
          initial={editing}
          onCancel={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void refresh()
          }}
        />
      )}
    </div>
  )
}

function TerminalTabView({
  hosts,
  tabs,
  activeId,
  onActivate,
  onOpen,
  onClose,
}: {
  hosts: SshHostSummary[]
  tabs: TerminalTab[]
  activeId: string | null
  onActivate: (id: string) => void
  onOpen: (alias: string) => void
  onClose: (id: string) => void
}) {
  const [selectedHost, setSelectedHost] = useState(hosts[0]?.alias ?? '')
  useEffect(() => {
    if (!selectedHost && hosts[0]?.alias) setSelectedHost(hosts[0].alias)
  }, [hosts, selectedHost])

  return (
    <div className="ssh-terminal-page">
      <div className="ssh-toolbar ssh-terminal-toolbar">
        <select className="ssh-select" value={selectedHost} onChange={(event) => setSelectedHost(event.target.value)} aria-label="选择终端主机">
          <option value="">选择 SSH 主机…</option>
          {hosts.map((host) => (
            <option key={host.alias} value={host.alias}>{host.alias} · {host.user}@{host.host}</option>
          ))}
        </select>
        <button type="button" className="ssh-button is-primary" disabled={!selectedHost} onClick={() => onOpen(selectedHost)}>
          <Plus size={14} /> 新建终端
        </button>
        <span className="ssh-toolbar-spacer" />
        {tabs.length > 0 && (
          <div className="ssh-terminal-tabstrip" role="tablist" aria-label="终端标签">
            {tabs.map((item) => (
              <div key={item.id} className={`ssh-terminal-tab ${item.id === activeId ? 'is-active' : ''}`}>
                <button type="button" role="tab" aria-selected={item.id === activeId} onClick={() => onActivate(item.id)}>
                  <SquareTerminal size={13} /> {item.alias}
                </button>
                <button type="button" className="ssh-terminal-tab-close" title="关闭终端" onClick={() => onClose(item.id)}>
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      {tabs.length === 0 ? (
        <div className="ssh-empty-card">
          <SquareTerminal size={28} />
          <h3>打开一个 SSH 终端</h3>
          <p>选择主机后点击“新建终端”。终端在页面切换标签时会保持连接，关闭标签会结束对应会话。</p>
        </div>
      ) : (
        <div className="ssh-terminal-panes">
          {tabs.map((item) => (
            <TerminalPane key={item.id} tab={item} active={item.id === activeId} />
          ))}
        </div>
      )}
    </div>
  )
}

function TerminalPane({ tab, active }: { tab: TerminalTab; active: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const [status, setStatus] = useState<'connecting' | 'ready' | 'exited' | 'error'>('connecting')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.2,
      fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, "Courier New", monospace',
      scrollback: 8000,
      theme: { background: '#10151f', foreground: '#d8dee9', cursor: '#7aa2f7', selectionBackground: '#3d59a1' },
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(container)
    termRef.current = terminal
    fitRef.current = fit
    let disposed = false
    let opened = false
    setStatus('connecting')
    setError(null)

    const sessionId = tab.id
    const off = window.ohMyCc.onSshTerminalEvent((event: SshTerminalEvent) => {
      if (event.sessionId !== sessionId) return
      if (event.type === 'data') terminal.write(event.data)
      else {
        setStatus('exited')
        terminal.writeln(`\r\n\x1b[38;5;245m[${event.reason ?? 'SSH 会话已结束'}]\x1b[0m`)
      }
    })
    const inputDisposable = terminal.onData((data) => {
      if (!opened) return
      void window.ohMyCc.sshTerminalWrite(sessionId, data).catch(() => undefined)
    })
    const resize = () => {
      if (!containerRef.current || containerRef.current.offsetParent === null) return
      try {
        fit.fit()
        if (opened) void window.ohMyCc.sshTerminalResize(sessionId, terminal.cols, terminal.rows).catch(() => undefined)
      } catch {
        // Hidden panes can report a zero size; the next show refits them.
      }
    }
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    window.addEventListener('resize', resize)
    const timer = window.setTimeout(resize, 60)

    void window.ohMyCc.sshTerminalOpen({ sessionId, hostAlias: tab.alias, cols: terminal.cols || 100, rows: terminal.rows || 30 })
      .then(() => {
        if (disposed) return
        opened = true
        setStatus('ready')
        resize()
        terminal.focus()
      })
      .catch((openError) => {
        if (disposed) return
        setStatus('error')
        setError(errorText(openError))
        terminal.writeln(`\r\n\x1b[31m无法连接 ${tab.alias}：${errorText(openError)}\x1b[0m`)
      })

    return () => {
      disposed = true
      window.clearTimeout(timer)
      observer.disconnect()
      window.removeEventListener('resize', resize)
      inputDisposable.dispose()
      off()
      void window.ohMyCc.sshTerminalClose(sessionId)
      terminal.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [tab.id, tab.alias])

  useEffect(() => {
    if (!active) return
    const timer = window.setTimeout(() => {
      try {
        fitRef.current?.fit()
        if (termRef.current?.cols) {
          void window.ohMyCc.sshTerminalResize(tab.id, termRef.current.cols, termRef.current.rows).catch(() => undefined)
        }
        termRef.current?.focus()
      } catch {
        // The pane is still mounting.
      }
    }, 30)
    return () => window.clearTimeout(timer)
  }, [active, tab.id])

  return (
    <div className={`ssh-terminal-pane ${active ? 'is-active' : ''}`} data-session-id={tab.id}>
      <div className="ssh-terminal-pane-head">
        <span><SquareTerminal size={13} /> {tab.alias}</span>
        <span className={`ssh-terminal-status is-${status}`}>
          {status === 'connecting' ? '连接中…' : status === 'ready' ? '已连接' : status === 'exited' ? '已结束' : '连接失败'}
        </span>
      </div>
      {error && <div className="ssh-terminal-error">{error}</div>}
      <div ref={containerRef} className="ssh-terminal-container" />
    </div>
  )
}

function FilesTab({
  hosts,
  toast,
}: {
  hosts: SshHostSummary[]
  toast: (message: string, tone?: 'error' | 'info' | 'success') => void
}) {
  const [alias, setAlias] = useState(hosts[0]?.alias ?? '')
  const [listing, setListing] = useState<SshDirectoryListing | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pathDraft, setPathDraft] = useState('')

  useEffect(() => {
    if (!alias && hosts[0]?.alias) setAlias(hosts[0].alias)
  }, [hosts, alias])

  const load = useCallback(async (target?: string) => {
    if (!alias) return
    setLoading(true)
    setError(null)
    try {
      const next = await window.ohMyCc.listSshDirectory(alias, target)
      setListing(next)
      setPathDraft(next.path)
    } catch (loadError) {
      setError(errorText(loadError))
      setListing(null)
    } finally {
      setLoading(false)
    }
  }, [alias])

  useEffect(() => {
    setListing(null)
    setPathDraft('')
    void load()
  }, [load])

  const upload = async () => {
    if (!alias || !listing) return
    try {
      const localPaths = await window.ohMyCc.chooseSshUploadFiles()
      if (localPaths.length === 0) return
      setBusy(true)
      const uploaded = await window.ohMyCc.uploadSshFiles(alias, localPaths, listing.path)
      toast(`已上传 ${uploaded.length} 个文件到 ${listing.path}`, 'success')
      await load(listing.path)
    } catch (uploadError) {
      toast(errorText(uploadError), 'error')
    } finally {
      setBusy(false)
    }
  }

  const download = async (entry: SshDirectoryEntry) => {
    if (!alias || !listing) return
    try {
      const remotePath = posixJoin(listing.path, entry.name)
      const localPath = await window.ohMyCc.chooseSshDownloadPath(entry.name)
      if (!localPath) return
      setBusy(true)
      await window.ohMyCc.downloadSshFile(alias, remotePath, localPath)
      toast(`已下载到 ${localPath}`, 'success')
    } catch (downloadError) {
      toast(errorText(downloadError), 'error')
    } finally {
      setBusy(false)
    }
  }

  if (hosts.length === 0) {
    return <div className="ssh-empty-card"><Server size={26} /><h3>请先添加 SSH 主机</h3><p>在“主机”页签导入 ~/.ssh/config 或手动添加后即可传输文件。</p></div>
  }

  return (
    <div className="ssh-tab-page">
      <div className="ssh-toolbar ssh-file-toolbar">
        <select className="ssh-select" value={alias} onChange={(event) => setAlias(event.target.value)} aria-label="选择文件主机">
          {hosts.map((host) => <option key={host.alias} value={host.alias}>{host.alias}</option>)}
        </select>
        <form className="ssh-path-form" onSubmit={(event) => { event.preventDefault(); void load(pathDraft.trim() || undefined) }}>
          <button type="button" className="ssh-icon-button" title="上一级" disabled={!listing || loading} onClick={() => void load(posixParent(listing?.path ?? ''))}>
            <ArrowUp size={15} />
          </button>
          <input value={pathDraft} onChange={(event) => setPathDraft(event.target.value)} aria-label="远程路径" spellCheck={false} />
          <button type="submit" className="ssh-button" disabled={loading}>前往</button>
        </form>
        <button type="button" className="ssh-button is-primary" onClick={() => void upload()} disabled={!listing || busy || loading}>
          {busy ? <LoaderCircle size={14} className="spin" /> : <Upload size={14} />} 上传文件
        </button>
        <button type="button" className="ssh-button" onClick={() => void load(listing?.path)} disabled={!alias || loading}>
          <RefreshCw size={14} /> 刷新
        </button>
      </div>
      {error && <div className="ssh-error-card"><AlertCircle size={16} /> {error}</div>}
      {loading && !listing ? (
        <div className="ssh-empty"><LoaderCircle className="spin" size={18} /> 正在读取远程目录…</div>
      ) : listing && (
        <div className="ssh-file-list">
          <div className="ssh-file-row ssh-file-head">
            <span>名称</span><span>大小</span><span>修改时间</span><span />
          </div>
          {listing.entries.length === 0 && <div className="ssh-empty">空目录</div>}
          {listing.entries.map((entry) => (
            <div className="ssh-file-row" key={entry.name}>
              <span className="ssh-file-name">
                {entry.kind === 'directory' ? <Folder size={15} /> : <File size={15} />}
                {entry.kind === 'directory' ? (
                  <button type="button" className="ssh-link-button" onClick={() => void load(posixJoin(listing.path, entry.name))}>{entry.name}</button>
                ) : (
                  <span>{entry.name}</span>
                )}
              </span>
              <span>{entry.kind === 'directory' ? '—' : formatBytes(entry.size)}</span>
              <span className="ssh-file-date">{entry.modifiedAt ? new Date(entry.modifiedAt).toLocaleString() : '—'}</span>
              <span>
                {entry.kind !== 'directory' && (
                  <button type="button" className="ssh-icon-button" title={`下载 ${entry.name}`} disabled={busy} onClick={() => void download(entry)}>
                    <Download size={14} />
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function TunnelsTab({ hosts }: { hosts: SshHostSummary[] }) {
  const [tunnels, setTunnels] = useState<SshTunnelInfo[]>([])
  const [hostAlias, setHostAlias] = useState(hosts[0]?.alias ?? '')
  const [localPort, setLocalPort] = useState('0')
  const [remoteHost, setRemoteHost] = useState('127.0.0.1')
  const [remotePort, setRemotePort] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [stopping, setStopping] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setTunnels(await window.ohMyCc.listSshTunnels())
    } catch (listError) {
      setError(errorText(listError))
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    if (!hostAlias && hosts[0]?.alias) setHostAlias(hosts[0].alias)
  }, [hosts, hostAlias])
  useEffect(() => {
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => window.clearInterval(timer)
  }, [refresh])

  const start = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    setStarting(true)
    try {
      const info = await window.ohMyCc.startSshTunnel({
        hostAlias,
        localPort: Number(localPort) || 0,
        remoteHost: remoteHost.trim(),
        remotePort: Number(remotePort),
      })
      setTunnels((previous) => [...previous, info])
      await refresh()
    } catch (startError) {
      setError(errorText(startError))
    } finally {
      setStarting(false)
    }
  }

  const stop = async (id: string) => {
    setStopping(id)
    try {
      await window.ohMyCc.stopSshTunnel(id)
      await refresh()
    } catch (stopError) {
      setError(errorText(stopError))
    } finally {
      setStopping(null)
    }
  }

  if (hosts.length === 0) {
    return <div className="ssh-empty-card"><Network size={26} /><h3>请先添加 SSH 主机</h3><p>端口转发只监听本机 127.0.0.1，用于访问远程数据库或内网服务。</p></div>
  }

  return (
    <div className="ssh-tab-page">
      <form className="ssh-tunnel-form" onSubmit={start}>
        <select className="ssh-select" value={hostAlias} onChange={(event) => setHostAlias(event.target.value)} aria-label="隧道主机">
          {hosts.map((host) => <option key={host.alias} value={host.alias}>{host.alias}</option>)}
        </select>
        <input type="number" min={0} max={65535} value={localPort} onChange={(event) => setLocalPort(event.target.value)} placeholder="本地端口" aria-label="本地端口" title="本地监听端口，0 表示自动分配" />
        <span className="ssh-tunnel-arrow">→</span>
        <input value={remoteHost} onChange={(event) => setRemoteHost(event.target.value)} placeholder="远程目标地址" aria-label="远程目标地址" required />
        <input type="number" min={1} max={65535} value={remotePort} onChange={(event) => setRemotePort(event.target.value)} placeholder="远程端口" aria-label="远程端口" required />
        <button type="submit" className="ssh-button is-primary" disabled={starting || !hostAlias || !remoteHost.trim() || !remotePort}>
          {starting ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />} 启动隧道
        </button>
      </form>
      <p className="ssh-hint">本地端口填 0 自动分配。隧道仅监听 127.0.0.1，关闭 SSH 工作台或断开连接时会一并关闭。</p>
      {error && <div className="ssh-error-card"><AlertCircle size={16} /> {error}</div>}
      <div className="ssh-tunnel-list">
        {tunnels.length === 0 && <div className="ssh-empty">当前没有运行中的端口转发隧道。</div>}
        {tunnels.map((tunnel) => (
          <div className="ssh-tunnel-row" key={tunnel.id}>
            <span className="ssh-tunnel-endpoint">127.0.0.1:{tunnel.localPort} → {tunnel.hostAlias} → {tunnel.remoteHost}:{tunnel.remotePort}</span>
            <button type="button" className="ssh-button is-danger" disabled={stopping === tunnel.id} onClick={() => void stop(tunnel.id)}>
              {stopping === tunnel.id ? <LoaderCircle size={14} className="spin" /> : <Square size={13} />} 停止
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

function ClusterTab({ hosts }: { hosts: SshHostSummary[] }) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [command, setCommand] = useState('')
  const [results, setResults] = useState<SshExecResult[]>([])
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setSelected((previous) => {
      const next = new Set([...previous].filter((alias) => hosts.some((host) => host.alias === alias)))
      if (previous.size === 0) for (const host of hosts) next.add(host.alias)
      return next
    })
  }, [hosts])

  const toggle = (alias: string) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(alias)) next.delete(alias)
      else next.add(alias)
      return next
    })
  }

  const run = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!command.trim() || selected.size === 0) return
    setRunning(true)
    setError(null)
    setResults([])
    try {
      setResults(await window.ohMyCc.clusterSshExec([...selected], command, 60_000))
    } catch (runError) {
      setError(errorText(runError))
    } finally {
      setRunning(false)
    }
  }

  if (hosts.length === 0) {
    return <div className="ssh-empty-card"><SquareTerminal size={26} /><h3>请先添加 SSH 主机</h3><p>选择多台主机后可以并发执行同一条命令，默认最大并发 8。</p></div>
  }

  return (
    <div className="ssh-tab-page">
      <form className="ssh-cluster-form" onSubmit={run}>
        <div className="ssh-cluster-hosts">
          {hosts.map((host) => (
            <label key={host.alias} className="ssh-check">
              <input type="checkbox" checked={selected.has(host.alias)} onChange={() => toggle(host.alias)} />
              <span>{host.alias}</span>
            </label>
          ))}
        </div>
        <div className="ssh-cluster-command">
          <textarea value={command} onChange={(event) => setCommand(event.target.value)} placeholder="输入要在所选主机上并发执行的命令，例如 uname -a" rows={3} spellCheck={false} />
          <button type="submit" className="ssh-button is-primary" disabled={running || selected.size === 0 || !command.trim()}>
            {running ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />} 执行（{selected.size} 台）
          </button>
        </div>
      </form>
      {error && <div className="ssh-error-card"><AlertCircle size={16} /> {error}</div>}
      <div className="ssh-cluster-results">
        {results.map((result) => (
          <div className="ssh-cluster-result" key={result.alias}>
            <div className="ssh-cluster-result-head">
              <strong>{result.alias}</strong>
              <span className={result.error || result.code !== 0 ? 'is-error' : 'is-ok'}>
                {result.error ? result.error : `退出码 ${result.code ?? '—'}`}
              </span>
              <span className="ssh-cluster-duration">{Math.round(result.durationMs / 100) / 10}s</span>
            </div>
            {result.stdout && <pre>{result.stdout}</pre>}
            {result.stderr && <pre className="ssh-stderr">{result.stderr}</pre>}
          </div>
        ))}
      </div>
    </div>
  )
}
