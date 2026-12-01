import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { parseVaultPath, type VaultPath } from './ipc.ts'
import { preview } from './hits.ts'
import { extractLinks } from './markdown.ts'
import type { LinkRef } from './model.ts'
import { NoteIndex } from './noteIndex.ts'
import { resolveLink } from './resolve.ts'
import { sourceText } from './text.ts'

const p = parseVaultPath

describe('NoteIndex', () => {
  test('finds links to a note with ranges in normalized text', () => {
    const index = new NoteIndex()
    index.setFiles([p('a.md'), p('b.md'), p('c/a.md')])
    index.set(p('b.md'), '\uFEFFfirst\r\nsee [[a]] and [x](a.md)\r\n')
    const hits = index.backlinks(p('a.md'))
    expect(hits.map((h) => [h.path, h.from, h.to])).toEqual([
      ['b.md', 10, 15],
      ['b.md', 20, 29]
    ])
    expect(hits[0].preview).toEqual({ text: 'see [[a]] and [x](a.md)', from: 4, to: 9 })
    expect(index.backlinks(p('c/a.md'))).toEqual([])
  })

  test('follows edits, deletes and file list changes', () => {
    const index = new NoteIndex()
    index.setFiles([p('a.md'), p('b.md')])
    index.set(p('b.md'), '[[新]]')
    expect(index.backlinks(p('新.md'))).toEqual([])
    index.setFiles([p('a.md'), p('b.md'), p('新.md')])
    expect(index.backlinks(p('新.md'))).toHaveLength(1)
    index.set(p('b.md'), 'no links')
    expect(index.backlinks(p('新.md'))).toEqual([])
    index.set(p('b.md'), '[[新]]')
    index.delete(p('b.md'))
    expect(index.backlinks(p('新.md'))).toEqual([])
  })

  test('listTags and notesWithTag match exact or nested tags case-insensitively', () => {
    const index = new NoteIndex()
    index.setFiles([p('a.md'), p('b.md'), p('c.md')])
    index.set(p('a.md'), '---\ntags: [架构, AI]\n---\n正文 #AI/助手\n')
    index.set(p('b.md'), '笔记 #架构 #待办\n')
    index.set(p('c.md'), '纯文本无标签\n')
    expect(index.listTags()).toEqual([
      { tag: '#架构', count: 2 },
      { tag: '#待办', count: 1 },
      { tag: '#AI', count: 1 },
      { tag: '#AI/助手', count: 1 }
    ])
    expect(index.notesWithTag('#ai')).toEqual(['a.md'])
    expect(index.notesWithTag('#架构')).toEqual(['a.md', 'b.md'])
  })
})

test('preview cuts long lines around the match', () => {
  const text = 'x'.repeat(500) + '[[a]]' + 'y'.repeat(500)
  const result = preview(text, 500, 505)
  expect(result.text.length).toBeLessThan(300)
  expect(result.text.slice(result.from, result.to)).toBe('[[a]]')
  expect(result.text.slice(0, result.from)).toMatch(/^x+$/)
  expect(result.text.slice(result.to)).toMatch(/^y+$/)
})

