import { BookOpen, FolderOpen, FolderPlus, RefreshCw, SunMoon, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { RecentVault } from '../../core/ipc'

type Props = {
  onCreateVault: () => void
  onChooseVault: () => void
  onOpenRecent: (dir: string) => void
  onSyncRestore: () => void
  onToggleTheme: () => void
}

function formatRelativeTime(timestamp: number): string {
  const diff = Math.max(0, Date.now() - timestamp)
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins} 分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  return new Date(timestamp).toLocaleDateString('zh-CN')
}

export function WelcomeView({
  onCreateVault,
  onChooseVault,
  onOpenRecent,
  onSyncRestore,
  onToggleTheme
}: Props): React.JSX.Element {
  const [recentVaults, setRecentVaults] = useState<RecentVault[]>([])

  useEffect(() => {
    let live = true
    void window.mote?.getRecentVaults?.().then((list) => {
      if (live && Array.isArray(list)) setRecentVaults(list)
    })
    return () => {
      live = false
    }
  }, [])

  async function removeRecent(dir: string): Promise<void> {
    const next = await window.mote?.removeRecentVault?.(dir)
    if (next) setRecentVaults(next)
  }

  return (
    <div className="welcome-screen">
      <header className="welcome-topbar">
        <span className="welcome-topbar-brand">mote</span>
        <button
          type="button"
          className="icon-button"
          title="切换明亮/深色主题（⌘⇧D）"
          aria-label="切换明亮/深色主题"
          onClick={onToggleTheme}
        >
          <SunMoon size={15} strokeWidth={1.5} />
        </button>
      </header>

      <div className="welcome-body">
        <div className="brand-mark" aria-hidden="true">
          <BookOpen size={22} strokeWidth={1.6} />
        </div>

        <h1 className="welcome-heading">开始你的笔记库</h1>
        <p className="welcome-sub">
          笔记库就是一个本地文件夹，存放你的 Markdown 笔记。
          <br />
          已有本地笔记文件夹？直接打开即可使用，mote 不会改动原有目录结构。
        </p>

        <div className="action-grid">
          <button type="button" className="action-card is-primary" onClick={onCreateVault}>
            <div className="action-card-top">
              <div className="action-icon">
                <FolderPlus size={18} strokeWidth={1.6} />
              </div>
              <span className="action-shortcut">推荐新用户</span>
            </div>
            <div>
              <div className="action-title">新建笔记库</div>
              <p className="action-desc">选一个位置，创建一个干净的笔记库文件夹并立即开始写作。</p>
            </div>
          </button>

          <button
            type="button"
            className="action-card"
            aria-label="打开笔记库"
            onClick={onChooseVault}
          >
            <div className="action-card-top">
              <div className="action-icon">
                <FolderOpen size={18} strokeWidth={1.6} />
              </div>
              <span className="action-shortcut">⌘⇧O</span>
            </div>
            <div>
              <div className="action-title">打开已有文件夹</div>
              <p className="action-desc">选择电脑中已有的 Markdown 笔记文件夹直接加载。</p>
            </div>
          </button>
        </div>

        <button type="button" className="sync-restore-row" onClick={onSyncRestore}>
          <span className="sync-restore-left">
            <RefreshCw size={14} strokeWidth={1.6} />
            <span>已有 mote 同步账户？登录并恢复云端笔记库</span>
          </span>
          <span aria-hidden="true">→</span>
        </button>

        {recentVaults.length > 0 && (
          <section className="recent-section" aria-label="最近打开的笔记库">
            <h2 className="recent-label">最近打开的笔记库</h2>
            <div className="recent-list">
              {recentVaults.map((item) => (
                <div key={item.dir} className={`recent-item ${item.exists ? '' : 'is-missing'}`}>
                  <button
                    type="button"
                    className="recent-item-main"
                    onClick={() => {
                      if (item.exists) onOpenRecent(item.dir)
                    }}
                    disabled={!item.exists}
                    title={item.dir}
                  >
                    <span className="recent-avatar" aria-hidden="true">
                      {item.name.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="recent-meta">
                      <span className="recent-name">
                        <span>{item.name}</span>
                        {item.openInOtherWindow && <span className="pill-tag is-open">已打开</span>}
                        {!item.exists && <span className="pill-tag is-warn">找不到文件夹</span>}
                      </span>
                      <span className="recent-path">{item.dir}</span>
                    </span>
                  </button>
                  <div className="recent-right">
                    <span className="recent-time">{formatRelativeTime(item.lastOpenedAt)}</span>
                    <button
                      type="button"
                      className="icon-button"
                      title="从最近列表移除"
                      aria-label={`移除 ${item.name}`}
                      onClick={() => void removeRecent(item.dir)}
                    >
                      <X size={13} strokeWidth={1.5} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <p className="vault-explain">
          你的所有笔记都以纯本地 Markdown 文件保存，随时可用访达或任意文本编辑器打开。
        </p>
      </div>
    </div>
  )
}
