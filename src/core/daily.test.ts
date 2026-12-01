import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { localDate } from './ai.ts'
import type { VaultPath } from './ipc.ts'
import {
  dailyNotePath,
  dailySkeleton,
  dayKey,
  formatDate,
  insertIntoSection,
  previousDailyNote,
  sectionHeadings,
  writingPlace
} from './daily.ts'

const day = (y: number, m: number, d: number): Date => new Date(y, m - 1, d)
const p = (path: string): VaultPath => path as VaultPath
const anyDay = fc
  .date({ min: new Date(1971, 0, 1), max: new Date(2099, 11, 31), noInvalidDate: true })
  .map((d) => day(d.getFullYear(), d.getMonth() + 1, d.getDate()))

describe('formatDate', () => {
  it('names a day the way the default format and life-os do', () => {
    expect(formatDate('YYYY-MM-DD', day(2026, 12, 1))).toBe('2026-12-01')
    expect(formatDate('YYYY/YYYY-MM/YYYY-MM-DD', day(2026, 12, 1))).toBe('2026/2026-12/2026-12-01')
  })

  it('writes YYYY-MM-DD as the local date for any day', () => {
    fc.assert(fc.property(anyDay, (d) => formatDate('YYYY-MM-DD', d) === localDate(d)))
  })

  it('keeps characters that are not tokens, bracketed text and escaped tokens', () => {
    const d = day(2026, 3, 7)
    expect(formatDate('YYYY年MM月DD日', d)).toBe('2026年03月07日')
    expect(formatDate('[Week] W, YY.M.D', d)).toBe('Week 10, 26.3.7')
    expect(formatDate('\\YYYY-YYYY', d)).toBe('YYYY-2026')
    expect(formatDate('GT', d)).toBe('GT')
  })

  it('numbers ISO weeks across year ends', () => {
    // 2021-01-01 is a Friday in the last week of 2020; 2024-12-30 is the Monday of 2025's first.
    expect(formatDate('GGGG-[W]WW-E', day(2021, 1, 1))).toBe('2020-W53-5')
    expect(formatDate('GGGG-[W]WW-E', day(2024, 12, 30))).toBe('2025-W01-1')
    expect(formatDate('GGGG-[W]WW-E', day(2026, 1, 1))).toBe('2026-W01-4')
    expect(formatDate('GGGG-[W]WW-E', day(2027, 1, 3))).toBe('2026-W53-7')
  })

  it('gives every day of an ISO week the week of its Thursday', () => {
    fc.assert(
      fc.property(anyDay, (d) => {
        const thursday = new Date(
          d.getFullYear(),
          d.getMonth(),
          d.getDate() + 4 - (d.getDay() || 7)
        )
        // Whole days in UTC, so a daylight saving change does not shift the count.
        const utc = (x: Date): number => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate())
        const first = new Date(thursday.getFullYear(), 0, 1)
        const week = Math.floor((utc(thursday) - utc(first)) / 86400000 / 7) + 1
        return formatDate('GGGG W', d) === `${thursday.getFullYear()} ${week}`
      })
    )
  })

  it('numbers the day of the year, quarter and weekday', () => {
    expect(formatDate('DDDD DDD Q d E', day(2026, 12, 1))).toBe('335 335 4 2 2')
    expect(formatDate('DDDD', day(2026, 1, 9))).toBe('009')
  })

  it('refuses tokens whose output depends on the language or the time of day', () => {
    for (const format of ['YYYY-MM-DD dddd', 'MMMM', 'MMM D', 'Do', 'ddd', 'HH:mm', 'gggg-ww'])
      expect(formatDate(format, day(2026, 12, 1))).toBeNull()
  })
})

describe('dailyNotePath', () => {
  it('puts the note in the configured folder, with or without slashes around it', () => {
    const config = { folder: '/Daily/', format: 'YYYY/YYYY-MM/YYYY-MM-DD' }
    expect(dailyNotePath(config, day(2026, 12, 1))).toBe('Daily/2026/2026-12/2026-12-01.md')
    expect(dailyNotePath({ folder: '', format: '' }, day(2026, 12, 1))).toBe('2026-12-01.md')
  })

  it('names no note mote cannot name the way Obsidian does', () => {
    expect(dailyNotePath({ folder: '', format: 'dddd' }, day(2026, 12, 1))).toBeNull()
    expect(dailyNotePath({ folder: '.hidden', format: 'YYYY' }, day(2026, 12, 1))).toBeNull()
  })
})

