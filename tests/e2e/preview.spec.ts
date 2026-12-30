import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fc from 'fast-check'
import { cp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

const fixture = 'tests/fixtures/vaults/preview'

// A property in the real window tries a few inputs. Shrinking stops in time for the test's limit,
// and a run too slow to try them all fails instead of passing on fewer. The diagram properties
// call test.slow() and pass a longer limit: on a slow CI runner they can take over 20 s.
const runs = (
  numRuns: number,
  interruptAfterTimeLimit = 20_000
): { numRuns: number; interruptAfterTimeLimit: number; markInterruptAsFailure: boolean } => ({
  numRuns,
  interruptAfterTimeLimit,
  markInterruptAsFailure: true
})

// Resolves after CodeMirror has measured and drawn its cursor and selection layers.
const frames = (): Promise<void> =>
  new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))

const words = fc.string({
  unit: fc.constantFrom(...'标题正文生活笔记abcXYZ'),
  minLength: 1,
  maxLength: 8
})

const lineOf = (editor: Locator, text: string): Locator =>
  editor.locator('.cm-line').filter({ hasText: text })

const style = (locator: Locator, property: string): Promise<string> =>
  locator.evaluate((node, name) => getComputedStyle(node).getPropertyValue(name), property)

async function openNote(window: Page, name: string): Promise<Locator> {
  await window.getByRole('treeitem', { name, exact: true }).click()
  const editor = window.getByRole('textbox', { name: '编辑器' })
  await expect(editor).toHaveAttribute('data-note-path', `${name}.md`)
  return editor
}

async function start(
  name: string
): Promise<{ app: ElectronApplication; window: Page; vault: string }> {
  const info = test.info()
  const vault = info.outputPath('vault')
  await cp(fixture, vault, { recursive: true })
  const app = await launch(info.outputPath('settings'))
  const window = await app.firstWindow()
  await openVault(app, window, vault)
  await expect(window.getByRole('treeitem', { name, exact: true })).toBeVisible()
  return { app, window, vault }
}

test('cursor height scales with heading font size', async () => {
  const { app, window } = await start('行内')
  try {
    const editor = await openNote(window, '行内')
    await editor.click()
    await window.keyboard.press('Meta+A')
    await window.keyboard.type('## ')
    await expect(editor.locator('.cm-line')).toHaveCount(1)
    // The note is now one h2 line, so the cursor is on it whatever the click hit.
    const cursorPerFontSize = (): Promise<number> =>
      window.evaluate(() => {
        const cursor = document.querySelector('.cm-cursor')
        const line = document.querySelector('.cm-line.mote-h2')
        if (!cursor || !line) return 0
        return (
          cursor.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(line).fontSize)
        )
      })
    await expect.poll(cursorPerFontSize).toBeGreaterThan(1.2)
  } finally {
    await app.close()
  }
})

test('03b19e5: the empty line with the cursor under a heading is one body line tall', async () => {
  const { app, window } = await start('行内')
  try {
    const editor = await openNote(window, '行内')
    await editor.click()
    const heading = fc.oneof(
      fc
        .tuple(fc.integer({ min: 1, max: 6 }), words)
        .map(([level, text]) => `${'#'.repeat(level)} ${text}`),
      fc
        .tuple(words, fc.constantFrom('=', '-'), fc.integer({ min: 2, max: 6 }))
        .map(([text, mark, length]) => `${text}\n${mark.repeat(length)}`)
    )
    const note = fc
      .record({
        before: fc.option(words, { nil: '' }),
        heading,
        empty: fc.integer({ min: 1, max: 4 }),
        after: fc.option(words, { nil: '' })
      })
      .chain((note) => fc.record({ note: fc.constant(note), at: fc.nat(note.empty - 1) }))
    await fc.assert(
      fc.asyncProperty(note, async ({ note: { before, heading, empty, after }, at }) => {
        // The cursor ends where the second insert ends: at the start of empty line `at`.
        await window.keyboard.press('Meta+A')
        await window.keyboard.insertText(`${'\n'.repeat(empty - at)}${after}`)
        await window.keyboard.press('Meta+ArrowUp')
        await window.keyboard.insertText(
          `${before && `${before}\n\n`}${heading}\n${'\n'.repeat(at)}`
        )
        await window.evaluate(frames)
        const seen = await window.evaluate(() => {
          const box = (selector: string): DOMRect | undefined =>
            document.querySelector(selector)?.getBoundingClientRect()
          const content = document.querySelector('.cm-content')!
          return {
            body: Number.parseFloat(getComputedStyle(content).lineHeight),
            line: box('.cm-line.cm-activeLine'),
            caret: box('.cm-cursor-primary'),
            heading: [...document.querySelectorAll('.cm-line.mote-h')]
              .at(-1)
              ?.getBoundingClientRect()
          }
        })
        const { body, line, caret } = seen
        if (!line || !caret || !seen.heading) throw new Error(`missing ${JSON.stringify(seen)}`)
        expect(line.height).toBeCloseTo(body, 0)
        expect(caret.top).toBeGreaterThanOrEqual(seen.heading.bottom)
        expect(caret.top).toBeGreaterThanOrEqual(line.top - 0.5)
        expect(caret.bottom).toBeLessThanOrEqual(line.bottom + 0.5)
      }),
      runs(25)
    )
  } finally {
    await app.close()
  }
})

