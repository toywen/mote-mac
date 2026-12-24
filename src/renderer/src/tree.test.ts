import { describe, expect, it } from 'vitest'
import type { VaultEntry, VaultPath } from '../../core/ipc'
import { buildTree, parseSortOrder, type SortOrder, type TreeNode } from './tree'

const folder = (path: string): VaultEntry => ({
  path: path as VaultPath,
  kind: 'folder',
  ctime: 0,
  mtime: 0
})
const note = (path: string, ctime: number, mtime: number): VaultEntry => ({
  path: path as VaultPath,
  kind: path.endsWith('.md') ? 'note' : 'file',
  ctime,
  mtime
})

// 乙 is the newest by mtime and the oldest by ctime. 丙.md and 甲.md tie on both times.
const entries: VaultEntry[] = [
  note('丙.md', 200, 200),
  folder('b'),
  note('乙.md', 100, 300),
  note('图.png', 300, 100),
  folder('a'),
  note('a/z.md', 2, 1),
  note('a/y.md', 1, 2),
  note('甲.md', 200, 200)
]

const names = (nodes: TreeNode[]): string[] => nodes.map((node) => node.name)

describe('buildTree', () => {
  it.each<[SortOrder, string[]]>([
    ['name-asc', ['a', 'b', '丙', '甲', '图.png', '乙']],
    ['name-desc', ['a', 'b', '乙', '图.png', '甲', '丙']],
    ['mtime-desc', ['a', 'b', '乙', '丙', '甲', '图.png']],
    ['mtime-asc', ['a', 'b', '图.png', '丙', '甲', '乙']],
    ['ctime-desc', ['a', 'b', '图.png', '丙', '甲', '乙']],
    ['ctime-asc', ['a', 'b', '乙', '丙', '甲', '图.png']]
  ])('sorts by %s, folders first from A to Z, and equal times by name', (order, expected) => {
    expect(names(buildTree(entries, order))).toEqual(expected)
  })

  it('sorts inside every folder', () => {
    const a = (order: SortOrder): string[] =>
      names(buildTree(entries, order).find((node) => node.name === 'a')!.children)
    expect(a('mtime-desc')).toEqual(['y', 'z'])
    expect(a('ctime-desc')).toEqual(['z', 'y'])
  })
})

describe('parseSortOrder', () => {
  it('keeps a known order and turns anything else into name-asc', () => {
    expect(parseSortOrder('ctime-asc')).toBe('ctime-asc')
    for (const saved of [null, '', 'byModifiedTime', 'toString', '__proto__']) {
      expect(parseSortOrder(saved)).toBe('name-asc')
    }
  })
})
