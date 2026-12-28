import {
  ArrowUpDown,
  BookOpen,
  Check,
  ChevronDown,
  Ellipsis,
  ExternalLink,
  FilePlus,
  FolderPlus,
  Locate,
  PanelLeft,
  PencilLine,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  X
} from 'lucide-react'
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { EditorView } from '@codemirror/view'
import { AssistantPane } from './AssistantPane'
import { CreateVaultModal } from './CreateVaultModal'
import { FileTree, type FileTreeHandle } from './FileTree'
import { parseSortOrder, type SortOrder } from './tree'
import { nextFont, type FontMode } from '../../core/ipc'
import type { AiSettingsView, SyncStatusView, ThemeSource } from '../../core/ipc'
import { groupHits } from '../../core/hits'
import { buildLinkIndex } from '../../core/resolve'
import { isHtmlPath } from '../../core/fileUrl'
import { HitList } from './HitList'
import { HtmlViewer } from './HtmlViewer'
import { ImageViewer } from './ImageViewer'
import { MenuLayer } from './MenuLayer'
import { NoteEditor } from './NoteEditor'
import { PdfViewer } from './PdfViewer'
import { QuickOpen } from './QuickOpen'
import { ReadingApp } from './ReadingApp'
import { SearchPanel } from './SearchPanel'
import { Preferences, type SettingsPage } from './Preferences'
import { syncStatusDetail, syncStatusText } from './syncText'
import { TabBar } from './TabBar'
import { UpdateNotification } from './UpdateNotification'
import { VaultSwitcherModal } from './VaultSwitcherModal'
import { VaultSwitcherPopover } from './VaultSwitcherPopover'
import { WelcomeView } from './WelcomeView'
import { executeFormatting, type FormatAction } from './editor/formatting'
import { workspace } from './workspace'

const DEFAULT_SIDEBAR_WIDTH = 248
const MIN_SIDEBAR_WIDTH = 180
const MAX_SIDEBAR_WIDTH = 460
const SIDEBAR_WIDTH_KEY = 'mote.sidebar-width'
// Obsidian's labels, with 修改时间 where Obsidian says 编辑时间.
const sortLabels: Record<SortOrder, string> = {
  'name-asc': '文件名（从 A 到 Z）',
  'name-desc': '文件名（从 Z 到 A）',
  'mtime-desc': '修改时间（从新到旧）',
  'mtime-asc': '修改时间（从旧到新）',
  'ctime-desc': '创建时间（从新到旧）',
  'ctime-asc': '创建时间（从旧到新）'
}

function clampSidebarWidth(width: number): number {
  const maxAllowed =
    typeof window !== 'undefined'
      ? Math.max(
          MIN_SIDEBAR_WIDTH,
          Math.min(MAX_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.45))
        )
      : MAX_SIDEBAR_WIDTH
  return Math.round(Math.min(maxAllowed, Math.max(MIN_SIDEBAR_WIDTH, width)))
}

