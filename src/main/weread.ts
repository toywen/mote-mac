import type {
  WeReadBookDetail,
  WeReadBookResult,
  WeReadData,
  WeReadErrorKind,
  WeReadPeriod,
  WeReadSettingsView,
  WeReadStatus,
  WeReadStats,
  WeReadView
} from '../core/ipc'
import {
  buildBookDetail,
  classifyGatewayResponse,
  mergeBooks,
  parseBookInfo,
  parseBookmarklist,
  parseChapterInfo,
  parseNotebooks,
  parseProgress,
  parseReadData,
  parseReadInfo,
  parseReviewList,
  parseShelf,
  parseUser,
  WeReadSchemaError,
  WEREAD_DEFAULT_GATEWAY,
  WEREAD_KEY_PREFIX,
  WEREAD_PERIODS,
  WEREAD_SKILL_VERSION,
  type Json
} from '../core/weread'
import type { AppSettings, WeReadCache } from './appData'

export const WEREAD_REQUEST_TIMEOUT_MS = 15_000
const PAGE_LIMIT = 100
const NOTEBOOK_PAGE_SIZE = 20

export function gatewayUrlOf(
  configured: unknown
): { ok: true; url: string } | { ok: false; error: string } {
  if (configured === undefined) return { ok: true, url: WEREAD_DEFAULT_GATEWAY }
  try {
    const url = new URL(String(configured))
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return { ok: true, url: url.href }
    }
  } catch {
    // Falls through to the message below.
  }
  return { ok: false, error: 'settings.json 里的 weReadGatewayUrl 要以 http:// 或 https:// 开头' }
}

export class WeReadRequestError extends Error {
  kind: WeReadErrorKind

  constructor(kind: WeReadErrorKind, message: string) {
    super(message)
    this.name = 'WeReadRequestError'
    this.kind = kind
  }
}

export type WeReadGatewayOptions = {
  baseUrl: string
  key: string
  fetch?: typeof fetch
  timeoutMs?: number
}

type FetchLike = typeof fetch

