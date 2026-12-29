import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import {
  buildBookDetail,
  classifyGatewayResponse,
  mergeBooks,
  parseBookInfo,
  parseBookmarklist,
  parseNotebooks,
  parseProgress,
  parseReadData,
  parseReadInfo,
  parseReviewList,
  parseShelf,
  parseUser
} from './weread.ts'

describe('classifyGatewayResponse', () => {
  it('accepts a success body', () => {
    const out = classifyGatewayResponse(200, JSON.stringify({ errcode: 0, name: '我' }))
    expect(out.ok).toBe(true)
  })

  it('turns the two auth errcodes and any 401 into auth', () => {
    for (const body of [
      { errcode: -2010, errmsg: '用户不存在' },
      { errcode: -2013, errmsg: '鉴权失败' }
    ]) {
      expect(classifyGatewayResponse(401, JSON.stringify(body))).toMatchObject({
        ok: false,
        kind: 'auth'
      })
      expect(classifyGatewayResponse(200, JSON.stringify(body))).toMatchObject({
        ok: false,
        kind: 'auth'
      })
    }
    expect(classifyGatewayResponse(401, 'not json')).toMatchObject({ ok: false, kind: 'auth' })
  })

  it('keeps the gateway errmsg for other errcodes', () => {
    const out = classifyGatewayResponse(200, JSON.stringify({ errcode: -9999, errmsg: '未知错误' }))
    expect(out).toEqual({ ok: false, kind: 'gateway', message: '未知错误' })
  })

  it('calls HTML, broken JSON, 5xx and non-object JSON an interface change', () => {
    expect(classifyGatewayResponse(200, '<html>维护</html>')).toMatchObject({
      ok: false,
      kind: 'schema'
    })
    expect(classifyGatewayResponse(200, '{"errcode":0')).toMatchObject({
      ok: false,
      kind: 'schema'
    })
    expect(classifyGatewayResponse(500, 'oops')).toMatchObject({ ok: false, kind: 'schema' })
    expect(classifyGatewayResponse(200, '[]')).toMatchObject({ ok: false, kind: 'schema' })
  })

  it('does not treat upgrade_info as a failure', () => {
    const out = classifyGatewayResponse(
      200,
      JSON.stringify({ errcode: 0, upgrade_info: { version: '1.0.8' }, books: [] })
    )
    expect(out.ok).toBe(true)
  })
})

