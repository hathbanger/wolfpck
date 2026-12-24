import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { type Fake, fakeService, serve, run, withFixture } from './fixtures/terminal-chat.ts'

test('a send that applies after the client times out is confirmed by resending its key, once', () =>
  withFixture(async ({ profile, p, owner }) => {
    const f: Fake = { keys: [], tasks: [], respondAfter: 6000, after: 8000 }
    const service = fakeService(p, owner, f)
    const server = await serve(profile, p, async (args) => {
      const id = await service(args)
      f.respondAfter = 0
      return id
    })
    try {
      const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'hello\n')
      assert.equal(code, 0, out)
      assert.match(out, /may still have been applied|Wolfpack timed out/)
      assert.match(out, /Wolfpack confirmed the message as/)
      assert.equal(new Set(f.keys).size, 1)
      assert.ok(f.keys.length >= 2)
      assert.equal(f.tasks.length, 1)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  }))

test('a rejected send is not resent and exits 4 with its key', () =>
  withFixture(async ({ profile, p }) => {
    const keys: string[] = []
    const server = await serve(profile, p, (args) => {
      keys.push(args.key)
      throw Error('Rejected')
    })
    try {
      const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'hello\n')
      assert.equal(code, 4, out)
      assert.equal(keys.length, 1)
      assert.match(out, /Rerun with --key ([0-9a-f-]{36})/)
    } finally {
      server.close()
    }
  }))

test('replaying an old key prints that exact result even when it is not among the latest messages', () =>
  withFixture(async ({ profile, p, lead, owner }) => {
    const f: Fake = { keys: [], tasks: [], after: 200 }
    const server = await serve(profile, p, fakeService(p, owner, f))
    try {
      const key = randomUUID()
      assert.equal((await run(['--wait=30', '--key', key, profile, p.id, 'Nova'], 'first\n')).code, 0)
      for (let i = 0; i < 5; i++) p.event(lead, null, owner, 'text', { text: 'Later chatter ' + i })
      const { code, out } = await run(['--wait=30', '--key', key, profile, p.id, 'Nova'], 'first\n')
      assert.equal(code, 0, out)
      assert.equal(f.tasks.length, 1)
      assert.match(out, /Nova: Report ready: https:\/\/pages\.example\/r/)
      assert.doesNotMatch(out.split('\n').slice(-2).join('\n'), /Later chatter/)
    } finally {
      server.close()
    }
  }))
