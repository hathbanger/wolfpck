import assert from 'node:assert/strict'
import test from 'node:test'
import { canAutoMerge } from '../runtime/workshop/auto-merge-policy.ts'
import {
  parseEngineeringReceipt,
  resolveEngineeringOutcome,
  toAutoMergeCandidate,
} from '../runtime/workshop/engineering-receipt.ts'

test('parses structured receipt from fenced block and HTML comment', () => {
  const fenced = [
    'Fixed the refusal copy.',
    '```engineering-receipt',
    JSON.stringify({
      kind: 'code_fix',
      prUrl: 'https://github.com/example/project/pull/1996',
      reproPassed: true,
      summary: 'Verified in a disposable Pack.',
    }),
    '```',
  ].join('\n')
  assert.deepEqual(parseEngineeringReceipt(fenced), {
    kind: 'code_fix',
    prUrl: 'https://github.com/example/project/pull/1996',
    reproPassed: true,
    summary: 'Verified in a disposable Pack.',
  })

  const comment =
    'Done. <!-- engineering-receipt: {"kind":"expected_denial","summary":"Owner restriction enforced."} -->'
  assert.deepEqual(parseEngineeringReceipt(comment), {
    kind: 'expected_denial',
    summary: 'Owner restriction enforced.',
  })
})

test('fails closed on missing, malformed, or invalid receipts', () => {
  assert.equal(parseEngineeringReceipt('Plain prose with no receipt.'), undefined)
  assert.equal(parseEngineeringReceipt('<!-- engineering-receipt: {bad json} -->'), undefined)
  assert.equal(parseEngineeringReceipt('<!-- engineering-receipt: {"kind":"unknown","summary":"nope"} -->'), undefined)
})

test('resolves code_fix honestly across unmerged, merged-without-repro, and verified states', () => {
  const receipt = {
    kind: 'code_fix' as const,
    prUrl: 'https://github.com/example/project/pull/1996',
    reproPassed: true,
    summary: 'Verified in disposable Pack.',
  }
  assert.deepEqual(resolveEngineeringOutcome(receipt, new Set()), {
    state: 'verifying',
    waitingOn: ['example/project#1996'],
    reason: 'Waiting for linked pull request to merge.',
  })
  assert.equal(
    resolveEngineeringOutcome({ ...receipt, reproPassed: false }, new Set(['example/project#1996'])).state,
    'verifying',
  )
  assert.deepEqual(resolveEngineeringOutcome(receipt, new Set(['example/project#1996'])), {
    state: 'verified',
  })
})

test('maps non-code-fix kinds to honest terminal states', () => {
  assert.equal(
    resolveEngineeringOutcome({ kind: 'expected_denial', summary: 'Owner limit.' }, new Set()).state,
    'policy_confirmed',
  )
  assert.equal(
    resolveEngineeringOutcome({ kind: 'poll_lag', summary: 'Scheduler fell behind.' }, new Set()).state,
    'poll_lag',
  )
  assert.equal(
    resolveEngineeringOutcome({ kind: 'no_change', summary: 'Already fixed.' }, new Set()).state,
    'no_change',
  )
  assert.equal(
    resolveEngineeringOutcome({ kind: 'blocked', summary: 'Needs owner decision.' }, new Set()).state,
    'blocked',
  )
})

const reportFor = (receipt: unknown) => '<!-- engineering-receipt: ' + JSON.stringify(receipt) + ' -->'

test('adapts receipt into canAutoMerge() cleanly', () => {
  const receipt = {
    kind: 'code_fix' as const,
    prUrl: 'https://github.com/example/project/pull/1996',
    reproPassed: true,
    summary: 'Clarified refusal copy and verified through the original entry point.',
  }
  const verdict = canAutoMerge(
    toAutoMergeCandidate(reportFor(receipt), {
      slipId: 'slip-1',
      prUrl: receipt.prUrl,
      draft: false,
      ciPassed: true,
      files: [{ path: 'runtime/workshop/repeat-blocks.ts', added: 4, deleted: 2 }],
    }),
  )
  assert.deepEqual(verdict, { allowed: true, reasons: [] })
})

test('two receipts cannot silently choose the favorable outcome', () => {
  const fix = '<!-- engineering-receipt: {"kind":"code_fix","summary":"Fixed."} -->'
  const hold = ['```engineering-receipt', '{"kind":"blocked","summary":"Waiting."}', '```'].join('\n')
  for (const text of [fix + '\n' + hold, hold + '\n' + hold, fix + '\n' + fix]) {
    assert.equal(parseEngineeringReceipt(text), undefined)
  }
})

test('only an actual PR link can count as a verified fix or support auto-merge', () => {
  const meta = {
    slipId: 'incident-1',
    prUrl: 'https://github.com/example/project/pull/42',
    draft: false,
    ciPassed: true,
    files: [{ path: 'runtime/workshop/example.ts', added: 1, deleted: 1 }],
  }
  for (const prUrl of [
    undefined,
    'https://github.com/example/project/issues/42',
    'https://example.org/notes/github.com/example/project/pull/42',
    'https://github.com/example/project/pull/42other',
  ]) {
    const receipt = { kind: 'code_fix' as const, prUrl, reproPassed: true, summary: 'Test passed.' }
    assert.equal(resolveEngineeringOutcome(receipt, new Set(['example/project#42'])).state, 'verifying')
    assert.equal(canAutoMerge(toAutoMergeCandidate(reportFor(receipt), meta)).allowed, false)
    if (prUrl)
      assert.equal(parseEngineeringReceipt('<!-- engineering-receipt: ' + JSON.stringify(receipt) + ' -->'), undefined)
  }
})

test('auto-merge evidence belongs to the candidate PR and preserves unresolved findings', () => {
  const fix = {
    kind: 'code_fix' as const,
    prUrl: 'https://github.com/example/project/pull/42',
    reproPassed: true,
    summary: 'Test passed.',
  }
  const meta = {
    slipId: 'incident-1',
    prUrl: fix.prUrl,
    draft: false,
    ciPassed: true,
    files: [{ path: 'runtime/workshop/example.ts', added: 1, deleted: 1 }],
  }
  const report = reportFor(fix)
  const check = ({ prUrl = meta.prUrl, report: text = report }: { prUrl?: string; report?: string }) =>
    canAutoMerge(toAutoMergeCandidate(text, { ...meta, prUrl })).allowed
  assert.equal(check({ prUrl: 'https://github.com/example/other/pull/42' }), false)
  assert.equal(check({ prUrl: 'https://github.com/example/project/pull/43' }), false)
  assert.equal(check({ report: 'Unable to verify the result. ' + report }), false)
  const uncertain = reportFor({ ...fix, summary: 'Unable to verify the result.' }).replace(
    'Unable to',
    'Unable\\u0020to',
  )
  assert.equal(check({ report: uncertain }), false)
  assert.equal(check({ report: '  ' }), false)
  assert.equal(check({ report: report + reportFor({ kind: 'blocked', summary: 'Waiting.' }) }), false)
  assert.equal(check({ report: '<!-- engineering-receipt: {"kind":"blocked","summary":"Waiting."} -->' }), false)
  assert.equal(check({ prUrl: 'https://github.com/Example/Project/pull/42/files' }), true)
})