describe('parsers', () => {
  it('rejects an empty or renamed top-level field as an interface change', () => {
    expect(() => parseShelf({})).toThrow()
    expect(() => parseShelf({ errcode: 0, data: [] })).toThrow()
    expect(() => parseNotebooks({ books: 'x' })).toThrow()
    expect(() => parseBookmarklist({})).toThrow()
    expect(() => parseReviewList({})).toThrow()
    expect(() => parseBookInfo({})).toThrow()
    expect(() => parseProgress({})).toThrow()
    expect(() => parseReadData({})).toThrow()
    expect(() => parseUser({})).toThrow()
  })

  it('reads the user, shelf and albums', () => {
    expect(parseUser({ userVid: 123, name: '我', signature: '读书' })).toEqual({
      userVid: '123',
      name: '我',
      signature: '读书'
    })
    const shelf = parseShelf({
      books: [
        {
          bookId: 1,
          title: '置身事内',
          author: '兰小欢',
          category: '社科',
          readUpdateTime: 1700000000,
          finishReading: 1,
          secret: 0,
          isTop: 0
        }
      ],
      albums: [
        {
          albumInfo: {
            albumId: 'a1',
            name: '有声书',
            authorName: '播音',
            trackCount: 12,
            finish: 1
          },
          albumInfoExtra: { secret: 0, lectureReadUpdateTime: 1700000100 }
        }
      ]
    })
    expect(shelf.books[0]).toMatchObject({
      bookId: '1',
      title: '置身事内',
      finishReading: true,
      readUpdateTime: 1700000000,
      noteCount: 0
    })
    expect(shelf.albums[0]).toMatchObject({
      albumId: 'a1',
      name: '有声书',
      trackCount: 12,
      finished: true,
      lastListenAt: 1700000100
    })
  })

  it('merges notebook counts onto shelf books and keeps notebook-only books', () => {
    const shelf = parseShelf({
      books: [
        { bookId: '1', title: '在架', readUpdateTime: 20 },
        { bookId: '2', title: '在架无笔记', readUpdateTime: 10 }
      ]
    }).books
    const notebooks = parseNotebooks({
      hasMore: 0,
      books: [
        {
          bookId: '1',
          book: { title: '在架', author: '甲' },
          reviewCount: 4,
          noteCount: 38,
          bookmarkCount: 2,
          readingProgress: 68,
          markedStatus: 0,
          sort: 99
        },
        {
          bookId: '3',
          book: { title: '下架了', author: '乙' },
          reviewCount: 1,
          noteCount: 5,
          bookmarkCount: 0,
          readingProgress: 100,
          markedStatus: 1,
          sort: 50
        }
      ]
    }).books
    const merged = mergeBooks(shelf, notebooks)
    expect(merged.map((b) => b.bookId)).toEqual(['1', '2', '3'])
    expect(merged[0]).toMatchObject({
      noteCount: 38,
      reviewCount: 4,
      bookmarkCount: 2,
      progress: 68,
      finishReading: false
    })
    expect(merged[2]).toMatchObject({ finishReading: true, progress: 100 })
  })

  it('groups highlights, thoughts and chapters, accepting both review nestings', () => {
    const { highlights, chapters } = parseBookmarklist({
      updated: [
        { bookmarkId: 9, chapterUid: 7, markText: '划线', createTime: 100, range: '1-2' },
        { bookmarkId: 10, chapterUid: 7, markText: '' }
      ],
      chapters: [{ chapterUid: 7, chapterIdx: 1, title: '第一章' }]
    })
    expect(highlights).toHaveLength(1)
    expect(highlights[0]).toMatchObject({ bookmarkId: '9', chapterUid: 7, text: '划线' })
    expect(chapters[0]).toMatchObject({ chapterUid: 7, title: '第一章' })

    const mine = parseReviewList({
      reviews: [
        { review: { reviewId: 1, content: '想法', abstract: '原文', chapterUid: 7, star: 5 } }
      ],
      hasMore: 1,
      synckey: 123
    })
    expect(mine.thoughts[0]).toMatchObject({ content: '想法', abstract: '原文', chapterUid: 7 })
    expect(mine.hasMore).toBe(true)
    expect(mine.nextSynckey).toBe(123)

    const wrapped = parseReviewList({
      reviews: [{ review: { review: { reviewId: 2, content: '双层的' } } }]
    })
    expect(wrapped.thoughts[0].content).toBe('双层的')
  })

  it('reads reading stats from readTimes, readLongest, preferCategory and readStat', () => {
    const stats = parseReadData({
      totalReadTime: 3600,
      readDays: 5,
      dayAverageReadTime: 300,
      compare: 0.2,
      readTimes: { '1700000000': 120, '1700086400': 0 },
      readLongest: [
        { book: { bookId: 'b1', title: '书' }, readTime: 600, tags: ['笔记最多'] },
        { albumInfo: { albumId: 'a1', name: '专辑' }, readTime: 120 }
      ],
      preferCategory: [{ categoryTitle: '社科', readingTime: 1800, val: 0.42 }],
      readStat: [{ stat: '读过', counts: '12本' }]
    })
    expect(stats).toMatchObject({
      totalReadTime: 3600,
      readDays: 5,
      dayAverageReadTime: 300,
      compare: 0.2
    })
    expect(stats.bars).toEqual([
      { at: 1700000000 * 1000, seconds: 120 },
      { at: 1700086400 * 1000, seconds: 0 }
    ])
    expect(stats.longest[0]).toMatchObject({ bookId: 'b1', title: '书', seconds: 600 })
    expect(stats.longest[1]).toMatchObject({ albumId: 'a1', title: '专辑' })
    expect(stats.categories[0]).toEqual({ title: '社科', seconds: 1800, ratio: 0.42 })
    expect(stats.readStat[0]).toEqual({ label: '读过', value: '12本' })
  })

  it('does not fill a missing total with zero', () => {
    const stats = parseReadData({ readTimes: { '1700000000': 60 } })
    expect(stats.totalReadTime).toBeUndefined()
    expect(stats.bars).toHaveLength(1)
  })

  it('reads optional book read info and keeps progress as a 0–100 percent', () => {
    expect(parseReadInfo({})).toBeNull()
    const info = parseReadInfo({
      readingTime: 7200,
      readDetail: { totalReadDay: 4, data: [{ readDate: 1700000000, readTime: 900 }] }
    })
    expect(info).toMatchObject({ readingTime: 7200, readingDays: 4 })
    expect(info?.data[0]).toEqual({ at: 1700000000 * 1000, seconds: 900 })
    expect(parseProgress({ book: { progress: 1 } }).progress).toBe(1)
    expect(parseProgress({ book: { progress: 140 } }).progress).toBe(100)
    expect(parseBookInfo({ title: '书名', newRating: 85, wordCount: 1000 })).toMatchObject({
      title: '书名',
      rating: 85,
      wordCount: 1000
    })
  })

  it('fills chapter titles and reading time into the book detail', () => {
    const detail = buildBookDetail({
      bookId: 'b1',
      info: { title: '书', author: '作者' },
      chapters: [{ chapterUid: 1, title: '第一章', chapterIdx: 1 }],
      progress: { progress: 42, recordReadingTime: 600 },
      readInfo: { readingTime: 900, readingDays: 2, data: [] },
      highlights: [{ bookmarkId: 'h1', chapterUid: 1, text: '划线' }],
      thoughts: [{ reviewId: 'r1', content: '想法', chapterUid: 1 }],
      counts: { noteCount: 1, reviewCount: 1, bookmarkCount: 0 },
      now: 5
    })
    expect(detail).toMatchObject({
      title: '书',
      progress: 42,
      recordReadingTime: 600,
      readingTime: 900,
      readingDays: 2,
      updatedAt: 5
    })
    expect(detail.highlights[0].chapterTitle).toBe('第一章')
    expect(detail.thoughts[0].chapterTitle).toBe('第一章')
  })

  it('f41e2de: a book marked finished reports 100 percent progress', () => {
    const optionalFinish = fc.option(fc.boolean(), { nil: undefined })
    const optionalStatus = fc.option(fc.constantFrom(0, 1), { nil: undefined })
    const optionalProgress = fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined })
    fc.assert(
      fc.property(
        optionalFinish,
        fc.boolean(),
        optionalStatus,
        optionalProgress,
        (shelfFinish, notebookAbsent, markedStatus, readingProgress) => {
          const shelf = parseShelf({
            books: [{ bookId: 'b1', title: '书', finishReading: shelfFinish }]
          }).books
          const notebooks = parseNotebooks({
            hasMore: 0,
            books: notebookAbsent
              ? []
              : [{ bookId: 'b1', book: { title: '书' }, readingProgress, markedStatus }]
          }).books
          const [book] = mergeBooks(shelf, notebooks)
          const notebook = notebookAbsent ? undefined : { markedStatus, readingProgress }
          const finished =
            shelfFinish === true ||
            notebook?.markedStatus === 1 ||
            notebook?.readingProgress === 100
          expect(book.finishReading).toBe(finished)
          expect(book.progress).toBe(finished ? 100 : notebook?.readingProgress)
        }
      )
    )
  })
})
