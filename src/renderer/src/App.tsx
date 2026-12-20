import { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Info, LoaderCircle, X } from 'lucide-react'
import { useAppStore } from './store'
import { BrandMark } from './components/BrandMark'
import { NewSession } from './components/NewSession'
import { SessionView } from './components/SessionView'
import { SettingsModal } from './components/SettingsModal'
import { Sidebar } from './components/Sidebar'
import { SshPanel } from './components/SshPanel'

export default function App() {
  const ready = useAppStore((state) => state.ready)
  const initError = useAppStore((state) => state.initError)
  const init = useAppStore((state) => state.init)
  const selectedId = useAppStore((state) => state.selectedId)
  const sshViewOpen = useAppStore((state) => state.sshViewOpen)
  const details = useAppStore((state) => state.details)
  const loadingSession = useAppStore((state) => state.loadingSession)
  const toasts = useAppStore((state) => state.toasts)
  const dismissToast = useAppStore((state) => state.dismissToast)
  const [settingsOpen, setSettingsOpen] = useState(false)

  useEffect(() => {
    void init()
  }, [init])

  if (!ready) {
    return (
      <div className="boot-screen">
        <BrandMark className="boot-mark" />
        <div className="boot-text">正在启动 oh-my-cc…</div>
      </div>
    )
  }

  if (initError) {
    return (
      <div className="boot-screen">
        <AlertCircle size={28} />
        <h1>启动失败</h1>
        <p className="boot-error">{initError}</p>
        <button type="button" className="primary-button" onClick={() => void init()}>
          重试
        </button>
      </div>
    )
  }

  const detail = selectedId ? details[selectedId] : undefined

  return (
    <div className="app-shell">
      <Sidebar onOpenSettings={() => setSettingsOpen(true)} />
      <main className="main">
        {sshViewOpen ? (
          <SshPanel />
        ) : selectedId === null ? (
          <NewSession />
        ) : detail ? (
          <SessionView key={selectedId} detail={detail} />
        ) : loadingSession ? (
          <div className="session-placeholder">
            <LoaderCircle size={20} className="spin" />
            <span>正在加载会话…</span>
          </div>
        ) : (
          <div className="session-placeholder">
            <span>无法加载这个会话。</span>
            <button type="button" className="ghost-button" onClick={() => void useAppStore.getState().selectSession(null)}>
              新建会话
            </button>
          </div>
        )}
      </main>

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}

      <div className="toast-stack" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.tone}`} role="status">
            {toast.tone === 'success' ? (
              <CheckCircle2 size={16} />
            ) : toast.tone === 'info' ? (
              <Info size={16} />
            ) : (
              <AlertCircle size={16} />
            )}
            <span className="toast-message">{toast.message}</span>
            <button type="button" className="toast-close" onClick={() => dismissToast(toast.id)} aria-label="关闭提示">
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
