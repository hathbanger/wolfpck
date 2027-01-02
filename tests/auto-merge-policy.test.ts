import assert from 'node:assert/strict'
import test from 'node:test'
import { autoMergeLimits, canAutoMerge, type AutoMergeCandidate } from '../runtime/workshop/auto-merge-policy.ts'

const passing = (overrides: Partial<AutoMergeCandidate> = {}): AutoMergeCandidate => ({
  draft: false,
  slipId: 'slip-123',
  ciPassed: true,
  reproPassed: true,
  report: 'Reproduced in a disposable Pack, clarified the refusal copy, and verified through the original entry point.',
  files: [
    { path: 'runtime/workshop/repeat-blocks.ts', added: 8, deleted: 4 },
    { path: 'tests/workshop-home.test.ts', added: 22, deleted: 0 },
  ],
  ...overrides,
})

test('allows a narrow, verified, non-policy workshop fix with tests', () => {
  assert.deepEqual(canAutoMerge(passing()), { allowed: true, reasons: [] })
})

test('allows changeset markdown and WorkshopHome UI wording within limits', () => {
  const verdict = canAutoMerge(
    passing({
      files: [
        { path: 'ui/WorkshopHome.tsx', added: 3, deleted: 2 },
        { path: '.changeset/clarify-wait.md', added: 5, deleted: 0 },
        { path: 'tests/workshop-home.test.ts', added: 15, deleted: 0 },
      ],
    }),
  )
  assert.deepEqual(verdict, { allowed: true, reasons: [] })
})

test('rejects draft, unlinked, failing CI, unverified repro, or empty diffs', () => {
  const verdict = canAutoMerge(
    passing({
      draft: true,
      slipId: '   ',
      ciPassed: false,
      reproPassed: false,
      files: [],
    }),
  )
  assert.equal(verdict.allowed, false)
  assert.equal(verdict.reasons.length, 5)
})

test('hard-denies permission, privacy, policy, workflow, dependency, and self-modifying paths', () => {
  for (const path of [
    'runtime/workshop/permissions-cases.ts',
    'runtime/workshop/permission-routes.ts',
    'runtime/workshop/owner-handoffs.ts',
    'runtime/workshop/auto-merge-policy.ts',
    'runtime/toolkit/owner-execution.ts',
    'runtime/credential-redaction.ts',
    'runtime/workshop/auth-check.ts',
    '.github/workflows/ci.yml',
    'package.json',
    'pnpm-lock.yaml',
    'runtime/migrations.ts',
    '../escape/runtime/workshop/home.ts',
  ]) {
    const verdict = canAutoMerge(passing({ files: [{ path, added: 1, deleted: 0 }] }))
    assert.equal(verdict.allowed, false, `expected ${path} to be denied`)
  }
})

test('rejects paths outside the explicit allowlist', () => {
  const verdict = canAutoMerge(
    passing({
      files: [{ path: 'runtime/store.ts', added: 2, deleted: 1 }],
    }),
  )
  assert.equal(verdict.allowed, false)
  assert.match(verdict.reasons[0], /outside the auto-merge allowlist/)
})

test('enforces source file count, non-test line count, and blocks deleting tests', () => {
  const tooManyFiles = canAutoMerge(
    passing({
      files: Array.from({ length: autoMergeLimits.maxSourceFiles + 1 }, (_, i) => ({
        path: `runtime/workshop/file-${i}.ts`,
        added: 1,
        deleted: 0,
      })),
    }),
  )
  assert.equal(tooManyFiles.allowed, false)
  assert.match(tooManyFiles.reasons.join('; '), /source files/)

  const tooManyLines = canAutoMerge(
    passing({
      files: [{ path: 'runtime/workshop/home.ts', added: autoMergeLimits.maxSourceLines + 1, deleted: 0 }],
    }),
  )
  assert.equal(tooManyLines.allowed, false)
  assert.match(tooManyLines.reasons.join('; '), /non-test lines/)

  const deletedTest = canAutoMerge(
    passing({
      files: [{ path: 'tests/workshop-home.test.ts', added: 0, deleted: 12, removed: true }],
    }),
  )
  assert.equal(deletedTest.allowed, false)
  assert.match(deletedTest.reasons.join('; '), /deletes tests/)
})

test('rejects reports with unresolved unknowns or unmerged references', () => {
  for (const report of [
    "The records don't establish why Summit's handoffs stopped.",
    'Unable to reproduce the failure in a disposable Pack.',
    'It is unclear why the terminal check refused.',
    'The existing fix is still unmerged.',
  ]) {
    const verdict = canAutoMerge(passing({ report }))
    assert.equal(verdict.allowed, false, `expected report to be rejected: ${report}`)
  }
})
