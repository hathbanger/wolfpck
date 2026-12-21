import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { codexServer } from '../runtime/codex.ts'
import { tempDir } from './fixtures/pack.ts'

test('unconfined Codex close reaps an app-server that ignores SIGTERM', { timeout: 5_000 }, async (t) => {
  const dir = tempDir(t, 'wolfpack-codex-shutdown-')
  const executable = join(dir, 'codex')
  writeFileSync(executable, `#!${process.execPath}
    process.on('SIGTERM', () => {});
    setTimeout(() => process.exit(99), 4000);
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const request = JSON.parse(line);
      if (request.id) console.log(JSON.stringify({ id: request.id, result: {} }));
    });
  `, { mode: 0o700 })
  const server = codexServer(executable, dir, dir)
  await server.init()
  const closed = server.close()
  assert.equal(server.close(), closed)
  assert.equal(await Promise.race([closed, delay(2_000, 'timeout', { ref: false })]), null)
})
