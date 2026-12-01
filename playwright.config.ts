import { defineConfig } from '@playwright/test'

const ci = !!process.env.CI

export default defineConfig({
  testDir: 'tests/e2e',
  // A committed test.only would skip the rest of the suite and still pass.
  forbidOnly: ci,
  // Every test starts its own app on its own temp folders, so tests in one file can run at the
  // same time. Shards then split by test, not by file, and come out even.
  fullyParallel: true,
  // A CI runner has 3 cores, so the default of half the cores would be one worker.
  workers: ci ? 2 : undefined,
  projects: [
    { name: 'parallel', testIgnore: 'quickCapture.spec.ts', teardown: 'focus' },
    // The 随手记 panel hides when it loses focus, and a window another test opens takes the
    // focus. So these tests run as the teardown of the rest: after all of them, one at a time.
    // A teardown runs in every shard, so ci.yml leaves it out of all shards but the first.
    { name: 'focus', testMatch: 'quickCapture.spec.ts', fullyParallel: false }
  ],
  // CI uploads playwright-report with test-results when a run fails.
  reporter: ci ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list'
})
