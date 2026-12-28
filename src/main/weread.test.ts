// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { AppSettings, WeReadCache } from './appData.ts'
import {
  fetchWeReadData,
  gatewayCall,
  gatewayUrlOf,
  WeReadRequestError,
  WeReadService
} from './weread.ts'
import type { WeReadHost } from './weread.ts'

type Handler = (body: Record<string, unknown>) => Response | Promise<Response>

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json;charset=utf-8' }
  })
}

function gateway(handler: Handler): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    return handler(body)
  }) as typeof fetch
}

const sampleHandler =
  (calls: Record<string, unknown>[]): Handler =>
  (body) => {
    calls.push(body)
    switch (body.api_name) {
      case '/user':
        return json({ errcode: 0, userVid: 'u1', name: '我', signature: '读书' })
      case '/shelf/sync':
        return json({
          errcode: 0,
          books: [{ bookId: 'b1', title: '置身事内', author: '兰小欢', readUpdateTime: 100 }],
          albums: []
        })
      case '/user/notebooks':
        if (body.lastSort === undefined)
          return json({
            errcode: 0,
            hasMore: 1,
            books: [
              {
                bookId: 'b1',
                book: { title: '置身事内', author: '兰小欢' },
                reviewCount: 4,
                noteCount: 38,
                bookmarkCount: 2,
                readingProgress: 68,
                sort: 50
              }
            ]
          })
        return json({
          errcode: 0,
          hasMore: 0,
          books: [
            {
              bookId: 'b2',
              book: { title: '深度工作' },
              reviewCount: 1,
              noteCount: 2,
              bookmarkCount: 0,
              sort: 40
            }
          ]
        })
      case '/readdata/detail':
        return json({
          errcode: 0,
          totalReadTime: 3600,
          readDays: 5,
          dayAverageReadTime: 300,
          readTimes: { '1700000000': 120 }
        })
      default:
        return json({ errcode: -9999, errmsg: '没有这个接口' })
    }
  }

describe('gatewayCall', () => {
  it('posts flat params with the skill version and bearer key', async () => {
    let seen: { url: string; init?: RequestInit } = { url: '' }
    const send = (async (url: string | URL | Request, init?: RequestInit) => {
      seen = { url: String(url), init }
      return json({ errcode: 0, ok: true })
    }) as typeof fetch
    await gatewayCall(
      '/user/notebooks',
      { count: 20, lastSort: 9 },
      {
        baseUrl: 'https://example.test/gateway',
        key: 'wrk-secret',
        fetch: send
      }
    )
    expect(seen.url).toBe('https://example.test/gateway')
    expect(seen.init?.method).toBe('POST')
    expect(seen.init?.headers).toMatchObject({
      'Content-Type': 'application/json',
      Authorization: 'Bearer wrk-secret'
    })
    expect(JSON.parse(String(seen.init?.body))).toEqual({
      api_name: '/user/notebooks',
      skill_version: '1.0.7',
      count: 20,
      lastSort: 9
    })
  })

  it('classifies auth, gateway, schema and offline errors', async () => {
    const call = (send: typeof fetch): Promise<unknown> =>
      gatewayCall('/user', {}, { baseUrl: 'http://fake', key: 'wrk-secret', fetch: send })
    await expect(
      call(gateway(() => json({ errcode: -2013, errmsg: '鉴权失败' }, 401)))
    ).rejects.toMatchObject({
      kind: 'auth'
    })
    await expect(
      call(gateway(() => json({ errcode: -9999, errmsg: '未知错误' })))
    ).rejects.toMatchObject({
      kind: 'gateway',
      message: '未知错误'
    })
    await expect(
      call(gateway(() => new Response('<html>维护中</html>', { status: 200 })))
    ).rejects.toMatchObject({ kind: 'schema' })
    await expect(call(gateway(() => new Response('oops', { status: 500 })))).rejects.toMatchObject({
      kind: 'schema'
    })
    const reject = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    await expect(call(reject)).rejects.toMatchObject({ kind: 'offline' })
  })

  it('never puts the key in an error message', async () => {
    const reject = (async () => {
      throw new Error('boom')
    }) as typeof fetch
    try {
      await gatewayCall('/user', {}, { baseUrl: 'http://fake', key: 'wrk-secret', fetch: reject })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(WeReadRequestError)
      expect(String(error)).not.toContain('wrk-secret')
    }
  })

  it('accepts only http and https gateway overrides', () => {
    expect(gatewayUrlOf(undefined)).toMatchObject({ ok: true })
    expect(gatewayUrlOf('http://127.0.0.1:9/gateway')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:9/gateway'
    })
    expect(gatewayUrlOf('file:///etc/passwd')).toMatchObject({ ok: false })
  })
})

