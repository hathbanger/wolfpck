import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test from 'node:test'
import { documentMirrors, enableCleanup } from '../runtime/library-cleanup.ts'
import { librarianAsk } from '../runtime/librarian.ts'
import { Pack } from '../runtime/store.ts'
import { scratchFolder, visitSourceFiles } from '../runtime/toolkit/sources.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'

const guides: Record<string, string> = {
  'AGENTS.md': '# Working on Harbor\n\nCheck the branch, read the contributor guide and keep unrelated work out of the patch before starting.',
  'docs/Live-Messages.md': '# Live messages\n\nConnect over MCP, create a card and update the same card with a new request id for each change.',
  'docs/Architecture.md': '# Architecture\n\nThe sidecar speaks stdio because a narrow Rust bridge was safer than reusing a broad HTTP proxy.',
  'docs/Progress.md': '# Progress\n\nThe shared right sidebar keeps its width after a restart in a second Pack and the proof records it.',
}

function write(root: string, files: Record<string, string>) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), body)
  }
}

async function visited(root: string) {
  const seen: string[] = []
  await visitSourceFiles(root, async (f) => void seen.push(relative(root, f)))
  return seen.sort()
}

test('indexing skips nested clones, worktrees and copies of the same project, and keeps submodules and other packages', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wp-nested-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, { 'package.json': '{"name":"harbor"}', 'README.md': '# Harbor' })
  write(root, { 'wolfpack-141.cN81gW/package.json': '{"name":"harbor"}', 'wolfpack-141.cN81gW/README.md': '# Harbor copy' })
  write(root, { 'clone/README.md': '# Clone', 'clone/.git/HEAD': 'ref: refs/heads/main' })
  write(root, { 'tree/README.md': '# Worktree', 'tree/.git': 'gitdir: /work/harbor/.git/worktrees/tree\n' })
  write(root, { 'vendor-docs/README.md': '# Submodule', 'vendor-docs/.git': 'gitdir: ../.git/modules/vendor-docs\n' })
  write(root, { 'packages/ui/package.json': '{"name":"harbor-ui"}', 'packages/ui/README.md': '# UI' })
  assert.deepEqual(await visited(root), [
    'README.md',
    'package.json',
    'packages/ui/README.md',
    'packages/ui/package.json',
    'vendor-docs/README.md',
  ])
})

test('indexing skips mktemp scratch folders such as proof bundles left in the homebase', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wp-scratch-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, {
    'README.md': '# Harbor',
    'wolfpack-pr81.hqqU3L/candidate-parents.txt': 'a5c0cd3b',
    'nested/wolfpack-pr170.Rj9yud/parents.txt': 'bdd0db6a',
    'docs.Config/README.md': '# Kept',
    'release.v2/README.md': '# Kept',
  })
  assert.deepEqual(await visited(root), ['README.md', 'docs.Config/README.md', 'release.v2/README.md'])
  for (const name of ['wolfpack-pr82.dtVAXE', 'wolfpack-pr83.cYvqZK', 'tmp.Ab12cd']) assert.equal(scratchFolder(name), true, name)
  for (const name of ['docs.Config', 'release.v2', 'app.config', 'node_modules', 'src']) assert.equal(scratchFolder(name), false, name)
})

test('a folder that repeats the root documents is one mirror, not many overlaps', () => {
  const files = new Map<string, string>(Object.entries(guides))
  for (const [path, body] of Object.entries(guides)) files.set('wolfpack-141.cN81gW/' + path, body)
  files.set('wolfpack-141.cN81gW/wolfpack-141.cN81gW/AGENTS.md', guides['AGENTS.md'])
  files.set('wolfpack-141.cN81gW/docs/Extra.md', '# Extra\n\nOnly in the copy.')
  files.set('docs/Notes.md', guides['AGENTS.md'] + ' Plus a note.')
  const mirrors = documentMirrors(files)
  assert.equal(mirrors.length, 1)
  assert.equal(mirrors[0].copy, 'wolfpack-141.cN81gW')
  assert.equal(mirrors[0].repeated, 5)
  assert.equal(mirrors[0].identical, 5)
  assert.equal(mirrors[0].documents, 6)
})

test('a docs folder that shares file names with the root but not their content is not a mirror', () => {
  const files = new Map<string, string>([
    ['README.md', '# Harbor\n\nShip the ledger.'],
    ['CONTRIBUTING.md', '# Contributing\n\nRun the tests.'],
    ['CHANGELOG.md', '# Changes\n\nVersion one.'],
    ['site/README.md', '# Website\n\nDeploy the marketing pages to the edge.'],
    ['site/CONTRIBUTING.md', '# Writing for the site\n\nUse sentence case headings.'],
    ['site/CHANGELOG.md', '# Site releases\n\nNew landing page.'],
  ])
  assert.deepEqual(documentMirrors(files), [])
  files.set('a/README.md', files.get('README.md')!)
  assert.deepEqual(documentMirrors(files), [])
})

test('a cleanup review reports a copied folder once and keeps its files out of the pairwise overlaps', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-mirror-review-'))
  const home = join(dir, 'home'), base = join(dir, 'profile', 'packs')
  mkdirSync(home)
  const p = new Pack(base, randomUUID(), 'Harbor')
  const w = createWorkshop(base, new Set([p]), developmentCheckout)
  t.after(() => {
    w.db.close()
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  p.run('update pack_workspace set homebase=?', home)
  installSkillTables(w)
  enableCleanup(p)
  write(home, guides)
  write(home, Object.fromEntries(Object.entries(guides).map(([path, body]) => ['stage-copy/' + path, body])))
  const shared = 'Verify the indigo receipt before marking the harbor transfer complete and keep the audit exception.'
  write(home, { 'ledger.md': '# Ledger\n\n' + shared, 'transfer.md': '# Transfer\n\n' + shared })
  let prompt: any
  await librarianAsk(p, { id: randomUUID(), question: 'Which documentation overlaps?', cleanup: true }, async (input) => {
    prompt = JSON.parse(input.prompt)
    assert.match(input.system, /mirroredCopies/)
    return { id: randomUUID(), text: JSON.stringify({ answer: '1. **Remove the stage copy.** It repeats four guides.', sources: [] }), draft: undefined }
  })
  assert.deepEqual(prompt.mirroredCopies.map((m: { copy: string; repeated: number }) => [m.copy, m.repeated]), [['stage-copy', 4]])
  assert.match(prompt.documentationReview, /copied repository/)
  assert.ok(prompt.overlappingPassages.length >= 1)
  for (const pair of prompt.overlappingPassages)
    for (const path of pair.paths) assert.ok(!path.startsWith('stage-copy/'), path)
  assert.deepEqual(prompt.overlappingPassages[0].paths, ['ledger.md', 'transfer.md'])
})
