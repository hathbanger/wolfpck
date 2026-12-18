import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { archived, docDrift, lastUpdated, referencedCode } from '../runtime/doc-freshness.ts'
import { dispatchLibrarySweep, lastSweep, libraryGarden, librarySweep, sweepAnswer } from '../runtime/library-garden.ts'
import { Pack } from '../runtime/store.ts'

function repo(t: { after: (fn: () => void) => void }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wp-doc-fresh-')))
  const root = join(dir, 'home')
  mkdirSync(root)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' })
  git('init', '-q')
  git('config', 'user.email', 'test@example.test')
  git('config', 'user.name', 'Test')
  let clock = Date.parse('2026-11-01T00:00:00Z') / 1000
  const commit = (files: Record<string, string>) => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), body)
    }
    git('add', '-A')
    clock += 86400
    execFileSync('git', ['-C', root, 'commit', '-qm', 'change'], {
      stdio: 'pipe',
      env: { ...process.env, GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` },
    })
  }
  return { dir, root, commit }
}

test('a document drifts when the code it names keeps changing after its last edit', () => {
  const day = (n: number) => Date.parse('2026-11-01T00:00:00Z') + n * 86400000
  const files = new Map([
    ['docs/server.md', [day(1)]],
    ['server/api.ts', [day(5), day(4), day(3), day(0)]],
    ['server/auth.ts', [day(0)]],
    ['docs/archive/old.md', [day(0)]],
  ])
  const docs = new Map([
    ['docs/server.md', 'Routes live in `server/api.ts` and sign-in in [auth](../server/auth.ts). `server/gone.ts` was removed.'],
    ['docs/archive/old.md', 'See `server/api.ts`.'],
  ])
  const exists = (path: string) => files.has(path)
  assert.deepEqual(referencedCode('docs/server.md', docs.get('docs/server.md')!, exists), ['server/api.ts', 'server/auth.ts'])
  const now = day(30)
  const drift = docDrift(docs, files, exists, { now })
  assert.equal(drift.length, 1)
  assert.deepEqual(drift[0], { doc: 'docs/server.md', updated: '2026-11-02', changed: [{ path: 'server/api.ts', commits: 3 }], commits: 3 })
  assert.equal(docDrift(docs, files, exists, { minCommits: 4, now }).length, 0)
  assert.equal(docDrift(docs, files, exists, { now: day(5) }).length, 0)
  assert.ok(archived('docs/archive/old.md'))
  assert.ok(!archived('docs/archives.md'))
})

test('the weekly sweep saves drift, dead references and orphans as a Library garden review', async (t) => {
  const { dir, root, commit } = repo(t)
  commit({ 'README.md': '# Home\n\nSee [the server](docs/server.md).', 'docs/server.md': 'Routes live in `server/api.ts`. Old notes in [setup](setup.md).', 'server/api.ts': 'export const a = 1' })
  commit({ 'server/api.ts': 'export const a = 2' })
  commit({ 'server/api.ts': 'export const a = 3' })
  commit({ 'server/api.ts': 'export const a = 4', 'docs/lonely.md': '# Nobody links here', 'docs/archive/old.md': '# Old\n\n`server/api.ts`' })
  const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), 'Shelf')
  t.after(() => p.db.close())
  p.run('update pack_workspace set homebase=?', root)

  const dates = await lastUpdated(root, ['docs/server.md', 'docs/missing.md'])
  assert.equal(dates.get('docs/server.md'), '2026-11-02')
  assert.ok(!dates.has('docs/missing.md'))

  const { id, drift } = await librarySweep(p, new Date('2026-12-14T09:00:00Z'))
  assert.deepEqual(drift.map((d) => d.doc), ['docs/server.md'])
  const review = libraryGarden(p, id).review!
  assert.equal(review.question, 'Library sweep · 2026-12-14')
  assert.deepEqual(review.findings.map((f) => f.title), [
    'Refresh `docs/server.md`.',
    'Fix the dead references in `docs/server.md`.',
    'Shelve or link `docs/lonely.md`.',
  ])
  assert.match(review.findings[0].body, /3 commits since it was last edited on 2026-11-02/)
  assert.match(review.findings[0].body, /`server\/api\.ts` \(3\)/)
  assert.ok(!review.answer.includes('archive/old.md'))
  assert.equal(lastSweep(p, root), Date.parse('2026-12-14T09:00:00Z'))

  dispatchLibrarySweep(p, Date.parse('2026-12-15T09:00:00Z'))
  const sweeps = () => p.rows("select count(*) n from librarian_chat where json_extract(context,'$.sweep')=1")[0].n
  assert.equal(sweeps(), 1)
  p.run('update pack set paused=1')
  dispatchLibrarySweep(p, Date.parse('2026-12-22T09:00:00Z'))
  assert.equal(sweeps(), 1)
  assert.equal(sweepAnswer([], { deadReferences: [], orphans: [] }), 'The shelves are current. Every document was edited after the code it describes last changed.')
})
