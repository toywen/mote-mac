import { defineConfig } from '@playwright/test'

const ci = !!process.env.CI

export default defineConfig({
  testDir: 'tests/e2e',
  // A committed test.only would skip the rest of the suite and still pass.
  forbidOnly: ci,
  // CI runs one test at a time. On a 3-core runner, a second worker gained nothing on the slower
  // shard, and window tests beside another app failed: the 随手记 panel lost focus, and a
  // resized window did not report its new height within 5 s.
  workers: ci ? 1 : undefined,
  // In CI this makes shards split by test, not by file, so they come out even. Locally, files
  // run side by side and the tests in one file run in order, as before.
  fullyParallel: ci,
  projects: [
    {
      name: 'parallel',
      testIgnore: ['quickCapture.spec.ts', 'sidebarFullScreen.spec.ts', 'links.spec.ts'],
      teardown: 'focus'
    },
    // The 随手记 panel hides when it loses focus, and a window another test opens takes the
    // focus. Full screen needs the app frontmost too: macOS drops the transition when another
    // app takes focus. The links tests press Cmd+Option+Left, a menu shortcut that only fires
    // while the app is active. So these tests run as the teardown of the rest: after all of
    // them, one at a time. A teardown runs in every shard, so ci.yml leaves it out of all
    // shards but the first.
    {
      name: 'focus',
      testMatch: ['quickCapture.spec.ts', 'sidebarFullScreen.spec.ts', 'links.spec.ts'],
      fullyParallel: false
    }
  ],
  // CI uploads playwright-report with test-results when a run fails.
  reporter: ci ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list'
})
