import test from 'node:test'
import assert from 'node:assert/strict'
import { pairingCode, pastedPairingCode } from '../ui/pairing-code.ts'

test('a typed pairing code is uppercase, without dash or spaces, and at most 8 characters', () => {
  assert.equal(pairingCode('abcd'), 'ABCD')
  assert.equal(pairingCode('ab-c d'), 'ABCD')
  assert.equal(pairingCode('abcd-12345'), 'ABCD1234')
})

test('a pasted full code replaces the boxes; over-long text is ignored, fragments stay native', () => {
  for (const text of ['ABCD-1234', 'abcd1234', ' abcd 1234\n']) assert.equal(pastedPairingCode(text), 'ABCD1234')
  assert.equal(pastedPairingCode('Pairing code: ABCD-1234'), null)
  assert.equal(pastedPairingCode('12'), undefined)
})
