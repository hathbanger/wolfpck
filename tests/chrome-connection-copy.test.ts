import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { readConnection } from '../chrome/src/server.ts'

const require = createRequire(import.meta.url)
const { copyChromeConnection } = require('../desktop/chrome-extension.cjs')
const result = { link: 'https://pack.example.test/#ABCD-EFGH', expires: Date.now() + 600_000 }
const ready = () => {}

test('Chrome copy writes the member link in main and returns only the expiration', async () => {
  const events: string[] = []
  const reply = await copyChromeConnection(
    { pairingLink: async (role: string) => (events.push(role), result) },
    {
      writeText(link: string) {
        assert.deepEqual(readConnection(link), { url: 'https://pack.example.test', code: 'ABCD-EFGH' })
        events.push('copy')
      },
    },
    () => events.push('current'),
  )
  assert.deepEqual(events, ['member', 'current', 'copy'])
  assert.deepEqual(reply, { expires: result.expires })
})

test('unavailable, rejected, or invalid connection requests leave the clipboard alone', async () => {
  const clipboard = { writeText: () => assert.fail('Unexpected clipboard write') }
  await assert.rejects(copyChromeConnection({}, clipboard, ready), /Mac that runs the server/)
  const denied = {
    async pairingLink() {
      throw Error('The server is locked down.')
    },
  }
  await assert.rejects(copyChromeConnection(denied, clipboard, ready), /server is locked down/)
  const empty = { pairingLink: async () => ({ ...result, link: '' }) }
  await assert.rejects(copyChromeConnection(empty, clipboard, ready), /did not return a usable connection/)
})

test('a stale desktop or failed native write does not report success', async () => {
  const server = { pairingLink: async () => result }
  await assert.rejects(
    copyChromeConnection(server, { writeText: () => assert.fail('Unexpected clipboard write') }, () => {
      throw Error('The desktop connection is changing.')
    }),
    /desktop connection is changing/,
  )
  const clipboard = {
    writeText() {
      throw Error('Clipboard unavailable')
    },
  }
  await assert.rejects(copyChromeConnection(server, clipboard, ready), /couldn’t write to the system clipboard/)
})
