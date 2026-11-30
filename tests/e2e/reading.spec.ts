import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fc from 'fast-check'
import { appendFile, cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, openVault } from './app'

const fixture = 'tests/fixtures/vaults/preview'

// A property in the real window tries a few inputs. Shrinking stops in time for the test's 30 s
// limit, and a run too slow to try them all fails instead of passing on fewer.
const runs = (
  numRuns: number
): { numRuns: number; interruptAfterTimeLimit: number; markInterruptAsFailure: boolean } => ({
  numRuns,
  interruptAfterTimeLimit: 20_000,
  markInterruptAsFailure: true
})

// Resolves after CodeMirror has measured and drawn its cursor and selection layers.
const frames = (): Promise<void> =>
  new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))

const lineOf = (editor: Locator, text: string): Locator =>
  editor.locator('.cm-line').filter({ hasText: text })

async function openNote(window: Page, name: string): Promise<Locator> {
  await window.getByRole('treeitem', { name, exact: true }).click()
  const editor = window.getByRole('textbox', { name: '编辑器' })
  await expect(editor).toHaveAttribute('data-note-path', `${name}.md`)
  return editor
}

async function start(): Promise<{ app: ElectronApplication; window: Page; vault: string }> {
  const info = test.info()
  const vault = info.outputPath('vault')
  await cp(fixture, vault, { recursive: true })
  const app = await launch(info.outputPath('settings'))
  const window = await app.firstWindow()
  await openVault(app, window, vault)
  await expect(window.getByRole('treeitem', { name: '图表', exact: true })).toBeVisible()
  return { app, window, vault }
}

