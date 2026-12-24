// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { FileTimes } from './FileTimes'
import type { VaultEntry } from '../../core/ipc'

afterEach(() => document.body.replaceChildren())

describe('FileTimes display', () => {
  it.each(['note', 'file', 'folder'] as const)(
    'displays main-owned absolute values for %s without changing the entry',
    async (kind) => {
      const entry = {
        path: 'example',
        kind,
        ctime: 1551585906789,
        mtime: 1628413811012
      } as VaultEntry
      const before = JSON.stringify(entry)
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      await act(async () => root.render(createElement(FileTimes, { entry })))
      const elements = [...host.querySelectorAll('time')]
      expect(elements.map((e) => e.getAttribute('datetime'))).toEqual([
        '2019-03-03T04:05:06.789Z',
        '2021-08-08T09:10:11.012Z'
      ])
      expect(elements.map((e) => e.getAttribute('aria-label'))).toEqual(['创建时间', '修改时间'])
      expect(
        elements.every((e) => /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}/.test(e.textContent!))
      ).toBe(true)
      expect(JSON.stringify(entry)).toBe(before)
      await act(async () => root.unmount())
    }
  )
})
