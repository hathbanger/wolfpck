import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

// This architecture check runs without a renderer, an IPC parent or npm dependencies.
test('runtime service parses and leaves direct fork IPC and exit to the host', () => {
  const source = readFileSync(new URL('../runtime/service.ts', import.meta.url), 'utf8')
  const js = stripTypeScriptTypes(source)
  assert.match(js, /export async function startRuntime\s*\(/)
  assert.doesNotMatch(js, /\bprocess\s*\.\s*(?:send|on|once|exit)\b/)
})