test('reading mode renders mermaid diagrams and embedded notes', async () => {
  const { app, window, vault } = await start()
  const errors: string[] = []
  window.on('pageerror', (error) => errors.push(error.message))
  window.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  try {
    const original = await readFile(join(vault, '图表.md'), 'utf8')
    const editor = await openNote(window, '图表')
    const diagrams = editor.locator('.mote-mermaid')
    // A working diagram draws an svg; a broken one shows its code and mermaid's message.
    await expect(diagrams.first().locator('svg')).toBeVisible()
    await expect(diagrams.first()).toContainText('开始')
    await expect(diagrams.nth(1)).toContainText('A --> (')
    await expect(diagrams.nth(1).locator('.mote-mermaid-message')).not.toBeEmpty()
    await expect(lineOf(editor, 'const b = 2')).toBeVisible()
    await expect(editor).not.toContainText('```')

    // In live preview a click on the diagram, or the cursor at its edge, shows its source.
    // Up and Down skip a block widget, as CodeMirror does for every block widget.
    await diagrams.first().click()
    await expect(lineOf(editor, '```mermaid')).toHaveCount(1)
    await expect(lineOf(editor, '开始 --> 结束')).toBeVisible()
    await expect(diagrams).toHaveCount(1)
    await lineOf(editor, '图下面一行').click()
    await expect(diagrams).toHaveCount(2)
    await window.keyboard.press('Home')
    await window.keyboard.press('ArrowLeft')
    await window.keyboard.press('ArrowLeft')
    await expect(lineOf(editor, '开始 --> 结束')).toBeVisible()
    await lineOf(editor, '图下面一行').click()
    await expect(diagrams).toHaveCount(2)

    // Reading mode never shows the source.
    await window.keyboard.press('Meta+E')
    await expect(editor).toHaveAttribute('contenteditable', 'false')
    await expect(diagrams.first().locator('svg')).toBeVisible()
    await window.screenshot({ path: test.info().outputPath('mermaid.png') })
    expect(await readFile(join(vault, '图表.md'), 'utf8')).toBe(original)

    // An embed shows the note under its name. Links in it resolve from the note's folder.
    const host = join(vault, '嵌入.md')
    const hostText = await readFile(host, 'utf8')
    await openNote(window, '嵌入')
    const embeds = editor.locator('.mote-embed')
    const whole = embeds.nth(0)
    await expect(whole.locator('.mote-embed-title')).toHaveText('计划')
    await expect(whole).toContainText('计划的正文')
    await expect(whole.locator('.mote-link', { hasText: '附注' })).not.toHaveClass(
      /mote-link-missing/
    )
    // A heading shows its section, a block id its block, a missing heading a missing link.
    const section = embeds.nth(1)
    await expect(section).toContainText('只属于目标这一节')
    await expect(section).toContainText('目标下面的细节')
    await expect(section).not.toContainText('风险')
    await expect(embeds.nth(2)).toContainText('这一段有块 ID。')
    await expect(embeds.nth(2)).not.toContainText('风险')
    await expect(embeds.nth(3).locator('.mote-link-missing')).toHaveText('计划#不存在的标题')

    // A note already in the chain above, and a fourth level, show as links.
    const cycle = embeds.filter({ has: window.getByRole('button', { name: '循环甲' }) })
    await expect(cycle).toContainText('甲的正文')
    await expect(cycle).toContainText('乙的正文')
    await expect(cycle.locator('.mote-link', { hasText: '循环甲' })).toBeVisible()
    const deep = embeds.filter({ has: window.getByRole('button', { name: '深一' }) })
    await expect(deep).toContainText('深三的正文')
    await expect(deep.locator('.mote-link', { hasText: '深四' })).toBeVisible()
    await expect(deep).not.toContainText('深四的正文')
    await expect(embeds).toHaveCount(9)
    await window.screenshot({ path: test.info().outputPath('embeds.png') })

    // A change from outside shows in the embed.
    await appendFile(join(vault, '项目', '计划.md'), '\n外部写入的一行。\n')
    await expect(whole).toContainText('外部写入的一行。')

    // In live preview the embed's line shows its source while the cursor is on it.
    await window.keyboard.press('Meta+E')
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    await lineOf(editor, '嵌入下面一行').click()
    await window.keyboard.press('Home')
    await window.keyboard.press('ArrowLeft')
    await window.keyboard.press('ArrowLeft')
    await expect(lineOf(editor, '![[计划]]')).toBeVisible()
    await lineOf(editor, '嵌入下面一行').click()
    await expect(lineOf(editor, '![[计划]]')).toHaveCount(0)
    // A press on the embed's text leaves the focus in the note.
    await whole.getByText('计划的正文', { exact: false }).click()
    await expect(editor).toBeFocused()
    expect(await readFile(host, 'utf8')).toBe(hostText)

    // A click on a link inside the embed follows it; a click on the name opens the note.
    await whole.locator('.mote-link', { hasText: '附注' }).click()
    await expect(editor).toHaveAttribute('data-note-path', '项目/附注.md')
    await openNote(window, '嵌入')
    await whole.locator('.mote-embed-title').click()
    await expect(editor).toHaveAttribute('data-note-path', '项目/计划.md')

    // An embed of the open note's own section shows the editor's text before it is saved.
    await openNote(window, '自身')
    const own = editor.locator('.mote-embed')
    await expect(own).toContainText('第二节的文字。')
    await lineOf(editor, '第二节的文字。').and(editor.locator(':scope > .cm-line')).click()
    await window.keyboard.press('End')
    await window.keyboard.insertText('新加')
    await expect(own).toContainText('第二节的文字。新加')
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('559fd5d: reading mode draws no caret wherever a click or a key puts the cursor', async () => {
  const { app, window } = await start()
  try {
    const editor = await openNote(window, '块')
    await editor.click()
    const word = fc.string({
      unit: fc.constantFrom(...'阅读正文光标abc'),
      minLength: 1,
      maxLength: 12
    })
    const text = fc.array(word, { minLength: 1, maxLength: 5 }).map((words) => words.join(' '))
    const block = fc.oneof(
      text,
      text.map((text) => `## ${text}`),
      text.map((text) => `> ${text}`),
      text.map((text) => `- ${text}`),
      text.map((text) => `> [!note]\n> ${text}`),
      text.map((text) => ['```', text, '```'].join('\n'))
    )
    // A click at a fraction of the editor's visible text area, or a key that moves the cursor.
    const click = fc.tuple(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 0, max: 99 }))
    const key = fc.constantFrom(
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Home',
      'End',
      'Meta+ArrowUp',
      'Meta+ArrowDown',
      'Alt+ArrowRight',
      'Shift+ArrowLeft'
    )
    const step = fc.oneof(click, key)
    const note = fc.array(block, { minLength: 1, maxLength: 5 })
    await fc.assert(
      fc.asyncProperty(
        note,
        click,
        fc.array(step, { maxLength: 3 }),
        async (note, first, steps) => {
          await window.keyboard.press('Meta+A')
          await window.keyboard.insertText(note.join('\n\n'))
          await window.keyboard.press('Meta+E')
          await expect(editor).toHaveAttribute('contenteditable', 'false')
          const carets: { step: string | number[]; caret: DOMRect }[] = []
          for (const step of [first, ...steps]) {
            if (typeof step === 'string') await window.keyboard.press(step)
            else {
              const area = await editor.evaluate((content) => {
                const box = content.getBoundingClientRect()
                const view = content.parentElement!.getBoundingClientRect()
                const top = Math.max(box.top, view.top)
                return {
                  left: box.left,
                  width: box.width,
                  top,
                  height: Math.min(box.bottom, view.bottom) - top
                }
              })
              await window.mouse.click(
                area.left + (step[0] / 100) * area.width,
                area.top + (step[1] / 100) * area.height
              )
            }
            await window.evaluate(frames)
            const drawn = await window.evaluate(() =>
              [...document.querySelectorAll('.editor-content .cm-cursor')]
                .filter((caret) => getComputedStyle(caret).display !== 'none')
                .map((caret) => caret.getBoundingClientRect().toJSON() as DOMRect)
                .filter((caret) => caret.height > 0)
            )
            carets.push(...drawn.map((caret) => ({ step, caret })))
          }
          await window.keyboard.press('Meta+E')
          await expect(editor).toHaveAttribute('contenteditable', 'true')
          expect(carets).toEqual([])
        }
      ),
      runs(10)
    )
  } finally {
    await app.close()
  }
})

test('753ba14-focus: in reading mode a jump from search or backlinks focuses the note on its selected hit', async () => {
  const { app, window, vault } = await start()
  try {
    const editor = await openNote(window, '目标')
    await window.keyboard.press('Meta+E')
    await expect(editor).toHaveAttribute('contenteditable', 'false')
    const word = fc.string({
      unit: fc.constantFrom(...'壬癸子丑寅卯辰巳'),
      minLength: 1,
      maxLength: 8
    })
    const link = fc.option(word, { nil: undefined }).map((label) => ({ label }))
    const block = fc.record({
      prefix: fc.constantFrom('', '## ', '> ', '- ', '1. '),
      word,
      link,
      rest: fc.array(fc.oneof(word, link), { maxLength: 2 })
    })
    const source = fc.array(block, { minLength: 1, maxLength: 4 })
    // Which hit to jump to: from search, a part of one of the note's words; or a backlink.
    const jump = fc.oneof(
      fc.record({ query: fc.tuple(fc.nat(), fc.nat(), fc.integer({ min: 1, max: 3 })) }),
      fc.record({ backlink: fc.nat() })
    )
    let notes = 0
    await fc.assert(
      fc.asyncProperty(source, jump, async (blocks, jump) => {
        const name = `来源${++notes}`
        const words: string[] = []
        const links: { from: number; text: string }[] = []
        let text = ''
        for (const { prefix, word, link, rest } of blocks) {
          text += prefix
          for (const part of [word, link, ...rest]) {
            if (typeof part === 'string') {
              words.push(part)
              text += `${part} `
            } else {
              links.push({ from: text.length, text: part.label ?? '目标' })
              text += `[[目标${part.label ? `|${part.label}` : ''}]] `
            }
          }
          text += '\n\n'
        }
        await writeFile(join(vault, `${name}.md`), text)
        let hit: Locator
        let expected: (from: number) => string
        if ('query' in jump) {
          const [which, at, length] = jump.query
          const chosen = words[which % words.length]
          const query = chosen.slice(at % chosen.length, (at % chosen.length) + length)
          const search = window.getByRole('searchbox', { name: '搜索' })
          if (!(await search.isVisible())) await window.keyboard.press('Meta+Shift+F')
          await search.fill(query)
          hit = window
            .getByRole('list', { name: '搜索结果' })
            .locator(`button.hit[data-path="${name}.md"]`)
          await expect(hit).toHaveCount(text.split(query).length - 1)
          expected = () => query
        } else {
          const files = window.getByRole('button', { name: '文件', exact: true })
          if (await files.isVisible()) await files.click()
          await openNote(window, '目标')
          const badge = window.locator('.title-relation-badge')
          if ((await badge.getAttribute('aria-expanded')) !== 'true') await badge.click()
          hit = window
            .getByRole('list', { name: '反向链接列表' })
            .locator(`button.hit[data-path="${name}.md"]`)
          await expect(hit).toHaveCount(links.length)
          expected = (from) => links.find((link) => link.from === from)!.text
        }
        const pick = hit.nth(
          ('query' in jump ? jump.query[0] : jump.backlink) % (await hit.count())
        )
        const from = Number(await pick.getAttribute('data-from'))
        await pick.click()
        await expect(editor).toHaveAttribute('data-note-path', `${name}.md`)
        await window.evaluate(frames)
        const seen = await editor.evaluate((content) => {
          const selection = getSelection()!
          const pieces = [...document.querySelectorAll('.cm-selectionBackground')].map((piece) =>
            piece.getBoundingClientRect()
          )
          // Every character of the selected text lies under the drawn selection.
          const chars = selection.rangeCount ? [...selection.getRangeAt(0).getClientRects()] : []
          const covered = chars.every((char) => {
            const x = char.left + char.width / 2
            const y = char.top + char.height / 2
            return pieces.some((p) => p.left <= x && x <= p.right && p.top <= y && y <= p.bottom)
          })
          return {
            focused: document.activeElement === content,
            text: selection.toString(),
            covered
          }
        })
        expect(seen).toEqual({ focused: true, text: expected(from), covered: true })
      }),
      runs(8)
    )
  } finally {
    await app.close()
  }
})

test('92029be-layout: an embedded note lines up with its embed, at any nesting', async () => {
  const { app, window, vault } = await start()
  try {
    const editor = await openNote(window, '块')
    await editor.click()
    const word = fc.string({
      unit: fc.constantFrom(...'嵌入正文段落abc'),
      minLength: 1,
      maxLength: 10
    })
    const text = fc.array(word, { minLength: 1, maxLength: 6 }).map((words) => words.join(' '))
    const block = fc.oneof(
      text,
      text.map((text) => `## ${text}`),
      text.map((text) => `> ${text}`),
      text.map((text) => `- ${text}`),
      text.map((text) => `1. ${text}`)
    )
    const blocks = fc.array(block, { maxLength: 3 })
    // The host's blocks, then one note's blocks per level of nesting, outermost first.
    const levels = fc.array(fc.tuple(blocks, blocks), { minLength: 1, maxLength: 3 })
    let notes = 0
    await fc.assert(
      fc.asyncProperty(blocks, levels, fc.boolean(), async (host, levels, reading) => {
        const names = levels.map(() => `嵌${++notes}`)
        // Each note ends with a word of its own, so the test knows when its embed has drawn.
        for (const [level, [before, after]] of levels.entries()) {
          const inner = names[level + 1] ? [`![[${names[level + 1]}]]`] : []
          const body = [...before, ...inner, ...after, `尾${names[level]}`].join('\n\n')
          await writeFile(join(vault, `${names[level]}.md`), body)
        }
        await window.keyboard.press('Meta+A')
        await window.keyboard.insertText([...host, `![[${names[0]}]]`, '下文'].join('\n\n'))
        if (reading) {
          await window.keyboard.press('Meta+E')
          await expect(editor).toHaveAttribute('contenteditable', 'false')
        }
        const embeds = editor.locator('.mote-embed')
        await expect(embeds).toHaveCount(names.length)
        for (const name of names) await expect(editor).toContainText(`尾${name}`)
        await window.evaluate(frames)
        // For each embed: its text area inside its border and padding, where its title starts,
        // and where the nested note's lines and blocks sit.
        const seen = await embeds.evaluateAll((embeds) =>
          embeds.map((embed) => {
            const box = embed.getBoundingClientRect()
            const style = getComputedStyle(embed)
            const side = (name: string): number => parseFloat(style.getPropertyValue(name))
            const area = {
              left: box.left + side('border-left-width') + side('padding-left'),
              right: box.right - side('border-right-width') - side('padding-right'),
              bottom: box.bottom - side('border-bottom-width') - side('padding-bottom')
            }
            const title = embed.querySelector(':scope > .mote-embed-title')!.getBoundingClientRect()
            const nested = embed.querySelector(':scope > .mote-embed-content')!
            const content = nested.querySelector('.cm-content')!
            // Each line or block of the nested note, by its margin box.
            const children = [...content.children].map((child) => {
              const rect = child.getBoundingClientRect()
              const margin = getComputedStyle(child)
              return {
                top: rect.top - parseFloat(margin.marginTop),
                bottom: rect.bottom + parseFloat(margin.marginBottom)
              }
            })
            const lines = [...content.querySelectorAll(':scope > .cm-line')].map((line) =>
              line.getBoundingClientRect().toJSON()
            )
            return {
              area,
              title: title.left,
              lines: lines.map((line) => ({ left: line.left, right: line.right })),
              top: children[0].top - nested.getBoundingClientRect().top,
              bottom: area.bottom - children[children.length - 1].bottom
            }
          })
        )
        if (reading) {
          await window.keyboard.press('Meta+E')
          await expect(editor).toHaveAttribute('contenteditable', 'true')
        }
        for (const { area, title, lines, top, bottom } of seen) {
          expect(title).toBeCloseTo(area.left, 0)
          for (const line of lines) {
            expect(line.left).toBeCloseTo(area.left, 0)
            expect(line.right).toBeCloseTo(area.right, 0)
          }
          expect(top).toBeCloseTo(0, 0)
          expect(bottom).toBeCloseTo(0, 0)
        }
      }),
      runs(10)
    )
  } finally {
    await app.close()
  }
})