// One request to the WeRead gateway. The key stays in this process: it is only put in the
// Authorization header and never in a message, log or the returned error.
export async function gatewayCall(
  apiName: string,
  params: Record<string, unknown>,
  options: WeReadGatewayOptions
): Promise<Json> {
  const send: FetchLike = options.fetch ?? fetch
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs ?? WEREAD_REQUEST_TIMEOUT_MS)
  const networkError = (): WeReadRequestError =>
    new WeReadRequestError('offline', timedOut ? '连接微信读书超时' : '连不上微信读书')
  let response: Response
  try {
    response = await send(options.baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.key}` },
      body: JSON.stringify({
        api_name: apiName,
        skill_version: WEREAD_SKILL_VERSION,
        ...params
      }),
      signal: controller.signal
    })
  } catch {
    clearTimeout(timer)
    throw networkError()
  }
  let body: string
  try {
    body = await response.text()
  } catch {
    clearTimeout(timer)
    throw networkError()
  }
  clearTimeout(timer)
  const outcome = classifyGatewayResponse(response.status, body)
  if (!outcome.ok) throw new WeReadRequestError(outcome.kind, outcome.message)
  return outcome.body
}

function parsed<T>(read: () => T): T {
  try {
    return read()
  } catch (error) {
    if (error instanceof WeReadSchemaError) throw new WeReadRequestError('schema', error.message)
    throw error
  }
}

async function fetchAllPages<T>(
  readPage: (cursor: number | undefined) => Promise<{ items: T[]; next: number | undefined }>
): Promise<T[]> {
  const all: T[] = []
  let cursor: number | undefined
  for (let page = 0; page < PAGE_LIMIT; page++) {
    const result = await readPage(cursor)
    all.push(...result.items)
    if (result.next === undefined || result.next === cursor || result.items.length === 0) break
    cursor = result.next
  }
  return all
}

/** Reads the whole personal reading overview: user, shelf, notebook counts and four periods. */
export async function fetchWeReadData(options: WeReadGatewayOptions): Promise<WeReadData> {
  const call = (apiName: string, params: Record<string, unknown> = {}): Promise<Json> =>
    gatewayCall(apiName, params, options)

  const userBody = await call('/user')
  const user = parsed(() => parseUser(userBody))
  const shelfBody = await call('/shelf/sync')
  const shelf = parsed(() => parseShelf(shelfBody))
  const notebooks = await fetchAllPages(async (lastSort) => {
    const body = await call(
      '/user/notebooks',
      lastSort === undefined
        ? { count: NOTEBOOK_PAGE_SIZE }
        : { count: NOTEBOOK_PAGE_SIZE, lastSort }
    )
    const page = parsed(() => parseNotebooks(body))
    const last = page.books[page.books.length - 1]
    return {
      items: page.books,
      next: page.hasMore ? last?.sort : undefined
    }
  })
  const stats: Partial<Record<WeReadPeriod, WeReadStats>> = {}
  for (const period of WEREAD_PERIODS) {
    const body = await call('/readdata/detail', { mode: period, baseTime: 0 })
    stats[period] = parsed(() => parseReadData(body))
  }
  return { user, books: mergeBooks(shelf.books, notebooks), albums: shelf.albums, stats }
}

export async function fetchWeReadBookDetail(
  options: WeReadGatewayOptions & {
    bookId: string
    counts: { noteCount: number; reviewCount: number; bookmarkCount: number }
  }
): Promise<WeReadBookDetail> {
  const call = (apiName: string, params: Record<string, unknown>): Promise<Json> =>
    gatewayCall(apiName, params, options)
  const { bookId } = options
  const [infoBody, chapterBody, progressBody, readInfoBody, bookmarkBody] = await Promise.all([
    call('/book/info', { bookId }),
    call('/book/chapterinfo', { bookId }),
    call('/book/getprogress', { bookId }),
    call('/book/readinfo', { bookId }),
    call('/book/bookmarklist', { bookId })
  ])
  const info = parsed(() => parseBookInfo(infoBody))
  const chapterInfo = parsed(() => parseChapterInfo(chapterBody))
  const progress = parsed(() => parseProgress(progressBody))
  const readInfo = parsed(() => parseReadInfo(readInfoBody))
  const bookmarks = parsed(() => parseBookmarklist(bookmarkBody))
  const thoughts = await fetchAllPages(async (synckey) => {
    const body = await call(
      '/review/list/mine',
      synckey === undefined
        ? { bookid: bookId, count: NOTEBOOK_PAGE_SIZE }
        : { bookid: bookId, count: NOTEBOOK_PAGE_SIZE, synckey }
    )
    const page = parsed(() => parseReviewList(body))
    return { items: page.thoughts, next: page.hasMore ? page.nextSynckey : undefined }
  })
  return buildBookDetail({
    bookId,
    info,
    chapters: chapterInfo.length ? chapterInfo : bookmarks.chapters,
    progress,
    readInfo,
    highlights: bookmarks.highlights,
    thoughts,
    counts: options.counts,
    now: Date.now()
  })
}

export type WeReadHost = {
  readSettings(): Promise<AppSettings>
  writeSettings(update: Partial<AppSettings>): Promise<void>
  readCache(): Promise<WeReadCache | null>
  writeCache(cache: WeReadCache): Promise<void>
  clearCache(): Promise<void>
  seal(value: string): string
  open(cipher: string): string | null
  fetch?: typeof fetch
  now?: () => number
  onChange?: (view: WeReadView) => void
  onSettingsChange?: (view: WeReadSettingsView) => void
}

/**
 * Owns the key, the cache and every WeRead request in the main process. The windows only see
 * WeReadView and WeReadSettingsView, so the key never crosses IPC.
 */
export class WeReadService {
  private host: WeReadHost
  private status: WeReadStatus = { kind: 'ok' }
  private refreshing = false
  private inflight: Promise<WeReadView> | null = null
  private cache: WeReadCache | null | undefined

  constructor(host: WeReadHost) {
    this.host = host
  }

  private now(): number {
    return this.host.now ? this.host.now() : Date.now()
  }

  private async loadCache(): Promise<WeReadCache | null> {
    if (this.cache === undefined) this.cache = await this.host.readCache()
    return this.cache
  }

  private async resetCache(): Promise<void> {
    this.cache = null
    await this.host.clearCache()
  }

  async settingsView(): Promise<WeReadSettingsView> {
    const settings = await this.host.readSettings()
    return { hasKey: Boolean(settings.weRead?.keyCipher) }
  }

  async view(): Promise<WeReadView> {
    const settings = await this.host.readSettings()
    if (!settings.weRead?.keyCipher) {
      return {
        hasKey: false,
        status: { kind: 'no-key' },
        data: null,
        details: {},
        updatedAt: null,
        refreshing: false
      }
    }
    const cache = await this.loadCache()
    return {
      hasKey: true,
      status: this.status,
      data: cache?.data ?? null,
      details: cache?.books ?? {},
      updatedAt: cache?.data ? (cache.updatedAt ?? null) : null,
      refreshing: this.refreshing
    }
  }

  private async notify(): Promise<void> {
    this.host.onChange?.(await this.view())
  }

  private async notifySettings(): Promise<void> {
    this.host.onSettingsChange?.(await this.settingsView())
  }

  async setKey(raw: string): Promise<WeReadSettingsView> {
    const clean = String(raw ?? '').trim()
    if (!clean) throw new Error('请输入微信读书密钥')
    if (!clean.startsWith(WEREAD_KEY_PREFIX)) {
      throw new Error('微信读书密钥以 wrk- 开头，请检查是否粘全')
    }
    let cipher: string
    try {
      cipher = this.host.seal(clean)
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : '系统钥匙串不可用，无法保存密钥', {
        cause: error
      })
    }
    await this.host.writeSettings({ weRead: { keyCipher: cipher } })
    // A new key may be another account. Drop the old cache and fetch it fresh.
    this.status = { kind: 'ok' }
    await this.resetCache()
    await this.notifySettings()
    await this.notify()
    return { hasKey: true }
  }

  async clearKey(): Promise<WeReadSettingsView> {
    await this.host.writeSettings({ weRead: undefined })
    this.status = { kind: 'ok' }
    await this.resetCache()
    await this.notifySettings()
    await this.notify()
    return { hasKey: false }
  }

  async refresh(): Promise<WeReadView> {
    if (this.inflight) return this.inflight
    this.inflight = this.doRefresh().finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  private async doRefresh(): Promise<WeReadView> {
    this.refreshing = true
    await this.notify()
    try {
      const settings = await this.host.readSettings()
      const cipher = settings.weRead?.keyCipher
      const key = cipher ? this.host.open(cipher) : null
      if (!key) {
        this.status = { kind: 'no-key' }
      } else {
        const base = gatewayUrlOf(settings.weReadGatewayUrl)
        if (!base.ok) {
          this.status = { kind: 'gateway', message: base.error }
        } else {
          const data = await fetchWeReadData({
            baseUrl: base.url,
            key,
            fetch: this.host.fetch,
            timeoutMs: WEREAD_REQUEST_TIMEOUT_MS
          })
          const previous = await this.loadCache()
          const sameAccount =
            !previous?.userVid || !data.user?.userVid || previous.userVid === data.user.userVid
          const next: WeReadCache = {
            version: 1,
            userVid: data.user?.userVid,
            updatedAt: this.now(),
            data,
            books: sameAccount ? (previous?.books ?? {}) : {}
          }
          await this.host.writeCache(next)
          this.cache = next
          this.status = { kind: 'ok' }
        }
      }
    } catch (error) {
      if (error instanceof WeReadRequestError) {
        this.status = { kind: error.kind, message: error.message }
      } else {
        this.status = {
          kind: 'gateway',
          message: error instanceof Error ? error.message : '刷新微信读书数据失败'
        }
      }
    }
    this.refreshing = false
    await this.notify()
    return this.view()
  }

  async bookDetail(bookId: string): Promise<WeReadBookResult> {
    const settings = await this.host.readSettings()
    const cipher = settings.weRead?.keyCipher
    const key = cipher ? this.host.open(cipher) : null
    if (!key) return { ok: false, kind: 'no-key' }
    const base = gatewayUrlOf(settings.weReadGatewayUrl)
    if (!base.ok) return { ok: false, kind: 'gateway', message: base.error }
    try {
      const cache = await this.loadCache()
      const known = cache?.data?.books.find((book) => book.bookId === bookId)
      const detail = await fetchWeReadBookDetail({
        baseUrl: base.url,
        key,
        fetch: this.host.fetch,
        timeoutMs: WEREAD_REQUEST_TIMEOUT_MS,
        bookId,
        counts: known
          ? {
              noteCount: known.noteCount,
              reviewCount: known.reviewCount,
              bookmarkCount: known.bookmarkCount
            }
          : { noteCount: 0, reviewCount: 0, bookmarkCount: 0 }
      })
      const nextCache: WeReadCache = cache
        ? { ...cache, books: { ...cache.books, [bookId]: detail } }
        : { version: 1, books: { [bookId]: detail } }
      await this.host.writeCache(nextCache)
      this.cache = nextCache
      return { ok: true, detail }
    } catch (error) {
      if (error instanceof WeReadRequestError) {
        return { ok: false, kind: error.kind, message: error.message }
      }
      return {
        ok: false,
        kind: 'gateway',
        message: error instanceof Error ? error.message : '读取这本书失败'
      }
    }
  }
}
