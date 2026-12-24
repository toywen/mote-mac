import { useEffect, useRef, useState } from 'react'
import {
  CircleCheck,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  ShieldCheck,
  SquareTerminal
} from 'lucide-react'
import type { AiKeySource, AiSettingsView } from '../../core/ipc'

type Props = { view: AiSettingsView; setLocked: (locked: boolean) => void }

export function AssistantSettings({ view, setLocked }: Props): React.JSX.Element {
  const [mode, setMode] = useState<'edit' | 'remove' | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const { keySource, hasEnv, hasSaved } = view
  useEffect(() => {
    if (error) input.current?.focus()
  }, [error])

  function reset(): void {
    setDraft('')
    setVisible(false)
    setMode(null)
    setMessage('')
    setError('')
  }
  async function change(action: () => Promise<AiSettingsView>, success: string): Promise<void> {
    if (busy) return
    setBusy(true)
    setLocked(true)
    setError('')
    try {
      await action()
      reset()
      setMessage(success)
    } catch {
      setVisible(false)
      setError('无法更新 API key，请重试。')
    } finally {
      setBusy(false)
      setLocked(false)
    }
  }
  function sourceRow(source: AiKeySource): React.JSX.Element {
    const env = source === 'env'
    const title = env ? '环境变量' : '我的 API key'
    return (
      <div className="source" key={source}>
        {env ? <SquareTerminal size={19} /> : <KeyRound size={19} />}
        <div className="pref-grow">
          <h4>{title}</h4>
          {env ? <code>DEEPSEEK_API_KEY</code> : <p className="muted">已加密保存在这台 Mac 上</p>}
        </div>
        {keySource === source && <span className="pref-active">使用中</span>}
        {!env && (
          <div className="key-tools">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                reset()
                setMode('edit')
              }}
            >
              更换
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => {
                reset()
                setMode('remove')
              }}
            >
              移除
            </button>
          </div>
        )}
        {source !== keySource && (
          <button
            type="button"
            className="btn"
            aria-label={'改用' + title}
            disabled={busy}
            onClick={() =>
              void change(() => window.mote.selectAiKey(source), '下次提问时使用' + title + '。')
            }
          >
            使用
          </button>
        )}
      </div>
    )
  }
  return (
    <div
      className="pref-body"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && mode) {
          event.preventDefault()
          if (!busy) reset()
        }
      }}
    >
      <h3>DeepSeek API key</h3>
      {mode === 'remove' && hasSaved ? (
        <section className="pref-confirm">
          <h4>移除这台 Mac 上的个人 API key？</h4>
          <p className="explain">
            {!hasEnv
              ? '你需要重新设置 API key 才能提问。'
              : keySource === 'saved'
                ? '下次提问时，助手会改用环境变量。'
                : '助手会继续使用环境变量。'}
          </p>
          <div className="actions">
            <button className="btn" type="button" autoFocus disabled={busy} onClick={reset}>
              取消
            </button>
            <button
              className="btn destructive"
              type="button"
              disabled={busy}
              onClick={() => void change(() => window.mote.clearAiKey(), '已移除个人 API key。')}
            >
              确认移除
            </button>
          </div>
        </section>
      ) : (
        <>
          {mode === 'edit' && keySource ? (
            <p className="explain">
              保存前，助手会继续使用{keySource === 'saved' ? '我的 API key' : '环境变量'}。
            </p>
          ) : keySource ? (
            <div className="box">
              {sourceRow(keySource)}
              {hasEnv && hasSaved && sourceRow(keySource === 'env' ? 'saved' : 'env')}
            </div>
          ) : (
            <p className="explain">添加 API key 后即可使用助手。</p>
          )}
          {(!hasSaved || mode === 'edit') && (
            <form
              className="key-form"
              onSubmit={(event) => {
                event.preventDefault()
                if (draft.trim())
                  void change(
                    () => window.mote.setAiKey(draft),
                    '已保存。下次提问时使用我的 API key。'
                  )
              }}
            >
              <label htmlFor="assistant-key-input">
                {hasSaved ? '更换我的 API key' : hasEnv ? '使用自己的 API key' : '我的 API key'}
              </label>
              <div className="entry">
                <input
                  ref={input}
                  id="assistant-key-input"
                  type={visible ? 'text' : 'password'}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  autoFocus={mode === 'edit'}
                  disabled={busy}
                  placeholder="粘贴 DeepSeek API key"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={visible ? '隐藏输入的 API key' : '显示输入的 API key'}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <div className="actions">
                <p className="hint">
                  <LockKeyhole size={14} />
                  用系统钥匙串加密，仅存于这台 Mac。
                </p>
                {mode === 'edit' && (
                  <button type="button" disabled={busy} onClick={reset}>
                    取消
                  </button>
                )}
                <button className="btn primary" disabled={busy || !draft.trim()} type="submit">
                  保存并使用
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {message && (
        <p className="feedback" role="status">
          <CircleCheck size={15} />
          {message}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <ShieldCheck size={14} />
        提问时，助手会把问题和所选笔记的全文发给 DeepSeek。
      </footer>
    </div>
  )
}
