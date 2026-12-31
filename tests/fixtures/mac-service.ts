import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

/** Starts a macOS service outside any sandbox. `answers` tells whether it did what a program under these rules asked. */
export async function macService(t: TestContext, dir: string, marker: string) {
  const program = join(dir, 'mac-service')
  const source = fileURLToPath(new URL('./mac-service.c', import.meta.url))
  const built = spawnSync('/usr/bin/clang', ['-Wno-deprecated-declarations', '-o', program, source], { encoding: 'utf8' })
  assert.equal(built.status, 0, built.stderr)
  const name = 'test.wolfpack.service.' + randomUUID()
  const service = spawn(program, ['serve', name, marker], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => service.kill())
  await new Promise<void>((up, fail) => {
    service.stdout.once('data', () => up())
    service.once('error', fail)
    service.once('close', (code) => fail(Error('The service ended with ' + code)))
  })
  const run = (policy: string | undefined, args: string[]) => {
    const [file, argv] = policy ? ['/usr/bin/sandbox-exec', ['-p', policy, program, ...args]] : [program, args]
    const { status, stdout, stderr } = spawnSync(file as string, argv as string[], { cwd: dir, encoding: 'utf8', timeout: 20_000 })
    assert.equal(status, 0, stderr)
    return stdout.trim()
  }
  return {
    program,
    find: (policy: string, names: string[]) => run(policy, ['find', ...names]),
    async answers(policy?: string) {
      rmSync(marker, { force: true })
      const said = run(policy, ['ask', name])
      for (let i = 0; i < 20 && !existsSync(marker); i++) await new Promise((next) => setTimeout(next, 25))
      assert.equal(existsSync(marker), said === 'sent', said)
      return said === 'sent'
    },
  }
}