describe('previousDailyNote', () => {
  const config = { folder: 'Daily', format: 'YYYY/YYYY-MM/YYYY-MM-DD' }
  const notes = [
    p('Daily/2026/2026-11/2026-11-28.md'),
    p('Daily/2026/2026-11/2026-11-30.md'),
    p('Daily/2026/2026-12/2026-12-01.md'),
    p('Projects/2026-11-29.md')
  ]

  it('finds the latest daily note before the day, not the day itself', () => {
    expect(previousDailyNote(notes, config, day(2026, 12, 1))).toBe(
      'Daily/2026/2026-11/2026-11-30.md'
    )
    expect(previousDailyNote(notes, config, day(2026, 11, 30))).toBe(
      'Daily/2026/2026-11/2026-11-28.md'
    )
  })

  it('looks back only so far', () => {
    expect(previousDailyNote(notes, config, day(2026, 12, 10), 5)).toBeNull()
    expect(previousDailyNote(notes, config, day(2026, 11, 28))).toBeNull()
  })

  it('finds nothing when the format cannot be named', () => {
    expect(previousDailyNote(notes, { folder: 'Daily', format: 'dddd' }, day(2026, 12, 1))).toBe(
      null
    )
  })
})

describe('dayKey', () => {
  it('is the local date', () => {
    fc.assert(fc.property(anyDay, (d) => dayKey(d) === localDate(d)))
  })
})

describe('dailySkeleton', () => {
  it('keeps the headings, a blank line after each', () => {
    const previous = '### 生活\n\n晚饭后散步。\n\n### 工作\n- [x] 写周报\n\n### 小结\n> 早点睡。\n'
    expect(dailySkeleton(previous)).toBe('### 生活\n\n### 工作\n\n### 小结\n')
  })

  it('leaves out # lines in code blocks and properties, and reads CRLF notes', () => {
    const previous =
      '---\ntags: x\n# not a heading\n---\n## 早上\r\n```\n# code\n```\r\n## 晚上  \r\n'
    expect(sectionHeadings(previous)).toEqual(['## 早上', '## 晚上'])
    expect(dailySkeleton(previous)).toBe('## 早上\n\n## 晚上\n')
  })

  it('is empty for a note without headings', () => {
    expect(dailySkeleton('今天很好。\n')).toBe('')
  })
})

describe('writingPlace', () => {
  it('is the empty line under the first heading of a new daily note', () => {
    const text = '### 生活\n\n### 工作\n\n### 小结\n'
    expect(writingPlace(text)).toBe('### 生活\n'.length)
  })

  it('is after the last line written under the first heading', () => {
    const text = '### 生活\n\n早起。\n\n散步。\n\n### 工作\n\n'
    expect(writingPlace(text)).toBe(text.indexOf('散步。') + '散步。'.length)
  })

  it('is the end of a note without headings or with nothing under its last heading', () => {
    expect(writingPlace('随手写的。')).toBe('随手写的。'.length)
    expect(writingPlace('### 生活')).toBe('### 生活'.length)
  })
})