describe('fetchWeReadData', () => {
  it('walks notebook pages with lastSort and builds the overview', async () => {
    const calls: Record<string, unknown>[] = []
    const data = await fetchWeReadData({
      baseUrl: 'http://fake',
      key: 'wrk-secret',
      fetch: gateway(sampleHandler(calls))
    })
    expect(data.user).toMatchObject({ userVid: 'u1', name: '我' })
    expect(data.books.map((b) => b.bookId)).toEqual(['b1', 'b2'])
    expect(data.books[0]).toMatchObject({
      noteCount: 38,
      reviewCount: 4,
      bookmarkCount: 2,
      progress: 68
    })
    expect(data.stats.weekly?.totalReadTime).toBe(3600)
    expect(Object.keys(data.stats).sort()).toEqual(['annually', 'monthly', 'overall', 'weekly'])
    const notebookCalls = calls.filter((c) => c.api_name === '/user/notebooks')
    expect(notebookCalls).toHaveLength(2)
    expect(notebookCalls[0]).toMatchObject({ count: 20 })
    expect(notebookCalls[1]).toMatchObject({ count: 20, lastSort: 50 })
    for (const call of calls) expect(call.skill_version).toBe('1.0.7')
  })

  it('stops at the first failure instead of returning half the data', async () => {
    const calls: Record<string, unknown>[] = []
    const handler = sampleHandler(calls)
    const send = gateway((body) => {
      if (body.api_name === '/readdata/detail') return json({ errcode: 0, unexpected: true })
      return handler(body)
    })
    await expect(
      fetchWeReadData({ baseUrl: 'http://fake', key: 'wrk-secret', fetch: send })
    ).rejects.toMatchObject({ kind: 'schema' })
  })

  it('pages thoughts by synckey for one book', async () => {
    const { fetchWeReadBookDetail } = await import('./weread.ts')
    const calls: Record<string, unknown>[] = []
    const send = gateway((body) => {
      calls.push(body)
      switch (body.api_name) {
        case '/book/info':
          return json({ bookId: 'b1', title: '置身事内', author: '兰小欢' })
        case '/book/chapterinfo':
          return json({ chapters: [{ chapterUid: 1, chapterIdx: 1, title: '第一章' }] })
        case '/book/getprogress':
          return json({ book: { progress: 42, recordReadingTime: 600 } })
        case '/book/readinfo':
          return json({ readingTime: 900, readDetail: { totalReadDay: 2, data: [] } })
        case '/book/bookmarklist':
          return json({ updated: [{ bookmarkId: 'h1', chapterUid: 1, markText: '划线' }] })
        case '/review/list/mine':
          if (body.synckey === undefined)
            return json({
              reviews: [{ review: { reviewId: 'r1', content: '想法', chapterUid: 1 } }],
              hasMore: 1,
              synckey: 77
            })
          return json({
            reviews: [{ review: { reviewId: 'r2', content: '第二个想法' } }],
            hasMore: 0
          })
        default:
          return json({ errcode: -9999, errmsg: '没有这个接口' })
      }
    })
    const detail = await fetchWeReadBookDetail({
      baseUrl: 'http://fake',
      key: 'wrk-secret',
      fetch: send,
      bookId: 'b1',
      counts: { noteCount: 38, reviewCount: 4, bookmarkCount: 2 }
    })
    expect(detail).toMatchObject({ title: '置身事内', progress: 42, recordReadingTime: 600 })
    expect(detail.highlights[0]).toMatchObject({ text: '划线', chapterTitle: '第一章' })
    expect(detail.thoughts.map((t) => t.content)).toEqual(['想法', '第二个想法'])
    expect(detail.counts).toEqual({ noteCount: 38, reviewCount: 4, bookmarkCount: 2 })
    const reviewCalls = calls.filter((c) => c.api_name === '/review/list/mine')
    expect(reviewCalls[0]).toMatchObject({ bookid: 'b1' })
    expect(reviewCalls[1]).toMatchObject({ bookid: 'b1', synckey: 77 })
  })
})

function makeHost(
  options: { key?: string; fetch?: typeof fetch; cache?: WeReadCache | null } = {}
): {
  host: WeReadHost
  readonly settings: AppSettings
  readonly cache: WeReadCache | null
  readonly cacheClears: number
} {
  let settings: AppSettings = options.key ? { weRead: { keyCipher: options.key } } : {}
  let cache = options.cache ?? null
  let cacheClears = 0
  const host: WeReadHost = {
    readSettings: async () => settings,
    writeSettings: async (update) => {
      settings = { ...settings, ...update }
    },
    readCache: async () => cache,
    writeCache: async (next) => {
      cache = next
    },
    clearCache: async () => {
      cache = null
      cacheClears += 1
    },
    seal: (value) => `sealed:${value}`,
    open: (cipher) => (cipher.startsWith('sealed:') ? cipher.slice(7) : null),
    fetch: options.fetch
  }
  return {
    host,
    get settings() {
      return settings
    },
    get cache() {
      return cache
    },
    get cacheClears() {
      return cacheClears
    }
  }
}

