import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fc from 'fast-check'
import { cp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

const fixture = 'tests/fixtures/vaults/lists'

// A property in the real window tries a few inputs. Shrinking stops in time for the test's 30 s
// limit, and a run too slow to try them all fails instead of passing on fewer.
const runs = (
  numRuns: number
): { numRuns: number; interruptAfterTimeLimit: number; markInterruptAsFailure: boolean } => ({
  numRuns,
  interruptAfterTimeLimit: 20_000,
  markInterruptAsFailure: true
})

async function start(): Promise<{
  app: ElectronApplication
  window: Page
  editor: Locator
  note: () => Promise<string>
}> {
  const info = test.info()
  const vault = info.outputPath('vault')
  await cp(fixture, vault, { recursive: true })
  const app = await launch(info.outputPath('settings'))
  const window = await app.firstWindow()
  await openVault(app, window, vault)
  await window.getByRole('treeitem', { name: '列表', exact: true }).click()
  const editor = window.getByRole('textbox', { name: '编辑器' })
  await expect(editor).toHaveAttribute('data-note-path', '列表.md')
  return { app, window, editor, note: () => readFile(join(vault, '列表.md'), 'utf8') }
}

test('list bullets, numbers and task checkboxes stay rendered while the cursor is on their line', async () => {
  const { app, window, editor, note } = await start()
  try {
    const line = (text: string): Locator => editor.locator('.cm-line').filter({ hasText: text })
    // Each item: its text, what the line shows with the marker rendered, and its source after typing.
    const items = [
      { text: '无序项', shown: '•无序项甲', source: '- 无序项甲' },
      { text: '有序项', shown: '1.有序项甲', source: '1. 有序项甲' },
      { text: '待办项', shown: '待办项甲', source: '- [ ] 待办项甲', checked: false },
      { text: '完成项', shown: '完成项甲', source: '- [x] 完成项甲', checked: true }
    ]
    for (const item of items) {
      const row = line(item.text)
      await row.click()
      await window.keyboard.press('End')
      await window.keyboard.insertText('甲')
      await expect.poll(note).toContain(item.source)
      for (const key of ['End', 'Home']) {
        await window.keyboard.press(key)
        await expect(row, `${item.text} after ${key}`).toHaveText(item.shown, {
          useInnerText: true
        })
        if (item.checked === undefined) continue
        const box = row.getByRole('checkbox', { name: `${item.text}甲` })
        await expect(box).toBeVisible()
        await expect(box).toBeChecked({ checked: item.checked })
      }
    }
  } finally {
    await app.close()
  }
})

test('d183786-border: every list marker in a quote or callout is drawn right of its border', async () => {
  const { app, window, editor } = await start()
  try {
    await editor.click()
    const item = fc.record({
      level: fc.nat(2),
      marker: fc.constantFrom('-', '*', '+', '1.', '9.', '10.', '123)', '- [ ]', '- [x]', '1. [ ]'),
      text: fc.string({ unit: fc.constantFrom(...'项目子任务abc'), minLength: 1, maxLength: 6 })
    })
    const container = fc.oneof(
      fc.integer({ min: 1, max: 3 }).map((depth) => ({ head: [], prefix: '> '.repeat(depth) })),
      fc
        .record({
          kind: fc.constantFrom(
            'note',
            'info',
            'tip',
            'warning',
            'danger',
            'example',
            'quote',
            'x'
          ),
          title: fc.constantFrom('', ' 标题'),
          inner: fc.constantFrom('> ', '> > ')
        })
        .map(({ kind, title, inner }) => ({ head: [`> [!${kind}]${title}`, '>'], prefix: inner }))
    )
    const blocks = fc.array(
      fc.record({ container, items: fc.array(item, { minLength: 1, maxLength: 5 }) }),
      {
        minLength: 1,
        maxLength: 3
      }
    )
    await fc.assert(
      fc.asyncProperty(blocks, fc.boolean(), async (blocks, reading) => {
        const text = blocks.map(({ container, items }) => {
          // Each item nests at most one level below the one before, under that item's text. A
          // number other than 1 cannot interrupt a paragraph, so an empty line comes before it.
          const columns: number[] = []
          const lines = items.flatMap(({ level, marker, text }) => {
            const depth = Math.min(level, columns.length)
            const indent = depth === 0 ? 0 : columns[depth - 1]
            columns.length = depth
            columns.push(indent + marker.split(' ')[0].length + 1)
            const line = `${container.prefix}${' '.repeat(indent)}${marker} ${text}`
            return /^\d/.test(marker) && !/^1[.)]/.test(marker)
              ? [container.prefix.trimEnd(), line]
              : [line]
          })
          return [...container.head, ...lines].join('\n')
        })
        await window.keyboard.press('Meta+A')
        await window.keyboard.insertText(`${text.join('\n\n')}\n\n尾。`)
        const items = blocks.reduce((sum, block) => sum + block.items.length, 0)
        await expect(editor.locator('.cm-line.mote-list')).toHaveCount(items)
        if (reading) {
          await window.keyboard.press('Meta+E')
          await expect(editor).toHaveAttribute('contenteditable', 'false')
        }
        // Each marker the reader sees: the bullet's dot, the number, and the checkbox.
        const markers = await editor.evaluate((content) =>
          [...content.querySelectorAll('.cm-line.mote-list')].flatMap((line) => {
            const style = getComputedStyle(line)
            let border = line.getBoundingClientRect().left + parseFloat(style.borderLeftWidth)
            // A quote inside a callout draws its own bar inside the callout's border.
            if (line.matches('.mote-callout.mote-quote'))
              border += parseFloat(style.backgroundPositionX) + parseFloat(style.backgroundSize)
            const lefts = [...line.querySelectorAll('.mote-task-box input')].map(
              (box) => box.getBoundingClientRect().left
            )
            for (const marker of line.querySelectorAll('.mote-list-marker')) {
              if (getComputedStyle(marker).visibility === 'hidden') continue
              if (marker.matches('.mote-list-marker-bullet')) {
                const dot = getComputedStyle(marker, '::before')
                const right = marker.getBoundingClientRect().right
                lefts.push(right - parseFloat(dot.right) - parseFloat(dot.width))
              } else {
                const range = document.createRange()
                range.selectNodeContents(marker)
                lefts.push(range.getBoundingClientRect().left)
              }
            }
            return lefts.map((left) => ({ line: line.textContent, border, left }))
          })
        )
        if (reading) {
          await window.keyboard.press('Meta+E')
          await expect(editor).toHaveAttribute('contenteditable', 'true')
        }
        expect(markers.length).toBeGreaterThanOrEqual(items)
        for (const marker of markers)
          expect(marker.left, `${marker.line} marker`).toBeGreaterThanOrEqual(marker.border)
      }),
      runs(25)
    )
  } finally {
    await app.close()
  }
})

