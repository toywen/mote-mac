import { useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, Paintbrush, RefreshCw, Sparkles, X } from 'lucide-react'
import {
  fontModes,
  type AiSettingsView,
  type FontMode,
  type SyncStatusView,
  type ThemeSource
} from '../../core/ipc'
import { AssistantSettings } from './AssistantSettings'
import { WeReadSettings } from './WeReadSettings'
import { SyncSettings } from './SyncSettings'
import './preferences.css'

const pages = {
  appearance: { label: '外观', Icon: Paintbrush },
  sync: { label: '同步', Icon: RefreshCw },
  ai: { label: '助手', Icon: Sparkles },
  weread: { label: '微信读书', Icon: BookOpen }
}
export type SettingsPage = keyof typeof pages
const pageOrder = Object.keys(pages) as SettingsPage[]
type Props = {
  page: SettingsPage
  onPage: (page: SettingsPage) => void
  onClose: () => void
  theme: ThemeSource
  font: FontMode
  vaultName: string
  status: SyncStatusView | null
  ai: AiSettingsView | null
  onOpenReading: () => void
}

export function Preferences({
  page,
  onPage,
  onClose,
  theme,
  font,
  vaultName,
  status,
  ai,
  onOpenReading
}: Props): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [locked, setLocked] = useState(false)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  function go(next: SettingsPage): void {
    if (locked || page === next) return
    onPage(next)
    dialog.current?.querySelector<HTMLButtonElement>(`[data-page="${next}"]`)?.focus()
  }
  return (
    <dialog
      ref={dialog}
      className="preferences"
      aria-label={pages[page].label + '设置'}
      onCancel={(event) => {
        event.preventDefault()
        if (!locked) onClose()
      }}
      onMouseDown={(event) => {
        if (locked || event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose()
      }}
    >
      <nav
        aria-label="偏好设置"
        onKeyDown={(event) => {
          const delta = ['ArrowDown', 'ArrowRight'].includes(event.key)
            ? 1
            : ['ArrowUp', 'ArrowLeft'].includes(event.key)
              ? -1
              : 0
          if (!delta) return
          event.preventDefault()
          go(pageOrder[(pageOrder.indexOf(page) + delta + pageOrder.length) % pageOrder.length])
        }}
      >
        <h2>偏好设置</h2>
        {pageOrder.map((id) => {
          const { Icon, label } = pages[id]
          return (
            <button
              type="button"
              key={id}
              data-page={id}
              disabled={locked}
              aria-current={page === id}
              tabIndex={page === id ? 0 : -1}
              onClick={() => go(id)}
            >
              <Icon size={16} />
              {label}
            </button>
          )
        })}
      </nav>
      <section className="pref-content" key={page}>
        <header>
          <h2>{pages[page].label}</h2>
          <button
            className="icon-button"
            aria-label="关闭"
            type="button"
            onClick={onClose}
            disabled={locked}
          >
            <X size={16} />
          </button>
        </header>
        {page === 'appearance' && <Appearance theme={theme} font={font} />}
        {page === 'sync' &&
          (vaultName ? (
            <SyncSettings
              vaultName={vaultName}
              status={status}
              onClose={onClose}
              setLocked={setLocked}
            />
          ) : (
            <p>请先打开笔记库，再设置同步。</p>
          ))}
        {page === 'ai' && ai && <AssistantSettings view={ai} setLocked={setLocked} />}
        {page === 'weread' && <WeReadSettings onOpenWindow={onOpenReading} />}
      </section>
    </dialog>
  )
}

const themes = { system: '跟随系统', light: '浅色', dark: '深色' }
const fonts = { kai: '楷体', song: '宋体', hei: '黑体' }
function SampleWindow({ mode }: { mode: 'light' | 'dark' }): React.JSX.Element {
  return (
    <span className={'sheet ' + mode} aria-hidden="true">
      <span className="miniNav">
        <b />
        <i />
        <i />
        <i />
      </span>
      <span className="miniNote">
        <strong>Aa</strong>
        <i />
        <i />
      </span>
    </span>
  )
}

function Appearance({ theme, font }: Pick<Props, 'theme' | 'font'>): React.JSX.Element {
  const [error, setError] = useState(false)
  async function save(update: Promise<unknown>): Promise<void> {
    setError(false)
    try {
      await update
    } catch {
      setError(true)
    }
  }
  return (
    <div className="appearance">
      <fieldset>
        <legend>主题</legend>
        <div className="swatches">
          {(Object.keys(themes) as ThemeSource[]).map((id) => (
            <label className="pick" key={id}>
              <input
                type="radio"
                name="theme"
                checked={theme === id}
                value={id}
                onChange={() => void save(window.mote.setTheme(id))}
              />
              <span className={'swatch ' + id}>
                {id !== 'dark' && <SampleWindow mode="light" />}
                {id !== 'light' && <SampleWindow mode="dark" />}
              </span>
              <span className="caption">{themes[id]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="typeSelect">
        <legend>正文字体</legend>
        <div className="segments">
          <span className="slider" aria-hidden="true" />
          {fontModes.map((id) => (
            <label className="pick" key={id}>
              <input
                type="radio"
                name="font"
                checked={font === id}
                value={id}
                onChange={() => void save(window.mote.setFont(id))}
              />
              <span className="caption">{fonts[id]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <article className="preview" aria-label="笔记预览">
        <div className="space">
          <h3>冬日随记</h3>
          <time dateTime="2026-12-24">2026-12-24</time>
        </div>
        <p>窗边的光慢慢移到书页上，咖啡还热着。</p>
      </article>
      {error && <p role="alert">无法保存外观设置，请重试。</p>}
    </div>
  )
}
