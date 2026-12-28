import assert from 'node:assert/strict'
import { existsSync, writeFileSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { tempDir } from './fixtures/pack.ts'

const { accessibilityGate } = createRequire(import.meta.url)('../desktop/accessibility.cjs')

test('the same authorized operation continues while the system prompt helper is pending', async t => {
  const dir = tempDir(t, 'wolfpack-access-wait-')
  const helper = join(dir,'helper'), prompt = join(dir,'prompt'), granted = join(dir,'granted')
  writeFileSync(helper,`#!/bin/sh
if [ "$1" = request-access ]; then
  echo prompt >> '${prompt}'
  exec sleep 15
fi
if [ -f '${granted}' ]; then echo '{"allowed":true}'; else echo '{"allowed":false}'; fi
`,{mode:0o700})
  const gate = accessibilityGate(helper,{waitMs:15_000,pollMs:25})
  const controller = new AbortController()
  const continuing = gate(() => true,controller.signal)
  let stillActive = true
  const revocable = gate(() => stillActive,new AbortController().signal)
  for (const end = Date.now()+10_000; !existsSync(prompt) && Date.now()<end;) await delay(25)
  assert.ok(existsSync(prompt),'the helper never asked for access')
  stillActive = false
  assert.equal((await revocable)?.outcome,'cancelled')
  writeFileSync(granted,'fixture grant')
  assert.equal(await continuing,undefined)
  assert.equal(readFileSync(prompt,'utf8'),'prompt\n')
})