test('live preview hides syntax away from the selection and shows it at the selection', async () => {
  const { app, window, vault } = await start('行内')
  try {
    const inline = join(vault, '行内.md')
    const original = await readFile(inline, 'utf8')
    const editor = await openNote(window, '行内')
    const styled = lineOf(editor, '这一行有')
    const links = lineOf(editor, '双链')
    await expect(styled).toHaveText('这一行有 粗体、斜体、删除线、高亮 和 行内代码。')
    await expect(links).toHaveText('双链 目标，带别名的 别名，不存在的 不存在的笔记。')
    await expect(lineOf(editor, 'Markdown 链接')).toHaveText(
      'Markdown 链接 目标笔记，不存在的 缺失，外部 示例网站，裸网址 https://example.com/path 结束。'
    )
    const text = await editor.innerText()
    for (const mark of ['**', '==', '~~', '`', '[[', '](', '# '])
      expect(text, `visible text has no ${mark}`).not.toContain(mark)

    const bold = styled.getByText('粗体', { exact: true })
    expect(await style(bold, 'font-weight')).toBe('700')
    const bodySize = Number.parseFloat(await style(styled, 'font-size'))
    expect(Number.parseFloat(await style(lineOf(editor, '行内元素'), 'font-size'))).toBeGreaterThan(
      bodySize
    )
    // A found link is body ink over an accent underline. A missing link has its own color.
    const body = await style(styled, 'color')
    const found = links.getByText('别名', { exact: true })
    const missing = await style(links.getByText('不存在的笔记', { exact: true }), 'color')
    expect(await style(found, 'color')).toBe(body)
    expect(await style(found, 'text-decoration-line')).toContain('underline')
    expect(await style(found, 'text-decoration-color')).not.toBe(body)
    expect(missing).not.toBe(body)

    // Only the element the selection touches shows its source.
    await bold.click()
    await expect(styled).toHaveText('这一行有 **粗体**、斜体、删除线、高亮 和 行内代码。')
    await window.keyboard.press('ArrowDown')
    await expect(styled).toHaveText('这一行有 粗体、斜体、删除线、高亮 和 行内代码。')
    // A click on a link follows it, so a click right after the link puts the cursor at its end.
    const alias = await links.getByText('别名', { exact: true }).boundingBox()
    if (!alias) throw new Error('no alias on screen')
    await window.mouse.click(alias.x + alias.width + 2, alias.y + alias.height / 2)
    await expect(links).toHaveText('双链 目标，带别名的 [[目标|别名]]，不存在的 不存在的笔记。')
    await window.screenshot({ path: test.info().outputPath('inline.png') })
    expect(await readFile(inline, 'utf8')).toBe(original)

    // A wrapped list line starts under the item's text, and Enter continues the list.
    const list = await openNote(window, '列表')
    const long = lineOf(list, '第二项')
    await expect(long).toHaveText(/^•第二项/)
    const starts = await long.evaluate((line) => {
      const text = [...line.childNodes].find((node) => node.textContent?.startsWith('第二项'))
      const range = document.createRange()
      range.selectNodeContents(text!)
      return [...range.getClientRects()].map((rect) => Math.round(rect.left))
    })
    expect(starts.length).toBeGreaterThan(1)
    expect(new Set(starts).size).toBe(1)
    await lineOf(list, '第三项').click()
    await window.keyboard.press('End')
    await window.keyboard.press('Enter')
    await window.keyboard.insertText('第四项')
    await expect
      .poll(() => readFile(join(vault, '列表.md'), 'utf8'))
      .toContain('- 第三项\n- 第四项\n\n1. 有序一')

    // Properties are presented as a foldable card when concealed. Clicking reveals editable YAML.
    const properties = await openNote(window, '属性')
    const card = properties.locator('.fm-foldable-card')
    await expect(card).toBeVisible()
    await card.click()
    const opening = properties.locator('.cm-line').first()
    await expect(opening).toHaveText('---')
    const title = lineOf(properties, 'title: 属性示例')
    await title.click()
    await window.keyboard.press('End')
    await window.keyboard.insertText('二')
    await expect
      .poll(() => readFile(join(vault, '属性.md'), 'utf8'))
      .toBe(
        '---\ntitle: 属性示例二\ntags: [测试, mote]\nrelated: "[[目标]]"\n---\n# 属性\n\n正文。\n'
      )
  } finally {
    await app.close()
  }
})

