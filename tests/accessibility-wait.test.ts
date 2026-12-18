import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'

const { accessibilityGate } = createRequire(import.meta.url)('../desktop/accessibility.cjs')

test('the same authorized operation continues while the system prompt helper is pending', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wolfpack-access-wait-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const helper = join(dir,'helper'), prompt = join(dir,'prompt'), granted = join(dir,'granted')
  writeFileSync(helper,`#!/bin/sh
if [ "$1" = request-access ]; then
  echo prompt >> '${prompt}'
  exec sleep 15
fi
if [ -f '${granted}' ]; then echo '{"allowed":true}'; else echo '{"allowed":false}'; fi
`,{mode:0o700})
  const gate = accessibilityGate(helper,{waitMs:1500,pollMs:25})
  const controller = new AbortController()
  const continuing = gate(() => true,controller.signal)
  let stillActive = true
  const revocable = gate(() => stillActive,new AbortController().signal)
  await delay(200)
  stillActive = false
  assert.equal((await revocable)?.outcome,'cancelled')
  writeFileSync(granted,'fixture grant')
  assert.equal(await continuing,undefined)
  assert.equal(readFileSync(prompt,'utf8'),'prompt\n')
})
