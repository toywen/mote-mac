import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { CreateVaultInput } from '../../core/ipc'

type Props = {
  syncRestore?: boolean
  onClose: () => void
  onSubmit: (input: CreateVaultInput) => Promise<void>
}

export function CreateVaultModal({
  syncRestore = false,
  onClose,
  onSubmit
}: Props): React.JSX.Element {
  const [name, setName] = useState(syncRestore ? 'mote-notes' : '我的笔记')
  const [parentDir, setParentDir] = useState('')
  const [seedWelcome, setSeedWelcome] = useState(!syncRestore)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    void window.mote?.defaultVaultParentDir?.().then((dir) => {
      if (live && dir) setParentDir(dir)
    })
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.select(), 10)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  async function pickLocation(): Promise<void> {
    const picked = await window.mote?.pickVaultParentDir?.()
    if (picked) setParentDir(picked)
  }

  async function handleSubmit(): Promise<void> {
    if (busy) return
    const cleanName = name.trim()
    if (!cleanName) {
      setError('请填写笔记库名称')
      return
    }
    if (!parentDir) {
      setError('请选择保存位置')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onSubmit({ parentDir, name: cleanName, seedWelcome })
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : String(err)
      )
      setBusy(false)
    }
  }

  const previewName = name.trim() || '未命名笔记库'
  const previewPath = parentDir ? `${parentDir.replace(/\/$/, '')}/${previewName}` : previewName

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="dialog-box"
        role="dialog"
        aria-modal="true"
        aria-label={syncRestore ? '选择同步笔记库位置' : '新建笔记库'}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-header">
          <h3>{syncRestore ? '选择同步笔记库位置' : '新建笔记库'}</h3>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}>
            <X size={14} strokeWidth={1.5} />
          </button>
        </header>

        <div className="dialog-body">
          {syncRestore && (
            <p className="dialog-hint">
              先创建一个本地空白文件夹用来存放拉取下来的笔记，随后会自动打开同步登录框。
            </p>
          )}
          <label className="field-group">
            <span className="field-label">笔记库名称</span>
            <input
              ref={inputRef}
              type="text"
              className="text-input"
              value={name}
              placeholder="例如：个人知识库、工作笔记"
              spellCheck={false}
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void handleSubmit()
                }
              }}
            />
          </label>

          <div className="field-group">
            <span className="field-label">保存位置</span>
            <div className="location-row">
              <div className="location-preview" title={previewPath}>
                {previewPath}
              </div>
              <button type="button" className="button" onClick={() => void pickLocation()}>
                更改位置...
              </button>
            </div>
          </div>

          {!syncRestore && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={seedWelcome}
                onChange={(event) => setSeedWelcome(event.target.checked)}
              />
              <div>
                <div className="checkbox-title">创建「开始使用.md」引导笔记</div>
                <div className="checkbox-desc">
                  包含双链语法与常用快捷键提示；不勾选则生成纯空白文件夹。
                </div>
              </div>
            </label>
          )}

          {error && (
            <p className="dialog-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="dialog-footer">
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() => void handleSubmit()}
          >
            {syncRestore ? '创建并登录同步' : '创建并打开'}
          </button>
        </footer>
      </div>
    </div>
  )
}
