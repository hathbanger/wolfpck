import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deploymentDrainMessage } from '../runtime/deployment-maintenance.ts'
import { type Fake, fakeService, serve, run, withFixture } from './fixtures/terminal-chat.ts'

test('a drain hold is retried with the same key until Wolfpack accepts it', () =>
  withFixture(async ({ profile, p, owner }) => {
    const f: Fake = { keys: [], tasks: [] }
    const service = fakeService(p, owner, f)
    let refusals = 2
    const server = await serve(profile, p, (args) => {
      if (refusals-- > 0) {
        f.keys.push(args.key)
        throw Error(deploymentDrainMessage)
      }
      return service(args)
    })
    try {
      const { code, out } = await run(['--wait=40', profile, p.id, 'Nova'], 'hello\n')
      assert.equal(code, 0, out)
      assert.equal(new Set(f.keys).size, 1)
      assert.equal(f.tasks.length, 1)
    } finally {
      server.close()
    }
  }))

test('input and EOF that arrive before the first read are not lost', () =>
  withFixture(async ({ profile, p, owner }) => {
    const f: Fake = { keys: [], tasks: [], after: 500 }
    const server = await serve(profile, p, fakeService(p, owner, f), 1500)
    try {
      assert.equal((await run(['--wait=10', profile, p.id, 'Nova'], '')).code, 0)
      const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'early\n')
      assert.equal(code, 0, out)
      assert.equal(f.keys.length, 1)
    } finally {
      server.close()
    }
  }))

test('--message-file sends a multi-line body once, never as commands, from a file or stdin', () =>
  withFixture(async ({ profile, p, owner }) => {
    const sent: string[] = []
    const f: Fake = { keys: [], tasks: [], after: 200 }
    const service = fakeService(p, owner, f)
    const server = await serve(profile, p, (args) => {
      sent.push(args.text)
      return service(args)
    })
    const body = 'Line one\n/steer abc not a command\n\nLast line'
    const file = join(profile, 'message.txt')
    writeFileSync(file, body + '\n')
    try {
      const fromFile = await run(['--wait=30', '--message-file', file, profile, p.id, 'Nova'], '')
      assert.equal(fromFile.code, 0, fromFile.out)
      const fromStdin = await run(['--wait=30', '--message-file', '-', profile, p.id, 'Nova'], body)
      assert.equal(fromStdin.code, 0, fromStdin.out)
      assert.deepEqual(sent, [body, body])
      assert.equal(f.tasks.length, 2)
      assert.equal((await run(['--message-file', join(profile, 'missing.txt'), profile, p.id, 'Nova'], '')).code, 2)
    } finally {
      server.close()
    }
  }))
