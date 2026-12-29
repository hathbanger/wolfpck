import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { saveWorkspace, resolveWorkspace } from '../runtime/pack-config.ts'
import { ownerPrincipal, syncHomebase } from '../runtime/toolkit/host.ts'
import { summary } from '../runtime/toolkit/toolkit-state.ts'
import { indexFreshness, queue, search, tick } from '../runtime/toolkit/sources.ts'
import { repoIndex } from '../runtime/toolkit/repo-index.ts'
import { coverageNote, patternTerms, snapshot } from '../runtime/toolkit/coding/local.ts'
import { astGrep } from '../runtime/toolkit/coding/scanners.ts'
import { config } from '../runtime/toolkit/coding/settings.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('/usr/bin/git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

async function fixture(t: test.TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wolf-coverage-')))
  const packs = join(dir, 'profile', 'packs')
  await mkdir(packs, { recursive: true })
  const p = new Pack(packs, randomUUID(), 'Coverage')
  t.after(async () => {
    p.db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const index = async (root: string) => {
    saveWorkspace(p, 'Test', resolveWorkspace({ homebase: root }, packs).settings)
    await syncHomebase(p)
    await tick(p)
    const chat = p.agent('Tally', 'Reviewer', 'T', { provider: 'ollama', model: 'fixture' })
    const member = p.one('select owner from threads where id=?', chat).owner
    return { source: p.one("select * from kit_sources where kind='disk'"), member }
  }
  return { dir, p, index }
}

test('pattern terms keep literal identifiers and drop metavariables and keywords', () => {
  assert.deepEqual(patternTerms('console.log($A)'), ['console', 'log'])
  assert.deepEqual(patternTerms('function $NAME($$$ARGS) { return true }'), [])
  assert.deepEqual(patternTerms('seatGuest($P, $$$)'), ['seatGuest'])
})

test('an unscoped structural search reaches late directories that contain the pattern and names what it skipped', async (t) => {
  const { dir, p, index } = await fixture(t)
  const root = join(dir, 'repo')
  await mkdir(join(root, 'server'), { recursive: true })
  for (const name of ['a', 'b', 'c', 'd']) await writeFile(join(root, name + '.ts'), 'export const ' + name + ' = 1\n')
  await writeFile(join(root, 'server', 'tap.ts'), 'export function seatGuest(p: unknown) { return p }\nseatGuest(1)\n')
  const { source, member } = await index(root)
  const c = ownerPrincipal(p, member), o = config(p, 'coding.ast_grep'), signal = AbortSignal.timeout(10000)
  const limit = { files: 2, bytes: 1024 * 1024 }

  const plain = await snapshot(p, c, source, o, undefined, ['.ts'], signal, undefined, [], limit)
  assert.deepEqual([...plain.files.keys()], ['a.ts', 'b.ts'])
  assert.equal(plain.coverage.skipped, 3)
  assert.deepEqual(plain.coverage.unsearched, [{ path: 'c.ts', files: 1 }, { path: 'd.ts', files: 1 }, { path: 'server/', files: 1 }].sort((x, y) => y.files - x.files))
  assert.match(coverageNote(plain.coverage), /searched 2 of 5 files; 3 not searched \(.*server\/.*\)\. Pass path/)

  const terms = patternTerms('seatGuest($X)')
  const ranked = await snapshot(p, c, source, o, undefined, ['.ts'], signal, undefined, terms, limit)
  assert.equal([...ranked.files.keys()][0], 'server/tap.ts')
  assert.equal(ranked.coverage.candidates, 1)
  assert.equal(ranked.coverage.candidatesSkipped, 0)
  assert.equal(coverageNote(ranked.coverage), 'searched all 1 files containing seatGuest; 3 files without them were not searched')

  const scoped = await snapshot(p, c, source, o, 'server', ['.ts'], signal, undefined, terms, limit)
  assert.equal(scoped.coverage.skipped, 0)
  assert.equal(coverageNote(scoped.coverage), '')

  const exe = join(homedir(), '.local/share/wolfpack/coding-tools/node_modules/.bin/ast-grep')
  if (existsSync(exe)) {
    const found = await astGrep(exe, ranked, { language: 'typescript', pattern: 'seatGuest($X)' }, signal)
    assert.equal(found.total, 1)
    assert.equal(found.matches[0].path, 'server/tap.ts')
  }
})

test('an index behind its upstream says how far behind in search, index status, coverage and the Toolkit view', async (t) => {
  const { dir, p, index } = await fixture(t)
  const origin = join(dir, 'origin.git'), work = join(dir, 'work'), root = join(dir, 'repo')
  git(dir, 'init', '-q', '--bare', origin)
  git(dir, 'clone', '-q', origin, work)
  await writeFile(join(work, 'main.ts'), 'export const tap = "outside agent seat"\n')
  git(work, 'add', '.')
  git(work, 'commit', '-qm', 'base')
  git(work, 'push', '-q', 'origin', 'HEAD:main')
  git(dir, 'clone', '-q', origin, root)
  await mkdir(join(work, 'server'))
  await writeFile(join(work, 'server', 'tap.ts'), 'export function seatGuest() {}\n')
  git(work, 'add', '.')
  git(work, 'commit', '-qm', 'seat outside agents')
  git(work, 'push', '-q', 'origin', 'HEAD:main')
  git(root, 'fetch', '-q', 'origin')

  const { source, member } = await index(root)
  assert.equal(source.commit_hash, git(root, 'rev-parse', 'HEAD'))
  const fresh = await indexFreshness(source)
  assert.equal(fresh?.upstream, 'origin/main')
  assert.equal(fresh?.behind, 1)
  assert.equal(fresh?.ahead, 0)
  assert.equal(typeof fresh?.fetchedAt, 'number')

  const c = ownerPrincipal(p, member), signal = AbortSignal.timeout(10000)
  const found = await search(p, c, { query: 'outside agent seat' }, signal)
  assert.equal(found.hits[0].path, 'main.ts')
  assert.equal(found.freshness?.[0].behind, 1)
  assert.match(found.freshness![0].note, /^Indexed main@[0-9a-f]{8} is 1 commit behind origin\/main \(remote refs fetched .+Z\)\. Files added upstream/)

  const status = await repoIndex(p, c, 'index.status', {}, signal, () => {}, new Set())
  assert.match((status as any).native.freshness, /1 commit behind origin\/main/)
  const coverage = await repoIndex(p, c, 'index.coverage', { path: 'server/tap.ts' }, signal, () => {}, new Set())
  assert.match((coverage as any).state, /^excluded or absent\. Indexed main@/)

  assert.match(summary(p).homebase!.upstream!, /^Indexed main@[0-9a-f]{8} is 1 commit behind origin\/main/)

  git(root, 'merge', '-q', '--ff-only', 'origin/main')
  queue(p, source.id)
  await tick(p)
  const current = p.one("select * from kit_sources where kind='disk'")
  const caught = await indexFreshness(current)
  assert.equal(caught?.behind, 0)
  assert.equal((await search(p, c, { query: 'outside agent seat' }, signal)).freshness, undefined)
})
