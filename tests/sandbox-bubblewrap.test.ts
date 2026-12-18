import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { bubblewrapArgs } from '../runtime/sandbox/bubblewrap.ts'
import { offlinePolicy, run, type LinuxPolicy } from '../runtime/sandbox.ts'

const policy: LinuxPolicy = { backend: 'bubblewrap', workspace: tmpdir(), access: 'read-only', network: 'offline' }

test('Linux mounts and network are explicit, with no direct execution on policy mismatch', () => {
  const args = bubblewrapArgs(policy, ['python3', '--version'])
  assert.ok(args.includes('--unshare-user'))
  assert.ok(args.includes('--disable-userns'))
  assert.ok(args.includes('--new-session'))
  assert.ok(args.includes('--clearenv'))
  assert.ok(!args.includes('--share-net'))
  assert.ok(!args.includes('--bind'))
  assert.deepEqual(args.slice(-3), ['--', 'python3', '--version'])
  assert.ok(bubblewrapArgs({ ...policy, network: 'online' }, ['true']).includes('--share-net'))
  assert.throws(() => bubblewrapArgs({ ...policy, workspace: '/' }, ['true']))
  assert.throws(() => bubblewrapArgs({ ...policy, network: 'bad' as never }, ['true']))
  const command = { argv: ['true'], launch: () => assert.fail('unexpected launch') }
  if (process.platform !== 'linux') assert.throws(() => run(policy, command), /No sandbox backend/)
  if (process.platform !== 'darwin') assert.throws(() => run(offlinePolicy, command), /No sandbox backend/)
  if (process.platform === 'linux') assert.deepEqual(run(policy, {
    argv: ['true'],
    guard: { file: 'guard', lock: 'lock', timeoutMs: 50 },
    launch: (file, args) => [file, ...args],
  }), ['guard', 'run', 'lock', '50', 'bwrap', '--sync-fd', '4', ...bubblewrapArgs(policy, ['true']).filter(arg => arg !== '--new-session')])
})

test('unchanged Seatbelt launch and guard argument order', { skip: process.platform !== 'darwin' }, () => {
  const command = { argv: ['/usr/bin/true'], launch: (file: string, args: string[]) => [file, ...args] }
  assert.deepEqual(run(offlinePolicy, command), ['/usr/bin/sandbox-exec', '-p', offlinePolicy, '/usr/bin/true'])
  assert.deepEqual(run(offlinePolicy, { ...command, guard: { file: 'guard', lock: 'lock', timeoutMs: 50 } }),
    ['guard', 'run', 'lock', '50', 'sandbox-exec', '-p', offlinePolicy, '/usr/bin/true'])
})

test('actual Bubblewrap workspace, toolchains and TCP policy', { skip: process.platform !== 'linux' || process.env.WOLFPACK_BWRAP_PROOF !== '1' }, async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'wp-bwrap-workspace-'))
  const server = createServer((socket) => socket.end())
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const execute = (overrides: Partial<LinuxPolicy>, ...argv: string[]) => run(
      { ...policy, workspace, ...overrides },
      { argv, launch: (file, args) => spawnSync(file, args, { encoding: 'utf8', timeout: 5000 }) },
    )
    const shell = execute({ access: 'write' }, '/bin/sh', '-ec', [
      'node --version; python3 --version; cargo --version',
      'printf ok > inside',
      'if (printf nope > /outside); then exit 10; fi',
    ].join('\n'))
    assert.equal(shell.status, 0, shell.stderr || String(shell.error))
    assert.match(shell.stdout, /v\d+.*\nPython .*\ncargo /)
    assert.equal(readFileSync(join(workspace, 'inside'), 'utf8'), 'ok')
    const readonly = execute({}, '/bin/sh', '-c', 'printf nope > inside')
    assert.equal(readonly.status, 2, readonly.stderr || String(readonly.error))
    assert.equal(readFileSync(join(workspace, 'inside'), 'utf8'), 'ok')
    const connect = ['python3', '-c', `import socket; socket.create_connection(('127.0.0.1', ${address.port}), 1).close()`]
    const online = execute({ network: 'online' }, ...connect)
    assert.equal(online.status, 0, online.stderr || String(online.error))
    const offline = execute({}, ...connect)
    assert.equal(offline.status, 1, offline.stderr || String(offline.error))
    assert.match(offline.stderr, /ConnectionRefusedError|Network is unreachable/)
  } finally {
    server.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})
