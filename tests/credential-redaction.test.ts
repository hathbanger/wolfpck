import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { scrub, scrubSource } from '../runtime/credential-redaction.ts'
import { applyEdits } from '../runtime/toolkit/pull-request.ts'

const secret = 'synthetic_fixture_value'

test('text that names an authorization header without a value is left alone', () => {
  for (const text of [
    'The check trips on two unrelated `authorization:` lines.',
    "headers:{authorization:'Bearer '+token,'content-type':'application/json'}",
    "headers:{authorization:'Bearer '+bot},redirect:'error'",
    "const headers = { authorization: 'Bearer ' + token }",
    'Authorization: Bearer <token>',
    'headers: { Authorization: `Bearer ${session.token}` }',
    'The API takes a Bearer token.',
  ]) {
    assert.equal(scrub(text), text)
    assert.equal(scrubSource(text), text)
  }
})

test('real values are still redacted beside those forms', () => {
  for (const text of [
    `Bearer ${secret}`,
    `Authorization: Bearer ${secret}`,
    `authorization: 'Bearer ${secret}'`,
    'authorization: `Bearer ' + secret + '`',
    `"authorization":"Bearer ${secret}"`,
    `authorization:'${secret}'`,
    `authorization=${secret}`,
    `Bearer token-${secret}`,
    `Bearer token=${secret}`,
    `Bearer <token>${secret}`,
    'Bearer ${token}' + secret,
    `password: ${secret}`,
    `api_key='${secret}'`,
  ])
    assert.doesNotMatch(scrub(text), new RegExp(secret), text)
  for (const text of [
    `authorization:'Bearer '+'${secret}'`,
    `authorization: 'Bearer ' + "${secret}"`,
    `\`authorization:\` Basic ${secret}`,
    `\`authorization:\` ${secret}`,
    '`authorization:` hunter2',
    `\`password:\` ${secret}`,
    `**password:** ${secret}`,
  ])
    assert.notEqual(scrub(text), text, text)
})

test('an edit away from protected text applies, and one that would expose it does not', async () => {
  const work = await realpath(await mkdtemp(join(tmpdir(), 'wolfpack-redaction-')))
  try {
    const file = join(work, 'slack.ts')
    const before = `const flag = false\nconst a = {password:'${secret}'+suffix,on:1}\nconst b = {authorization:'Bearer '+token,on:1}\n`
    await writeFile(file, before)
    await applyEdits(work, [{ path: 'slack.ts', before: 'flag = false', after: 'flag = true' }])
    assert.equal(await readFile(file, 'utf8'), before.replace('flag = false', 'flag = true'))
    await assert.rejects(
      applyEdits(work, [{ path: 'slack.ts', before: 'password:', after: 'label:' }]),
      /changes how protected text is displayed/,
    )
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('a long unbroken string is checked quickly and a credential after it is still hidden', () => {
  const started = performance.now()
  const text = scrub('x'.repeat(1_000_000) + ' api_key=hunter2hunter2')
  assert.ok(performance.now() - started < 2000)
  assert.ok(text.endsWith(' api_key=[redacted]'))
  assert.ok(scrub('x'.repeat(5000) + '_secret: hunter2').endsWith('_secret: [redacted]'))
})