function App(): React.JSX.Element {
  const { vault, tabs, doc, busy, error, backlinks, selection, mode, revision, today } =
    useSyncExternalStore(workspace.subscribe, workspace.snapshot)
  const modeAction = mode === 'live' ? '切换到阅读模式' : '切换到实时预览'
  // The editor resolves links against the same file list, in the same order, as main. Folders
  // and the vault config say where a click on a missing link creates the note.
  const entries = vault?.entries
  const config = vault?.config
  const links = useMemo(() => {
    if (!entries || !config) return null
    const files = entries.filter((e) => e.kind !== 'folder').map((e) => e.path)
    const folders = entries.filter((e) => e.kind === 'folder').map((e) => e.path)
    return { index: buildLinkIndex(files, folders), config }
  }, [entries, config])
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const sidebarAction = sidebarOpen ? '收起文件树' : '展开文件树'
  const [quickOpen, setQuickOpen] = useState(false)
  const [sidebarView, setSidebarView] = useState<'files' | 'search'>('files')
  // 侧栏应用栏选中的应用。笔记是默认应用；读是笔记库窗口里的微信读书视图，不另开窗口。
  // 记下「读」属于哪本笔记库的窗口：换库、关库或移除密钥时没有这个值，自然回到笔记。
  const [readingInVault, setReadingInVault] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFocus, setSearchFocus] = useState(0)
  const [backlinksOpen, setBacklinksOpen] = useState(false)
  const [settingsPage, setSettingsPage] = useState<SettingsPage | null>(null)
  const [vaultMenuPos, setVaultMenuPos] = useState<{ top: number; left: number } | null>(null)
  const [vaultSwitcherOpen, setVaultSwitcherOpen] = useState(false)
  const [createVaultMode, setCreateVaultMode] = useState<'normal' | 'sync-restore' | null>(null)
  // The pane stays mounted once opened, so closing it keeps the conversation for this window.
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [assistantMounted, setAssistantMounted] = useState(false)
  // The rail's reading entry appears only after a WeRead key is saved, and follows the key
  // as it is saved or removed in preferences.
  const [weReadHasKey, setWeReadHasKey] = useState(false)
  useEffect(() => {
    let initial = true
    const off = window.mote.onWeReadSettingsChanged((view) => {
      initial = false
      setWeReadHasKey(view.hasKey)
      if (!view.hasKey) setReadingInVault(null)
    })
    void window.mote.getWeReadSettings().then((view) => {
      if (initial) setWeReadHasKey(view.hasKey)
    })
    return () => {
      initial = false
      off()
    }
  }, [])
  const readingActive = Boolean(vault && weReadHasKey && readingInVault === vault.dir)
  const [aiSettings, setAiSettings] = useState<AiSettingsView | null>(null)
  const needsAi = assistantMounted || settingsPage === 'ai'
  useEffect(() => {
    if (!needsAi) return
    let initial = true
    const off = window.mote.onAiSettingsChanged((view) => {
      initial = false
      setAiSettings(view)
    })
    void window.mote.getAiSettings().then((view) => {
      if (initial) setAiSettings(view)
    })
    return () => {
      initial = false
      off()
    }
  }, [needsAi])
  const toggleAssistant = useCallback(() => {
    setAssistantMounted(true)
    setAssistantOpen((open) => !open)
  }, [])
  const [syncStatus, setSyncStatus] = useState<SyncStatusView | null>(null)
  const [deletionDismissed, setDeletionDismissed] = useState(false)
  // The status belongs to the open vault, so a window never shows another vault's state.
  useEffect(() => {
    const dir = vault?.dir
    if (!dir) return
    let live = true
    void window.mote?.getSyncStatus?.(dir).then((next) => {
      if (live) setSyncStatus(next)
    })
    const off = window.mote?.onSyncStatus?.((next) => {
      if (next.dir !== dir) return
      setSyncStatus(next)
      if (next.state !== 'blocked') setDeletionDismissed(false)
    })
    return () => {
      live = false
      off?.()
    }
  }, [vault?.dir])
  const [theme, setTheme] = useState<ThemeSource>('system')
  const [isDark, setIsDark] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches
    }
    return false
  })
  const [fontMode, setFontMode] = useState<FontMode>('kai')
  const [sortOrder, setSortOrder] = useState<SortOrder>(() =>
    parseSortOrder(localStorage.getItem('mote.sort-order'))
  )
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY))
    return Number.isFinite(saved) && saved >= MIN_SIDEBAR_WIDTH
      ? clampSidebarWidth(saved)
      : DEFAULT_SIDEBAR_WIDTH
  })
  const [resizingSidebar, setResizingSidebar] = useState(false)
  const [sortMenuPos, setSortMenuPos] = useState<{ top: number; left: number } | null>(null)
  const [moreMenuPos, setMoreMenuPos] = useState<{ top: number; left: number } | null>(null)
  const fileTreeRef = useRef<FileTreeHandle>(null)

  const commitSidebarWidth = useCallback((width: number): void => {
    const next = clampSidebarWidth(width)
    setSidebarWidth(next)
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(next))
  }, [])

  const startSidebarResize = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0) return
      event.preventDefault()
      const target = event.currentTarget
      const pointerId = event.pointerId
      const startX = event.clientX
      const startWidth = clampSidebarWidth(sidebarWidth)
      let latest = startWidth
      setResizingSidebar(true)
      try {
        target.setPointerCapture(pointerId)
      } catch {
        // Synthetic pointer events without an active pointer id still drag via window listeners.
      }

      const onMove = (moveEvent: PointerEvent): void => {
        if (moveEvent.pointerId !== pointerId) return
        latest = clampSidebarWidth(startWidth + (moveEvent.clientX - startX))
        setSidebarWidth(latest)
      }
      const onEnd = (endEvent: PointerEvent): void => {
        if (endEvent.pointerId !== pointerId) return
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onEnd)
        window.removeEventListener('pointercancel', onEnd)
        if (target.hasPointerCapture?.(pointerId)) {
          target.releasePointerCapture(pointerId)
        }
        setResizingSidebar(false)
        commitSidebarWidth(latest)
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onEnd)
      window.addEventListener('pointercancel', onEnd)
    },
    [sidebarWidth, commitSidebarWidth]
  )

  const resetSidebarWidth = useCallback((): void => {
    commitSidebarWidth(DEFAULT_SIDEBAR_WIDTH)
  }, [commitSidebarWidth])

  const handleResizerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>): void => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const step = event.shiftKey ? 36 : 12
      commitSidebarWidth(sidebarWidth + (event.key === 'ArrowRight' ? step : -step))
    },
    [sidebarWidth, commitSidebarWidth]
  )

  const closeSortMenu = useCallback(() => setSortMenuPos(null), [])
  const closeMoreMenu = useCallback(() => setMoreMenuPos(null), [])
  const handleSortChange = (order: SortOrder): void => {
    setSortOrder(order)
    localStorage.setItem('mote.sort-order', order)
    setSortMenuPos(null)
    setMoreMenuPos(null)
  }
  useEffect(() => workspace.connect(), [])
  // A dirty note saves when the window loses focus, so another program, or 随手记, finds it on
  // disk. Coming back after midnight moves the pinned tab to the new day.
  useEffect(() => {
    const save = (): void => void workspace.save()
    const back = (): void => void workspace.checkDay()
    window.addEventListener('blur', save)
    window.addEventListener('focus', back)
    return () => {
      window.removeEventListener('blur', save)
      window.removeEventListener('focus', back)
    }
  }, [])
  useEffect(() => {
    document.documentElement.dataset.font = fontMode
  }, [fontMode])
  useEffect(() => {
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light'
  }, [isDark])
  useEffect(
    () =>
      window.mote?.onFullScreenChanged?.((fullScreen) => {
        document.documentElement.classList.toggle('full-screen', fullScreen)
      }),
    []
  )
  useEffect(() => {
    const offFont = window.mote?.onFontChanged?.((font) => {
      setFontMode(font)
    })
    void window.mote?.getFont?.().then((font) => {
      if (font) setFontMode(font)
    })
    return () => {
      offFont?.()
    }
  }, [])
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    const updateMedia = (): void => setIsDark(media.matches)
    media?.addEventListener('change', updateMedia)

    const offTheme = window.mote?.onThemeChanged?.((state) => {
      setTheme(state.source)
      setIsDark(state.shouldUseDarkColors)
    })

    void window.mote?.getTheme?.().then((state) => {
      setTheme(state.source)
      setIsDark(state.shouldUseDarkColors)
    })

    return () => {
      media?.removeEventListener('change', updateMedia)
      offTheme?.()
    }
  }, [])
  useEffect(() => {
    function keyDown(event: KeyboardEvent): void {
      if (settingsPage) return
      const inReading = readingActive
      if (event.metaKey && !event.shiftKey && !event.altKey && event.code === 'Comma') {
        event.preventDefault()
        setSettingsPage(inReading ? 'weread' : 'appearance')
      } else if (inReading) {
        // The editor's shortcuts do nothing over the reading app; theme and font still change.
        if (event.metaKey && event.shiftKey && !event.altKey && event.code === 'KeyD') {
          event.preventDefault()
          void window.mote?.toggleTheme?.()
        } else if (event.metaKey && event.shiftKey && !event.altKey && event.code === 'KeyK') {
          event.preventDefault()
          if (window.mote?.toggleFont) {
            void window.mote.toggleFont()
          } else {
            setFontMode(nextFont)
          }
        }
      } else if (event.metaKey && !event.shiftKey && !event.altKey && event.code === 'KeyN') {
        event.preventDefault()
        setSidebarOpen(true)
        setSidebarView('files')
        void fileTreeRef.current?.createNote()
      } else if (event.metaKey && !event.shiftKey && !event.altKey && event.code === 'KeyO') {
        event.preventDefault()
        setQuickOpen(true)
      } else if (event.metaKey && event.shiftKey && !event.altKey && event.code === 'KeyO') {
        event.preventDefault()
        setVaultMenuPos(null)
        setVaultSwitcherOpen((open) => !open)
      } else if (event.metaKey && event.shiftKey && !event.altKey && event.code === 'KeyF') {
        event.preventDefault()
        // Text selected in the editor fills the search box, quoted when it has a space.
        const inEditor = document.activeElement?.closest('.cm-content')
        const selected = inEditor ? (document.getSelection()?.toString() ?? '') : ''
        const query = /\s/.test(selected) ? `"${selected}"` : selected
        if (query) setSearchQuery(query)
        setSidebarOpen(true)
        setSidebarView('search')
        setSearchFocus((id) => id + 1)
      } else if (event.metaKey && !event.shiftKey && !event.altKey && event.code === 'KeyE') {
        event.preventDefault()
        workspace.toggleMode()
      } else if (event.metaKey && event.shiftKey && !event.altKey && event.code === 'KeyD') {
        event.preventDefault()
        void window.mote?.toggleTheme?.()
      } else if (event.metaKey && event.shiftKey && !event.altKey && event.code === 'KeyK') {
        event.preventDefault()
        if (window.mote?.toggleFont) {
          void window.mote.toggleFont()
        } else {
          setFontMode(nextFont)
        }
      } else if (event.metaKey && !event.shiftKey && !event.altKey && event.code === 'KeyW') {
        event.preventDefault()
        void workspace.closeActiveTab()
      } else if (event.metaKey && event.altKey && !event.shiftKey && event.code === 'KeyT') {
        event.preventDefault()
        if (doc?.path) void workspace.closeOtherTabs(doc.path)
      } else if (event.ctrlKey && !event.metaKey && !event.altKey && event.code === 'Tab') {
        event.preventDefault()
        workspace.cycleTab(event.shiftKey ? -1 : 1)
      } else if (
        event.metaKey &&
        event.shiftKey &&
        !event.altKey &&
        (event.code === 'BracketLeft' || event.code === 'BracketRight')
      ) {
        event.preventDefault()
        workspace.cycleTab(event.code === 'BracketLeft' ? -1 : 1)
      } else if (
        event.metaKey &&
        !event.shiftKey &&
        !event.altKey &&
        (event.key === '\\' || event.code === 'Backslash')
      ) {
        event.preventDefault()
        setSidebarOpen((open) => !open)
      } else if (
        event.metaKey &&
        event.altKey &&
        !event.shiftKey &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      ) {
        // The editor never sees the key, so the cursor does not also move by a word.
        event.preventDefault()
        event.stopPropagation()
        void (event.key === 'ArrowLeft' ? workspace.back() : workspace.forward())
      }
    }
    window.addEventListener('keydown', keyDown, true)
    return () => window.removeEventListener('keydown', keyDown, true)
  }, [settingsPage, doc?.path, readingActive])

  useEffect(() => {
    if (!window.mote?.onMenuAction) return
    const offMenu = window.mote.onMenuAction((action) => {
      if (settingsPage && action !== 'toggle-theme' && action !== 'toggle-font') return
      if (action === 'open-reading') {
        if (weReadHasKey && vault) setReadingInVault(vault.dir)
        return
      }
      if (action === 'open-settings') {
        setSettingsPage(readingActive ? 'weread' : 'appearance')
        return
      }
      if (readingActive && action !== 'toggle-theme' && action !== 'toggle-font') return
      switch (action) {
        case 'new-note':
          setSidebarOpen(true)
          setSidebarView('files')
          void fileTreeRef.current?.createNote()
          break
        case 'open-today':
          void workspace.openToday()
          break
        case 'quick-open':
          setQuickOpen(true)
          break
        case 'save':
          void workspace.save()
          break
        case 'close-tab':
          void workspace.closeActiveTab()
          break
        case 'next-tab':
          workspace.cycleTab(1)
          break
        case 'prev-tab':
          workspace.cycleTab(-1)
          break
        case 'search': {
          const inEditor = document.activeElement?.closest('.cm-content')
          const selected = inEditor ? (document.getSelection()?.toString() ?? '') : ''
          const query = /\s/.test(selected) ? `"${selected}"` : selected
          if (query) setSearchQuery(query)
          setSidebarOpen(true)
          setSidebarView('search')
          setSearchFocus((id) => id + 1)
          break
        }
        case 'new-vault':
          setVaultMenuPos(null)
          setVaultSwitcherOpen(false)
          setCreateVaultMode('normal')
          break
        case 'switch-vault':
          setVaultMenuPos(null)
          setVaultSwitcherOpen(true)
          break
        case 'choose-vault':
          void workspace.chooseVault()
          break
        case 'show-in-folder':
          if (doc && vault) void window.mote.showInFolder(vault.dir, doc.path)
          break
        case 'open-with-default-app':
          if (doc && vault) void window.mote.openWithDefaultApp(vault.dir, doc.path)
          break
        case 'insert-image':
          if (vault && doc && mode === 'live' && !busy) {
            void (async () => {
              const saved = await window.mote.chooseAndSaveImage(vault.dir, doc.path)
              if (saved) {
                const cmEl = document.querySelector('.cm-editor')
                if (cmEl) {
                  const view = EditorView.findFromDOM(cmEl as HTMLElement)
                  if (view) {
                    const { from, to } = view.state.selection.main
                    view.dispatch({
                      changes: { from, to, insert: saved.embedText },
                      selection: { anchor: from + saved.embedText.length },
                      scrollIntoView: true
                    })
                  }
                }
              }
            })()
          }
          break
        case 'toggle-mode':
          workspace.toggleMode()
          break
        case 'toggle-sidebar':
          setSidebarOpen((open) => !open)
          break
        case 'toggle-font':
          if (window.mote?.toggleFont) {
            void window.mote.toggleFont()
          } else {
            setFontMode(nextFont)
          }
          break
        case 'toggle-theme':
          void window.mote?.toggleTheme?.()
          break
        case 'toggle-assistant':
          if (vault) toggleAssistant()
          break
        case 'format-bold':
        case 'format-italic':
        case 'format-strike':
        case 'format-highlight':
        case 'format-code':
        case 'format-link':
        case 'format-codeblock':
        case 'format-quote':
        case 'format-task':
        case 'format-bullet':
          executeFormatting(action as FormatAction)
          break
      }
    })
    return () => offMenu()
  }, [doc, vault, mode, busy, toggleAssistant, settingsPage, readingActive, weReadHasKey])

  const vaultName = vault ? vault.dir.split('/').pop() || '/' : ''
  // The vault row's buttons and the ⋯ menu that holds the ones a narrow sidebar has no room for.
  const openSearch = (): void => {
    setSidebarView('search')
    setSearchFocus((id) => id + 1)
  }
  const locateCurrentNote = (): void => {
    setSidebarOpen(true)
    setSidebarView('files')
    if (doc?.path) {
      fileTreeRef.current?.reveal(doc.path)
    }
  }
  // Obsidian's file explorer menu, in its order and groups.
  const sortOptions = (Object.entries(sortLabels) as [SortOrder, string][]).map(
    ([order, label]) => (
      <Fragment key={order}>
        {(order === 'mtime-desc' || order === 'ctime-desc') && (
          <li className="context-menu-separator" role="separator" />
        )}
        <li role="none">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={sortOrder === order}
            className={`context-menu-item ${sortOrder === order ? 'is-active' : ''}`}
            onClick={() => handleSortChange(order)}
          >
            <Check
              size={13}
              strokeWidth={2}
              style={{ visibility: sortOrder === order ? 'visible' : 'hidden' }}
            />
            <span>{label}</span>
          </button>
        </li>
      </Fragment>
    )
  )

  const appRail = (
    <nav className="app-rail" aria-label="应用">
      <button
        type="button"
        className="app-rail-btn"
        title="笔记"
        aria-label="笔记"
        aria-current={readingActive ? undefined : 'page'}
        onClick={() => {
          setReadingInVault(null)
          setSidebarView('files')
        }}
      >
        笔
      </button>
      {weReadHasKey && (
        <button
          type="button"
          className="app-rail-btn"
          title="微信读书（⇧⌘R）"
          aria-label="微信读书"
          aria-current={readingActive ? 'page' : undefined}
          onClick={() => {
            if (vault) setReadingInVault(vault.dir)
          }}
        >
          读
        </button>
      )}
    </nav>
  )

  return (
    <div
      className={[
        vault ? (sidebarOpen ? 'layout' : 'layout sidebar-hidden') : 'layout no-vault',
        resizingSidebar ? 'is-resizing-sidebar' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        vault ? ({ '--sidebar-width': `${sidebarWidth}px` } as React.CSSProperties) : undefined
      }
    >
      {vault && readingActive ? (
        <div className="reading-frame">
          {appRail}
          <ReadingApp onOpenSettings={() => setSettingsPage('weread')} />
        </div>
      ) : (
        <>
          {vault && (
            <aside id="file-sidebar" className="pane sidebar" aria-label="侧栏">
              <header className="pane-header" />
              <div className="sidebar-with-rail">
                {appRail}
                <div className="sidebar-main">
                  {sidebarView === 'search' && (
                    <SearchPanel
                      key={vault.dir}
                      query={searchQuery}
                      onQuery={setSearchQuery}
                      focusId={searchFocus}
                      onClose={() => setSidebarView('files')}
                    />
                  )}
                  {sidebarView === 'files' && (
                    <>
                      <div
                        className="vault-header"
                        onContextMenu={(e) => {
                          if (e.target instanceof HTMLElement && e.target.closest('button')) {
                            return
                          }
                          e.preventDefault()
                          fileTreeRef.current?.openRootContextMenu(e.clientX, e.clientY)
                        }}
                      >
                        <button
                          type="button"
                          className={`vault-switcher-trigger ${vaultMenuPos ? 'is-open' : ''}`}
                          title={`切换或管理笔记库：${vault.dir}（⌘⇧O）`}
                          aria-label={`当前笔记库 ${vaultName}，点击切换`}
                          aria-haspopup="menu"
                          aria-expanded={Boolean(vaultMenuPos)}
                          onClick={(e) => {
                            if (vaultMenuPos) {
                              setVaultMenuPos(null)
                            } else {
                              const rect = e.currentTarget.getBoundingClientRect()
                              setVaultMenuPos({
                                top: rect.bottom + 4,
                                left: Math.max(8, rect.left)
                              })
                            }
                          }}
                        >
                          <span className="vault-seal" aria-hidden="true">
                            {vaultName.slice(0, 1).toUpperCase()}
                          </span>
                          <span className="vault-name-text">{vaultName}</span>
                          <ChevronDown size={13} strokeWidth={1.8} className="vault-chevron" />
                        </button>
                        <div className="vault-actions">
                          <button
                            className="icon-button in-more"
                            type="button"
                            title="搜索（⌘⇧F）"
                            aria-label="搜索"
                            onClick={openSearch}
                          >
                            <Search size={14} strokeWidth={1.5} />
                          </button>
                          <button
                            className={`icon-button in-more ${sortMenuPos ? 'is-active' : ''}`}
                            type="button"
                            title={`排序方式：${sortLabels[sortOrder]}`}
                            aria-label="更改排序方式"
                            aria-haspopup="menu"
                            aria-expanded={Boolean(sortMenuPos)}
                            onClick={(e) => {
                              if (sortMenuPos) {
                                setSortMenuPos(null)
                              } else {
                                const rect = e.currentTarget.getBoundingClientRect()
                                setSortMenuPos({
                                  top: rect.bottom + 4,
                                  left: Math.max(
                                    8,
                                    Math.min(rect.left - 40, window.innerWidth - 170)
                                  )
                                })
                              }
                            }}
                          >
                            <ArrowUpDown size={14} strokeWidth={1.5} />
                          </button>
                          <button
                            className="icon-button in-more"
                            type="button"
                            title="定位当前笔记"
                            aria-label="定位当前笔记"
                            disabled={!doc}
                            onClick={locateCurrentNote}
                          >
                            <Locate size={14} strokeWidth={1.5} />
                          </button>
                          <button
                            className="icon-button"
                            type="button"
                            title="新建笔记（⌘N）"
                            aria-label="新建笔记"
                            onClick={() => void fileTreeRef.current?.createNote()}
                          >
                            <FilePlus size={14} strokeWidth={1.5} />
                          </button>
                          <button
                            className="icon-button in-more"
                            type="button"
                            title="新建文件夹"
                            aria-label="新建文件夹"
                            onClick={() => void fileTreeRef.current?.createFolder()}
                          >
                            <FolderPlus size={14} strokeWidth={1.5} />
                          </button>
                          <button
                            className={`icon-button vault-more ${moreMenuPos ? 'is-active' : ''}`}
                            type="button"
                            title="更多"
                            aria-label="更多操作"
                            aria-haspopup="menu"
                            aria-expanded={Boolean(moreMenuPos)}
                            onClick={(e) => {
                              if (moreMenuPos) {
                                setMoreMenuPos(null)
                              } else {
                                const rect = e.currentTarget.getBoundingClientRect()
                                // It opens to the right, over the editor: a narrow sidebar has no room for it.
                                setMoreMenuPos({
                                  top: rect.bottom + 4,
                                  left: Math.max(8, Math.min(rect.left, window.innerWidth - 240))
                                })
                              }
                            }}
                          >
                            <Ellipsis size={14} strokeWidth={1.5} />
                          </button>
                        </div>
                      </div>
                      {moreMenuPos && (
                        <MenuLayer onClose={closeMoreMenu}>
                          <ul
                            className="context-menu"
                            style={{
                              position: 'fixed',
                              top: moreMenuPos.top,
                              left: moreMenuPos.left
                            }}
                            role="menu"
                            aria-label="更多操作"
                          >
                            <li role="none">
                              <button
                                type="button"
                                role="menuitem"
                                className="context-menu-item"
                                onClick={() => {
                                  setMoreMenuPos(null)
                                  openSearch()
                                }}
                              >
                                <Search size={13} strokeWidth={1.5} />
                                <span className="context-menu-label">搜索</span>
                                <span className="context-menu-shortcut">⌘⇧F</span>
                              </button>
                            </li>
                            <li role="none">
                              <button
                                type="button"
                                role="menuitem"
                                className="context-menu-item"
                                disabled={!doc}
                                onClick={() => {
                                  setMoreMenuPos(null)
                                  locateCurrentNote()
                                }}
                              >
                                <Locate size={13} strokeWidth={1.5} />
                                <span className="context-menu-label">定位当前笔记</span>
                                <span className="context-menu-shortcut">⌘⇧J</span>
                              </button>
                            </li>
                            <li role="none">
                              <button
                                type="button"
                                role="menuitem"
                                className="context-menu-item"
                                onClick={() => {
                                  setMoreMenuPos(null)
                                  void fileTreeRef.current?.createFolder()
                                }}
                              >
                                <FolderPlus size={13} strokeWidth={1.5} />
                                <span className="context-menu-label">新建文件夹</span>
                              </button>
                            </li>
                            <li className="context-menu-separator" role="separator" />
                            {sortOptions}
                          </ul>
                        </MenuLayer>
                      )}
                      {sortMenuPos && (
                        <MenuLayer onClose={closeSortMenu}>
                          <ul
                            className="context-menu"
                            style={{
                              position: 'fixed',
                              top: sortMenuPos.top,
                              left: sortMenuPos.left
                            }}
                            role="menu"
                            aria-label="排序选项"
                          >
                            {sortOptions}
                          </ul>
                        </MenuLayer>
                      )}
                      <nav
                        className="tree-scroll"
                        aria-label="笔记库"
                        onContextMenu={(e) => {
                          if (e.target instanceof HTMLElement && e.target.closest('.tree-row')) {
                            return
                          }
                          e.preventDefault()
                          fileTreeRef.current?.openRootContextMenu(e.clientX, e.clientY)
                        }}
                      >
                        <FileTree
                          ref={fileTreeRef}
                          vault={vault}
                          selected={doc?.path}
                          sortOrder={sortOrder}
                        />
                      </nav>
                    </>
                  )}
                </div>
              </div>
              <div className="sidebar-footer">
                <button
                  type="button"
                  className={`sync-status is-${syncStatus?.state ?? 'unset'}`}
                  title={syncStatusDetail(syncStatus) || '同步设置'}
                  aria-label={`${syncStatusText(syncStatus)}，打开同步设置`}
                  onClick={() => setSettingsPage('sync')}
                >
                  <RefreshCw
                    size={12}
                    strokeWidth={1.6}
                    className={syncStatus?.state === 'syncing' ? 'is-spinning' : undefined}
                  />
                  <span>{syncStatusText(syncStatus)}</span>
                </button>
                <button
                  className="icon-button"
                  type="button"
                  title="偏好设置（⌘,）"
                  aria-label="偏好设置"
                  onClick={() => setSettingsPage('appearance')}
                >
                  <Settings size={16} />
                </button>
              </div>
            </aside>
          )}
          {vault && sidebarOpen && (
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label="调整侧栏宽度"
              aria-valuemin={MIN_SIDEBAR_WIDTH}
              aria-valuemax={MAX_SIDEBAR_WIDTH}
              aria-valuenow={sidebarWidth}
              title="拖拽调整侧栏宽度，双击还原默认"
              className="sidebar-resizer"
              onPointerDown={startSidebarResize}
              onDoubleClick={resetSidebarWidth}
              onKeyDown={handleResizerKeyDown}
            />
          )}
          <main className="pane editor" aria-label="编辑器">
            {vault && (
              <header className="pane-header">
                <div className="editor-title">
                  <button
                    className={`icon-button sidebar-toggle ${sidebarOpen ? 'is-active' : ''}`}
                    type="button"
                    title={sidebarAction}
                    aria-label={sidebarAction}
                    aria-expanded={sidebarOpen}
                    aria-controls="file-sidebar"
                    onClick={() => setSidebarOpen((open) => !open)}
                  >
                    <PanelLeft size={16} strokeWidth={1.5} />
                  </button>
                  <TabBar
                    tabs={tabs}
                    today={today}
                    activePath={doc?.path}
                    onNewPanel={() => void workspace.newPanel()}
                    onLocate={(path) => {
                      setSidebarOpen(true)
                      setSidebarView('files')
                      fileTreeRef.current?.reveal(path)
                    }}
                  />
                </div>
                <div className="editor-actions">
                  {doc?.kind === 'clean' && doc.baseHash === null && (
                    <span className="pending-hint" title={`写下第一个字后，才新建 ${doc.path}`}>
                      写下第一个字后新建
                    </span>
                  )}
                  <button
                    className={`icon-button ${assistantOpen ? 'is-active' : ''}`}
                    type="button"
                    title={assistantOpen ? '关闭助手（⇧⌘A）' : '打开助手（⇧⌘A）'}
                    aria-label={assistantOpen ? '关闭助手' : '打开助手'}
                    aria-expanded={assistantOpen}
                    onClick={toggleAssistant}
                  >
                    <Sparkles size={15} strokeWidth={1.5} />
                  </button>
                  {doc && backlinks?.path === doc.path && backlinks.hits.length > 0 && (
                    <button
                      type="button"
                      className="title-relation-badge"
                      onClick={() => setBacklinksOpen((open) => !open)}
                      title={`反向链接 (${backlinks.hits.length})`}
                      aria-expanded={backlinksOpen}
                    >
                      <span className="hit-count" role="status" aria-label="反向链接数">
                        {backlinks.hits.length}
                      </span>
                      <span>处引用</span>
                    </button>
                  )}
                  {doc && (doc.kind === 'html' || doc.kind === 'image' || doc.kind === 'pdf') && (
                    <button
                      className="icon-button"
                      type="button"
                      title="在系统默认应用中打开"
                      aria-label="在系统默认应用中打开"
                      onClick={() => void workspace.openFile(doc.path)}
                    >
                      <ExternalLink size={16} strokeWidth={1.5} />
                    </button>
                  )}
                  {doc && doc.kind !== 'html' && doc.kind !== 'image' && doc.kind !== 'pdf' && (
                    <button
                      className="icon-button"
                      type="button"
                      title={`${modeAction}（⌘E）`}
                      aria-label={modeAction}
                      onClick={() => workspace.toggleMode()}
                    >
                      {mode === 'live' ? (
                        <BookOpen size={16} strokeWidth={1.5} />
                      ) : (
                        <PencilLine size={16} strokeWidth={1.5} />
                      )}
                    </button>
                  )}
                </div>
              </header>
            )}
            <UpdateNotification />
            {error && (
              <div className="notice" role="alert">
                <span>{error}</span>
                {doc?.kind === 'dirty' && (
                  <button type="button" onClick={() => void workspace.save()}>
                    重试保存
                  </button>
                )}
              </div>
            )}
            {doc?.kind === 'conflict' && (
              <section className="notice conflict" aria-label="外部修改冲突">
                <h2 role="alert">检测到外部修改</h2>
                <div className="actions">
                  <button type="button" onClick={() => void workspace.save(true)}>
                    保留我的修改
                  </button>
                  <button type="button" onClick={() => void workspace.useDisk()}>
                    使用磁盘版本
                  </button>
                </div>
                <details>
                  <summary>查看磁盘版本</summary>
                  <pre>{doc.disk?.text ?? '笔记已从磁盘删除'}</pre>
                </details>
              </section>
            )}
            {doc && doc.kind !== 'missing' ? (
              doc.kind === 'html' ? (
                <HtmlViewer key={doc.path} path={doc.path} revision={revision} />
              ) : doc.kind === 'image' ? (
                <ImageViewer key={doc.path} path={doc.path} revision={revision} />
              ) : doc.kind === 'pdf' ? (
                <PdfViewer key={doc.path} path={doc.path} revision={revision} />
              ) : (
                <NoteEditor
                  key={doc.session}
                  path={doc.path}
                  source={doc.source}
                  locked={busy}
                  selection={selection}
                  mode={mode}
                  links={links}
                  vault={vault}
                />
              )
            ) : vault ? (
              <div className="empty">
                {doc
                  ? isHtmlPath(doc.path)
                    ? '文件已从磁盘删除'
                    : '笔记已从磁盘删除'
                  : '选择一篇笔记'}
              </div>
            ) : !busy ? (
              <WelcomeView
                onCreateVault={() => setCreateVaultMode('normal')}
                onChooseVault={() => void workspace.chooseVault()}
                onOpenRecent={(dir) => void workspace.openVault(dir)}
                onSyncRestore={() => setCreateVaultMode('sync-restore')}
                onToggleTheme={() => void window.mote?.toggleTheme?.()}
              />
            ) : (
              <div className="empty" />
            )}
          </main>
        </>
      )}
      {vault && !readingActive && assistantMounted && (
        <AssistantPane
          key={vault.dir}
          vault={vault}
          doc={doc}
          links={links && { index: links.index, config: links.config }}
          hidden={!assistantOpen}
          settings={aiSettings}
          onSettings={() => setSettingsPage('ai')}
          onClose={() => setAssistantOpen(false)}
        />
      )}
      {!readingActive && backlinksOpen && doc && backlinks?.path === doc.path && (
        <aside
          className="pane backlinks relation-popover"
          role="complementary"
          aria-label="反向链接"
        >
          <header className="relation-popover-header">
            <h2>反向链接 ({backlinks.hits.length})</h2>
            <button
              type="button"
              className="icon-button"
              title="关闭反向链接浮窗"
              aria-label="关闭"
              onClick={() => setBacklinksOpen(false)}
            >
              <X size={14} strokeWidth={1.5} />
            </button>
          </header>
          <div className="hit-scroll" data-note-path={doc.path}>
            {backlinks.hits.length ? (
              <HitList groups={groupHits(backlinks.hits)} label="反向链接列表" />
            ) : (
              <div className="hit-empty">没有反向链接</div>
            )}
          </div>
        </aside>
      )}
      {!readingActive && quickOpen && vault && (
        <QuickOpen entries={vault.entries} onClose={() => setQuickOpen(false)} />
      )}
      {vaultMenuPos && vault && (
        <VaultSwitcherPopover
          currentDir={vault.dir}
          pos={vaultMenuPos}
          onClose={() => setVaultMenuPos(null)}
          onSelectVault={(dir) => void workspace.openVault(dir)}
          onOpenNewWindow={(dir) => void window.mote.newWindow(dir)}
          onCreateVault={() => setCreateVaultMode('normal')}
          onChooseFolder={() => void workspace.chooseVault()}
          onCloseVault={() => void workspace.closeVault()}
        />
      )}
      {vaultSwitcherOpen && (
        <VaultSwitcherModal
          currentDir={vault?.dir}
          onClose={() => setVaultSwitcherOpen(false)}
          onSelectVault={(dir, inNewWindow) => {
            if (inNewWindow) {
              void window.mote.newWindow(dir)
            } else {
              void workspace.openVault(dir)
            }
          }}
          onCreateVault={() => setCreateVaultMode('normal')}
          onChooseFolder={() => void workspace.chooseVault()}
        />
      )}
      {createVaultMode && (
        <CreateVaultModal
          syncRestore={createVaultMode === 'sync-restore'}
          onClose={() => setCreateVaultMode(null)}
          onSubmit={async (input) => {
            const wasSync = createVaultMode === 'sync-restore'
            const ok = await workspace.createVault(input)
            if (ok) {
              setCreateVaultMode(null)
              if (wasSync) setSettingsPage('sync')
            }
          }}
        />
      )}
      {settingsPage && (
        <Preferences
          key={vault?.dir}
          page={settingsPage}
          onPage={setSettingsPage}
          vaultName={vaultName}
          status={syncStatus}
          theme={theme}
          font={fontMode}
          ai={aiSettings}
          onOpenReading={() => {
            setSettingsPage(null)
            if (vault) setReadingInVault(vault.dir)
          }}
          onClose={() => setSettingsPage(null)}
        />
      )}
      {syncStatus?.state === 'blocked' && vault && !deletionDismissed && (
        <div className="sync-backdrop" role="presentation">
          <div className="sync-panel sync-confirm" role="alertdialog" aria-label="确认删除">
            <header className="sync-panel-header">
              <h2>确认删除</h2>
            </header>
            <div className="sync-body">
              <p>
                {syncStatusDetail(syncStatus) ||
                  '另一台设备删除了文件。确认后，这些删除才会同步到这台电脑。'}
              </p>
            </div>
            <footer className="sync-actions">
              <button
                type="button"
                className="sync-button"
                onClick={() => setDeletionDismissed(true)}
              >
                停止同步
              </button>
              <button
                type="button"
                className="sync-button is-danger"
                onClick={() => {
                  void window.mote.confirmSyncDeletions(vault.dir)
                  setDeletionDismissed(true)
                }}
              >
                确认删除
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