test('Cmd+E switches to reading mode and back', async () => {
  const { app, window, vault } = await start('行内')
  try {
    const inline = join(vault, '行内.md')
    const original = await readFile(inline, 'utf8')
    const editor = await openNote(window, '行内')
    const styled = lineOf(editor, '这一行有')
    const hidden = '这一行有 粗体、斜体、删除线、高亮 和 行内代码。'
    await styled.getByText('粗体', { exact: true }).click()
    await expect(styled).toHaveText('这一行有 **粗体**、斜体、删除线、高亮 和 行内代码。')

    await window.keyboard.press('Meta+E')
    await expect(window.getByRole('button', { name: '切换到实时预览' })).toBeVisible()
    await expect(editor).toHaveAttribute('contenteditable', 'false')
    await expect(styled).toHaveText(hidden)
    await styled.getByText('粗体', { exact: true }).click()
    await window.keyboard.insertText('不该出现')
    await window.keyboard.press('Enter')
    await expect(styled).toHaveText(hidden)

    // The mode belongs to the window, so another note opens in reading mode too. mote saves a
    // changed note before it opens another, so the typing above would be on disk by now.
    const list = await openNote(window, '列表')
    await expect(list).toHaveAttribute('contenteditable', 'false')
    expect(await readFile(inline, 'utf8')).toBe(original)
    await openNote(window, '行内')
    await expect(editor).toHaveAttribute('contenteditable', 'false')

    await window.keyboard.press('Meta+E')
    await expect(window.getByRole('button', { name: '切换到阅读模式' })).toBeVisible()
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    await window.getByRole('button', { name: '切换到阅读模式' }).click()
    await expect(editor).toHaveAttribute('contenteditable', 'false')
    await window.getByRole('button', { name: '切换到实时预览' }).click()
    await styled.getByText('行内代码', { exact: true }).click()
    await window.keyboard.press('End')
    await window.keyboard.insertText('可以输入')
    await expect.poll(() => readFile(inline, 'utf8')).toContain('`行内代码`。可以输入\n')
  } finally {
    await app.close()
  }
})

type Rgb = [number, number, number]

