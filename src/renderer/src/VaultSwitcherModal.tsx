import { FolderOpen, FolderPlus, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { RecentVault } from '../../core/ipc'

type Props = {
  currentDir?: string
  onClose: () => void
  onSelectVault: (dir: string, inNewWindow: boolean) => void
  onCreateVault: () => void
  onChooseFolder: () => void
}

type SwitcherItem =
  | { kind: 'vault'; vault: RecentVault }
  | { kind: 'action'; id: 'create' | 'open-folder'; label: string; desc: string }

export function VaultSwitcherModal({
  currentDir,
  onClose,
  onSelectVault,
  onCreateVault,
  onChooseFolder
}: Props): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const [recentVaults, setRecentVaults] = useState<RecentVault[]>([])
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    let live = true
    void window.mote?.getRecentVaults?.().then((list) => {
      if (live && Array.isArray(list)) setRecentVaults(list)
    })
    return () => {
      live = false
    }
  }, [])

  const items = useMemo<SwitcherItem[]>(() => {
    const q = query.trim().toLowerCase()
    const list: SwitcherItem[] = recentVaults
      .filter((v) => !q || v.name.toLowerCase().includes(q) || v.dir.toLowerCase().includes(q))
      .map((vault) => ({ kind: 'vault', vault }))
    list.push({
      kind: 'action',
      id: 'create',
      label: '新建笔记库...',
      desc: '创建新的本地笔记库文件夹'
    })
    list.push({
      kind: 'action',
      id: 'open-folder',
      label: '打开本地文件夹...',
      desc: '从访达选择电脑中已有的 Markdown 文件夹'
    })
    return list
  }, [recentVaults, query])

  const activeIndex = selected >= items.length ? 0 : selected

  function trigger(item: SwitcherItem | undefined, inNewWindow: boolean): void {
    if (!item) return
    if (item.kind === 'vault') {
      if (!item.vault.exists) return
      onClose()
      onSelectVault(item.vault.dir, inNewWindow)
    } else if (item.id === 'create') {
      onClose()
      onCreateVault()
    } else {
      onClose()
      onChooseFolder()
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      if (items.length) setSelected((activeIndex + step + items.length) % items.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      trigger(items[activeIndex], event.metaKey)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
  }

  return (
    <div
      className="modal-backdrop vault-switcher-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="vault-switcher-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="切换笔记库"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="vault-switcher-input-wrap">
          <Search size={15} strokeWidth={1.6} className="vault-switcher-search-icon" />
          <input
            ref={inputRef}
            role="combobox"
            aria-label="搜索笔记库"
            aria-expanded="true"
            aria-controls="vault-switcher-results"
            placeholder="搜索最近笔记库，或选择新建 / 打开文件夹..."
            value={query}
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value)
              setSelected(0)
            }}
            onKeyDown={handleKeyDown}
          />
        </div>

        <ul id="vault-switcher-results" role="listbox" className="vault-switcher-list">
          {items.map((item, idx) => {
            const isSelected = idx === activeIndex
            if (item.kind === 'vault') {
              const v = item.vault
              const isCurrent = v.dir === currentDir
              return (
                <li
                  key={v.dir}
                  role="option"
                  aria-selected={isSelected}
                  className={`vault-switcher-item ${isSelected ? 'is-selected' : ''} ${v.exists ? '' : 'is-missing'}`}
                  onMouseMove={() => setSelected(idx)}
                  onClick={(event) => trigger(item, event.metaKey)}
                >
                  <div className="vault-switcher-item-main">
                    <div className="vault-switcher-item-title">
                      <span>{v.name}</span>
                      {isCurrent && <span className="pill-tag is-open">当前</span>}
                      {!isCurrent && v.openInOtherWindow && (
                        <span className="pill-tag is-open">已在别窗口打开</span>
                      )}
                      {!v.exists && <span className="pill-tag is-warn">找不到路径</span>}
                    </div>
                    <div className="vault-switcher-item-path">{v.dir}</div>
                  </div>
                </li>
              )
            }

            return (
              <li
                key={item.id}
                role="option"
                aria-selected={isSelected}
                className={`vault-switcher-item is-action ${isSelected ? 'is-selected' : ''}`}
                onMouseMove={() => setSelected(idx)}
                onClick={() => trigger(item, false)}
              >
                <span className="vault-switcher-action-icon" aria-hidden="true">
                  {item.id === 'create' ? (
                    <FolderPlus size={15} strokeWidth={1.5} />
                  ) : (
                    <FolderOpen size={15} strokeWidth={1.5} />
                  )}
                </span>
                <div className="vault-switcher-item-main">
                  <div className="vault-switcher-item-title">{item.label}</div>
                  <div className="vault-switcher-item-desc">{item.desc}</div>
                </div>
              </li>
            )
          })}
        </ul>

        <div className="vault-switcher-footer">
          <div className="vault-switcher-hints">
            <span>
              <kbd>↵</kbd> 当前窗口切换
            </span>
            <span>
              <kbd>⌘↵</kbd> 在新窗口打开
            </span>
          </div>
          <span>
            <kbd>Esc</kbd> 关闭
          </span>
        </div>
      </div>
    </div>
  )
}