describe('insertIntoSection', () => {
  it('adds a paragraph under the heading, before the next one', () => {
    const raw = '### 生活\n\n今天是12月的第一天\n\n### 工作\n\n\n'
    expect(insertIntoSection(raw, '### 生活', '把阳台的花搬进屋')).toBe(
      '### 生活\n\n今天是12月的第一天\n\n把阳台的花搬进屋\n\n### 工作\n\n\n'
    )
    expect(insertIntoSection(raw, '### 工作', '约设计周四过稿\n先看稿子')).toBe(
      '### 生活\n\n今天是12月的第一天\n\n### 工作\n\n约设计周四过稿\n先看稿子\n\n\n'
    )
  })

  it('fills an empty section of a new daily note', () => {
    expect(insertIntoSection('### 生活\n\n### 工作\n', '### 生活', '早起')).toBe(
      '### 生活\n\n早起\n\n### 工作\n'
    )
    expect(insertIntoSection('### 生活\n### 工作', '### 生活', '早起')).toBe(
      '### 生活\n\n早起\n\n### 工作'
    )
  })

  it('appends at the end without a heading, and to an empty note', () => {
    expect(insertIntoSection('写过的。\n', null, '新的')).toBe('写过的。\n\n新的\n')
    expect(insertIntoSection('写过的。', '### 不存在', '新的')).toBe('写过的。\n\n新的')
    expect(insertIntoSection('', null, '新的')).toBe('新的')
  })

  it('ignores blank lines around what was typed and changes nothing for blank text', () => {
    expect(insertIntoSection('### 生活\n', '### 生活', '\n\n早起  \n\n')).toBe('### 生活\n\n早起\n')
    expect(insertIntoSection('### 生活\n', '### 生活', ' \n ')).toBe('### 生活\n')
  })

  const heading = fc.constantFrom('### 生活', '### 工作', '## 小结')
  const prose = fc.constantFrom('早起。', '散步二十分钟', '- [ ] 写周报', '> 早点睡。', 'a b')
  const fence = fc.constant(['```', '# 代码里的井号', '```'])
  const note = fc
    .record({
      bom: fc.boolean(),
      lines: fc.array(
        fc.oneof(
          heading.map((h) => [h]),
          prose.map((t) => [t]),
          fc.constant(['']),
          fence
        ),
        { maxLength: 14 }
      ),
      breaks: fc.array(fc.constantFrom('\n', '\r\n'), { minLength: 60, maxLength: 60 }),
      end: fc.boolean()
    })
    .map(({ bom, lines, breaks, end }) => {
      const flat = lines.flat()
      let raw = bom ? '\uFEFF' : ''
      flat.forEach((line, i) => {
        raw += line
        if (i < flat.length - 1 || end) raw += breaks[i]
      })
      return raw
    })
  const block = fc
    .array(fc.constantFrom('想到一件事', '第二行', 'x', '周末整理书架'), {
      minLength: 1,
      maxLength: 3
    })
    .map((lines) => lines.join('\n'))

  it('keeps every existing character in place and inserts in one piece', () => {
    fc.assert(
      fc.property(note, fc.option(heading), block, (raw, target, text) => {
        const out = insertIntoSection(raw, target, text)
        let prefix = 0
        while (prefix < raw.length && raw[prefix] === out[prefix]) prefix++
        let suffix = 0
        while (
          suffix < raw.length - prefix &&
          raw[raw.length - 1 - suffix] === out[out.length - 1 - suffix]
        )
          suffix++
        return prefix + suffix === raw.length && out.length > raw.length
      })
    )
  })

  it('puts the text at the end of the chosen heading’s section, or of the note', () => {
    fc.assert(
      fc.property(note, heading, block, (raw, target, text) => {
        const lines = insertIntoSection(raw, target, text)
          .replace(/^\uFEFF/, '')
          .split(/\r\n|\n/)
        const fenced = (i: number): boolean =>
          lines.slice(0, i).filter((l) => l === '```').length % 2 === 1
        const isHeading = (i: number): boolean => /^#{2,3} /.test(lines[i]) && !fenced(i)
        const at = lines.indexOf(text.split('\n')[0])
        const end = at + text.split('\n').length
        const firstTarget = lines.findIndex((l, i) => l === target && isHeading(i))
        // The section ends at the next heading; only blank lines may follow the text in it.
        for (let i = end; i < lines.length && !isHeading(i); i++) if (lines[i].trim()) return false
        if (firstTarget === -1) return lines.slice(end).every((l) => !l.trim())
        let above = at - 1
        while (above >= 0 && !isHeading(above)) above--
        return above === firstTarget
      })
    )
  })

  it('writes new lines with the file’s first line break and keeps its BOM', () => {
    const count = (s: string): { crlf: number; lf: number } => {
      const crlf = (s.match(/\r\n/g) ?? []).length
      return { crlf, lf: (s.match(/\n/g) ?? []).length - crlf }
    }
    fc.assert(
      fc.property(note, fc.option(heading), block, (raw, target, text) => {
        const out = insertIntoSection(raw, target, text)
        const first = /\r\n|\n/.exec(raw)?.[0] ?? '\n'
        const before = count(raw)
        const after = count(out)
        const unchanged = first === '\r\n' ? after.lf === before.lf : after.crlf === before.crlf
        return unchanged && out.startsWith('\uFEFF') === raw.startsWith('\uFEFF')
      })
    )
  })
})
