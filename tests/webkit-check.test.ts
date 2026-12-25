import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recordCheck } from '../runtime/toolkit/check-receipts.ts'
import { webkitBlocker } from '../runtime/toolkit/webkit-check.ts'

// Synthetic output in Playwright's launch error format.
const path = '/Users/a/Library/Caches/ms-playwright/webkit-2203/pw_run.sh'
const crashed =
  'browserType.launch: Target page, context or browser has been closed\nCall log:\n  - <launching> ' +
  path +
  ' --headless\n'

test('a WebKit launch failure is named', () => {
  const blocker = webkitBlocker('node', crashed)
  assert.equal(blocker?.step, 'browserType.launch')
  assert.equal(blocker?.reason, 'WebKit did not start')
  const missing = "Error: browserType.launch: Executable doesn't exist at " + path
  assert.equal(webkitBlocker('npx', missing)?.reason, 'Playwright WebKit is not installed')
})

// Captured from Playwright 1.66 with WebKit 27.2 in the macOS command sandbox. The same script passes directly on the Mac.
const closed = 'browser.newPage: Target page, context or browser has been closed'

test('a browser that closes before its first page is named, whichever engine it is', () => {
  assert.equal(webkitBlocker('node', closed)?.step, 'browser.newPage')
  assert.equal(webkitBlocker('node', closed)?.reason, 'The browser closed before its first page opened')
  assert.equal(webkitBlocker('cat', closed), undefined)
  assert.equal(webkitBlocker('node', closed.replace('browser.newPage', 'page.click')), undefined)
})

test('other output is left alone', () => {
  assert.equal(webkitBlocker('node', 'webkit smoke passed'), undefined)
  assert.equal(webkitBlocker('node', crashed.replaceAll('webkit-2203', 'chromium-1200')), undefined)
  assert.equal(webkitBlocker('cat', crashed), undefined)
})

test('a check whose WebKit launch failed is never recorded as passed or failed', () => {
  const recorded = (output: string, exitCode: number) => {
    let result: unknown
    const pack = { run: (...args: unknown[]) => void (result = args[4]) }
    const check = { root: '/w', command: 'node', args: ['--test'], exitCode, output, before: 'a', after: 'a' }
    recordCheck(pack as unknown as Parameters<typeof recordCheck>[0], 'i', check)
    return result
  }
  assert.equal(recorded(crashed, 0), 'unverified')
  assert.equal(recorded(crashed, 1), 'unverified')
  assert.equal(recorded(closed, 0), 'unverified')
  assert.equal(recorded('ok', 0), 'passed')
  assert.equal(recorded('boom', 1), 'failed')
})
