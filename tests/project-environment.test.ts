import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { broker, brokerOps } from '../runtime/broker.ts'
import { localHost } from '../runtime/host.ts'
import { discoverProjectFacts } from '../runtime/toolkit/project.ts'

test('projectEnvironment reads the runtime process in-process and only for the matching homebase', async (t) => {
  const homebase = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-project-env-')))
  t.after(() => rmSync(homebase, { recursive: true, force: true }))
  const unrelated = join(homebase, 'unrelated')
  mkdirSync(unrelated)
  const marker = 'synthetic-daemon-credential'
  for (const [key, value] of Object.entries({
    GITHUB_WORKSPACE: homebase,
    APP_URL: 'https://daemon-env.example.test/project',
    GH_TOKEN: marker,
  })) {
    const original = process.env[key]
    t.after(() => {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    })
    process.env[key] = value
  }

  // Use the same local host and broker dispatch as wolfpackd, with no desktop or socket.
  const host = localHost({
    broker: broker(brokerOps(() => assert.fail('project discovery must not access the credential store'))),
    notice: () => {},
  })
  const readEnvironment = (root: string) => host.broker('projectEnvironment', { homebase: root })
  const facts = await discoverProjectFacts(homebase, homebase, readEnvironment)
  assert.deepEqual(facts.find((fact) => fact.source === 'Launcher · APP_URL'), {
    kind: 'Website', value: 'https://daemon-env.example.test', source: 'Launcher · APP_URL',
  })
  assert.deepEqual(facts.find((fact) => fact.source === 'Launcher · GH_TOKEN'), {
    kind: 'Integration hint', value: 'GitHub', source: 'Launcher · GH_TOKEN',
  })
  assert.ok(!JSON.stringify(facts).includes(marker))
  assert.deepEqual(await discoverProjectFacts(unrelated, unrelated, readEnvironment), [])
})
