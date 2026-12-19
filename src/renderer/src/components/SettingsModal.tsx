import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useAppStore } from '../store'

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const settings = useAppStore((state) => state.settings)
  const runtime = useAppStore((state) => state.runtime)
  const appVersion = useAppStore((state) => state.appVersion)
  const updateSettings = useAppStore((state) => state.updateSettings)

  const [pathInput, setPathInput] = useState(settings.claudeExecutablePath ?? '')
  const [savingPath, setSavingPath] = useState(false)
  const [savingToggle, setSavingToggle] = useState(false)

  useEffect(() => {
    setPathInput(settings.claudeExecutablePath ?? '')
  }, [settings.claudeExecutablePath])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const savePath = async () => {
    setSavingPath(true)
    await updateSettings({ claudeExecutablePath: pathInput.trim() || null })
    setSavingPath(false)
  }

  const toggleBypass = async (checked: boolean) => {
    setSavingToggle(true)
    await updateSettings({ allowBypassPermissions: checked })
    setSavingToggle(false)
  }

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal-card settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="settings-head">
          <div>
            <div className="eyebrow">设置</div>
            <h2 id="settings-title">本机设置</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭设置">
            <X size={18} />
          </button>
        </div>

        <div className="settings-body">
          <section className="settings-section">
            <h3>Claude Code</h3>
            <p className="muted">
              应用通过 Agent SDK 驱动本机已安装的 Claude Code。登录、模型和配置都由它管理，这里不保存任何账号凭据。
            </p>
            <div className="setting-row">
              <span>可执行文件</span>
              <code className="setting-value" title={runtime.claudePath ?? ''}>
                {runtime.claudePath ?? '未找到'}
              </code>
            </div>
            {runtime.claudeVersion && (
              <div className="setting-row">
                <span>版本</span>
                <span>{runtime.claudeVersion}</span>
              </div>
            )}
            {runtime.error && <div className="inline-error">{runtime.error}</div>}
            <label className="field-label" htmlFor="claude-exe-path">
              手动指定 claude.exe 路径（留空则自动探测）
            </label>
            <input
              id="claude-exe-path"
              className="text-input"
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              placeholder="例如 C:\Users\你\.local\bin\claude.exe"
              spellCheck={false}
            />
            <div className="field-actions">
              <button type="button" className="primary-button small" disabled={savingPath} onClick={() => void savePath()}>
                {savingPath ? '正在保存…' : '保存路径'}
              </button>
            </div>
          </section>

          <section className="settings-section">
            <h3>权限</h3>
            <label className="toggle-row">
              <input
                type="checkbox"
                checked={settings.allowBypassPermissions}
                disabled={savingToggle}
                onChange={(event) => void toggleBypass(event.target.checked)}
              />
              <span>
                <span className="toggle-title">允许选择“绕过权限”模式</span>
                <span className="toggle-desc">
                  关闭时，模式菜单里的“绕过权限”不可选。开启后仍会在切换时弹出一次风险确认。
                </span>
              </span>
            </label>
          </section>

          <section className="settings-section">
            <h3>关于</h3>
            <div className="setting-row">
              <span>版本</span>
              <span>{appVersion}</span>
            </div>
            <p className="muted">
              oh-my-cc 仅在本机使用。会话记录保存在应用数据目录；Claude Code 自己的会话与配置仍由本机 Claude Code 管理。
            </p>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  )
}
