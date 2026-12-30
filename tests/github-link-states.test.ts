import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { githubLinkStates } from '../runtime/github-link-states.ts'
import { tempPack } from './fixtures/pack.ts'

test('an open pull request is read again soon, and a merged one is not', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-link-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', dir])
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/org/repo.git'])
  const { p } = tempPack(t, { agents: ['Bolt'] })
  p.run('update pack_workspace set homebase=?', dir)
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const url = 'https://github.com/org/repo/pull/7'
  let github = { state: 'OPEN', isDraft: true }
  let reads = 0
  const ask = async () => {
    reads++
    return JSON.stringify({ data: { r0: { item: { __typename: 'PullRequest', ...github } } } })
  }
  const read = async () => (await githubLinkStates(p, [url], ask))[url].state
  assert.equal(await read(), 'Draft')
  github = { state: 'OPEN', isDraft: false }
  assert.equal(await read(), 'Draft')
  assert.equal(reads, 1)
  t.mock.timers.tick(60_000)
  assert.equal(await read(), 'Open')
  github = { state: 'MERGED', isDraft: false }
  t.mock.timers.tick(60_000)
  assert.equal(await read(), 'Merged')
  t.mock.timers.tick(5 * 60_000)
  assert.equal(await read(), 'Merged')
  assert.equal(reads, 3)
})
