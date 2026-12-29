import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { fetchMergeFiles } from '../runtime/toolkit/pr-merge-objects.ts'
import { tempDir } from './fixtures/pack.ts'

const exec = promisify(execFile)
const lines = (change: Record<number, string> = {}) =>
  Array.from({ length: 30 }, (_, i) => change[i] ?? 'line ' + i).join('\n') + '\n'

test('a merge in a partial checkout has every file it needs before it starts', async (t) => {
  const dir = tempDir(t, 'pr-merge-objects-')
  const origin = join(dir, 'origin')
  const at =
    (cwd: string) =>
    async (...args: string[]) =>
      (
        await exec('/usr/bin/git', ['-c', 'user.name=Test', '-c', 'user.email=fixture@example.invalid', ...args], {
          cwd,
        })
      ).stdout.trim()
  mkdirSync(origin)
  const source = at(origin)
  await source('init', '-q', '-b', 'main')
  await source('config', 'uploadpack.allowFilter', 'true')
  await source('config', 'uploadpack.allowAnySHA1InWant', 'true')
  const commit = async (files: Record<string, string>) => {
    for (const [file, body] of Object.entries(files)) writeFileSync(join(origin, file), body)
    await source('add', '.')
    await source('commit', '-qm', 'Change')
    return source('rev-parse', 'HEAD')
  }
  await commit({ 'one.txt': lines(), 'two.txt': lines() })
  await source('checkout', '-qb', 'pull')
  const head = await commit({ 'one.txt': lines({ 2: 'pull one' }), 'two.txt': lines({ 2: 'pull two' }) })
  await source('checkout', '-q', 'main')
  const base = await commit({ 'one.txt': lines({ 25: 'main one' }), 'two.txt': lines({ 25: 'main two' }) })

  const attempt = async (prepare: boolean) => {
    const work = join(dir, prepare ? 'prepared' : 'plain')
    await at(dir)('clone', '-q', '--no-checkout', '--filter=blob:none', 'file://' + origin, work)
    const git = at(work)
    await git('checkout', '-q', '--detach', head)
    if (prepare) await fetchMergeFiles(git, head, base)
    renameSync(origin, origin + '-away')
    try {
      await git('merge', '--no-ff', '--no-commit', base)
      return readFileSync(join(work, 'one.txt'), 'utf8')
    } finally {
      renameSync(origin + '-away', origin)
    }
  }
  await assert.rejects(attempt(false))
  assert.equal(await attempt(true), lines({ 2: 'pull one', 25: 'main one' }))
  assert(existsSync(origin))
})