test('a list inside a quote indents like any list', async () => {
  const { app, editor } = await start()
  try {
    const line = (text: string): Locator => editor.locator('.cm-line').filter({ hasText: text })
    const marker = async (text: string): Promise<{ x: number; right: number }> => {
      const box = (await line(text).locator('.mote-list-marker').boundingBox())!
      return { x: box.x, right: box.x + box.width }
    }
    const step = (await marker('普通内')).right - (await marker('普通外')).right
    expect((await marker('引用内')).right - (await marker('引用外')).right).toBeCloseTo(step, 0)
  } finally {
    await app.close()
  }
})

test('Cmd+Enter turns a line into a task, checks it, then turns it back into text', async () => {
  const { app, window, editor, note } = await start()
  try {
    const row = editor.locator('.cm-line').filter({ hasText: '段落。' })
    const box = row.getByRole('checkbox', { name: '段落。' })
    await row.click()

    await window.keyboard.press('Meta+Enter')
    await expect.poll(note).toContain('\n- [ ] 段落。\n')
    await expect(box).not.toBeChecked()

    await window.keyboard.press('Meta+Enter')
    await expect.poll(note).toContain('\n- [x] 段落。\n')
    await expect(box).toBeChecked()

    await window.keyboard.press('Meta+Enter')
    await expect.poll(note).toContain('\n段落。\n')
    await expect(box).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('Tab indents a task or bullet item into a nested list and Shift+Tab outdents it', async () => {
  const { app, window, editor, note } = await start()
  try {
    const taskRow = editor.locator('.cm-line').filter({ hasText: '待办项' })
    await taskRow.click()
    await window.keyboard.press('Tab')
    await expect.poll(note).toContain('\n  - [ ] 待办项\n')

    await window.keyboard.press('Shift+Tab')
    await expect.poll(note).toContain('\n- [ ] 待办项\n')

    const bulletRow = editor.locator('.cm-line').filter({ hasText: '无序项' })
    await bulletRow.click()
    await window.keyboard.press('Tab')
    await expect.poll(note).toContain('\n  - 无序项\n')

    await window.keyboard.press('Shift+Tab')
    await expect.poll(note).toContain('\n- 无序项\n')
  } finally {
    await app.close()
  }
})

test('nested tasks and bullets render distinct 3-level icons and cap Tab indentation at level 3', async () => {
  const { app, window, editor, note } = await start()
  try {
    const bulletOuter = editor.locator('.cm-line').filter({ hasText: '普通外' })
    const bulletInner = editor.locator('.cm-line').filter({ hasText: '普通内' })
    await expect(bulletOuter).toHaveAttribute('data-list-depth', '1')
    await expect(bulletInner).toHaveAttribute('data-list-depth', '2')

    await bulletInner.click()
    await window.keyboard.press('End')
    await window.keyboard.press('Enter')
    await window.keyboard.insertText('普通三')
    await window.keyboard.press('Tab')
    await expect.poll(note).toContain('\n    - 普通三\n')

    const bulletThird = editor.locator('.cm-line').filter({ hasText: '普通三' })
    await expect(bulletThird).toHaveAttribute('data-list-depth', '3')

    // Pressing Tab at level 3 keeps it at level 3 without adding 4th-level indentation
    await window.keyboard.press('Tab')
    await expect.poll(note).toContain('\n    - 普通三\n')
    await expect.poll(note).not.toContain('\n      - 普通三\n')

    // Nested tasks carry per-level depth attributes (1 -> 2 -> 3)
    const taskOuter = editor.locator('.cm-line').filter({ hasText: '待办项' })
    await taskOuter.click()
    await window.keyboard.press('End')
    await window.keyboard.press('Enter')
    await window.keyboard.insertText('子待办')
    await window.keyboard.press('Tab')
    await window.keyboard.press('Enter')
    await window.keyboard.insertText('微步骤')
    await window.keyboard.press('Tab')
    await expect.poll(note).toContain('- [ ] 待办项\n  - [ ] 子待办\n    - [ ] 微步骤')

    const taskSecond = editor.locator('.cm-line').filter({ hasText: '子待办' })
    const taskThird = editor.locator('.cm-line').filter({ hasText: '微步骤' })
    await expect(taskOuter.locator('.mote-task-box')).toHaveAttribute('data-depth', '1')
    await expect(taskSecond.locator('.mote-task-box')).toHaveAttribute('data-depth', '2')
    await expect(taskThird.locator('.mote-task-box')).toHaveAttribute('data-depth', '3')

    // Tab at level 3 task does not indent to level 4
    await window.keyboard.press('Tab')
    await expect.poll(note).not.toContain('      - [ ] 微步骤')
  } finally {
    await app.close()
  }
})
