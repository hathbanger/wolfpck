import assert from 'node:assert/strict'
import test from 'node:test'
import { catalog, toolOutput, toolSpec, type CoreToolId } from '../runtime/toolkit/contracts.ts'
import { toolHandler } from '../runtime/toolkit/handlers/index.ts'
import '../runtime/toolkit/host.ts'

test('every core tool has a contract, an output and a handler', () => {
  for (const id of Object.keys(catalog) as CoreToolId[]) {
    assert.equal(typeof toolHandler(id), 'function', id)
    assert.equal(typeof toolSpec(id).input.safeParse, 'function', id)
    assert.equal(typeof toolOutput(id).safeParse, 'function', id)
  }
})
