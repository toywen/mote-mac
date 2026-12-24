import { useEffect, useState } from 'react'
import {
  Check,
  CircleAlert,
  Cloud,
  Folder,
  Laptop,
  RefreshCw,
  UserRound,
  WifiOff
} from 'lucide-react'
import type { SyncAuthInput, SyncSettingsView, SyncStatusView } from '../../core/ipc'
import { syncStatusDetail, clock } from './syncText'

type Props = {
  vaultName: string
  status: SyncStatusView | null
  onClose: () => void
  setLocked: (locked: boolean) => void
}
type Mode = 'login' | 'register' | 'recover'

const states = {
  idle: ['已同步', Check],
  syncing: ['正在同步', RefreshCw],
  offline: ['离线', WifiOff],
  error: ['同步出错', CircleAlert],
  blocked: ['待确认删除', CircleAlert],
  unset: ['未配置', Cloud]
} as const

function Connection({ state }: { state: SyncStatusView['state'] }): React.JSX.Element {
  const Icon = states[state][1]
  return (
    <svg
      className={'connection ' + state}
      viewBox="0 0 162 72"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeLinecap="round"
      strokeWidth="1.6"
    >
      <g opacity=".8">
        <rect x="7" y="21" width="41" height="28" rx="3" />
        <path d="M2 50h51l-2 3a4 4 0 0 1-3 1H7a4 4 0 0 1-3-1Z" />
        <path d="M119 48h31a10 10 0 0 0 0-20h-1a16 16 0 0 0-30 0 10 10 0 0 0 0 20Z" />
      </g>
      <path strokeDasharray="1 4" d="M54 36H107" strokeWidth="2" />
      <circle cx="80.5" cy="36" r="10" fill="var(--panel)" />
      <Icon x="74" y="29.5" size={13} />
      <path
        d="M23 41V29m0 5a4 4 0 0 1 8 0v7m0-7a4 4 0 0 1 8 0v3"
        transform="translate(3.5 7) scale(.76)"
        strokeWidth="3"
      />
      <circle cx="33.1" cy="38" r="1.25" fill="currentColor" stroke="none" />
      <path opacity=".68" d="M52 10v6m-3-3h6m45 39v6m-3-3h6" />
    </svg>
  )
}

function detail(status: SyncStatusView | null): string {
  if (!status) return ''
  if (status.state === 'idle' && status.lastSyncAt) return '上次同步 ' + clock(status.lastSyncAt)
  if (status.state === 'syncing' && status.pending)
    return '还有 ' + status.pending + ' 个文件待同步'
  if (status.state === 'offline') return '网络恢复后会自动同步。'
  return syncStatusDetail(status)
}

