import { ArrowUpRight, FolderOpen, FolderPlus, Home, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { RecentVault } from '../../core/ipc'
import { MenuLayer } from './MenuLayer'

type Props = {
  currentDir: string
  pos: { top: number; left: number }
  onClose: () => void
  onSelectVault: (dir: string) => void
  onOpenNewWindow: (dir: string) => void
  onCreateVault: () => void
  onChooseFolder: () => void
  onCloseVault: () => void
}

export function VaultSwitcherPopover({
  currentDir,
  pos,
  onClose,
  onSelectVault,
  onOpenNewWindow,
  onCreateVault,
  onChooseFolder,
  onCloseVault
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

  const items = useMemo(() => {
    if (recentVaults.some((v) => v.dir === currentDir)) return recentVaults
    const currentName = currentDir.split('/').pop() || currentDir
    return [
      {
        dir: currentDir,
        name: currentName,
        lastOpenedAt: 0,
        exists: true,
        openInOtherWindow: false
      },
      ...recentVaults
    ]
  }, [recentVaults, currentDir])

  async function removeRecent(dir: string): Promise<void> {
    const next = await window.mote?.removeRecentVault?.(dir)
    if (next) setRecentVaults(next)
  }

  return (
    <MenuLayer onClose={onClose}>
      <div
        className="vault-popover"
        role="menu"
        aria-label="笔记库菜单"
        style={{ position: 'fixed', top: pos.top, left: pos.left }}
      >
        <div className="popover-section-title">
          <span>笔记库</span>
          <span className="popover-hint">单击切换 · 悬停新窗口</span>
        </div>

        <div className="vault-popover-list">
          {items.map((item) => {
            const isCurrent = item.dir === currentDir
            return (
              <div
                key={item.dir}
                className={`vault-option ${isCurrent ? 'is-current' : ''} ${item.exists ? '' : 'is-missing'}`}
                role="none"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="vault-option-main"
                  disabled={!item.exists}
                  title={item.dir}
                  onClick={() => {
                    onClose()
                    if (!isCurrent && item.exists) onSelectVault(item.dir)
                  }}
                >
                  <span
                    className={`vault-seal ${isCurrent ? 'is-current' : ''}`}
                    aria-hidden="true"
                  >
                    {item.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="vault-option-info">
                    <span className="vault-option-name">
                      <span>{item.name}</span>
                      {isCurrent && <span className="pill-tag is-open">当前</span>}
                      {!isCurrent && item.openInOtherWindow && (
                        <span className="pill-tag is-open">已打开</span>
                      )}
                      {!item.exists && <span className="pill-tag is-warn">已失效</span>}
                    </span>
                    <span className="vault-option-path">{item.dir}</span>
                  </span>
                </button>

                <div className="vault-option-actions">
                  {item.exists && !isCurrent && (
                    <button
                      type="button"
                      className="icon-button"
                      title="在新窗口打开"
                      aria-label={`在新窗口打开 ${item.name}`}
                      onClick={() => {
                        onClose()
                        onOpenNewWindow(item.dir)
                      }}
                    >
                      <ArrowUpRight size={13} strokeWidth={1.6} />
                    </button>
                  )}
                  {!isCurrent && (
                    <button
                      type="button"
                      className="icon-button"
                      title="从最近列表移除"
                      aria-label={`移除 ${item.name}`}
                      onClick={() => void removeRecent(item.dir)}
                    >
                      <X size={13} strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        <div className="context-menu-separator" />

        <button
          type="button"
          role="menuitem"
          className="context-menu-item"
          onClick={() => {
            onClose()
            onCreateVault()
          }}
        >
          <FolderPlus size={14} strokeWidth={1.5} />
          <span className="context-menu-label">新建笔记库...</span>
        </button>

        <button
          type="button"
          role="menuitem"
          className="context-menu-item"
          onClick={() => {
            onClose()
            onChooseFolder()
          }}
        >
          <FolderOpen size={14} strokeWidth={1.5} />
          <span className="context-menu-label">打开本地文件夹...</span>
          <span className="context-menu-shortcut">⌘⇧O</span>
        </button>

        <button
          type="button"
          role="menuitem"
          className="context-menu-item"
          onClick={() => {
            onClose()
            onCloseVault()
          }}
        >
          <Home size={14} strokeWidth={1.5} />
          <span className="context-menu-label">返回启动页</span>
        </button>
      </div>
    </MenuLayer>
  )
}
