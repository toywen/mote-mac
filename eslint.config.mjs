import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import eslintConfigPrettier from '@electron-toolkit/eslint-config-prettier'
import eslintPluginReact from 'eslint-plugin-react'
import eslintPluginReactHooks from 'eslint-plugin-react-hooks'
import eslintPluginReactRefresh from 'eslint-plugin-react-refresh'

const fsWriters = [
  'src/main/vaultFs.ts',
  'src/main/appData.ts',
  'src/main/updater.ts',
  'src/main/notes.ts',
  'src/main/syncState.ts'
]
const electronFree = [
  'src/core/**/*.ts',
  'src/main/notes.ts',
  'src/main/vaultFs.ts',
  'src/main/vault.ts',
  'src/main/sync.ts',
  'src/main/syncRemote.ts',
  'src/main/syncState.ts'
]
const fsPaths = ['node:fs', 'node:fs/promises', 'fs', 'fs/promises'].map((name) => ({
  name,
  allowImportNames: ['watch', 'FSWatcher', 'lstat', 'stat', 'realpath', 'readFile'],
  message:
    "Only src/main/vaultFs.ts changes files in the vault, because it refuses a folder that is a symlink. Get an InVault path from locate() or ensureFolder() and call createFile, overwrite or move. Write mote's own files through src/main/appData.ts."
}))
const lezerMarkdown = {
  name: '@lezer/markdown',
  message:
    'Use markdownParser from src/core/markdown.ts. The editor, the index and rename must parse with one config.'
}
const electronPath = {
  name: 'electron',
  message:
    'tools/*.mjs run this file in plain Node, so it cannot import Electron. Take what you need as an argument, as Vault.trash takes moveToTrash.'
}

const inVault = {
  selector: "TSAsExpression > TSTypeReference[typeName.name='InVault']",
  message:
    'Do not cast to InVault. Call locate() or ensureFolder() from src/main/vaultFs.ts, which check that no folder on the way is a symlink.'
}
const directWindow = {
  selector: "NewExpression[callee.name='BrowserWindow']",
  message:
    'Make every window through createMoteWindow in src/main/moteWindow.ts. It sets the preload, sandbox, contextIsolation and the navigation guards.'
}
const directWebPreferences = {
  selector: "Property[key.name='webPreferences']",
  message:
    'Do not set webPreferences here. createMoteWindow in src/main/moteWindow.ts owns the preload and isolation flags.'
}
const rawResponse = {
  selector: "NewExpression[callee.name='Response']",
  message:
    'Build mote-file responses with refusal() or fileResponse() in src/main/fileResponse.ts. They add nosniff, and a successful response must carry a Content-Security-Policy.'
}
const rawShellPath = {
  selector:
    "MemberExpression[object.name='shell'][property.name=/^(trashItem|showItemInFolder|openPath)$/]",
  message:
    'Use trashPath, showInFolder or openPath from src/main/shellPaths.ts. They take an InVault from locate(), so a symlinked folder cannot point the shell outside the vault.'
}
const rawMarkdownKeymap = {
  selector: "ImportSpecifier[imported.name='insertNewlineContinueMarkup']",
  message:
    'Use continueMarkdownNewline from src/renderer/src/editor/markdown.ts. It force-parses the note and restores the space after a task marker before continuing a list.'
}
const rawMenuBackdrop = {
  selector: "Literal[value='context-menu-backdrop']",
  message:
    'Render menus through MenuLayer in src/renderer/src/MenuLayer.tsx. Its backdrop closes on an outside click, right-click and Escape, and stops the event from reopening another menu.'
}
const syntaxGuards = {
  inVault,
  directWindow,
  directWebPreferences,
  rawResponse,
  rawShellPath,
  rawMarkdownKeymap,
  rawMenuBackdrop
}
const withoutGuards = (...allowed) =>
  Object.entries(syntaxGuards)
    .filter(([name]) => !allowed.includes(name))
    .map(([, rule]) => rule)

function restrictedSyntaxRules() {
  // Each entry names the files it covers and the guard it leaves out (the one place allowed to
  // do it). Every other guard still applies to that file.
  const banned = (exceptions, files, ignores = []) => ({
    files,
    ignores,
    rules: { 'no-restricted-syntax': ['error', ...withoutGuards(...exceptions)] }
  })
  return [
    banned(
      [],
      ['src/**/*.{ts,tsx}'],
      [
        'src/main/vaultFs.ts',
        'src/main/moteWindow.ts',
        'src/main/fileResponse.ts',
        'src/main/shellPaths.ts',
        'src/renderer/src/editor/markdown.ts',
        'src/renderer/src/MenuLayer.tsx',
        'src/**/*.test.ts'
      ]
    ),
    banned(['rawResponse'], ['src/**/*.test.ts']),
    banned(['inVault'], ['src/main/vaultFs.ts']),
    banned(['directWindow', 'directWebPreferences'], ['src/main/moteWindow.ts']),
    banned(['rawResponse'], ['src/main/fileResponse.ts']),
    banned(['rawShellPath'], ['src/main/shellPaths.ts']),
    banned(['rawMarkdownKeymap'], ['src/renderer/src/editor/markdown.ts']),
    banned(['rawMenuBackdrop'], ['src/renderer/src/MenuLayer.tsx'])
  ]
}

export default defineConfig(
  {
    ignores: [
      '**/node_modules',
      '**/dist',
      '**/out',
      'verify-artifacts',
      '.claude/worktrees',
      'diagnosis'
    ]
  },
  tseslint.configs.recommended,
  eslintPluginReact.configs.flat.recommended,
  eslintPluginReact.configs.flat['jsx-runtime'],
  {
    settings: {
      react: {
        version: 'detect'
      }
    }
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': eslintPluginReactHooks,
      'react-refresh': eslintPluginReactRefresh
    },
    rules: {
      ...eslintPluginReactHooks.configs.recommended.rules,
      ...eslintPluginReactRefresh.configs.vite.rules
    }
  },
  {
    files: ['tools/**/*.mjs', '.claude/skills/**/*.{mjs,js}'],
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'off'
    }
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [...fsWriters, 'src/**/*.test.ts', ...electronFree],
    rules: { 'no-restricted-imports': ['error', { paths: [...fsPaths, lezerMarkdown] }] }
  },
  {
    files: electronFree,
    ignores: [...fsWriters, 'src/**/*.test.ts', 'src/core/markdown.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: [...fsPaths, electronPath, lezerMarkdown] }]
    }
  },
  {
    files: fsWriters.filter((file) => electronFree.includes(file)),
    rules: { 'no-restricted-imports': ['error', { paths: [electronPath] }] }
  },
  // Each guardrail below is a class of past bug. Keep the selectors in one list so adding a
  // rule to a file that already has another cannot silently drop it.
  ...restrictedSyntaxRules(),
  {
    files: ['tests/e2e/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...[
          "CallExpression[callee.property.name='waitForTimeout']",
          "CallExpression[callee.name='setTimeout']",
          "CallExpression[callee.property.name='setTimeout']"
        ].map((selector) => ({
          selector,
          message:
            'A fixed sleep slows the test, and before a negative assertion it proves nothing. Wait for what the sleep stands for: a locator or state (await expect(locator)...), a value (expect.poll), or an event the app emits. To copy a typing gap, use typingPause from ./app.'
        }))
      ]
    }
  },
  eslintConfigPrettier
)
