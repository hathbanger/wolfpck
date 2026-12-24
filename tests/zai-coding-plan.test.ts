import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyZaiCodingPlanFailure as classify,
  isZaiCodingPlanModel,
  zaiCodingPlanEndpoint,
} from '../runtime/zai-coding-plan.ts'

import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { InMemoryCredentialStore, InMemoryModelsStore } from '@earendil-works/pi-ai'
import { matchesZaiEnrollment, zaiPiProvider } from '../runtime/zai-coding-plan.ts'

test('enrollment matches only an independently verified Personal key at the exact credential version', () => {
  const actual = { ref: 'synthetic-slot', version: 3 }
  const evidence = { credential: actual, keyType: 'personal-coding-plan' } as const
  assert.equal(matchesZaiEnrollment(actual, evidence), true)
  assert.equal(matchesZaiEnrollment(actual, undefined), false)
  for (const keyType of ['standard', 'compatible', 'team', 'unknown'] as const) {
    assert.equal(matchesZaiEnrollment(actual, { ...evidence, keyType }), false)
  }
  for (const other of [
    { ...actual, ref: 'other-slot' },
    { ...actual, version: 4 },
  ]) {
    assert.equal(matchesZaiEnrollment(other, evidence), false)
  }
  for (const invalid of [
    { ...actual, ref: ' ' },
    { ...actual, version: 0 },
  ]) {
    assert.equal(matchesZaiEnrollment(invalid, { ...evidence, credential: invalid }), false)
  }
})

test('managed Pi refuses new and resumed Z.ai sessions before transport without exact enrollment', async () => {
  const { runZaiCodingPlanPi } = await import('../runtime/pi.ts')
  let requests = 0
  for (const file of [undefined, 'synthetic-resume.jsonl']) {
    for (const verified of [
      undefined,
      { credential: { ref: 'synthetic', version: 1 }, keyType: 'personal-coding-plan' as const },
    ]) {
      await assert.rejects(
        runZaiCodingPlanPi({
          dir: '',
          file,
          binding: { provider: 'zai-coding-plan', model: 'glm-5.4' },
          instructions: '',
          prompt: '',
          zaiEnrollment: () => ({ actual: { ref: 'synthetic', version: 2 }, verified }),
          request: async () => {
            requests++
            throw Error('unexpected dispatch')
          },
        }),
        /Verified Personal Coding Plan enrollment required/,
      )
    }
  }
  assert.equal(requests, 0)
})

const now = Date.parse('2026-12-20T12:00:00Z')

test('both allowlisted models resolve on the pinned Pi zai provider without credentials or network', async () => {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsStore: new InMemoryModelsStore(),
    modelsPath: null,
    allowModelNetwork: false,
  })
  for (const id of ['glm-5.4', 'glm-5.3-flash']) {
    const model = runtime.getModel(zaiPiProvider, id)
    assert.equal(model?.provider, 'zai')
    assert.equal(model?.id, id)
    assert.equal(model?.api, 'openai-completions')
  }
})

test('pins the Personal Coding Plan endpoint and only the two requested Pi model IDs', () => {
  assert.equal(zaiCodingPlanEndpoint, 'https://api.z.ai/api/coding/paas/v4/chat/completions')
  assert.equal(isZaiCodingPlanModel('glm-5.4'), true)
  assert.equal(isZaiCodingPlanModel('glm-5.3-flash'), true)
  for (const other of ['glm-5.3', 'z-ai/glm-5.4', 'openrouter/auto', 'glm-5.4:free']) {
    assert.equal(isZaiCodingPlanModel(other), false)
  }
})

test('only documented plan exhaustion codes carry a known offset-qualified reset', () => {
  const reset = Date.parse('2026-12-20T17:00:00+02:00')
  for (const code of [1308, '1310']) {
    assert.deepEqual(
      classify(
        429,
        { error: { code, message: 'Usage limit reached. Your limit will reset at 2026-12-20 17:00:00+02:00.' } },
        '25',
        now,
      ),
      { kind: 'allowance', resetAt: reset, notBefore: now + 25000 },
    )
    assert.deepEqual(
      classify(429, { error: { code, message: 'Your limit will reset at 2026-12-20 17:00:00.' } }, null, now),
      { kind: 'allowance' },
    )
  }
})

test('overload and generic throttling never mark a subscription window exhausted', () => {
  assert.deepEqual(classify(429, { error: { code: 1302 } }, '15', now), { kind: 'temporary', notBefore: now + 15000 })
  assert.deepEqual(classify(429, { error: { code: '1305' } }, 'Sun, 20 Dec 2026 12:00:20 GMT', now), {
    kind: 'temporary',
    notBefore: now + 20000,
  })
  for (const header of [null, '2026-12-20 17:00:00', '-15', 'Sun, 20 Dec 2026 11:00:20 GMT']) {
    assert.deepEqual(classify(429, null, header, now), { kind: 'temporary' })
  }
})

test('permission, entitlement, overage and unknown codes fail closed without leaking provider text', () => {
  for (const status of [401, 403]) {
    assert.deepEqual(classify(status, { error: { code: 1308, message: 'not for display' } }, '15', now), {
      kind: 'review',
    })
  }
  for (const code of [1309, 1311, 1313, 1316, 1317, 1318, 1319, 1320, 1321, 9999]) {
    assert.deepEqual(classify(429, { error: { code, message: 'not for display' } }, '15', now), { kind: 'review' })
  }
  assert.deepEqual(classify(500, { error: { code: 1308 } }, '15', now), { kind: 'other' })
})
