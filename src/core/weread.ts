import type {
  WeReadAlbum,
  WeReadBar,
  WeReadBook,
  WeReadBookDetail,
  WeReadCategory,
  WeReadChapter,
  WeReadErrorKind,
  WeReadHighlight,
  WeReadLongest,
  WeReadPeriod,
  WeReadStat,
  WeReadStats,
  WeReadThought,
  WeReadUser
} from './ipc.ts'

// The gateway rejects requests without this, and a new skill version means the shapes here may
// have changed. Bump it together with the parsers, as ADR 0043 says.
export const WEREAD_SKILL_VERSION = '1.0.7'
export const WEREAD_KEY_PREFIX = 'wrk-'
export const WEREAD_DEFAULT_GATEWAY = 'https://i.weread.qq.com/api/agent/gateway'
export const WEREAD_PERIODS: readonly WeReadPeriod[] = ['weekly', 'monthly', 'annually', 'overall']

export type Json = Record<string, unknown>

export class WeReadSchemaError extends Error {
  constructor(message = '微信读书返回的数据和预期不同') {
    super(message)
    this.name = 'WeReadSchemaError'
  }
}

export function isWeReadAuthCode(code: number): boolean {
  return code === -2010 || code === -2013
}

export type GatewayOutcome =
  { ok: true; body: Json } | { ok: false; kind: WeReadErrorKind; message: string }

// Turns an HTTP status and body into either the JSON object or one of the failure kinds in
// docs/plans/weread-reading.md. Authentication is checked before routing at the gateway, so a 401
// is always "reconnect", whatever the body says.
export function classifyGatewayResponse(status: number, text: string): GatewayOutcome {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    if (status === 401) return { ok: false, kind: 'auth', message: '连接已失效，请重新填写密钥' }
    if (status >= 500)
      return { ok: false, kind: 'schema', message: '微信读书服务出错，接口可能需要更新 mote' }
    return { ok: false, kind: 'schema', message: '微信读书返回的不是预期数据，可能需要更新 mote' }
  }
  const body = record(parsed)
  if (!body) return { ok: false, kind: 'schema', message: '微信读书返回的数据和预期不同' }
  const errcode = finite(body.errcode)
  const errmsg = typeof body.errmsg === 'string' ? body.errmsg : ''
  if (errcode !== undefined && errcode !== 0) {
    if (isWeReadAuthCode(errcode) || status === 401) {
      return { ok: false, kind: 'auth', message: errmsg || '连接已失效，请重新填写密钥' }
    }
    return {
      ok: false,
      kind: 'gateway',
      message: errmsg || `微信读书返回错误（${errcode}）`
    }
  }
  if (status === 401)
    return { ok: false, kind: 'auth', message: errmsg || '连接已失效，请重新填写密钥' }
  if (status >= 500)
    return { ok: false, kind: 'schema', message: '微信读书服务出错，接口可能需要更新 mote' }
  if (status < 200 || status >= 300) {
    return { ok: false, kind: 'gateway', message: errmsg || `微信读书返回 ${status}` }
  }
  return { ok: true, body }
}

function record(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
}

function array(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null
}

function finite(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value)))
    return Number(value)
  return undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function id(value: unknown): string | undefined {
  if (typeof value === 'string' && value) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function flag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  return undefined
}

function requiredArray(body: Json, key: string): unknown[] {
  const list = array(body[key])
  if (!list) throw new WeReadSchemaError()
  return list
}

