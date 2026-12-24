import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('the bundled wolfpack command leaves server selection to wolfpackctl unless WOLFPACK_ROOT is set', (t) => {
  const resources = temporary(t)
  mkdirSync(join(resources, 'bin'))
  mkdirSync(join(resources, 'app', 'server'), { recursive: true })
  const cli = join(resources, 'bin', 'wolfpack')
  copyFileSync(join(import.meta.dirname, '../scripts/wolfpack-cli.sh'), cli)
  // A recording stand-in for wolfpackctl: no server or LaunchAgent is touched.
  symlinkSync(process.execPath, join(resources, 'wolfpack-node'))
  writeFileSync(
    join(resources, 'app', 'server', 'ctl.ts'),
    'console.log(JSON.stringify([...process.argv.slice(2), "default=" + (process.env.WOLFPACK_DEFAULT_ROOT ?? "")]))\n',
  )
  const run = (env: Record<string, string>, ...args: string[]) =>
    JSON.parse(
      execFileSync('/bin/sh', [cli, ...args], {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', HOME: '/home/fixture', ...env },
      }),
    )
  const desktop = 'default=/home/fixture/Library/Application Support/wolfpack-desktop'

  assert.deepEqual(run({}, 'packs'), ['packs', desktop])
  assert.deepEqual(run({}, '--root', '/chosen', 'packs'), ['--root', '/chosen', 'packs', desktop])
  assert.deepEqual(run({ WOLFPACK_ROOT: '/env root' }, 'packs'), ['--root', '/env root', 'packs', 'default='])
  // wolfpackctl takes the last --root, so an explicit flag still beats WOLFPACK_ROOT.
  assert.deepEqual(run({ WOLFPACK_ROOT: '/env' }, '--root', '/chosen', 'packs'), [
    '--root',
    '/env',
    '--root',
    '/chosen',
    'packs',
    'default=',
  ])
})

test('wolfpackctl names the running server when the chosen root has none, or only a stale record', async (t) => {
  const home = temporary(t)
  const record = (root: string, pid: number) => {
    mkdirSync(join(root, 'server'), { recursive: true })
    writeFileSync(join(root, 'server', 'server.json'), JSON.stringify({ pid }))
  }
  const running = join(home, '.wolfpack', 'server-root')
  record(running, process.pid)
  const chosen = join(home, 'chosen')
  const packs = () =>
    new Promise<{ code: unknown; stderr: string }>((done) =>
      execFile(
        process.execPath,
        [join(import.meta.dirname, '../server/ctl.ts'), '--root', chosen, 'packs'],
        { env: { ...process.env, HOME: home, WOLFPACK_DEFAULT_ROOT: '' }, timeout: 30_000 },
        (error, _stdout, stderr) => done({ code: error?.code ?? 0, stderr }),
      ),
    )
  for (const stale of [false, true]) {
    if (stale) record(chosen, 2 ** 30)
    const result = await packs()
    assert.equal(result.code, 1)
    assert.ok(result.stderr.includes(`wolfpackd is not running for ${chosen}`), result.stderr)
    assert.ok(result.stderr.includes(`A server is running for ${running}.`), result.stderr)
  }
})