const cachedView = (updatedAt: number): WeReadCache => ({
  version: 1,
  userVid: 'u1',
  updatedAt,
  data: { user: { userVid: 'u1' }, books: [], albums: [], stats: {} },
  books: {}
})

describe('WeReadService', () => {
  it('shows the connect state until a key is saved', async () => {
    const service = new WeReadService(makeHost().host)
    await expect(service.view()).resolves.toMatchObject({
      hasKey: false,
      status: { kind: 'no-key' },
      data: null
    })
    await expect(service.refresh()).resolves.toMatchObject({ hasKey: false })
  })

  it('refreshes, writes the cache and reports ok', async () => {
    const calls: Record<string, unknown>[] = []
    const store = makeHost({ key: 'sealed:wrk-secret', fetch: gateway(sampleHandler(calls)) })
    const service = new WeReadService(store.host)
    const view = await service.refresh()
    expect(view.status).toEqual({ kind: 'ok' })
    expect(view.data?.books).toHaveLength(2)
    expect(view.updatedAt).toEqual(expect.any(Number))
    expect(view.refreshing).toBe(false)
    expect(store.cache?.data?.user?.userVid).toBe('u1')
  })

  it('keeps the last cache and says why when a refresh fails', async () => {
    const cached = cachedView(111)
    const offline = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const service = new WeReadService(
      makeHost({ key: 'sealed:wrk-secret', fetch: offline, cache: cached }).host
    )
    const view = await service.refresh()
    expect(view.status).toMatchObject({ kind: 'offline' })
    expect(view.data).toEqual(cached.data)
    expect(view.updatedAt).toBe(111)
  })

  it('marks a 401 as auth and keeps the cache', async () => {
    const store = makeHost({
      key: 'sealed:wrk-secret',
      fetch: gateway(() => json({ errcode: -2013, errmsg: '鉴权失败' }, 401)),
      cache: cachedView(222)
    })
    const service = new WeReadService(store.host)
    const view = await service.refresh()
    expect(view.status).toMatchObject({ kind: 'auth' })
    expect(view.data).not.toBeNull()
    expect(view.updatedAt).toBe(222)
  })

  it('drops the old cache when a new key is saved, and when the key is removed', async () => {
    const store = makeHost({ key: 'sealed:wrk-old', cache: cachedView(5) })
    const service = new WeReadService(store.host)
    await expect(service.setKey('not-a-key')).rejects.toThrow('wrk-')
    await expect(service.setKey(' wrk-new ')).resolves.toEqual({ hasKey: true })
    expect(store.settings.weRead?.keyCipher).toBe('sealed:wrk-new')
    expect(store.cache).toBeNull()
    expect(store.cacheClears).toBe(1)
    await expect(service.clearKey()).resolves.toEqual({ hasKey: false })
    expect(store.settings.weRead).toBeUndefined()
  })

  it('reads a book on demand and stores it beside the cache', async () => {
    const calls: Record<string, unknown>[] = []
    const cache: WeReadCache = {
      version: 1,
      userVid: 'u1',
      updatedAt: 5,
      data: {
        user: { userVid: 'u1' },
        books: [
          {
            bookId: 'b1',
            title: '置身事内',
            noteCount: 38,
            reviewCount: 4,
            bookmarkCount: 2,
            progress: 68
          }
        ],
        albums: [],
        stats: {}
      },
      books: {}
    }
    const base = sampleHandler(calls)
    const send = gateway((body) => {
      calls.push(body)
      if (body.api_name === '/book/info') return json({ title: '置身事内', author: '兰小欢' })
      if (body.api_name === '/book/chapterinfo') return json({ chapters: [] })
      if (body.api_name === '/book/getprogress')
        return json({ book: { progress: 68, recordReadingTime: 1000 } })
      if (body.api_name === '/book/readinfo') return json({})
      if (body.api_name === '/book/bookmarklist') return json({ updated: [] })
      if (body.api_name === '/review/list/mine') return json({ reviews: [], hasMore: 0 })
      return base(body)
    })
    const store = makeHost({ key: 'sealed:wrk-secret', fetch: send, cache })
    const service = new WeReadService(store.host)
    const result = await service.bookDetail('b1')
    expect(result).toMatchObject({ ok: true, detail: { title: '置身事内', progress: 68 } })
    if (result.ok) expect(result.detail.counts.noteCount).toBe(38)
    expect(store.cache?.books.b1?.title).toBe('置身事内')
    const failed = await new WeReadService(
      makeHost({ key: 'sealed:wrk-secret', fetch: gateway(() => json({}, 500)), cache }).host
    ).bookDetail('b1')
    expect(failed).toMatchObject({ ok: false, kind: 'schema' })
  })
})
