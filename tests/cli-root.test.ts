import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { cliRoot, otherServerHint, serving } from '../server/cli-root.ts'
import { installedRoot, supervisorStdout } from '../server/launch-agent.ts'

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-cli-root-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function record(root: string, info: object) {
  mkdirSync(join(root, 'server'), { recursive: true })
  writeFileSync(join(root, 'server', 'server.json'), JSON.stringify(info))
}

// A pid above every platform's maximum, so nothing is running under it.
const dead = 2 ** 30

test('the loaded LaunchAgent root beats the bundled command fallback', () => {
  const installed = () =>
    installedRoot({
      uid: 501,
      platform: 'darwin',
      run: () => ({ ok: true, error: '', output: `\tstdout path = ${supervisorStdout('/srv/wolfpack-dev-fresh')}\n` }),
    })
  const options = { installed, fallback: '/profile/wolfpack-desktop', home: '/home/fixture' }
  assert.equal(cliRoot(undefined, false, options), '/srv/wolfpack-dev-fresh')
  assert.equal(cliRoot('/chosen', false, options), '/chosen')
  assert.equal(cliRoot(undefined, true, options), '/profile/wolfpack-desktop')
  assert.equal(cliRoot(undefined, false, { ...options, installed: () => undefined }), '/profile/wolfpack-desktop')
  assert.equal(
    cliRoot(undefined, false, { ...options, installed: () => undefined, fallback: '' }),
    '/home/fixture/.wolfpack/server-root',
  )
})

test('the hint names only other roots with a live server', (t) => {
  const home = temporary(t)
  const agent = join(home, 'agent')
  const desktop = join(home, 'Library', 'Application Support', 'wolfpack-desktop')
  const options = { installed: () => agent, fallback: desktop, home }
  assert.equal(otherServerHint(desktop, options), '')
  record(agent, { pid: dead })
  assert.equal(serving(agent), false)
  assert.equal(otherServerHint(desktop, options), '')
  record(agent, { pid: dead, primary: process.pid })
  assert.equal(otherServerHint(desktop, options), `\nA server is running for ${agent}. Use --root "${agent}".`)
  assert.equal(otherServerHint(agent, options), '')
  // A failing launchctl leaves the other known roots in the hint.
  record(desktop, { pid: process.pid })
  assert.equal(
    otherServerHint(agent, {
      ...options,
      installed: () => {
        throw Error('launchctl failed')
      },
    }),
    `\nA server is running for ${desktop}. Use --root "${desktop}".`,
  )
})