describe('backlinks from the link table', () => {
  // Names that collide by case, by folder and by extension, and one whose lowercase depends on
  // what follows it.
  const stem = fc.constantFrom('a', 'A', 'b', '新', 'my note', 'ΟΔΟΣ')
  const folder = fc.constantFrom('', 'f/', 'f/g/', 'F/')
  const notePath = fc.tuple(folder, stem).map(([f, n]) => p(`${f}${n}.md`))
  const target = fc.oneof(
    stem,
    fc.tuple(folder, stem).map(([f, n]) => f + n),
    stem.map((n) => `${n}.md`),
    stem.map((n) => `./${n}`),
    stem.map((n) => `../${n}`),
    stem.map((n) => `/f/${n}`),
    stem.map((n) => `${n}.png`)
  )
  const link = fc.oneof(
    target.map((t) => `[[${t}]]`),
    target.map((t) => `![[${t}#h|x]]`),
    fc.constant('[[#h]]'),
    fc.constant('[x](#h)'),
    target.map((t) => `[x](${encodeURI(t)}.md)`),
    target.map((t) => `[x](<${t}.md>)`),
    target.map((t) => `[![i](${t}.png)](${encodeURI(t)}.md)`),
    target.map((t) => `\`[[${t}]]\``),
    stem.map((t) => ` ${t} `)
  )
  const text = fc
    .tuple(fc.option(target), fc.array(link, { maxLength: 5 }))
    .map(([front, body]) => (front ? `---\nup: "[[${front}]]"\n---\n` : '') + body.join(' '))
  const op = fc.oneof(
    {
      arbitrary: fc.record({ kind: fc.constant('set' as const), path: notePath, text }),
      weight: 3
    },
    { arbitrary: fc.record({ kind: fc.constant('delete' as const), path: notePath }), weight: 1 },
    {
      arbitrary: fc.record({ kind: fc.constant('move' as const), path: notePath, to: notePath }),
      weight: 2
    },
    { arbitrary: fc.record({ kind: fc.constant('parseOne' as const) }), weight: 2 },
    { arbitrary: fc.record({ kind: fc.constant('parseAll' as const) }), weight: 1 }
  )

  // Links of a text, parsed once per text for speed.
  const parsed = new Map<string, LinkRef[]>()
  const linksOf = (raw: string): LinkRef[] => {
    let links = parsed.get(raw)
    if (!links) parsed.set(raw, (links = extractLinks(sourceText(raw).text)))
    return links
  }

  // Every link of every note that resolves to target, found by reading all of them. With
  // `scan`, only the notes the old text scan read: before NoteIndex kept a link table, a note
  // counted only when its text held the target's name or a percent sign.
  function linksTo(
    index: NoteIndex,
    notes: Map<VaultPath, string>,
    target: VaultPath,
    scan = false
  ): string[] {
    const name = target
      .slice(target.lastIndexOf('/') + 1)
      .replace(/\.md$/i, '')
      .toLowerCase()
    const hits: string[] = []
    for (const [path, raw] of notes) {
      const body = sourceText(raw).text
      if (scan && !body.includes('%') && !body.toLowerCase().includes(name)) continue
      for (const link of linksOf(raw))
        if (resolveLink(index.getLinkIndex(), link.target, path) === target)
          hits.push(`${path} ${link.range.from}-${link.range.to}`)
    }
    return hits.sort()
  }

  const found = (index: NoteIndex, target: VaultPath): string[] =>
    index
      .backlinks(target)
      .map((hit) => `${hit.path} ${hit.from}-${hit.to}`)
      .sort()

  // Files that exist whatever the notes are, so links have somewhere to land.
  const always = ['a.md', 'b.md', 'f/a.md', '新.md', 'my note.md', 'ΟΔΟΣ.md', 'a.png'].map(p)

  test('find every link that resolves to a note once parsed, and never fewer than the old scan', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 20 }), (ops) => {
        const index = new NoteIndex()
        const notes = new Map<VaultPath, string>()
        const files = (): VaultPath[] => [...new Set([...notes.keys(), ...always])]
        for (const step of ops) {
          if (step.kind === 'set') {
            index.set(step.path, step.text)
            notes.set(step.path, step.text)
          } else if (step.kind === 'delete') {
            index.delete(step.path)
            notes.delete(step.path)
          } else if (step.kind === 'move') {
            if (!notes.has(step.path) || notes.has(step.to)) continue
            index.move(step.path, step.to)
            notes.set(step.to, notes.get(step.path) as string)
            notes.delete(step.path)
          } else if (step.kind === 'parseOne') index.parseSome(0)
          else index.parseAll()
          index.setFiles(files())
          for (const target of files()) {
            const hits = found(index, target)
            for (const hit of linksTo(index, notes, target, true)) expect(hits).toContain(hit)
            for (const hit of hits) expect(linksTo(index, notes, target)).toContain(hit)
          }
        }
        index.parseAll()
        for (const target of files())
          expect(found(index, target)).toEqual(linksTo(index, notes, target))
      })
    )
  })

  test('entries come in search order whatever order notes arrive and leave in', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(notePath, fc.boolean()), { maxLength: 30 }),
        fc.integer({ min: 0, max: 30 }),
        (steps, firstLook) => {
          const index = new NoteIndex()
          const kept = new Set<VaultPath>()
          steps.forEach(([path, add], i) => {
            if (i === firstLook) index.entries()
            if (add) {
              index.set(path, 'x')
              kept.add(path)
            } else {
              index.delete(path)
              kept.delete(path)
            }
          })
          const collator = new Intl.Collator(undefined, {
            usage: 'sort',
            sensitivity: 'base',
            numeric: true
          })
          const base = (path: string): string =>
            path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '')
          const expected = [...kept].sort(
            (a, b) => collator.compare(base(a), base(b)) || (a < b ? -1 : 1)
          )
          expect(index.entries().map(([path]) => path)).toEqual(expected)
        }
      )
    )
  })
})
