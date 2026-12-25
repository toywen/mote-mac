import { test, expect } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { launch, openVault } from './app'
import { checkEntryTimes } from './fileTimes'

test('file and folder entries retain filesystem times without a sidebar time panel; opening changes no bytes', async () => {
  const root = resolve(test.info().outputPath('vault'))
  const settings = test.info().outputPath('settings')
  await mkdir(root, { recursive: true })
  let app = await launch(settings)
  try {
    let window = await app.firstWindow()
    await openVault(app, window, root)
    await window.evaluate(async (dir) => {
      const folder = await window.mote.createFolder(dir, undefined, 'folder')
      await window.mote.createNoteInVault(dir, folder, 'note')
    }, root)
    await window.locator('[data-path="folder"][role="treeitem"]').click()
    await checkEntryTimes(window, root, 'folder')
    await checkEntryTimes(window, root, 'folder/note.md')
    await window.evaluate(async (dir) => {
      const path = 'folder/note.md' as Parameters<typeof window.mote.readNote>[1]
      const note = await window.mote.readNote(dir, path)
      await window.mote.writeNote(dir, path, 'saved\n', note!.hash)
    }, root)
    await checkEntryTimes(window, root, 'folder/note.md')
    await checkEntryTimes(window, root, 'folder')
    await window.evaluate(async (dir) => {
      await window.mote.renameOrMove(dir, 'folder' as never, 'renamed' as never, false)
      await window.mote.renameOrMove(
        dir,
        'renamed/note.md' as never,
        'renamed/new.md' as never,
        false
      )
    }, root)
    await checkEntryTimes(window, root, 'renamed')
    await checkEntryTimes(window, root, 'renamed/new.md')
    await app.close()
    const hash = (): string =>
      execFileSync(process.execPath, ['tools/hash-vault.mjs', root], { encoding: 'utf8' })
    const before = hash()
    app = await launch(settings)
    window = await app.firstWindow()
    await expect(window.getByRole('tree', { name: '文件树' })).toBeVisible()
    await checkEntryTimes(window, root, 'renamed')
    await checkEntryTimes(window, root, 'renamed/new.md')
    await window.locator('[data-path="renamed/new.md"][role="treeitem"]').click()
    await expect(window.locator('.cm-editor')).toBeVisible()
    expect(hash()).toBe(before)
    await writeFile(
      test.info().outputPath('hash-vault.json'),
      JSON.stringify({ before, after: hash() }, null, 2)
    )
    await test.info().attach('hash-vault-before-after', {
      body: JSON.stringify({ before, after: hash() }),
      contentType: 'application/json'
    })
    await window.screenshot({ path: test.info().outputPath('file-tree-no-time-panel.png') })
  } finally {
    await app.close()
  }
})
