import { codexGuardProofPolicy, run } from '../runtime/sandbox.ts'
// Observe the installed client's real outbound tool schema using an isolated local provider.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { accountFlags, textOnlyCatalog } from '../runtime/codex-account.ts'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
const dir = mkdtempSync(join(tmpdir(), 'wolfpack-native-fixture-')),
  model = 'fixture',
  guard = resolve('.build/native/codex-guard'),
  lock = join(dir, 'lock')
const server = createServer(async (req, res) => {
  let data = ''
  for await (const chunk of req) data += chunk
  const body = JSON.parse(data)
  assert.equal(body.model, model)
  assert.deepEqual(body.tools, [])
  assert(JSON.stringify(body.input).includes(expectedMode), "Installed Codex did not advertise the selected workspace permission")
  observed = true
  res
    .writeHead(400, { 'content-type': 'application/json' })
    .end('{"error":{"message":"End of fixture"}}')
})
let observed = false
let expectedMode: 'read-only' | 'workspace-write' = 'read-only'
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const catalog = join(dir, 'catalog.json')
  writeFileSync(catalog, JSON.stringify(textOnlyCatalog(model)))
  for (const mode of ['read-only', 'workspace-write'] as const) {
    expectedMode = mode
    observed = false
    const flags = accountFlags(model, catalog, dir, mode)
    const config = {
      model_provider: 'fixture',
      'model_providers.fixture.name': 'Local fixture',
      'model_providers.fixture.base_url':
        'http://127.0.0.1:' + (server.address() as AddressInfo).port,
      'model_providers.fixture.wire_api': 'responses',
    }
    for (const [key, value] of Object.entries(config))
      flags.push('-c', key + '=' + JSON.stringify(value))
    const child = spawn('codex', [...flags, '--ephemeral', '-'], {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir, CODEX_HOME: dir },
      stdio: ['pipe', 'ignore', 'ignore'],
      signal: AbortSignal.timeout(35000),
    })
    const exit = once(child, 'close')
    child.stdin.end('Reply in plain text.')
    await exit
    assert(observed)
  }
  console.log('PASS installed Codex advertised each selected workspace permission and exposed zero native tools in both modes')
  const other = join(dir, 'sandbox')
  mkdirSync(other)
  const guardedSleep = (timeoutMs: number) => run(codexGuardProofPolicy, {
    argv: ['/bin/sleep', '20'],
    guard: { file: guard, lock, timeoutMs },
    launch: (command, argv) => spawn(command, argv, {
      cwd: other, stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    }),
  })
  const sleeper = guardedSleep(30000)
  const closed = once(sleeper, 'close')
  for (
    let i = 0;
    i < 100 && spawnSync(guard, ['check', lock]).status !== 75;
    i++
  )
    await new Promise((r) => setTimeout(r, 20))
  assert.equal(spawnSync(guard, ['check', lock]).status, 75)
  sleeper.stdio[3]!.destroy()
  await closed
  assert.equal(spawnSync(guard, ['check', lock]).status, 0)
  const shortTurn = guardedSleep(250)
  assert.equal((await once(shortTurn, 'close'))[0], 124)
  assert.equal(spawnSync(guard, ['check', lock]).status, 0)
  console.log('PASS native deadline expires at the supplied allowance and reports a distinct timeout')
  console.log(
    'PASS supervisor pipe closure stops native work and releases the membership lock',
  )
} finally {
  server.closeAllConnections()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
