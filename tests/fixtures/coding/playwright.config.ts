import { defineConfig } from '@playwright/test'
import { browserBinary } from '../../../runtime/toolkit/browser'
export default defineConfig({
  testDir: '.',
  testMatch: 'persistence.spec.ts',
  outputDir: '../../../.proof/coding-browser',
  workers: 1,
  use: { launchOptions: { executablePath: browserBinary() } },
})
