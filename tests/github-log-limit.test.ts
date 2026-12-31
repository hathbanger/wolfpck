import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { repositoryProvider } from '../runtime/toolkit/github-repository.ts'

test('a log GitHub refuses because its request limit is spent says so and when it resets', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-limit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const reset = Math.floor(Date.now() / 1000) + 600
  const gh = join(dir, 'gh')
  writeFileSync(
    gh,
    `#!/bin/sh
case "$*" in
  *rate_limit*) echo '{"resources":{"core":{"remaining":0,"reset":${reset}},"graphql":{"remaining":9,"reset":1}}}' ;;
  *) echo 'gh: API rate limit exceeded for user (HTTP 403)' >&2; exit 1 ;;
esac
`,
    { mode: 0o755 },
  )
  await assert.rejects(repositoryProvider.readJobLog('example/project', 7, new AbortController().signal, gh), {
    outcome: 'limited',
    message: /request limit\. It resets in about (?:9|10) minutes/,
  })
})
