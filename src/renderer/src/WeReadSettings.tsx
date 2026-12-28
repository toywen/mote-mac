import { useEffect, useRef, useState } from 'react'
import { BookOpen, CircleCheck, Eye, EyeOff, LockKeyhole, ShieldCheck } from 'lucide-react'
import type { WeReadSettingsView } from '../../core/ipc'
import './weread-settings.css'

type Props = {
  /** Given in a vault window's preferences, where opening the reading window makes sense. */
  onOpenWindow?: () => void
  /** Called after a key is saved or removed, so the reading window can refresh. */
  onChanged?: () => void
}

export function WeReadSettings({ onOpenWindow, onChanged }: Props): React.JSX.Element {
  const [view, setView] = useState<WeReadSettingsView | null>(null)
  const [mode, setMode] = useState<'idle' | 'replace' | 'remove'>('idle')
  const [draft, setDraft] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const inputId = 'weread-key-input'

  useEffect(() => {
    let live = true
    void window.mote.getWeReadSettings().then((next) => {
      if (live) setView(next)
    })
    const off = window.mote.onWeReadSettingsChanged((next) => setView(next))
    return () => {
      live = false
      off()
    }
  }, [])

  useEffect(() => {
    if (error) input.current?.focus()
  }, [error])

  const hasKey = view?.hasKey ?? false
  const formOpen = !hasKey || mode === 'replace'

  function reset(): void {
    setDraft('')
    setVisible(false)
    setMode('idle')
    setError('')
  }

  async function save(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    const clean = draft.trim()
    if (!clean || busy) return
    if (!clean.startsWith('wrk-')) {
      setError('微信读书密钥以 wrk- 开头，请检查是否粘全。')
      return
    }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await window.mote.setWeReadKey(clean)
      setDraft('')
      setVisible(false)
      setMode('idle')
      setMessage('已连接。')
      onChanged?.()
    } catch {
      setError('无法保存微信读书密钥，请重试。')
    } finally {
      setBusy(false)
    }
  }

  async function remove(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await window.mote.clearWeReadKey()
      reset()
      setMessage('已移除密钥，本机的阅读缓存也删除了。')
      onChanged?.()
    } catch {
      setError('无法移除微信读书密钥，请重试。')
    } finally {
      setBusy(false)
    }
  }

  if (!view) return <p className="weread-loading">正在读取设置…</p>

  return (
    <div className="weread-settings">
      {hasKey && mode !== 'replace' && (
        <div className="weread-state" role="status">
          <span className="weread-dot" aria-hidden="true" />
          <span>已连接</span>
          <span className="weread-masked">wrk-••••••••••••</span>
          <span className="grow" />
          <span className="weread-holder">主进程持有</span>
          <button
            type="button"
            className="weread-link"
            disabled={busy}
            onClick={() => {
              reset()
              setMessage('')
              setMode('replace')
            }}
          >
            更换
          </button>
          <button
            type="button"
            className="weread-link danger"
            disabled={busy}
            onClick={() => {
              reset()
              setMessage('')
              setMode('remove')
            }}
          >
            移除
          </button>
        </div>
      )}

      {mode === 'remove' && hasKey && (
        <section className="weread-confirm" aria-label="移除微信读书密钥">
          <h4>移除微信读书密钥？</h4>
          <p>「读」应用会回到「连接微信读书」页面，这台 Mac 上的阅读缓存也会删除。</p>
          <div className="weread-actions">
            <button type="button" className="weread-btn" disabled={busy} onClick={reset}>
              取消
            </button>
            <button
              type="button"
              className="weread-btn destructive"
              disabled={busy}
              onClick={() => void remove()}
            >
              确认移除
            </button>
          </div>
        </section>
      )}

      {formOpen && (
        <form className="weread-form" onSubmit={(event) => void save(event)}>
          {mode === 'replace' && hasKey && (
            <p className="weread-lead">保存新密钥前，会继续使用现在这个。</p>
          )}
          <label htmlFor={inputId}>{hasKey ? '更换微信读书密钥' : '微信读书密钥'}</label>
          <div className="weread-entry">
            <input
              ref={input}
              id={inputId}
              type={visible ? 'text' : 'password'}
              placeholder="wrk-…"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              autoFocus={mode === 'replace'}
              disabled={busy}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button
              type="button"
              className="weread-eye"
              aria-label={visible ? '隐藏输入的密钥' : '显示输入的密钥'}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          <p className="weread-help">
            在{' '}
            <a
              href="https://weread.qq.com/r/weread-skills"
              onClick={(event) => {
                event.preventDefault()
                void window.mote.openExternal('https://weread.qq.com/r/weread-skills')
              }}
            >
              weread.qq.com/r/weread-skills
            </a>{' '}
            登录后取得，<code>wrk-</code>{' '}
            开头。保存后由主进程用系统钥匙串加密存在本机，窗口读不到，笔记库和同步里也没有。
          </p>
          <div className="weread-actions">
            <p className="weread-hint">
              <LockKeyhole size={13} />
              用系统钥匙串加密，仅存于这台 Mac。
            </p>
            {mode === 'replace' && (
              <button type="button" className="weread-btn" disabled={busy} onClick={reset}>
                取消
              </button>
            )}
            <button className="weread-btn primary" type="submit" disabled={busy || !draft.trim()}>
              保存
            </button>
          </div>
        </form>
      )}

      {hasKey && mode === 'idle' && onOpenWindow && (
        <div className="weread-open-row">
          <button type="button" className="weread-btn primary" onClick={onOpenWindow}>
            <BookOpen size={14} />
            打开微信读书
          </button>
          <span>在笔记库窗口的「读」应用里看阅读统计、书架、划线和想法。</span>
        </div>
      )}

      {message && (
        <p className="weread-feedback" role="status">
          <CircleCheck size={15} />
          {message}
        </p>
      )}
      {error && <p role="alert">{error}</p>}

      <div className="weread-notes">
        <h3>mote 会做什么</h3>
        <ul>
          <li>只读取个人阅读数据：阅读统计、书架与进度、划线、想法。</li>
          <li>不调用导入书架、搜索和推荐、好友动态；不加载封面图。</li>
          <li>阅读缓存也在这台 Mac 上，不写进笔记库。</li>
        </ul>
      </div>
      <footer className="weread-foot">
        <ShieldCheck size={14} />
        密钥只由主进程持有，窗口读不到。
      </footer>
    </div>
  )
}