// Millisecond epoch from a readTimes key or readDate. The docs call these Unix timestamps
// without saying whether they are seconds or milliseconds; both are accepted.
function msFromTimestamp(value: unknown): number | undefined {
  const n = finite(value)
  if (n !== undefined) {
    if (n <= 0) return undefined
    return n > 1e12 ? n : n * 1000
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

export function parseUser(body: Json): WeReadUser {
  const userVid = id(body.userVid)
  const name = text(body.name)
  if (!userVid && !name) throw new WeReadSchemaError()
  return { userVid, name, signature: text(body.signature) }
}

export type ShelfParse = { books: WeReadBook[]; albums: WeReadAlbum[] }

export function parseShelf(body: Json): ShelfParse {
  const rawBooks = requiredArray(body, 'books')
  const rawAlbums = array(body.albums) ?? []
  const books: WeReadBook[] = []
  for (const item of rawBooks) {
    const b = record(item)
    if (!b) continue
    const bookId = id(b.bookId)
    if (!bookId) continue
    const finish = flag(b.finishReading)
    books.push({
      bookId,
      title: text(b.title) ?? '',
      author: text(b.author),
      category: text(b.category),
      finishReading: finish,
      readUpdateTime: finite(b.readUpdateTime),
      secret: flag(b.secret),
      isTop: flag(b.isTop),
      noteCount: 0,
      reviewCount: 0,
      bookmarkCount: 0
    })
  }
  const albums: WeReadAlbum[] = []
  for (const item of rawAlbums) {
    const entry = record(item)
    const info = record(entry?.albumInfo)
    if (!entry || !info) continue
    const albumId = id(info.albumId)
    if (!albumId) continue
    const extra = record(entry.albumInfoExtra)
    albums.push({
      albumId,
      name: text(info.name) ?? '',
      authorName: text(info.authorName),
      trackCount: finite(info.trackCount),
      finished: flag(info.finish),
      finishStatus: text(info.finishStatus),
      secret: flag(extra?.secret),
      lastListenAt: finite(extra?.lectureReadUpdateTime)
    })
  }
  return { books, albums }
}

export function parseNotebooks(body: Json): { books: WeReadBook[]; hasMore: boolean } {
  const rawBooks = requiredArray(body, 'books')
  const books: WeReadBook[] = []
  for (const item of rawBooks) {
    const entry = record(item)
    if (!entry) continue
    const info = record(entry.book) ?? {}
    const bookId = id(entry.bookId) ?? id(info.bookId)
    if (!bookId) continue
    books.push({
      bookId,
      title: text(info.title) ?? text(entry.title) ?? '',
      author: text(info.author) ?? text(entry.author),
      category: text(info.category) ?? text(entry.category),
      noteCount: finite(entry.noteCount) ?? 0,
      reviewCount: finite(entry.reviewCount) ?? 0,
      bookmarkCount: finite(entry.bookmarkCount) ?? 0,
      progress: finite(entry.readingProgress),
      markedStatus: finite(entry.markedStatus),
      sort: finite(entry.sort)
    })
  }
  return { books, hasMore: flag(body.hasMore) === true || body.hasMore === '1' }
}

// One overview book per bookId: the shelf decides which books exist, the notebook overview adds
// the counts and reading progress. A notebook book no longer on the shelf is still kept so its
// highlights remain reachable.
export function mergeBooks(shelf: WeReadBook[], notebooks: WeReadBook[]): WeReadBook[] {
  const byId = new Map<string, WeReadBook>()
  for (const book of shelf) byId.set(book.bookId, { ...book })
  for (const nb of notebooks) {
    const existing = byId.get(nb.bookId)
    if (!existing) {
      byId.set(nb.bookId, { ...nb })
      continue
    }
    existing.noteCount = nb.noteCount
    existing.reviewCount = nb.reviewCount
    existing.bookmarkCount = nb.bookmarkCount
    if (nb.progress !== undefined) existing.progress = nb.progress
    if (nb.markedStatus !== undefined) existing.markedStatus = nb.markedStatus
    if (nb.sort !== undefined) existing.sort = nb.sort
    if (!existing.title && nb.title) existing.title = nb.title
    if (!existing.author && nb.author) existing.author = nb.author
    if (!existing.category && nb.category) existing.category = nb.category
  }
  const finished = (book: WeReadBook): boolean =>
    book.finishReading === true || book.markedStatus === 1 || book.progress === 100
  return [...byId.values()]
    .map((book) => {
      const done = finished(book)
      // The shelf marks a finished book but carries no percentage, and the notebook overview can
      // leave readingProgress out or report 0. A finished book is 100%, like its 「读完」 status.
      return { ...book, finishReading: done, progress: done ? 100 : book.progress }
    })
    .sort((a, b) => {
      if (Boolean(a.isTop) !== Boolean(b.isTop)) return a.isTop ? -1 : 1
      if (a.readUpdateTime !== undefined || b.readUpdateTime !== undefined) {
        return (b.readUpdateTime ?? -Infinity) - (a.readUpdateTime ?? -Infinity)
      }
      return (b.sort ?? 0) - (a.sort ?? 0)
    })
}

export function parseNotebookTotal(body: Json): number | undefined {
  return finite(body.totalNoteCount)
}

function parseChapter(value: unknown): WeReadChapter | null {
  const c = record(value)
  if (!c) return null
  const chapterUid = finite(c.chapterUid)
  if (chapterUid === undefined) return null
  return {
    chapterUid,
    chapterIdx: finite(c.chapterIdx),
    title: text(c.title) ?? '',
    level: finite(c.level)
  }
}

export function parseBookmarklist(body: Json): {
  highlights: WeReadHighlight[]
  chapters: WeReadChapter[]
} {
  const raw = requiredArray(body, 'updated')
  const highlights: WeReadHighlight[] = []
  for (const item of raw) {
    const h = record(item)
    if (!h) continue
    const markText = text(h.markText) ?? text(h.text)
    if (!markText) continue
    highlights.push({
      bookmarkId: id(h.bookmarkId) ?? `${finite(h.chapterUid) ?? ''}:${h.range ?? markText}`,
      chapterUid: finite(h.chapterUid),
      text: markText,
      createTime: finite(h.createTime),
      colorStyle: finite(h.colorStyle),
      range: text(h.range)
    })
  }
  const chapters = (array(body.chapters) ?? [])
    .map(parseChapter)
    .filter((c): c is WeReadChapter => c !== null)
  return { highlights, chapters }
}

export function parseChapterInfo(body: Json): WeReadChapter[] {
  return requiredArray(body, 'chapters')
    .map(parseChapter)
    .filter((c): c is WeReadChapter => c !== null)
}

export function parseReviewList(body: Json): {
  thoughts: WeReadThought[]
  hasMore: boolean
  nextSynckey?: number
} {
  const raw = requiredArray(body, 'reviews')
  const thoughts: WeReadThought[] = []
  for (const item of raw) {
    const outer = record(item)
    const review = record(outer?.review) ?? outer
    if (!review) continue
    // /review/list wraps the review one more time; /review/list/mine does not. Accept both.
    const inner = record(review.review) ?? review
    const content = text(inner.content)
    if (!content) continue
    thoughts.push({
      reviewId:
        id(inner.reviewId) ??
        id(inner.review_id) ??
        `${finite(inner.createTime) ?? ''}:${content.slice(0, 24)}`,
      content,
      abstract: text(inner.abstract) ?? text(inner.abstractText),
      chapterUid: finite(inner.chapterUid),
      chapterTitle: text(inner.chapterName),
      createTime: finite(inner.createTime),
      star: finite(inner.star),
      isFinish: flag(inner.isFinish),
      range: text(inner.range)
    })
  }
  return {
    thoughts,
    hasMore: flag(body.hasMore) === true || body.hasMore === '1',
    nextSynckey: finite(body.synckey)
  }
}

export type WeReadBookInfo = {
  title: string
  author?: string
  category?: string
  publisher?: string
  intro?: string
  wordCount?: number
  rating?: number
}

export function parseBookInfo(body: Json): WeReadBookInfo {
  const title = text(body.title)
  if (title === undefined) throw new WeReadSchemaError()
  const rating = finite(body.newRating)
  return {
    title,
    author: text(body.author),
    category: text(body.category),
    publisher: text(body.publisher),
    intro: text(body.intro),
    wordCount: finite(body.wordCount),
    rating: rating === undefined ? undefined : rating <= 5 ? Math.round(rating * 20) : rating
  }
}

export function parseProgress(body: Json): {
  progress: number
  recordReadingTime?: number
  updateTime?: number
  finishTime?: number
} {
  const book = record(body.book)
  const progress = finite(book?.progress)
  if (!book || progress === undefined) throw new WeReadSchemaError()
  return {
    progress: Math.max(0, Math.min(100, Math.round(progress))),
    recordReadingTime: finite(book.recordReadingTime),
    updateTime: finite(book.updateTime),
    finishTime: finite(book.finishTime)
  }
}

export type WeReadReadInfo = {
  readingTime?: number
  readingDays?: number
  data: WeReadBar[]
}

// Every field here is optional according to the skill docs, so a body with none of the known
// fields is not treated as an interface change: the book simply has no reading detail.
export function parseReadInfo(body: Json): WeReadReadInfo | null {
  const detail = record(body.readDetail)
  const known =
    body.readingTime !== undefined ||
    body.readingProgress !== undefined ||
    body.readingBookDate !== undefined ||
    body.finishedDate !== undefined ||
    detail !== null
  if (!known) return null
  const rawData = array(detail?.data) ?? []
  const bars: WeReadBar[] = []
  for (const item of rawData) {
    const d = record(item)
    if (!d) continue
    const at = msFromTimestamp(d.readDate)
    const seconds = finite(d.readTime)
    if (at === undefined || seconds === undefined) continue
    bars.push({ at, seconds })
  }
  bars.sort((a, b) => a.at - b.at)
  return {
    readingTime: finite(body.readingTime) ?? finite(detail?.totalReadingTime),
    readingDays: finite(detail?.totalReadDay),
    data: bars
  }
}

export function parseReadData(body: Json): WeReadStats {
  const hasKnown =
    body.totalReadTime !== undefined ||
    body.readTimes !== undefined ||
    body.dailyReadTimes !== undefined ||
    body.readDays !== undefined
  if (!hasKnown) throw new WeReadSchemaError()
  const source = record(body.readTimes) ?? record(body.dailyReadTimes) ?? {}
  const bars: WeReadBar[] = []
  for (const [key, value] of Object.entries(source)) {
    const at = msFromTimestamp(key)
    const seconds = finite(value)
    if (at === undefined || seconds === undefined || seconds < 0) continue
    bars.push({ at, seconds })
  }
  bars.sort((a, b) => a.at - b.at)

  const longest: WeReadLongest[] = []
  for (const item of array(body.readLongest) ?? []) {
    const entry = record(item)
    if (!entry) continue
    const book = record(entry.book)
    const album = record(entry.albumInfo)
    const seconds = finite(entry.readTime)
    const title = text(book?.title) ?? text(album?.name)
    if (seconds === undefined || !title) continue
    longest.push({
      bookId: id(book?.bookId),
      albumId: id(album?.albumId),
      title,
      author: text(book?.author) ?? text(album?.authorName),
      seconds,
      tags: Array.isArray(entry.tags)
        ? entry.tags.filter((tag): tag is string => typeof tag === 'string')
        : undefined
    })
  }

  const categories: WeReadCategory[] = []
  for (const item of array(body.preferCategory) ?? []) {
    const entry = record(item)
    if (!entry) continue
    const title = text(entry.categoryTitle) ?? text(entry.parentCategoryTitle)
    if (!title) continue
    categories.push({
      title,
      seconds: finite(entry.readingTime),
      ratio: finite(entry.val)
    })
  }

  const readStat: WeReadStat[] = []
  for (const item of array(body.readStat) ?? []) {
    const entry = record(item)
    if (!entry) continue
    const label = text(entry.stat)
    const value = text(entry.counts)
    if (label && value) readStat.push({ label, value })
  }

  return {
    totalReadTime: finite(body.totalReadTime),
    readDays: finite(body.readDays),
    dayAverageReadTime: finite(body.dayAverageReadTime),
    compare: finite(body.compare),
    bars,
    longest,
    categories,
    readStat
  }
}

export function emptyStats(): WeReadStats {
  return { bars: [], longest: [], categories: [], readStat: [] }
}

export function buildBookDetail(input: {
  bookId: string
  info: WeReadBookInfo
  chapters: WeReadChapter[]
  progress?: ReturnType<typeof parseProgress>
  readInfo?: WeReadReadInfo | null
  highlights: WeReadHighlight[]
  thoughts: WeReadThought[]
  counts: { noteCount: number; reviewCount: number; bookmarkCount: number }
  now: number
}): WeReadBookDetail {
  const chapterTitles = new Map<number, string>()
  for (const chapter of input.chapters) chapterTitles.set(chapter.chapterUid, chapter.title)
  const highlights = input.highlights.map((h) => ({
    ...h,
    chapterTitle:
      h.chapterUid === undefined ? undefined : (h.chapterTitle ?? chapterTitles.get(h.chapterUid))
  }))
  const thoughts = input.thoughts.map((t) => ({
    ...t,
    chapterTitle:
      t.chapterTitle ?? (t.chapterUid === undefined ? undefined : chapterTitles.get(t.chapterUid))
  }))
  return {
    bookId: input.bookId,
    title: input.info.title,
    author: input.info.author,
    category: input.info.category,
    publisher: input.info.publisher,
    intro: input.info.intro,
    wordCount: input.info.wordCount,
    rating: input.info.rating,
    progress: input.progress?.progress,
    recordReadingTime: input.progress?.recordReadingTime,
    updateTime: input.progress?.updateTime,
    finishTime: input.progress?.finishTime,
    readingTime: input.readInfo?.readingTime,
    readingDays: input.readInfo?.readingDays,
    chapters: input.chapters,
    highlights,
    thoughts,
    counts: input.counts,
    updatedAt: input.now
  }
}
