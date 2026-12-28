import { describe, expect, it } from 'vitest'
import { parseVaultPath } from './ipc.ts'

describe('parseVaultPath', () => {
  it('rejects .obsidian and every other dot path, so no write can reach them', () => {
    for (const path of [
      '.obsidian/app.json',
      '.obsidian/plugins/x/main.js',
      '.obsidian',
      'a/.obsidian/b.md',
      '.mote/settings.json',
      '.mote/attachments/../settings.json',
      '.git/config',
      'a/.hidden.md'
    ]) {
      expect(() => parseVaultPath(path), path).toThrow('无效的笔记库路径')
    }
  })

  it('accepts .mote/attachments and ordinary paths', () => {
    expect(parseVaultPath('.mote/attachments/a.png')).toBe('.mote/attachments/a.png')
    expect(parseVaultPath('项目/计划.md')).toBe('项目/计划.md')
  })
})
