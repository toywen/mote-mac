import { defineConfig } from '@playwright/test'

const ci = !!process.env.CI

export default defineConfig({
  testDir: 'tests/e2e',
  // A committed test.only would skip the rest of the suite and still pass.
  forbidOnly: ci,
  // A CI runner has 3 cores, so the default of half the cores would be one worker.
  workers: ci ? 2 : undefined,
  // CI uploads playwright-report with test-results when a run fails.
  reporter: ci ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list'
})
