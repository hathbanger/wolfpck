import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { catalog } from '../runtime/toolkit/contracts.ts'
import { describeInputError } from '../runtime/toolkit/input-errors.ts'
import { githubLimitError, spentGithubLimit } from '../runtime/toolkit/github-limit.ts'
import { githubLimitedUntil } from '../runtime/apps/github-read.ts'
import { githubRepositoryApi } from '../runtime/toolkit/github-repository.ts'
import { dynamicTools, sessionDynamicTools } from '../runtime/toolkit/native-wire.ts'
import { describeFault } from '../runtime/toolkit/tool-fault.ts'

function rejection(tool: keyof typeof catalog, input: Record<string, unknown>) {
  const parsed = catalog[tool].input.safeParse(input)
  assert.equal(parsed.success, false)
  return describeInputError(catalog[tool].input, parsed.error!, input)
}

test('a rejected input states the rule it broke without repeating the value', () => {
  assert.match(
    rejection('github.repository', { revision: 'main-private' }),
    /revision expects commit SHA of 7 to 40 characters/,
  )
  assert.doesNotMatch(rejection('github.repository', { revision: 'main-private' }), /main-private/)
  assert.match(rejection('github.repository', { directory: '/abs' }), /directory expects repo-relative path/)
  assert.match(
    rejection('github.watch', { action: 'work', dependency: 'x'.repeat(1500) }),
    /dependency exceeds the limit of 1000 characters \(sent 1500\)/,
  )
  assert.match(rejection('github.repository', { nonsense_private: 1 }), /unexpected fields/)
  assert.doesNotMatch(rejection('github.repository', { nonsense_private: 1 }), /nonsense/)
  const small = z.strictObject({ id: z.uuid(), tags: z.array(z.string()).max(1).optional() })
  const parsed = small.safeParse({ id: 'nope', tags: ['a', 'b'], extra: 1 })
  assert.equal(
    describeInputError(small, parsed.error!, { id: 'nope', tags: ['a', 'b'], extra: 1 }),
    'id expects UUID. tags exceeds the limit of 1 items. input contains unexpected fields; it accepts id, tags',
  )
})

test('a field with its own check says what it expects', () => {
  const change = { key: 'a', change: 'Changed.', impact: 'None.' }
  const brief = (evidence: string) => ({ stream: 'a', title: 'A', changes: [{ ...change, evidence }] })
  const text = rejection('work.brief', brief('private metrics note'))
  assert.match(
    text,
    /changes\[0\]\.evidence expects a GitHub, Sentry or other supported evidence link\. Without one, omit evidence/,
  )
  assert.doesNotMatch(text, /private metrics/)
  assert.equal(catalog['work.brief'].input.safeParse(brief('https://github.com/a/b/pull/1')).success, true)
  const unlabelled = z.object({ id: z.string().refine(() => false, { message: 'private message' }) })
  const parsed = unlabelled.safeParse({ id: 'x' })
  assert.equal(describeInputError(unlabelled, parsed.error!), 'id does not match the documented input')
})

test('an error names the format and the received length', () => {
  const format =
    /key expects 1-60 lowercase letters, digits or hyphens, starting with a letter or digit, such as q9-latency/
  assert.match(rejection('work.swarm_post', { key: 'Q9: private', body: 'x' }), format)
  assert.doesNotMatch(rejection('work.swarm_post', { key: 'Q9: private', body: 'x' }), /private/)
  assert.match(
    rejection('work.swarm_post', { key: 'q9', body: 'x'.repeat(912) }),
    /body exceeds the limit of 700 characters \(sent 912\)/,
  )
  assert.match(
    rejection('telegram.guest_access', { action: 'status', handle: 'a private' }),
    /handle expects the documented format/,
  )
  assert.doesNotMatch(rejection('telegram.guest_access', { action: 'status', handle: 'a private' }), /private/)
})

test('a swarm key is normalized without losing its bounds', () => {
  const key = (value: string) => catalog['work.swarm_post'].input.parse({ key: value, body: 'x' }).key
  assert.deepEqual([key('Q9'), key(' S9 '), key('q9')], ['q9', 's9', 'q9'])
  assert.equal(catalog['work.swarm_post'].input.safeParse({ key: '-q9', body: 'x' }).success, false)
  assert.equal(catalog['work.swarm_post'].input.safeParse({ key: 'a'.repeat(61), body: 'x' }).success, false)
  assert.equal(catalog['work.swarm_post'].input.safeParse({ key: 'q9', body: 'x'.repeat(701) }).success, false)
})

test('models see the swarm key and body rules before they post', () => {
  const [tool] = sessionDynamicTools({ tools: [{ id: 'work.swarm_post' }] })
  const properties = tool.inputSchema.properties as Record<string, { description?: string; maxLength?: number }>
  assert.match(
    properties.key.description ?? '',
    /1-60 lowercase letters, digits or hyphens, starting with a letter or digit, such as q9-latency/,
  )
  assert.match(properties.body.description ?? '', /700 characters/)
  assert.equal(properties.body.maxLength, 700)
})

test('models see a plain description of formats the host enforces', () => {
  const tool = dynamicTools.find((tool) => tool.name === 'pack_github_repository')!
  const properties = tool.inputSchema.properties as Record<string, { description?: string; pattern?: string }>
  assert.equal(properties.revision.description, 'commit SHA of 7 to 40 characters')
  assert.equal(properties.revision.pattern, undefined)
})

