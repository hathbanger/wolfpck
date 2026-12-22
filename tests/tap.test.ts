import { existsSync } from 'node:fs'
import test from 'node:test'

const suite = new URL('../private/extensions/tap/test/tap.test.ts', import.meta.url)
if (existsSync(suite)) {
  await import(suite.href)
} else {
  test.skip('TAP extension suite requires the private extension checkout', () => {})
}
