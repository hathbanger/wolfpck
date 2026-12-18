import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { parseEnv } from 'node:util'
import { providerError } from '../runtime/provider-errors.ts'
import { parseProviderEnv, providerEnvNames } from '../ui/provider-env.ts'
const { envCandidates } = createRequire(import.meta.url)(
  '../runtime/env-keys.cjs',
)
test('project keys require explicit checks, matching card, unchanged value and provider permission', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-env-')),
    path = join(root, '.env')
  const calls: string[] = []
  const keys = envCandidates(async (url: string, options: RequestInit) => {
    const headers = new Headers(options.headers)
    const key =
      headers.get('x-api-key') ??
      headers.get('authorization')?.replace('Bearer ', '')
    assert.equal(options.redirect, 'error')
    const host = new URL(url).host
    assert.equal(
      key,
      (
        {
          'api.openai.com': 'canary-first',
          'api.anthropic.com': 'canary-second',
          'openrouter.ai': 'canary-third',
        } as Record<string, string>
      )[host],
    )
    calls.push(host)
    return new Response('PRIVATE RESPONSE', {
      status:
        host === 'api.anthropic.com'
          ? 401
          : host === 'openrouter.ai'
            ? 429
            : 200,
    })
  })
  try {
    writeFileSync(
      path,
      'OPENAI_API_KEY="canary-first"\nANTHROPIC_API_KEY=canary-second\nOPENROUTER_API_KEY=canary-third\nDATABASE_PASSWORD=canary-hidden\n',
    )
    const rows = keys.list('pack/card', path)
    assert.equal(rows.length, 3)
    assert.equal(calls.length, 0)
    assert.doesNotMatch(JSON.stringify(rows), /canary|DATABASE/)
    const id = rows[0].id
    assert.throws(() => keys.approvedValue('pack/card', id, 'openai'))
    const checked = await keys.check(
      'pack/card',
      rows.map((r: { id: string }) => r.id),
    )
    assert.deepEqual(
      checked.map((r: { status: string }) => r.status),
      ['Accepted', 'Rejected', 'Rate limited'],
    )
    assert.doesNotMatch(JSON.stringify(checked), /canary|PRIVATE RESPONSE/)
    assert.equal(new Set(calls).size, 3)
    assert.equal(keys.approvedValue('pack/card', id, 'openai'), 'canary-first')
    assert.throws(() => keys.approvedValue('other/card', id, 'openai'))
    assert.throws(() => keys.approvedValue('pack/card', id, 'openrouter'))
    assert.throws(() =>
      keys.approvedValue('pack/card', rows[1].id, 'anthropic'),
    )
    writeFileSync(path, 'OPENAI_API_KEY=rotated')
    assert.throws(
      () => keys.approvedValue('pack/card', id, 'openai'),
      /changed/,
    )
    const link = join(root, '.env.local')
    symlinkSync(path, link)
    assert.throws(() => keys.list('pack/card', link), /readable/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
test('a browser reads only supported key assignments outside multiline values', () => {
  const dotenv = [
    'UNRELATED="first',
    'OPENAI_API_KEY=inside-unrelated-value',
    'last"',
    '# ANTHROPIC_API_KEY=inside-comment',
    'export ANTHROPIC_API_KEY=fixture-anthropic # trailing comment',
    'OPENROUTER_API_KEY=replace-me',
    "OPENROUTER_API_KEY='fixture-openrouter'",
    'OTHER_PASSWORD=do-not-forward',
  ].join('\r\n')
  const expected = parseEnv(dotenv)
  assert.deepEqual(parseProviderEnv(dotenv), { ANTHROPIC_API_KEY: 'fixture-anthropic', OPENROUTER_API_KEY: 'fixture-openrouter' })
  assert.deepEqual(parseProviderEnv(dotenv), Object.fromEntries(providerEnvNames.filter(name => name in expected).map(name => [name, expected[name]])))
  assert.deepEqual(parseProviderEnv('OPENAI_API_KEY=first\nOPENAI_API_KEY="spaces disallowed"'), {})
  assert.deepEqual(parseProviderEnv('UNRELATED="unterminated\nOPENAI_API_KEY=inside-unrelated-value'), {})
})

test('client imports need a matching device selection, unchanged value and successful provider check', async () => {
  const values = { OPENAI_API_KEY: 'fixture-allowed', OPENROUTER_API_KEY: 'fixture-denied' }
  const calls: Array<[string, string | null]> = []
  const keys = envCandidates(async (input: string, init: RequestInit) => {
    calls.push([new URL(input).hostname, new Headers(init.headers).get('authorization')])
    return new Response(null, { status: input.includes('openrouter') ? 403 : 200 })
  })
  const owner = 'device/pack/card'
  assert.throws(() => keys.stage(owner, { ...values, OTHER_PASSWORD: 'private' }), /supported provider keys/)
  const [openai, openrouter] = keys.stage(owner, values)
  assert.doesNotMatch(JSON.stringify([openai, openrouter]), /fixture/)
  assert.throws(() => keys.approvedValue(owner, openai.id, 'openai', values), /Check this key/)
  await assert.rejects(keys.check('other-device/pack/card', [openai.id], values), /Select the key/)
  await assert.rejects(keys.check(owner, [openai.id], { OPENAI_API_KEY: 'substituted' }), /changed/)
  assert.equal(calls.length, 0)
  const checked = await keys.check(owner, [openai.id, openrouter.id], values)
  assert.deepEqual(checked.map((row: { status: string }) => row.status), ['Accepted', 'Access denied'])
  assert.deepEqual(calls, [['api.openai.com', 'Bearer fixture-allowed'], ['openrouter.ai', 'Bearer fixture-denied']])
  assert.equal(keys.approvedValue(owner, openai.id, 'openai', values), values.OPENAI_API_KEY)
  assert.throws(() => keys.approvedValue(owner, openai.id, 'openrouter', values), /Select the key/)
  assert.throws(() => keys.approvedValue(owner, openrouter.id, 'openrouter', values), /Check this key/)
  keys.stage(owner, values)
  assert.throws(() => keys.approvedValue(owner, openai.id, 'openai', values), /Select the key/)
})

test('provider failures distinguish inference credit and credentials without echoing original errors', () => {
  assert.match(
    providerError('You have no credits left. Private response canary'),
    /credits/,
  )
  assert.match(providerError('canary', 401), /rejected/)
  assert.match(providerError('canary', 429), /rate limit/)
  assert.doesNotMatch(providerError('invalid_api_key canary'), /canary/)
})