function parseColor(color: string): Rgb {
  const hex = color.match(/^#(?:[0-9a-f]{2})?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  if (hex) return [hex[1], hex[2], hex[3]].map((part) => Number.parseInt(part, 16)) as Rgb
  const rgb = color.match(/^rgba?\((\d+), (\d+), (\d+)/)
  if (!rgb) throw new Error(`unknown color ${color}`)
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
}

// WCAG 2 contrast ratio.
function contrast(a: Rgb, b: Rgb): number {
  const luminance = (color: Rgb): number => {
    const [r, g, b] = color.map((value) => {
      const c = value / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

test('the window follows the system color scheme', async () => {
  const { app, window } = await start('行内')
  try {
    const editor = await openNote(window, '行内')
    // Playwright emulates a light scheme by default. Turn that off so the system setting applies.
    await window.emulateMedia({ colorScheme: null })
    const seen: Record<string, { background: Rgb; text: Rgb }> = {}
    for (const scheme of ['dark', 'light'] as const) {
      await app.evaluate(({ nativeTheme }, source) => {
        nativeTheme.themeSource = source
      }, scheme)
      await expect
        .poll(() => window.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
        .toBe(scheme === 'dark')
      const colors = await editor.evaluate((content) => {
        let node: Element | null = content
        while (node && getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)')
          node = node.parentElement
        return {
          background: node ? getComputedStyle(node).backgroundColor : '',
          text: getComputedStyle(content).color
        }
      })
      const background = parseColor(colors.background)
      const text = parseColor(colors.text)
      expect(contrast(background, text), `${scheme} text contrast`).toBeGreaterThanOrEqual(4.5)
      const frame = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].getBackgroundColor()
      )
      expect(parseColor(frame), `${scheme} window background`).toEqual(background)
      seen[scheme] = { background, text }
      await window.screenshot({ path: test.info().outputPath(`${scheme}.png`) })
    }
    expect(seen.dark.background).not.toEqual(seen.light.background)
    expect(seen.dark.text).not.toEqual(seen.light.text)
    expect(contrast(seen.dark.background, [0, 0, 0])).toBeLessThan(2)
    expect(contrast(seen.light.background, [255, 255, 255])).toBeLessThan(1.1)
  } finally {
    await app.close()
  }
})

test('Cmd+Shift+D switches between dark and light scheme', async () => {
  const { app, window } = await start('行内')
  try {
    await openNote(window, '行内')
    await window.emulateMedia({ colorScheme: null })
    // The toolbar has no theme button. The shortcut and the View menu switch it.
    await expect(window.locator('.theme-toggle')).toHaveCount(0)

    const initialIsDark = await window.evaluate(
      () => matchMedia('(prefers-color-scheme: dark)').matches
    )

    await window.keyboard.press('Meta+Shift+KeyD')
    await expect
      .poll(() => window.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
      .toBe(!initialIsDark)

    await window.keyboard.press('Meta+Shift+KeyD')
    await expect
      .poll(() => window.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
      .toBe(initialIsDark)
  } finally {
    await app.close()
  }
})

test('Cmd+Shift+K cycles the body font through kai, song and hei', async () => {
  const { app, window } = await start('行内')
  try {
    await openNote(window, '行内')

    await expect
      .poll(() => window.evaluate(() => document.documentElement.dataset.font))
      .toBe('kai')

    for (const font of ['song', 'hei', 'kai']) {
      await window.keyboard.press('Meta+Shift+KeyK')
      await expect
        .poll(() => window.evaluate(() => document.documentElement.dataset.font))
        .toBe(font)
    }
  } finally {
    await app.close()
  }
})

// A note of diagrams, each with a few text lines under it, and maybe lines above the first.
// Every text line is unique, and every diagram is new to mote, so it is drawn afresh.
let drawings = 0
const diagram = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.tuple(
      fc.constantFrom('LR', 'TD'),
      fc.array(words, { minLength: 1, maxLength: 4 })
    )
  },
  // A diagram mermaid cannot draw shows its message and its code instead.
  { weight: 1, arbitrary: fc.constant(['LR', []] as [string, string[]]) }
)
const diagramNote = fc.record({
  above: fc.nat(1),
  sections: fc.array(fc.record({ diagram, lines: fc.integer({ min: 1, max: 3 }) }), {
    minLength: 1,
    maxLength: 4
  })
})
type DiagramNote = { above: number; sections: { diagram: [string, string[]]; lines: number }[] }

// The note's Markdown and its text lines. Drawn again, the same input is new to mote.
function diagrams({ above, sections }: DiagramNote): { text: string; lines: string[] } {
  const lines: string[] = []
  const line = (): string => {
    lines.push(`第${lines.length + 1}行`)
    return lines[lines.length - 1]
  }
  const blocks = Array.from({ length: above }, line)
  for (const { diagram, lines: count } of sections) {
    const [direction, labels] = diagram
    const nodes = labels.length
      ? labels.map((label, i) => (i ? `  n${i - 1} --> n${i}[${label}]` : `  n0[${label}]`))
      : ['  A -->']
    blocks.push(
      ['```mermaid', `graph ${direction}`, `  %% ${++drawings}`, ...nodes, '```'].join('\n')
    )
    blocks.push(...Array.from({ length: count }, line))
  }
  return { text: blocks.join('\n\n'), lines }
}

// Clicks a text line that is on screen, at a fraction of its text's width, and returns the
// text of the line the cursor went to and of the line that was clicked.
async function clickLine(
  window: Page,
  lines: string[],
  which: number,
  at: number
): Promise<{ clicked: string; cursor: string }> {
  const point = await window.evaluate(
    ({ lines, which, at }) => {
      const view = document.querySelector('.editor-content .cm-scroller')!.getBoundingClientRect()
      const shown = [...document.querySelectorAll('.editor-content .cm-content > .cm-line')]
        .filter((line) => lines.includes(line.textContent ?? ''))
        .map((line) => {
          const range = document.createRange()
          range.selectNodeContents(line)
          return { text: line.textContent!, box: range.getBoundingClientRect() }
        })
        .filter(({ box }) => box.top >= view.top && box.bottom <= view.bottom)
      const { text, box } = shown[which % shown.length]
      return { text, x: box.left + (at / 100) * box.width, y: box.top + box.height / 2 }
    },
    { lines, which, at }
  )
  await window.mouse.click(point.x, point.y)
  await window.evaluate(frames)
  const cursor = await window.evaluate(
    () => document.querySelector('.editor-content .cm-activeLine')?.textContent ?? ''
  )
  return { clicked: point.text, cursor }
}

test('614bafc: a click on any line of a note with diagrams puts the cursor on that line', async () => {
  test.slow()
  const { app, window } = await start('行内')
  try {
    const editor = await openNote(window, '行内')
    await editor.click()
    await fc.assert(
      fc.asyncProperty(
        diagramNote,
        fc.nat(),
        fc.integer({ min: 0, max: 99 }),
        async (note, which, at) => {
          const { text, lines } = diagrams(note)
          await window.keyboard.press('Meta+A')
          await window.keyboard.insertText(text)
          await window.keyboard.press('Meta+E')
          await expect(editor).toHaveAttribute('contenteditable', 'false')
          await expect(editor.locator('.mote-mermaid')).toHaveCount(note.sections.length)
          await expect(editor.locator('.mote-mermaid-pending')).toHaveCount(0)
          await window.evaluate(frames)
          const { clicked, cursor } = await clickLine(window, lines, which, at)
          await window.keyboard.press('Meta+E')
          await expect(editor).toHaveAttribute('contenteditable', 'true')
          expect(cursor).toBe(clicked)
        }
      ),
      runs(15, 45_000)
    )
  } finally {
    await app.close()
  }
})

test('after the scheme changes, even while diagrams draw, a click on any line puts the cursor on that line', async () => {
  test.slow()
  const { app, window } = await start('行内')
  try {
    const editor = await openNote(window, '行内')
    await editor.click()
    const scheme = async (source: 'light' | 'dark'): Promise<void> => {
      await app.evaluate(({ nativeTheme }, source) => {
        nativeTheme.themeSource = source
      }, source)
      await expect
        .poll(() => window.evaluate(() => document.documentElement.dataset.theme))
        .toBe(source)
    }
    const drawn = async (count: number): Promise<void> => {
      await expect(editor.locator('.mote-mermaid')).toHaveCount(count)
      await expect(editor.locator('.mote-mermaid-pending')).toHaveCount(0)
    }
    // Back to light while the dark drawings are still coming, or once they have all come.
    const settled = fc.oneof({ weight: 3, arbitrary: fc.constant(false) }, fc.constant(true))
    await fc.assert(
      fc.asyncProperty(
        diagramNote,
        settled,
        fc.nat(),
        fc.integer({ min: 0, max: 99 }),
        async (note, settled, which, at) => {
          const { text, lines } = diagrams(note)
          // mote has the light drawings before the note opens in the dark.
          await scheme('light')
          await window.keyboard.press('Meta+A')
          await window.keyboard.insertText(text)
          await drawn(note.sections.length)
          await window.keyboard.press('Meta+A')
          await window.keyboard.insertText('空')
          await scheme('dark')
          await window.keyboard.press('Meta+A')
          await window.keyboard.insertText(text)
          await window.evaluate(frames)
          if (settled) await drawn(note.sections.length)
          await scheme('light')
          await drawn(note.sections.length)
          await window.evaluate(frames)
          const { clicked, cursor } = await clickLine(window, lines, which, at)
          expect(cursor).toBe(clicked)
        }
      ),
      runs(8, 45_000)
    )
  } finally {
    await app.close()
  }
})

// A flowchart of nodes in any shape, some inside a subgraph, which mermaid draws as a group.
const shapedNode = fc.tuple(
  fc.constantFrom(['[', ']'], ['(', ')'], ['([', '])'], ['{', '}'], ['((', '))'], ['{{', '}}']),
  words
)
const flowchart = fc.record({
  direction: fc.constantFrom('LR', 'TD'),
  nodes: fc.array(shapedNode, { minLength: 1, maxLength: 4 }),
  grouped: fc.nat(4)
})

test('1e88121: in either scheme, nothing in a diagram casts a shadow', async () => {
  test.slow()
  const { app, window } = await start('行内')
  try {
    const editor = await openNote(window, '行内')
    await editor.click()
    await fc.assert(
      fc.asyncProperty(
        flowchart,
        fc.constantFrom('light' as const, 'dark' as const),
        async ({ direction, nodes, grouped }, scheme) => {
          await app.evaluate(({ nativeTheme }, source) => {
            nativeTheme.themeSource = source
          }, scheme)
          await expect
            .poll(() => window.evaluate(() => document.documentElement.dataset.theme))
            .toBe(scheme)
          const lines = nodes.map(([[open, close], label], i) => `  n${i}${open}${label}${close}`)
          const group = ['  subgraph g[组]', ...lines.slice(0, grouped), '  end']
          const edges = nodes.slice(1).map((_, i) => `  n${i} --> n${i + 1}`)
          const text = ['```mermaid', `graph ${direction}`, `  %% ${++drawings}`]
            .concat(grouped ? [...group, ...lines.slice(grouped)] : lines, edges, '```')
            .join('\n')
          // The cursor ends on the line below, so live preview draws the diagram.
          await window.keyboard.press('Meta+A')
          await window.keyboard.insertText(`${text}\n\n图下面一行`)
          const svg = editor.locator('.mote-mermaid svg')
          await expect(svg).toHaveCount(1)
          await expect(editor.locator('.mote-mermaid-pending')).toHaveCount(0)
          const shadows = await svg.evaluate((root) =>
            [...root.querySelectorAll('*')]
              .filter((element) => getComputedStyle(element).filter !== 'none')
              .map((element) => `${element.tagName}.${element.getAttribute('class')}`)
          )
          expect(shadows).toEqual([])
        }
      ),
      runs(10, 45_000)
    )
  } finally {
    await app.close()
  }
})

// Each drawn diagram whose node fill, node border or font differs from the CSS variables of the
// current theme and font, as its index and what differs.
function staleDiagrams(): string[] {
  const probe = document.createElement('div')
  probe.style.cssText =
    'background-color: var(--diagram-node); border: 1px solid var(--diagram-node-border); font-family: var(--font-text)'
  document.body.append(probe)
  const {
    backgroundColor: fill,
    borderTopColor: border,
    fontFamily: font
  } = getComputedStyle(probe)
  probe.remove()
  return [...document.querySelectorAll('.editor-content .mote-mermaid svg')].flatMap((svg, i) => {
    const shape = getComputedStyle(svg.querySelector('.node rect')!)
    const seen = { fill: shape.fill, border: shape.stroke, font: getComputedStyle(svg).fontFamily }
    const want = { fill, border, font }
    return (['fill', 'border', 'font'] as const)
      .filter((key) => seen[key] !== want[key])
      .map((key) => `${i} ${key}: ${seen[key]} instead of ${want[key]}`)
  })
}

test('diagrams take the colors and font chosen last, even when they change while diagrams draw', async () => {
  test.slow()
  const { app, window } = await start('行内')
  try {
    const editor = await openNote(window, '行内')
    await editor.click()
    const fonts = ['kai', 'song', 'hei']
    const shown = (): Promise<{ theme?: string; font?: string }> =>
      window.evaluate(() => {
        const { theme, font } = document.documentElement.dataset
        return { theme, font }
      })
    // A switch of the color scheme or of the body font. The next one comes at once, while the
    // diagrams are still drawing, or once the switch has landed and they all have drawn.
    const change = fc.record({
      to: fc.constantFrom('light', 'dark', 'font'),
      settled: fc.boolean()
    })
    await fc.assert(
      fc.asyncProperty(
        diagramNote,
        fc.array(change, { minLength: 1, maxLength: 4 }),
        async (note, changes) => {
          const { text } = diagrams(note)
          const want = await shown()
          const landed = (): Promise<void> => expect.poll(shown).toEqual(want)
          await window.keyboard.press('Meta+A')
          await window.keyboard.insertText(text)
          for (const { to, settled } of changes) {
            if (to === 'font') {
              want.font = fonts[(fonts.indexOf(want.font!) + 1) % fonts.length]
              await window.keyboard.press('Meta+Shift+KeyK')
            } else {
              want.theme = to
              await app.evaluate(({ nativeTheme }, source) => {
                nativeTheme.themeSource = source
              }, to)
            }
            if (!settled) continue
            await landed()
            await expect(editor.locator('.mote-mermaid-pending')).toHaveCount(0)
          }
          await landed()
          await expect(editor.locator('.mote-mermaid')).toHaveCount(note.sections.length)
          await expect.poll(() => window.evaluate(staleDiagrams)).toEqual([])
        }
      ),
      runs(8, 45_000)
    )
  } finally {
    await app.close()
  }
})
