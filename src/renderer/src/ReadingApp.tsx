import { useEffect, useState } from 'react'
import { BookOpen, ChevronLeft, Library, NotebookPen, RefreshCw, Settings } from 'lucide-react'
import type {
  WeReadAlbum,
  WeReadBook,
  WeReadBookDetail,
  WeReadBookResult,
  WeReadData,
  WeReadPeriod,
  WeReadStats,
  WeReadThought,
  WeReadView
} from '../../core/ipc'
import './reading.css'

type Tab = 'overview' | 'shelf' | 'notes'
type ShelfFilter = 'all' | 'reading' | 'done'
type NoteFilter = 'all' | 'thought' | 'note'

const PERIODS: { id: WeReadPeriod; label: string }[] = [
  { id: 'weekly', label: '本周' },
  { id: 'monthly', label: '本月' },
  { id: 'annually', label: '今年' },
  { id: 'overall', label: '总计' }
]

function msOf(timestamp: number): number {
  return timestamp < 1e11 ? timestamp * 1000 : timestamp
}

function formatDay(timestamp?: number): string {
  if (!timestamp) return ''
  const date = new Date(msOf(timestamp))
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function formatDateTime(timestamp: number): string {
  const date = new Date(msOf(timestamp))
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function duration(seconds?: number): string {
  if (seconds === undefined) return '—'
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s} 秒`
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`
  return `${m} 分钟`
}

function shortDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s}秒`
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return m ? `${h}时${m}分` : `${h}时`
  return `${m}分`
}

function barLabel(at: number, period: WeReadPeriod): { short: string; full: string } {
  const date = new Date(at)
  if (period === 'weekly') {
    const names = ['日', '一', '二', '三', '四', '五', '六']
    const day = date.getDay()
    return { short: names[day], full: `周${names[day]}` }
  }
  if (period === 'monthly')
    return {
      short: `${date.getDate()}`,
      full: `${date.getMonth() + 1}月${date.getDate()}日`
    }
  if (period === 'annually')
    return {
      short: `${date.getMonth() + 1}月`,
      full: `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`
    }
  return { short: `${date.getFullYear()}`, full: `${date.getFullYear()} 年` }
}

function periodRange(period: WeReadPeriod, stats: WeReadStats): string {
  const first = stats.bars[0]?.at
  const last = stats.bars[stats.bars.length - 1]?.at
  if (first === undefined || last === undefined) return ''
  if (period === 'weekly' || period === 'monthly') {
    const a = new Date(first)
    const b = new Date(last)
    return `${a.getMonth() + 1}月${a.getDate()}日 – ${b.getMonth() + 1}月${b.getDate()}日`
  }
  if (period === 'annually') return `${new Date(first).getFullYear()} 年`
  return `${new Date(first).getFullYear()} 年 – ${new Date(last).getFullYear()} 年`
}

function coverTone(id: string): number {
  let hash = 0
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return hash % 5
}

function Cover({
  title,
  author,
  id,
  size
}: {
  title: string
  author?: string
  id: string
  size?: 'mini' | 'large'
}): React.JSX.Element {
  return (
    <span className={`rw-cover tone-${coverTone(id)} ${size ?? ''}`} aria-hidden="true">
      <span className="rw-cover-title">{title}</span>
      <span className="rw-cover-author">{author ?? ''}</span>
    </span>
  )
}

function statusMeta(view: WeReadView | null): { kind: string; title: string; sub: string } {
  if (!view || !view.hasKey) return { kind: 'idle', title: '尚未连接', sub: '在偏好设置里填写密钥' }
  if (view.refreshing && !view.data)
    return { kind: 'ok', title: '正在读取…', sub: '连接到微信读书' }
  switch (view.status.kind) {
    case 'ok':
      return {
        kind: 'ok',
        title: '已连接',
        sub: view.updatedAt ? `${formatDateTime(view.updatedAt)} 更新` : '正在读取…'
      }
    case 'offline':
      return {
        kind: 'warn',
        title: '离线',
        sub: view.updatedAt ? `显示 ${formatDateTime(view.updatedAt)} 的缓存` : '连不上微信读书'
      }
    case 'auth':
      return { kind: 'bad', title: '需要重新连接', sub: '请在偏好设置里填写密钥' }
    case 'schema':
      return {
        kind: 'warn',
        title: '接口变化',
        sub: view.data ? '保留上次数据' : '读不到数据'
      }
    default:
      return { kind: 'warn', title: '微信读书出错', sub: view.data ? '保留上次数据' : '稍后再试' }
  }
}

function errorText(kind: string, message?: string): string {
  if (kind === 'offline') return '连不上微信读书，检查网络后再试。'
  if (kind === 'auth') return '连接已失效，请在偏好设置 › 微信读书 重新填写密钥。'
  if (kind === 'schema') return '微信读书返回的数据和预期不同，可能需要更新 mote。'
  if (kind === 'no-key') return '还没有填写微信读书密钥。'
  return message || '微信读书返回了错误。'
}

export function ReadingApp({ onOpenSettings }: { onOpenSettings: () => void }): React.JSX.Element {
  const [view, setView] = useState<WeReadView | null>(null)
  const [tab, setTab] = useState<Tab>('overview')
  const [period, setPeriod] = useState<WeReadPeriod>('weekly')
  const [bookId, setBookId] = useState<string | null>(null)
  const [detail, setDetail] = useState<WeReadBookDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [shelfFilter, setShelfFilter] = useState<ShelfFilter>('all')
  const [noteFilter, setNoteFilter] = useState<NoteFilter>('all')

  useEffect(() => {
    let live = true
    const off = window.mote.onWeReadChanged((next) => {
      if (live) setView(next)
    })
    void window.mote.getWeRead().then((initial) => {
      if (!live) return
      setView(initial)
      if (initial.hasKey && !initial.refreshing) {
        void window.mote.refreshWeRead().then((next) => {
          if (live) setView(next)
        })
      }
    })
    return () => {
      live = false
      off()
    }
  }, [])

  useEffect(() => {
    if (!bookId) return
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') closeBook()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bookId])

  const data = view?.data ?? null

  function refresh(): void {
    void window.mote.refreshWeRead().then(setView)
  }

  function closeBook(): void {
    setBookId(null)
    setDetail(null)
    setDetailError('')
    setDetailLoading(false)
  }

  function go(next: Tab): void {
    closeBook()
    setTab(next)
  }

  function openBook(id: string): void {
    setBookId(id)
    setDetail(view?.details?.[id] ?? null)
    setDetailError('')
    setDetailLoading(true)
    void window.mote.getWeReadBook(id).then((result: WeReadBookResult) => {
      setDetailLoading(false)
      if (result.ok) {
        setDetail(result.detail)
        setView((current) =>
          current ? { ...current, details: { ...current.details, [id]: result.detail } } : current
        )
      } else {
        setDetailError(errorText(result.kind, result.message))
      }
    })
  }

  const status = statusMeta(view)
  const notice = ((): React.JSX.Element | null => {
    if (!view || !view.hasKey || view.status.kind === 'ok' || view.status.kind === 'no-key')
      return null
    const updated = view.updatedAt ? formatDateTime(view.updatedAt) : ''
    if (view.status.kind === 'offline') {
      return (
        <div className="rw-notice" role="status">
          {view.data
            ? `连不上微信读书。下面是你上次看到的数据（${updated}）。`
            : '连不上微信读书，检查网络后再试。'}
        </div>
      )
    }
    if (view.status.kind === 'auth') {
      return (
        <div className="rw-notice bad" role="status">
          <span>连接已失效，请在偏好设置 › 微信读书 重新填写密钥。</span>
          <button type="button" className="rw-btn" onClick={onOpenSettings}>
            打开偏好设置
          </button>
        </div>
      )
    }
    if (view.status.kind === 'schema') {
      return (
        <div className="rw-notice" role="status">
          {view.data
            ? '微信读书返回的数据和预期不同，已保留上次的数据。可能需要更新 mote。'
            : '微信读书返回的数据和预期不同，可能需要更新 mote。'}
        </div>
      )
    }
    return (
      <div className="rw-notice" role="status">
        {view.status.message || '微信读书返回了错误'}
        {view.data ? '，已保留上次的数据。' : '。'}
      </div>
    )
  })()

  const reading = (data?.books ?? []).filter((book) => !book.finishReading).slice(0, 4)

  return (
    <div className="rw-app">
      <header className="rw-titlebar">
        <div className="rw-titlebar-title">微信读书</div>
        <div className="rw-titlebar-actions">
          <button
            type="button"
            className="rw-icon-btn"
            title="刷新"
            aria-label="刷新"
            disabled={!view?.hasKey || view.refreshing}
            onClick={refresh}
          >
            <RefreshCw
              size={15}
              strokeWidth={1.7}
              className={view?.refreshing ? 'is-spinning' : undefined}
            />
          </button>
          <button
            type="button"
            className="rw-icon-btn"
            title="偏好设置 › 微信读书（⌘,）"
            aria-label="微信读书设置"
            onClick={onOpenSettings}
          >
            <Settings size={15} strokeWidth={1.7} />
          </button>
        </div>
      </header>

      <div className="rw-body">
        <aside className="rw-side">
          <div className="rw-brand">
            <span className="rw-seal" aria-hidden="true">
              读
            </span>
            <div>
              <h1>微信读书</h1>
              <p>只读 · 个人数据</p>
            </div>
          </div>

          <nav className="rw-nav" aria-label="阅读数据栏目">
            <button
              type="button"
              className={tab === 'overview' && !bookId ? 'active' : ''}
              aria-current={tab === 'overview' && !bookId ? 'page' : undefined}
              onClick={() => go('overview')}
            >
              <BookOpen size={15} strokeWidth={1.6} />
              概览
            </button>
            <button
              type="button"
              className={tab === 'shelf' && !bookId ? 'active' : ''}
              aria-current={tab === 'shelf' && !bookId ? 'page' : undefined}
              onClick={() => go('shelf')}
            >
              <Library size={15} strokeWidth={1.6} />
              书架
            </button>
            <button
              type="button"
              className={tab === 'notes' && !bookId ? 'active' : ''}
              aria-current={tab === 'notes' && !bookId ? 'page' : undefined}
              onClick={() => go('notes')}
            >
              <NotebookPen size={15} strokeWidth={1.6} />
              笔记
            </button>
          </nav>

          {view?.hasKey && reading.length > 0 && (
            <section className="rw-now" aria-label="正在读">
              <h2>正在读</h2>
              {reading.map((book) => (
                <button
                  key={book.bookId}
                  type="button"
                  className={`rw-now-item ${bookId === book.bookId ? 'is-open' : ''}`}
                  onClick={() => openBook(book.bookId)}
                >
                  <Cover title={book.title} author={book.author} id={book.bookId} size="mini" />
                  <span className="rw-now-main">
                    <span className="rw-now-title">{book.title}</span>
                    <span className="rw-now-pct">
                      {book.progress !== undefined ? `${book.progress}%` : '在读'}
                    </span>
                  </span>
                </button>
              ))}
            </section>
          )}

          <div className="rw-side-foot">
            <div className="rw-status">
              <span className={`rw-dot ${status.kind}`} aria-hidden="true" />
              <div>
                <strong>{status.title}</strong>
                <span>{status.sub}</span>
              </div>
            </div>
            <p>不把阅读数据写进笔记库</p>
          </div>
        </aside>

        <main className="rw-main">
          {notice && <div className="rw-notice-slot">{notice}</div>}
          <div className="rw-content">
            {!view ? (
              <div className="rw-empty">正在打开…</div>
            ) : !view.hasKey ? (
              <ConnectPage onOpenPrefs={onOpenSettings} />
            ) : bookId ? (
              <BookDetail
                bookId={bookId}
                detail={detail}
                loading={detailLoading}
                error={detailError}
                book={data?.books.find((b) => b.bookId === bookId)}
                onBack={closeBook}
              />
            ) : !data ? (
              <div className="rw-empty">
                {view.refreshing ? '正在读取微信读书…' : '还没有读到阅读数据。点右上角的刷新再试。'}
              </div>
            ) : tab === 'overview' ? (
              <Overview
                data={data}
                view={view}
                period={period}
                onPeriod={setPeriod}
                onOpenBook={openBook}
                onGoNotes={() => go('notes')}
              />
            ) : tab === 'shelf' ? (
              <Shelf
                data={data}
                filter={shelfFilter}
                onFilter={setShelfFilter}
                onOpenBook={openBook}
              />
            ) : (
              <Notes
                data={data}
                view={view}
                filter={noteFilter}
                onFilter={setNoteFilter}
                onOpenBook={openBook}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  )
}

function ConnectPage({ onOpenPrefs }: { onOpenPrefs: () => void }): React.JSX.Element {
  return (
    <div className="rw-connect">
      <span className="rw-connect-mark" aria-hidden="true">
        读
      </span>
      <h2>连接微信读书</h2>
      <p className="rw-lead">填上你的微信读书密钥，这里就会显示你的阅读统计、书架、划线和想法。</p>
      <ol className="rw-steps">
        <li>
          <span className="n">1</span>
          <span>
            打开{' '}
            <a
              href="https://weread.qq.com/r/weread-skills"
              onClick={(event) => {
                event.preventDefault()
                void window.mote.openExternal('https://weread.qq.com/r/weread-skills')
              }}
            >
              weread.qq.com/r/weread-skills
            </a>{' '}
            并登录，在你的微信读书账号信息里取得密钥。
          </span>
        </li>
        <li>
          <span className="n">2</span>
          <span>
            密钥以 <code>wrk-</code> 开头，复制它。
          </span>
        </li>
        <li>
          <span className="n">3</span>
          <span>打开偏好设置 › 微信读书，填入并保存。</span>
        </li>
      </ol>
      <button type="button" className="rw-btn primary" onClick={onOpenPrefs}>
        打开偏好设置
      </button>
      <ul className="rw-privacy">
        <li>只读取个人阅读数据：阅读统计、书架与进度、划线、想法。</li>
        <li>不调用导入书架、搜索和推荐、好友动态；不加载封面图。</li>
        <li>密钥只由主进程持有，这个窗口读不到；阅读缓存也不写进笔记库。</li>
      </ul>
    </div>
  )
}

function PeriodTabs({
  value,
  onChange
}: {
  value: WeReadPeriod
  onChange: (period: WeReadPeriod) => void
}): React.JSX.Element {
  return (
    <div className="rw-seg" role="group" aria-label="统计周期">
      {PERIODS.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={value === item.id}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

function Overview({
  data,
  view,
  period,
  onPeriod,
  onOpenBook,
  onGoNotes
}: {
  data: WeReadData
  view: WeReadView
  period: WeReadPeriod
  onPeriod: (period: WeReadPeriod) => void
  onOpenBook: (bookId: string) => void
  onGoNotes: () => void
}): React.JSX.Element {
  const stats = data.stats[period]
  const periodLabel = PERIODS.find((p) => p.id === period)?.label ?? ''
  const books = data.books
  const recentThoughts = Object.values(view.details)
    .flatMap((detail) =>
      detail.thoughts.map((thought) => ({
        ...thought,
        bookId: detail.bookId,
        bookTitle: detail.title
      }))
    )
    .sort((a, b) => (b.createTime ?? 0) - (a.createTime ?? 0))
    .slice(0, 4)

  return (
    <div className="rw-view">
      <header className="rw-view-head">
        <div>
          <h2>概览</h2>
          {stats && periodRange(period, stats) && (
            <p className="rw-view-sub">{periodRange(period, stats)}</p>
          )}
        </div>
        <PeriodTabs value={period} onChange={onPeriod} />
      </header>

      {!stats ? (
        <p className="rw-empty-inline">这个周期还没有阅读数据。</p>
      ) : (
        <>
          <section className="rw-hero" aria-label="阅读概况">
            <div className="rw-hero-main">
              <span className="rw-label">阅读时长 · {periodLabel}</span>
              <strong>{duration(stats.totalReadTime)}</strong>
              {stats.compare !== undefined && (
                <span className="rw-compare">
                  较上期 {stats.compare >= 0 ? '↑' : '↓'}{' '}
                  {Math.round(Math.abs(stats.compare) * 100)}%
                </span>
              )}
            </div>
            <div>
              <span className="rw-label">阅读天数</span>
              <strong className="rw-mid">
                {stats.readDays !== undefined ? `${stats.readDays} 天` : '—'}
              </strong>
            </div>
            <div>
              <span className="rw-label">自然日均</span>
              <strong className="rw-mid">{duration(stats.dayAverageReadTime)}</strong>
            </div>
          </section>

          <section className="rw-section" aria-label="每天读了多久">
            <h3>每天读了多久</h3>
            <ReadingBars stats={stats} period={period} />
          </section>

          <div className="rw-two-col">
            <section className="rw-section" aria-label="读得最多">
              <h3>读得最多</h3>
              <LongestList stats={stats} books={books} onOpenBook={onOpenBook} />
            </section>
            <section className="rw-section" aria-label="偏好分类">
              <h3>
                偏好分类 <span className="rw-th">按阅读时长</span>
              </h3>
              <CategoryList stats={stats} />
            </section>
          </div>

          <section className="rw-section" aria-label="最近想法">
            <div className="rw-section-head">
              <h3>最近想法</h3>
              <button type="button" className="rw-link" onClick={onGoNotes}>
                全部笔记 ›
              </button>
            </div>
            {recentThoughts.length === 0 ? (
              <p className="rw-muted-line">打开一本书，查看它的划线和想法。</p>
            ) : (
              <div className="rw-thought-grid">
                {recentThoughts.map((thought) => (
                  <button
                    key={`${thought.bookId}-${thought.reviewId}`}
                    type="button"
                    className="rw-thought-card"
                    onClick={() => onOpenBook(thought.bookId)}
                  >
                    <span className="rw-thought-book">{thought.bookTitle}</span>
                    {thought.abstract && <span className="rw-thought-abs">{thought.abstract}</span>}
                    <span className="rw-thought-text">{thought.content}</span>
                    <span className="rw-thought-date">{formatDay(thought.createTime)}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}

function ReadingBars({
  stats,
  period
}: {
  stats: WeReadStats
  period: WeReadPeriod
}): React.JSX.Element {
  const bars = stats.bars
  const max = Math.max(0, ...bars.map((b) => b.seconds))
  if (bars.length === 0) return <p className="rw-muted-line">这个周期还没有每天阅读的记录。</p>
  const peak = max > 0 ? bars.findIndex((b) => b.seconds === max) : -1
  return (
    <>
      <div className="rw-chart-scroll">
        <div className="rw-chart" style={{ minWidth: `${Math.min(760, bars.length * 34)}px` }}>
          {bars.map((bar, index) => {
            const label = barLabel(bar.at, period)
            const height =
              max > 0 ? Math.max(bar.seconds > 0 ? 2 : 0, Math.round((bar.seconds / max) * 100)) : 0
            const tip = `${label.full} · ${duration(bar.seconds)}`
            return (
              <div key={bar.at} className="rw-bar-slot" tabIndex={0} role="img" aria-label={tip}>
                <div className="rw-bar-area">
                  <span className="rw-bar-tip" aria-hidden="true">
                    {tip}
                  </span>
                  {index === peak && (
                    <span className="rw-bar-peak" style={{ bottom: `calc(${height}% + 4px)` }}>
                      {shortDuration(bar.seconds)}
                    </span>
                  )}
                  {height > 0 && <span className="rw-bar" style={{ height: `${height}%` }} />}
                </div>
                <span className="rw-bar-x">{label.short}</span>
              </div>
            )
          })}
        </div>
      </div>
      <details className="rw-table">
        <summary>查看数据表</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">时间</th>
              <th scope="col">阅读时长</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((bar) => (
              <tr key={bar.at}>
                <td>{barLabel(bar.at, period).full}</td>
                <td>{duration(bar.seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  )
}

function LongestList({
  stats,
  books,
  onOpenBook
}: {
  stats: WeReadStats
  books: WeReadBook[]
  onOpenBook: (bookId: string) => void
}): React.JSX.Element {
  if (stats.longest.length === 0)
    return <p className="rw-muted-line">这个周期还没有读得最多的书。</p>
  const max = Math.max(1, ...stats.longest.map((entry) => entry.seconds))
  return (
    <ol className="rw-rank">
      {stats.longest.slice(0, 6).map((entry, index) => {
        const book = entry.bookId ? books.find((b) => b.bookId === entry.bookId) : undefined
        const body = (
          <>
            <span className="rw-rank-no">{index + 1}</span>
            {book ? (
              <Cover title={book.title} author={book.author} id={book.bookId} size="mini" />
            ) : (
              <span className="rw-cover mini blank" aria-hidden="true" />
            )}
            <span className="rw-rank-main">
              <span className="rw-rank-title">{entry.title}</span>
              {entry.author && <span className="rw-rank-author">{entry.author}</span>}
              <span className="rw-meter">
                <i style={{ width: `${Math.round((entry.seconds / max) * 100)}%` }} />
              </span>
            </span>
            <span className="rw-rank-time">{shortDuration(entry.seconds)}</span>
          </>
        )
        return (
          <li key={`${entry.bookId ?? entry.albumId ?? entry.title}-${index}`}>
            {entry.bookId ? (
              <button
                type="button"
                className="rw-rank-row"
                onClick={() => onOpenBook(entry.bookId!)}
              >
                {body}
              </button>
            ) : (
              <div className="rw-rank-row is-static">{body}</div>
            )}
          </li>
        )
      })}
    </ol>
  )
}

function CategoryList({ stats }: { stats: WeReadStats }): React.JSX.Element {
  if (stats.categories.length === 0)
    return <p className="rw-muted-line">这个周期还没有偏好分类。</p>
  const maxSeconds = Math.max(0, ...stats.categories.map((c) => c.seconds ?? 0))
  return (
    <ul className="rw-cats">
      {stats.categories.slice(0, 6).map((category) => {
        const ratio =
          category.ratio !== undefined
            ? category.ratio
            : maxSeconds > 0
              ? (category.seconds ?? 0) / maxSeconds
              : 0
        return (
          <li key={category.title}>
            <span className="rw-cat-name">{category.title}</span>
            <span className="rw-meter">
              <i style={{ width: `${Math.round(Math.min(1, Math.max(0, ratio)) * 100)}%` }} />
            </span>
            <span className="rw-cat-val">
              {category.ratio !== undefined
                ? `${Math.round(category.ratio * 100)}%`
                : duration(category.seconds)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function Shelf({
  data,
  filter,
  onFilter,
  onOpenBook
}: {
  data: WeReadData
  filter: ShelfFilter
  onFilter: (filter: ShelfFilter) => void
  onOpenBook: (bookId: string) => void
}): React.JSX.Element {
  const books = data.books.filter((book) => {
    if (filter === 'reading') return !book.finishReading
    if (filter === 'done') return book.finishReading
    return true
  })
  const filters: { id: ShelfFilter; label: string }[] = [
    { id: 'all', label: '全部' },
    { id: 'reading', label: '在读' },
    { id: 'done', label: '读完' }
  ]
  return (
    <div className="rw-view">
      <header className="rw-view-head">
        <div>
          <h2>书架</h2>
          <p className="rw-view-sub">
            {data.books.length} 本电子书
            {data.albums.length > 0 ? ` · ${data.albums.length} 个有声专辑` : ''}
          </p>
        </div>
        <div className="rw-seg" role="group" aria-label="书架筛选">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => onFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      {books.length === 0 ? (
        <p className="rw-empty-inline">
          {data.books.length === 0 ? '书架还是空的。' : '这个筛选下没有书。'}
        </p>
      ) : (
        <div className="rw-shelf-grid">
          {books.map((book) => (
            <button
              key={book.bookId}
              type="button"
              className="rw-book"
              onClick={() => onOpenBook(book.bookId)}
            >
              <Cover title={book.title} author={book.author} id={book.bookId} />
              <span className="rw-book-title">{book.title}</span>
              <span className="rw-book-author">{book.author ?? '未知作者'}</span>
              <span className="rw-book-progress">
                <span className="rw-meter">
                  <i
                    style={{
                      width: `${Math.min(100, Math.max(0, book.progress ?? 0))}%`
                    }}
                  />
                </span>
                <span>{book.progress !== undefined ? `${book.progress}%` : '—'}</span>
              </span>
              <span className="rw-book-meta">
                {book.noteCount} 划线 · {book.reviewCount} 想法
                {book.bookmarkCount > 0 ? ` · ${book.bookmarkCount} 书签` : ''}
              </span>
            </button>
          ))}
        </div>
      )}

      {data.albums.length > 0 && (
        <section className="rw-section" aria-label="有声专辑">
          <h3>有声专辑</h3>
          <ul className="rw-albums">
            {data.albums.map((album: WeReadAlbum) => (
              <li key={album.albumId}>
                <span className="rw-album-name">{album.name}</span>
                <span className="rw-album-meta">
                  {[
                    album.authorName,
                    album.trackCount ? `${album.trackCount} 集` : '',
                    album.finishStatus
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function Notes({
  data,
  view,
  filter,
  onFilter,
  onOpenBook
}: {
  data: WeReadData
  view: WeReadView
  filter: NoteFilter
  onFilter: (filter: NoteFilter) => void
  onOpenBook: (bookId: string) => void
}): React.JSX.Element {
  const withNotes = data.books
    .filter((book) => {
      if (filter === 'thought') return book.reviewCount > 0
      if (filter === 'note') return book.noteCount > 0
      return book.noteCount + book.reviewCount + book.bookmarkCount > 0
    })
    .sort((a, b) => (b.sort ?? b.readUpdateTime ?? 0) - (a.sort ?? a.readUpdateTime ?? 0))
  const filters: { id: NoteFilter; label: string }[] = [
    { id: 'all', label: '全部' },
    { id: 'thought', label: '想法' },
    { id: 'note', label: '划线' }
  ]
  return (
    <div className="rw-view">
      <header className="rw-view-head">
        <div>
          <h2>笔记</h2>
          <p className="rw-view-sub">单本书的划线和想法在打开时才读取。</p>
        </div>
        <div className="rw-seg" role="group" aria-label="笔记筛选">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => onFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      {withNotes.length === 0 ? (
        <p className="rw-empty-inline">还没有带笔记的书。</p>
      ) : (
        <div className="rw-note-list">
          {withNotes.map((book) => {
            const detail = view.details[book.bookId]
            const highlights = (detail?.highlights ?? []).map((highlight) => ({
              kind: 'note' as const,
              at: highlight.createTime ?? 0,
              highlight
            }))
            const thoughts = (detail?.thoughts ?? []).map((thought) => ({
              kind: 'thought' as const,
              at: thought.createTime ?? 0,
              thought
            }))
            const items = [...highlights, ...thoughts]
              .filter((item) =>
                filter === 'all' ? true : item.kind === (filter === 'thought' ? 'thought' : 'note')
              )
              .sort((a, b) => b.at - a.at)
              .slice(0, 3)
            return (
              <article className="rw-note-book" key={book.bookId}>
                <button
                  type="button"
                  className="rw-note-head"
                  onClick={() => onOpenBook(book.bookId)}
                >
                  <Cover title={book.title} author={book.author} id={book.bookId} size="mini" />
                  <span className="rw-note-head-main">
                    <span className="rw-note-title">{book.title}</span>
                    <span className="rw-note-counts">
                      想法 {book.reviewCount} · 划线 {book.noteCount} · 书签 {book.bookmarkCount}
                    </span>
                  </span>
                  <span className="rw-note-arrow" aria-hidden="true">
                    ›
                  </span>
                </button>
                {items.length === 0 ? (
                  <p className="rw-note-preview muted">
                    {detail ? '这本书在这个筛选下没有内容。' : '点开这本书，读取它的划线和想法。'}
                  </p>
                ) : (
                  <ul className="rw-note-items">
                    {items.map((item) =>
                      item.kind === 'note' ? (
                        <li key={`h-${item.highlight.bookmarkId}`}>
                          <span className="rw-note-tag">划线</span>
                          <span className="rw-note-text">{item.highlight.text}</span>
                        </li>
                      ) : (
                        <li key={`t-${item.thought.reviewId}`}>
                          <span className="rw-note-tag thought">想法</span>
                          <span className="rw-note-text">{item.thought.content}</span>
                        </li>
                      )
                    )}
                  </ul>
                )}
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}

type DetailEntry =
  | { kind: 'note'; at: number; key: string; highlight: WeReadBookDetail['highlights'][number] }
  | { kind: 'thought'; at: number; key: string; thought: WeReadThought }

function groupDetail(detail: WeReadBookDetail): { title: string; entries: DetailEntry[] }[] {
  const chapterTitles = new Map<number, string>()
  for (const chapter of detail.chapters) chapterTitles.set(chapter.chapterUid, chapter.title)
  const groups = new Map<string, { title: string; order: number; entries: DetailEntry[] }>()
  const ensure = (key: string, title: string, order: number): void => {
    if (!groups.has(key)) groups.set(key, { title, order, entries: [] })
  }
  detail.chapters.forEach((chapter, index) => {
    if (chapter.title) ensure(`c:${chapter.chapterUid}`, chapter.title, index)
  })
  for (const highlight of detail.highlights) {
    const key =
      highlight.chapterUid !== undefined
        ? `c:${highlight.chapterUid}`
        : highlight.chapterTitle
          ? `t:${highlight.chapterTitle}`
          : 'other'
    const title =
      highlight.chapterTitle ?? chapterTitles.get(highlight.chapterUid ?? -1) ?? '未分章'
    ensure(key, title, key === 'other' ? 100000 : 50000)
    groups.get(key)!.entries.push({
      kind: 'note',
      at: highlight.createTime ?? 0,
      key: `h:${highlight.bookmarkId}`,
      highlight
    })
  }
  for (const thought of detail.thoughts) {
    const chapterTitle = thought.chapterTitle ?? chapterTitles.get(thought.chapterUid ?? -1)
    const key = chapterTitle
      ? thought.chapterUid !== undefined
        ? `c:${thought.chapterUid}`
        : `t:${chapterTitle}`
      : thought.abstract || thought.range
        ? 'other'
        : 'book'
    const title = chapterTitle ?? (key === 'other' ? '其他想法' : '整本书评')
    ensure(key, title, key === 'book' ? 200000 : key === 'other' ? 100000 : 50000)
    groups.get(key)!.entries.push({
      kind: 'thought',
      at: thought.createTime ?? 0,
      key: `t:${thought.reviewId}`,
      thought
    })
  }
  return [...groups.values()]
    .filter((group) => group.entries.length > 0)
    .sort((a, b) => a.order - b.order)
    .map((group) => ({
      title: group.title,
      entries: group.entries.sort((a, b) => a.at - b.at)
    }))
}

function BookDetail({
  bookId,
  detail,
  loading,
  error,
  book,
  onBack
}: {
  bookId: string
  detail: WeReadBookDetail | null
  loading: boolean
  error: string
  book?: WeReadBook
  onBack: () => void
}): React.JSX.Element {
  const title = detail?.title ?? book?.title ?? '这本书'
  const author = detail?.author ?? book?.author
  const counts = detail?.counts ?? {
    noteCount: book?.noteCount ?? 0,
    reviewCount: book?.reviewCount ?? 0,
    bookmarkCount: book?.bookmarkCount ?? 0
  }
  const progress = detail?.progress ?? book?.progress
  const groups = detail ? groupDetail(detail) : []

  return (
    <div className="rw-view rw-detail">
      <button type="button" className="rw-back" onClick={onBack}>
        <ChevronLeft size={15} strokeWidth={1.7} />
        返回
      </button>

      {error && (
        <div className="rw-notice" role="status">
          {error}
        </div>
      )}

      <header className="rw-detail-head">
        <Cover title={title} author={author} id={bookId} size="large" />
        <div className="rw-detail-meta">
          <h2>{title}</h2>
          <p className="rw-detail-author">
            {[author, detail?.category ?? book?.category, detail?.publisher]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="rw-detail-stats">
            <div>
              <span className="rw-label">阅读进度</span>
              <strong>{progress !== undefined ? `${progress}%` : '—'}</strong>
            </div>
            <div>
              <span className="rw-label">累计阅读</span>
              <strong>{duration(detail?.recordReadingTime ?? detail?.readingTime)}</strong>
            </div>
            {detail?.readingDays !== undefined && (
              <div>
                <span className="rw-label">阅读天数</span>
                <strong>{detail.readingDays} 天</strong>
              </div>
            )}
          </div>
          <p className="rw-detail-counts">
            想法 {counts.reviewCount} · 划线 {counts.noteCount} · 书签 {counts.bookmarkCount}
            <span>（书签只有数量，没有内容）</span>
          </p>
          {detail?.intro && <p className="rw-intro">{detail.intro}</p>}
        </div>
      </header>

      {loading && !detail && <p className="rw-empty-inline">正在读取这本书的划线和想法…</p>}

      {detail && groups.length === 0 && <p className="rw-empty-inline">这本书还没有划线或想法。</p>}

      {groups.map((group) => (
        <section key={group.title} className="rw-chapter" aria-label={group.title}>
          <h3>{group.title}</h3>
          <ol className="rw-chapter-items">
            {group.entries.map((entry) =>
              entry.kind === 'note' ? (
                <li key={entry.key} className="rw-entry">
                  <blockquote>{entry.highlight.text}</blockquote>
                  <time>{formatDay(entry.highlight.createTime)}</time>
                </li>
              ) : (
                <li key={entry.key} className="rw-entry rw-entry-thought">
                  {entry.thought.abstract && <blockquote>{entry.thought.abstract}</blockquote>}
                  <p>{entry.thought.content}</p>
                  <span className="rw-entry-meta">
                    {entry.thought.star !== undefined && entry.thought.star > 0 && (
                      <span aria-label={`${entry.thought.star} 星`}>
                        {'★'.repeat(entry.thought.star)}
                      </span>
                    )}
                    <time>{formatDay(entry.thought.createTime)}</time>
                  </span>
                </li>
              )
            )}
          </ol>
        </section>
      ))}
    </div>
  )
}
