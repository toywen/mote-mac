import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { SyncAuthInput, SyncSettingsView, SyncStatusView } from '../../core/ipc'
import { syncStatusDetail, syncStatusText } from './syncText'

type Props = {
  dir: string
  onClose: () => void
}

type Mode = 'login' | 'register' | 'recover'

/**
 * The sync panel. A user types a username and a password, and that is the whole job: the device
 * token and the vault id never come back to the window. The server address is not typed here:
 * main reads it from settings.json, or uses the deployed service.
 */
export function SyncSettings({ dir, onClose }: Props): React.JSX.Element {
  const [view, setView] = useState<SyncSettingsView | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [mode, setMode] = useState<Mode>('login')
  const [issued, setIssued] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<SyncStatusView>({ state: 'unset', pending: 0 })
  const closeWhenSyncFinishes = useRef(false)

  useEffect(() => {
    if (
      issued ||
      !closeWhenSyncFinishes.current ||
      status.state !== 'idle' ||
      !status.lastSyncAt
    ) {
      return
    }
    closeWhenSyncFinishes.current = false
    onClose()
  }, [issued, onClose, status.lastSyncAt, status.state])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    let live = true
    void window.mote?.getSyncSettings().then((settings) => {
      if (!live) return
      setView(settings)
      setUsername(settings.account ?? '')
    })
    void window.mote?.getSyncStatus(dir).then((next) => {
      if (!live) return
      if (next.state === 'syncing') closeWhenSyncFinishes.current = true
      setStatus(next)
    })
    const off = window.mote?.onSyncStatus((next) => {
      if (next.dir !== dir) return
      if (next.state === 'syncing') closeWhenSyncFinishes.current = true
      setStatus(next)
    })
    return () => {
      live = false
      off?.()
    }
  }, [dir])

  async function submit(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const input: SyncAuthInput = {
        username,
        password,
        recoveryCode: mode === 'recover' ? recoveryCode : undefined
      }
      const call =
        mode === 'register'
          ? window.mote!.syncRegister(input)
          : mode === 'recover'
            ? window.mote!.syncRecover(input)
            : window.mote!.syncLogin(input)
      const result = await call
      if (!result.ok) {
        setError(result.error)
        return
      }
      setView(result.settings)
      setPassword('')
      setRecoveryCode('')
      if (!result.recoveryCode) closeWhenSyncFinishes.current = true
      setStatus(await window.mote!.getSyncStatus(dir))
      if (result.recoveryCode) setIssued(result.recoveryCode)
    } finally {
      setBusy(false)
    }
  }

  async function signOut(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const next = await window.mote!.clearSyncSettings()
      setView(next)
      setPassword('')
      setMode('login')
      setStatus(await window.mote!.getSyncStatus(dir))
    } finally {
      setBusy(false)
    }
  }

  const detail = syncStatusDetail(status)
  const signedIn = view?.hasToken === true

  const server = (
    <p className="sync-server" title="在 settings.json 的 syncServerUrl 里改">
      {view?.serverUrl ? `服务器：${view.serverUrl}` : 'settings.json 里的 syncServerUrl 不对'}
    </p>
  )

  return (
    <div
      className="sync-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="sync-panel" role="dialog" aria-modal="true" aria-label="同步设置">
        <header className="sync-panel-header">
          <h2>同步</h2>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}>
            <X size={14} strokeWidth={1.5} />
          </button>
        </header>

        {issued ? (
          <div className="sync-body">
            <p className="sync-note">把找回码抄下来。它只显示这一次，忘了密码时靠它找回账户。</p>
            <code className="sync-code">{issued}</code>
            <p className="sync-note">已经登录，笔记开始同步。找回码丢了就再也找不回来。</p>
          </div>
        ) : signedIn ? (
          <div className="sync-body">
            <p className="sync-account">
              已登录：<strong>{view?.account ?? '本账户'}</strong>
            </p>
            {server}
            <p className="sync-state" role="status">
              {syncStatusText(status)}
              {detail ? `，${detail}` : ''}
            </p>
          </div>
        ) : (
          <div className="sync-body">
            <label className="sync-field">
              <span>用户名</span>
              <input
                value={username}
                autoFocus
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="3 到 32 个字母、数字、下划线或短横线"
                onChange={(event) => setUsername(event.target.value)}
              />
            </label>
            {mode === 'recover' && (
              <label className="sync-field">
                <span>找回码</span>
                <input
                  value={recoveryCode}
                  spellCheck={false}
                  placeholder="注册时抄下的那一串"
                  onChange={(event) => setRecoveryCode(event.target.value)}
                />
              </label>
            )}
            <label className="sync-field">
              <span>{mode === 'recover' ? '新密码' : '密码'}</span>
              <input
                type="password"
                value={password}
                placeholder="至少 8 位"
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submit()
                }}
              />
            </label>
            {server}
            {error && (
              <p className="sync-error" role="alert">
                {error}
              </p>
            )}
            <p className="sync-state" role="status">
              {syncStatusText(status)}
              {detail ? `，${detail}` : ''}
            </p>
            <p className="sync-links">
              {mode === 'login' ? (
                <>
                  <button type="button" className="sync-link" onClick={() => setMode('recover')}>
                    忘记密码
                  </button>
                </>
              ) : (
                <button type="button" className="sync-link" onClick={() => setMode('login')}>
                  返回登录
                </button>
              )}
            </p>
          </div>
        )}

        <footer className="sync-actions">
          {issued ? (
            <button
              type="button"
              className="sync-button is-primary"
              onClick={() => {
                setIssued(null)
                onClose()
              }}
            >
              我记下了
            </button>
          ) : signedIn ? (
            <button
              type="button"
              className="sync-button is-danger"
              onClick={() => void signOut()}
              disabled={busy}
            >
              退出登录
            </button>
          ) : (
            <>
              {mode === 'login' && (
                <button
                  type="button"
                  className="sync-button"
                  onClick={() => {
                    setMode('register')
                    setError(null)
                  }}
                  disabled={busy}
                >
                  注册
                </button>
              )}
              <button
                type="button"
                className="sync-button is-primary"
                onClick={() => void submit()}
                disabled={busy}
              >
                {mode === 'register' ? '创建账户' : mode === 'recover' ? '重置密码' : '登录'}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}
