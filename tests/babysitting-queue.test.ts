import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { build } from '../runtime/apps/compiler.ts'
import { templates } from '../runtime/apps/templates.ts'

test('Babysitting groups attention at both widths and keeps secondary evidence closed', async () => {
  const fixture = templates.babysitting.fixtures[0]
  const row = (number: number, title: string, changes: object) => ({
    ...fixture, id: `fixture:${number}`, number, title, care: null, ...changes,
  })
  const { preview, emptyPreview } = await build({
    ...templates.babysitting,
    fixtures: [
      row(1, 'Healthy watch', { ci: 'SUCCESS' }),
      row(2, 'Blocked watch', { ci: 'FAILURE', checked: Date.now(), nextCheck: Date.now() + 60_000, pollState: 'queued', events: [{ at: Date.now(), detail: 'Latest poll recorded' }] }),
      row(3, 'Waiting watch', { ci: 'PENDING' }),
      row(4, 'Decision watch', { care: { group: 'decision', summary: 'Choose a retry policy' } }),
      row(5, 'Finished watch', { state: 'MERGED', watch: 'finished' }),
      row(6, 'Inactive watch', { watch: 'paused' }),
    ],
    tests: [{ tool: 'count', input: {}, expected: 6 }],
  })
  for (const group of ['Needs your decision', 'Needs attention', 'Waiting', 'Monitoring']) {
    assert.match(preview, new RegExp(`</i>${group}<small>1</small></h3>`))
  }
  assert.match(preview, /Blocked watch<\/b><small>Blocked<\/small>/)
  assert.match(preview, /Choose a retry policy/)
  assert.doesNotMatch(preview, /aria-label="Selected watch"[^>]*value=/)
  assert.match(preview, /Required for staging: Unverified<\/span><span>Overall CI: failure/)
  assert.match(preview, /Checked just now · Refresh queued/)
  assert.match(preview, /Latest poll recorded/)
  assert.match(emptyPreview, /No active watches in this view/)
  assert.doesNotMatch(emptyPreview, /class="bs-card"/)
  assert.doesNotMatch(preview, /Finished watch|Inactive watch/)
  for (const detail of ['CI checks', 'Review &amp; comments', 'Activity &amp; history']) {
    assert.ok(preview.includes(`<details class="bs-disclosure"><summary>${detail}</summary>`))
  }
})
