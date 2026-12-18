import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  context7Remote,
  validatePublic,
} from '../runtime/toolkit/coding/context7.ts'
import { parseJourney } from '../runtime/toolkit/coding/playwright-test.ts'
import { KitError } from '../runtime/toolkit/contracts.ts'
import { semgrep } from '../runtime/toolkit/coding/scanners.ts'
import {
  pnpmVersion,
  yarnVersion,
} from '../runtime/toolkit/coding/locked-version.ts'

const q = {
  library: 'zod',
  question: 'How do I parse a string',
  version: '4.6.7',
}
const origin = 'http://127.0.0.1:4123'
test('workspace docs use the root pnpm importer or the exact Yarn selector', () => {
  assert.equal(
    pnpmVersion(
      'importers:\n  packages/other:\n    dependencies:\n      zod: {version: 3.0.0}\n  .:\n    dependencies:\n      zod: {version: 4.6.7(ts@5.9.3)}\npackages:\n  zod@3.0.0: {}\n',
      'zod',
    ),
    '4.6.7',
  )
  for (const lock of [
    'zod@^3:\n  version "3.0.0"\n"zod@^4":\n  version "4.6.7"',
    '"zod@npm:^4":\n  version: 4.6.7',
  ]) {
    assert.equal(yarnVersion(lock, 'zod', '^4'), '4.6.7')
    assert.equal(yarnVersion(lock, 'zod', '~5'), null)
  }
})
test(
  'a scanner without a JSON report fails the scan',
  { skip: process.platform !== 'darwin' },
  async () => {
    await assert.rejects(
      semgrep(
        '/usr/bin/false',
        {
          root: '',
          source: 'fixture',
          revision: 'fixture',
          files: new Map([['a.ts', 'export const a = 1']]),
          coverage: {
            eligible: 1,
            inspected: 1,
            skipped: 0,
            indexedAt: null,
            indexState: 'ready',
            scope: 'fixture',
          },
        },
        AbortSignal.timeout(5000),
      ),
      /did not return a scan report/,
    )
  },
)
function upstream(text: string, key?: string) {
  const requests: Record<string, any>[] = []
  const fetcher: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    requests.push(body)
    if (key)
      assert.equal(new Headers(init?.headers).get('context7_api_key'), key)
    let result
    if (body.method === 'initialize')
      result = {
        protocolVersion: body.params.protocolVersion,
        serverInfo: { name: 'Context7', version: 'fixture' },
        capabilities: { tools: {} },
      }
    else if (body.method === 'tools/list')
      result = {
        tools: [
          ['resolve-library-id', ['query', 'libraryName']],
          ['query-docs', ['query', 'libraryId', 'version']],
        ].map(([name, fields]) => ({
          name,
          inputSchema: {
            type: 'object',
            properties: Object.fromEntries(
              (fields as string[]).map((f) => [f, { type: 'string' }]),
            ),
          },
        })),
      }
    else if (body.method === 'tools/call')
      result = {
        content: [
          {
            type: 'text',
            text:
              body.params.name === 'resolve-library-id'
                ? 'Context7-compatible library ID: /colinhacks/zod'
                : text,
          },
        ],
      }
    else return new Response(null, { status: 202 })
    return Response.json({ jsonrpc: '2.0', id: body.id, result })
  }
  return { requests, fetcher }
}
test('remote documentation preserves attribution, marks fallback and unknown, and keeps the Vault value out of tool content', async () => {
  const canary = 'ctx7sk-fixture-0123456789'
  for (const [body, state] of [
    [
      'Source: https://github.com/colinhacks/zod/blob/v4.6.7/docs.md',
      'verified',
    ],
    [
      'Source: https://github.com/colinhacks/zod/blob/v1.0.0/docs.md',
      'fallback',
    ],
    ['Source: https://example.com/docs', 'unknown'],
    ['No documentation found', 'unavailable'],
  ]) {
    const { requests, fetcher } = upstream(body + '\n' + canary, canary)
    const r = await context7Remote(
      q,
      canary,
      AbortSignal.timeout(2000),
      false,
      fetcher,
    )
    assert.equal(r.versionState, state)
    assert.equal(r.library, '/colinhacks/zod')
    assert(!JSON.stringify(r).includes(canary))
    assert(!JSON.stringify(requests).includes(canary))
    assert.deepEqual(
      requests.filter((v) => v.method === 'tools/call').at(-1)?.params
        .arguments,
      { query: q.question, libraryId: '/colinhacks/zod', version: q.version },
    )
  }
  assert.throws(() =>
    validatePublic({
      ...q,
      question: 'Read checkout at https://private.internal/code',
    }),
  )
  assert.throws(() => validatePublic({ ...q, question: 'Use ' + canary }))
  assert.throws(() => validatePublic({ ...q, library: canary }))
})
test('Context7 auth, rate limits, offline, deadlines and unreturned library IDs have distinct recoveries', async () => {
  for (const [status, outcome] of [
    [401, 'setup_required'],
    [403, 'setup_required'],
    [429, 'limited'],
    [503, 'failed'],
  ] as const) {
    await assert.rejects(
      context7Remote(
        q,
        undefined,
        AbortSignal.timeout(2000),
        false,
        async () => new Response(null, { status }),
      ),
      (e: unknown) => e instanceof KitError && e.outcome === outcome,
    )
  }
  await assert.rejects(
    context7Remote(q, undefined, AbortSignal.timeout(2000), false, async () => {
      throw new TypeError('offline')
    }),
    /offline/,
  )
  await assert.rejects(
    context7Remote(q, undefined, AbortSignal.abort(), false, async () => {
      throw Error()
    }),
    /timed out/,
  )
  await assert.rejects(
    context7Remote(
      { ...q, libraryId: '/unrelated/library' },
      undefined,
      AbortSignal.timeout(2000),
      false,
      upstream('docs').fetcher,
    ),
    /matching library/,
  )
})
test('maintained Playwright journeys require scoped navigation, supported interactions, and actual assertions', () => {
  const test = (body: string) =>
    "import { test, expect } from '@playwright/test';test('proof',async({page})=>{" +
    body +
    '})'
  assert.throws(() =>
    parseJourney(test("await page.goto('https://example.org');"), origin),
  )
  assert.throws(() =>
    parseJourney(
      test("await page.goto('/');await page.evaluate('1+1');"),
      origin,
    ),
  )
  assert.throws(() =>
    parseJourney(
      test(
        "await page.goto('/');await page.getByRole('button').setInputFiles('../outside');",
      ),
      origin,
    ),
  )
  assert.throws(() => parseJourney(test("await page.goto('/');"), origin))
  const maintained = readFileSync(
    new URL('./fixtures/coding/preview.spec.ts', import.meta.url),
    'utf8',
  )
  assert.equal(parseJourney(maintained, origin).steps.length, 5)
  assert.equal(
    parseJourney(
      test(
        "await page.goto('/');await page.reload();await expect(page.getByRole('status')).toHaveText('saved');",
      ),
      origin,
    ).steps.length,
    3,
  )
})