export function SyncSettings({ vaultName, status, onClose, setLocked }: Props): React.JSX.Element {
  const [view, setView] = useState<SyncSettingsView | null>(null)
  const [mode, setMode] = useState<Mode>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [issued, setIssued] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [justSignedIn, setJustSignedIn] = useState(false)
  const recover = mode === 'recover'
  const register = mode === 'register'
  useEffect(() => {
    let live = true
    void window.mote
      .getSyncSettings()
      .then((settings) => {
        if (live) {
          setView(settings)
          setUsername(settings.account ?? '')
        }
      })
      .catch(() => {
        if (live) setError('无法读取同步设置。')
      })
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (justSignedIn && !confirm && status?.state === 'idle' && status.lastSyncAt) onClose()
  }, [justSignedIn, confirm, status, onClose])

  function back(): void {
    setError('')
    setConfirm(false)
    setRecoveryCode('')
    setMode('login')
  }

  async function submit(): Promise<void> {
    if (busy) return
    setBusy(true)
    setLocked(true)
    setError('')
    let keepCode = false
    try {
      if (confirm) {
        setView(await window.mote.clearSyncSettings())
        setJustSignedIn(false)
        back()
        return
      }
      const input: SyncAuthInput = {
        username,
        password,
        recoveryCode: recover ? recoveryCode : undefined
      }
      const result = await (register
        ? window.mote.syncRegister(input)
        : recover
          ? window.mote.syncRecover(input)
          : window.mote.syncLogin(input))
      if (!result.ok) {
        setError(result.error)
        return
      }
      setView(result.settings)
      setPassword('')
      back()
      if (result.recoveryCode) {
        keepCode = true
        setIssued(result.recoveryCode)
      } else setJustSignedIn(true)
    } catch {
      setError('无法更新同步设置，请重试。')
    } finally {
      setBusy(false)
      setLocked(keepCode)
    }
  }

  if (!view) return error ? <p role="alert">{error}</p> : <p role="status">正在读取同步设置…</p>
  if (issued)
    return (
      <section className="pref-body">
        <h3>保存找回码</h3>
        <p className="explain">找回码只显示一次。忘记密码时，你需要它来找回账户。</p>
        <code className="sync-code">{issued}</code>
        <div className="actions">
          <button type="button" className="btn primary" autoFocus onClick={onClose}>
            我记下了
          </button>
        </div>
      </section>
    )
  const state = status?.state ?? 'unset'
  return (
    <form
      className="pref-body"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (confirm || mode !== 'login')) {
          event.preventDefault()
          if (!busy) back()
        }
      }}
    >
      {confirm ? (
        <section className="pref-confirm">
          <h3>在这台 Mac 上退出登录？</h3>
          <p className="explain">退出后，{vaultName} 会停止同步。本机笔记会保留。</p>
          {state !== 'idle' && <p className="explain">尚未同步的改动会留在这台 Mac 上。</p>}
          <div className="actions">
            <button type="button" className="btn" autoFocus disabled={busy} onClick={back}>
              取消
            </button>
            <button type="submit" className="btn destructive" disabled={busy}>
              退出登录
            </button>
          </div>
        </section>
      ) : view.hasToken ? (
        <>
          <div className="sync-heading" role="status">
            <div>
              <h3>{states[state][0]}</h3>
              <p className="explain">{detail(status)}</p>
            </div>
            <Connection state={state} />
          </div>
          <div className="box sync-rows">
            <div className="source">
              <Folder size={16} />
              笔记库<span>{vaultName}</span>
            </div>
            <div className="source">
              <UserRound size={16} />
              账户<span>{view.account ?? '本账户'}</span>
            </div>
          </div>
          <footer>
            <Laptop size={16} />
            退出登录后，本机笔记会保留。
            <button type="button" className="btn" onClick={() => setConfirm(true)}>
              退出登录
            </button>
          </footer>
        </>
      ) : (
        <>
          <div className="sync-heading">
            <div>
              <h3>{register ? '创建账户' : recover ? '重置密码' : '登录以同步笔记'}</h3>
              {!recover && <p className="explain">在多台 Mac 上同步 {vaultName}。</p>}
            </div>
            {mode === 'login' ? (
              <Connection state="unset" />
            ) : (
              <button type="button" className="link" disabled={busy} onClick={back}>
                返回登录
              </button>
            )}
          </div>
          <div className="box credentials">
            <label>
              用户名
              <input
                autoFocus
                autoComplete="username"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                required
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                disabled={busy}
                placeholder={register ? '3 到 32 个字母、数字、下划线或短横线' : '输入用户名'}
              />
            </label>
            {recover && (
              <label>
                找回码
                <input
                  autoComplete="off"
                  required
                  spellCheck={false}
                  value={recoveryCode}
                  onChange={(event) => setRecoveryCode(event.target.value)}
                  disabled={busy}
                  placeholder="注册时保存的找回码"
                />
              </label>
            )}
            <label>
              {recover ? '新密码' : '密码'}
              <input
                type="password"
                required
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={busy}
                placeholder={mode === 'login' ? '输入密码' : '至少 8 位'}
              />
            </label>
          </div>
          <div className="actions">
            {mode === 'login' && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  className="link"
                  onClick={() => {
                    setPassword('')
                    setError('')
                    setMode('recover')
                  }}
                >
                  忘记密码
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="btn"
                  onClick={() => {
                    setError('')
                    setMode('register')
                  }}
                >
                  注册
                </button>
              </>
            )}
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? '请稍候…' : register ? '创建账户' : recover ? '重置并登录' : '登录'}
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="sync-error">
          {error}
        </p>
      )}
    </form>
  )
}