test('an unexpected failure names its kind and keeps private details out', async () => {
  const command = await promisify(execFile)('sh', ['-c', 'echo sk-private-token >&2; exit 3']).catch((error) => error)
  assert.equal(
    describeFault('computer.run', command),
    'computer.run could not finish because sh failed with code 3. Check the target and inputs before retrying.',
  )
  const slow = await promisify(execFile)('sleep', ['5'], { timeout: 50 }).catch((error) => error)
  assert.match(describeFault('github.issues', slow), /timed out/)
  assert.match(
    describeFault('docs.lookup', Object.assign(Error('fetch failed'), { cause: { code: 'ECONNRESET' } })),
    /lost its connection \(ECONNRESET\)/,
  )
  assert.match(
    describeFault('source.read', await readFile('/nowhere/private-name').catch((error) => error)),
    /could not find a file/,
  )
  let parse: unknown
  try {
    JSON.parse('private text')
  } catch (error) {
    parse = error
  }
  assert.equal(
    describeFault('council.ask', parse),
    'council.ask hit an internal Wolfpack error (SyntaxError). Repeating the same call is unlikely to help. Continue another way and mention this in your report.',
  )
  assert.match(
    describeFault('skills.read', Error('No such row in /Users/someone/secret/place.sqlite')),
    /internal Wolfpack error: No such row in place\.sqlite\./,
  )
})

test('a spent GitHub allowance is reported with its reset time, not as missing permission', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wp-gh-limit-'))
  try {
    const gh = join(dir, 'gh')
    const reset = Math.floor(Date.now() / 1000) + 600
    await writeFile(
      gh,
      `#!/bin/sh\necho '{"resources":{"core":{"remaining":0,"reset":${reset}},"graphql":{"remaining":10,"reset":${reset + 9000}}}}'\n`,
      { mode: 0o755 },
    )
    assert.equal(spentGithubLimit({ stderr: 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' }), true)
    assert.equal(spentGithubLimit({ stderr: 'gh: You have exceeded a secondary rate limit. (HTTP 403)' }), true)
    assert.equal(spentGithubLimit({ stderr: 'gh: Resource not accessible by integration (HTTP 403)' }), false)
    const error = await githubLimitError(gh, { ...process.env, GH_CONFIG_DIR: dir })
    assert.equal(error.outcome, 'limited')
    assert.match(error.message, /resets in about 10 minutes\. This is not a permission problem/)
    const unknown = await githubLimitError(join(dir, 'missing'), { ...process.env, GH_CONFIG_DIR: dir + '-other' })
    assert.match(unknown.message, /Wait a few minutes/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the time to try again comes from the answer GitHub gave', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wp-gh-headers-'))
  const now = Math.floor(Date.now() / 1000)
  try {
    const answer = (status: string, headers: string[], body = '{}') =>
      `printf '%s\\r\\n' 'HTTP/2.0 ${status}' ${headers.map((line) => `'${line}'`).join(' ')} '' '${body}'`
    await writeFile(
      join(dir, 'gh'),
      `#!/bin/sh
case "$*" in
  *rate_limit*) echo asked >> '${dir}/asked'; exit 1;;
  *core*) ${answer('403 Forbidden', ['X-Ratelimit-Remaining: 0', `X-Ratelimit-Reset: ${now + 900}`])}
    echo 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' >&2; exit 1;;
  *burst*) ${answer('403 Forbidden', ['X-Ratelimit-Remaining: 4000', `X-Ratelimit-Reset: ${now + 900}`, 'Retry-After: 1200'])}
    echo 'gh: You have exceeded a secondary rate limit. (HTTP 403)' >&2; exit 1;;
  *last*) ${answer('200 OK', ['X-Ratelimit-Remaining: 0', `X-Ratelimit-Reset: ${now + 1800}`], '{"name":"last"}')};;
  *) ${answer('200 OK', ['X-Ratelimit-Remaining: 12'], '{"name":"fine"}')};;
esac
`,
      { mode: 0o755 },
    )
    const api = await githubRepositoryApi('example/repo', AbortSignal.timeout(20_000), join(dir, 'gh'))
    const near = (seconds: number) => (error: { outcome: string; githubLimit: number }) =>
      error.outcome === 'limited' && Math.abs(error.githubLimit / 1000 - now - seconds) < 10
    assert.deepEqual(await api('fine'), { name: 'fine' })
    assert.equal(githubLimitedUntil(), undefined)
    await assert.rejects(api('core'), near(900))
    assert.equal(githubLimitedUntil(), (now + 900) * 1000)
    await assert.rejects(api('burst'), near(1200))
    await assert.rejects(
      api('burst', 'POST', {}),
      (error: { outcome: string; githubLimit: number }) => error.outcome === 'failed' && error.githubLimit > 0,
    )
    assert.deepEqual(await api('last'), { name: 'last' }, 'the call that used the last request still counts')
    assert.equal(githubLimitedUntil(), (now + 1800) * 1000)
    await assert.rejects(readFile(join(dir, 'asked')), 'the answer had the time, so nothing else was asked')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a repository read reports a spent allowance as limited and missing access as denied', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wp-gh-read-'))
  try {
    await writeFile(
      join(dir, 'gh'),
      `#!/bin/sh
case "$*" in
  *rate_limit*) echo '{"resources":{"core":{"remaining":10},"graphql":{"remaining":10}}}'; exit 0;;
  *spent*) echo 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' >&2;;
  *) echo 'gh: Must have admin rights (HTTP 403)' >&2;;
esac
exit 1
`,
      { mode: 0o755 },
    )
    const api = await githubRepositoryApi('example/repo', AbortSignal.timeout(20_000), join(dir, 'gh'))
    await assert.rejects(api('spent'), { outcome: 'limited' })
    await assert.rejects(api('private'), { outcome: 'denied' })
    await assert.rejects(api('pulls/17'), {
      outcome: 'denied',
      message: /pull request.*example\/repo.*Pull requests: read/i,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
