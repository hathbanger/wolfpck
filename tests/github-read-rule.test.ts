import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { KitError } from '../runtime/toolkit/contracts.ts'
import {
  editablePath,
  inspectPath,
  inspectRepository,
  type RepositoryProvider,
} from '../runtime/toolkit/github-repository.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { applyEdits } from '../runtime/toolkit/pull-request.ts'
import { tempPack } from './fixtures/pack.ts'

const head = 'a'.repeat(40)
const moved = 'b'.repeat(40)

// A recording fake of the Git objects API, built from a flat list of files.
function repository(files: Record<string, string>, links: string[] = []) {
  const objects: Record<string, any> = {}
  let count = 0
  const id = () => (++count).toString(16).padStart(40, '0')
  const trees = new Map<string, any[]>([['', []]])
  const folder = (path: string): any[] => {
    const found = trees.get(path)
    if (found) return found
    const at = path.lastIndexOf('/'),
      sha = id(),
      tree: any[] = []
    folder(path.slice(0, Math.max(at, 0))).push({ path: path.slice(at + 1), sha, type: 'tree', mode: '040000' })
    trees.set(path, tree)
    objects['git/trees/' + sha] = { tree }
    return tree
  }
  for (const [path, text] of Object.entries(files)) {
    const at = path.lastIndexOf('/'),
      sha = id(),
      size = Buffer.byteLength(text)
    folder(path.slice(0, Math.max(at, 0))).push({
      path: path.slice(at + 1),
      sha,
      type: 'blob',
      mode: links.includes(path) ? '120000' : '100644',
      size,
    })
    objects['git/blobs/' + sha] = { size, encoding: 'base64', content: Buffer.from(text).toString('base64') }
  }
  objects['git/trees/' + head] = objects['git/trees/' + moved] = { tree: trees.get('') }
  const fetched: string[] = []
  const api = async (route: string) => {
    fetched.push(route)
    assert(Object.hasOwn(objects, route), 'unrecognized Git object ' + route)
    return objects[route]
  }
  const read = (path: string, offset = 0, revision = head) =>
    inspectPath(api, revision, path, offset, new AbortController().signal)
  return { api, read, fetched }
}

const newlyReadable = [
  '.changeset/README.md',
  '.changeset/pre.json',
  '.changeset/config.json',
  '.github/workflows/ci.yml',
  '.github/actions/setup/action.yml',
  '.claude/skills/release/SKILL.md',
  '.claude/skills/release/scripts/run.sh',
  '.gitignore',
  'ios/.gitignore',
  '.dockerignore',
  '.nvmrc',
  'config/services/credentials.ts',
  'src/client-secret.py',
  'src/access-token.swift',
  'src/credentials/index.ts',
  'lib/secrets/store.go',
]
const refused = [
  '.env',
  '.env.local',
  'app/.env.production',
  '.github/.env',
  '.claude/skills/x/.env',
  'auth.json',
  'config/auth.json',
  '.github/auth.json',
  'server.pem',
  'server.key',
  'cert.p12',
  'cert.pfx',
  'AuthKey.p8',
  'server.crt',
  'id_rsa',
  'private-key.ts',
  'credentials.json',
  'credentials.yml',
  'secrets.yaml',
  '.github/credentials.yml',
  'src/credentials/prod.json',
  'secrets/values.txt',
  'secrets/run.sh',
  '.npmrc',
  '.ssh/config',
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.vscode/settings.json',
  'docs/.github/x.yml',
  'node_modules/a.ts',
  'vendor/a.ts',
]

test('the read rule opens only the listed folders, config files and source names', async () => {
  const repo = repository(Object.fromEntries([...newlyReadable, ...refused].map((path) => [path, 'text of ' + path])))
  for (const path of newlyReadable) assert.equal((await repo.read(path)).text, 'text of ' + path, path)
  for (const path of refused) {
    repo.fetched.length = 0
    await assert.rejects(repo.read(path), { outcome: 'denied' }, path)
    assert.equal(
      repo.fetched.some((route) => route.startsWith('git/blobs/')),
      false,
      path,
    )
  }
  assert.equal((await repo.read('.claude')).text, '.claude/skills/')
  const listed = (await repo.read('')).text.split('\n')
  for (const name of ['.changeset/', '.github/', '.claude/', '.gitignore', 'src/']) assert(listed.includes(name), name)
  for (const name of ['.env', '.npmrc', '.ssh/', '.vscode/', 'auth.json', 'server.pem', 'credentials.json'])
    assert(!listed.includes(name), name)
  assert.equal((await repo.read('src/credentials')).text, 'src/credentials/index.ts')
})

test('a symlink with a readable name is still refused', async () => {
  const links = ['src/credentials.ts', '.github/link.yml', '.gitignore']
  const repo = repository(
    { 'src/credentials.ts': '../.env', '.github/link.yml': '../.env', '.gitignore': '.env' },
    links,
  )
  for (const path of links) await assert.rejects(repo.read(path), { outcome: 'denied' }, path)
  assert.equal((await repo.read('src')).text, '')
  assert.equal(
    repo.fetched.some((route) => route.startsWith('git/blobs/')),
    false,
  )
})

test('source with a credential name is still scrubbed', async () => {
  const token = 'ghp_' + 'A1b2C3d4'.repeat(4)
  const { text } = await repository({ 'src/credentials.ts': 'const x = "' + token + '"' }).read('src/credentials.ts')
  assert(!text.includes(token))
  assert(text.includes('[redacted]'))
})

test('writes to every newly readable path are refused as before', () => {
  for (const path of newlyReadable) assert.throws(() => editablePath(path), { outcome: 'denied' }, path)
  for (const path of ['.github/workflows/ci.yml', '.github/actions/setup/action.yml'])
    assert.throws(() => editablePath(path), /with secrets before review\. Put the patch in your reply/)
  assert.equal(editablePath('.changeset/brave-wolves-run.md'), '.changeset/brave-wolves-run.md')
})

test('a 1.5 MB file pages through every byte once', async () => {
  const lines: string[] = []
  for (let n = 0, size = 0; size < 1.5 * 1024 * 1024; n++) {
    const line = 'line ' + n + (n % 7 ? ' plain text' : ' caf\u00e9 \ud83d\udc3a\ud83d\udc3a') + '\n'
    lines.push(line)
    size += Buffer.byteLength(line)
  }
  const source = lines.join('')
  const repo = repository({ 'docs/big.md': source })
  let text = '',
    offset: number | null = 0
  while (offset !== null) {
    const page = await repo.read('docs/big.md', offset)
    assert(page.text.length > 0 && page.text.length <= 6000)
    assert.equal(Buffer.from(page.text).toString(), page.text, 'no split characters')
    text += page.text
    offset = page.next
  }
  assert(Buffer.from(text).equals(Buffer.from(source)))
})

test('a wrong path comes back with the closest readable paths', async () => {
  const repo = repository({ 'src/pull-request.ts': '', 'src/pages.ts': '', '.env': '', 'docs/Server.md': '' })
  await assert.rejects(repo.read('src/pull-requests.ts'), /selected revision\. Closest paths: src\/pull-request\.ts\.$/)
  await assert.rejects(repo.read('doc/Server.md'), /Closest paths: docs\/\.$/)
  await assert.rejects(repo.read('src/zzzzzzzzzz'), /List src to see what is there/)
  await assert.rejects(repo.read('env'), (error: Error) => !error.message.includes('.env'))
})

test('a missing workflow names readable local choices and explains organization workflows', async () => {
  const repo = repository(
    {
      '.github/workflows/ci.yml': '',
      '.github/workflows/build.yaml': '',
      '.github/workflows/linked.yml': '',
      '.github/workflows/.env': '',
      '.github/workflows/README.md': '',
    },
    ['.github/workflows/linked.yml'],
  )
  await assert.rejects(repo.read('.github/workflows/required-policy-review.yml'), (error: Error) => {
    assert.match(error.message, /ci\.yml/)
    assert.match(error.message, /build\.yaml/)
    assert.match(error.message, /another repository/)
    assert.doesNotMatch(error.message, /linked|README|\.env/)
    return true
  })
  await assert.rejects(repo.read('.github/workflows/ci.yaml'), /ci\.yml.*another repository/)
  const empty = repository({ 'docs/ci.yml': '' })
  await assert.rejects(empty.read('.github/workflows/ci.yml'), /another repository/)
  assert.equal(empty.fetched.length, 1)
  assert.equal(
    repo.fetched.some((route) => route.includes('recursive=1')),
    false,
  )
})

test('files over 2 MB are refused', async () => {
  const repo = repository({ 'docs/huge.md': 'x'.repeat(2 * 1024 * 1024 + 1) })
  await assert.rejects(repo.read('docs/huge.md'), { outcome: 'limited' })
})

test('an edit changes one passage of a large file and cannot replace the file with a page of it', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'read-rule-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const source = 'first line\n' + 'x'.repeat(300 * 1024)
  await fs.writeFile(join(root, 'big.md'), source)
  await assert.rejects(
    applyEdits(root, [{ path: 'big.md', before: '', after: source.slice(0, 6000) }]),
    /already exists/,
  )
  assert.equal(await fs.readFile(join(root, 'big.md'), 'utf8'), source)
  await applyEdits(root, [{ path: 'big.md', before: 'first line', after: 'new line' }])
  assert.equal(await fs.readFile(join(root, 'big.md'), 'utf8'), source.replace('first line', 'new line'))
})

test('a named commit is read after its branch has moved, under the same read rule', async (t) => {
  const { p } = tempPack(t, { agents: ['Ash'] })
  const packs = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'named-commit-')))
  t.after(() => fs.rm(packs, { recursive: true, force: true }))
  p.run('update pack_workspace set homebase=? where id=1', packs)
  const older = repository({ 'src/a.ts': 'older text', '.env': 'hidden' })
  let tip = moved
  const calls: string[] = []
  const api = async (route: string) => {
    calls.push(route)
    if (route === '') return { default_branch: 'main' }
    if (route === 'branches/main') return { commit: { sha: tip } }
    if (route === 'git/commits/' + head) return { sha: head }
    if (route === 'commits/' + head.slice(0, 8)) return { sha: head }
    if (route.startsWith('git/commits/')) throw new KitError('failed', 'missing')
    return older.api(route)
  }
  const provider = {
    connect: async () => api,
    readJobLog: async () => '',
    resolveRemotes: async () => [
      { name: 'origin', github: 'example/console', url: 'https://github.com/example/console' },
    ],
  } as unknown as RepositoryProvider
  const member = p.one('select id from active_agents limit 1').id
  const read = (input: object) =>
    inspectRepository(
      p,
      ownerPrincipal(p, member),
      { action: 'files', path: 'src/a.ts', ...input },
      new AbortController().signal,
      new Set(),
      provider,
    )
  const page = await read({ revision: head })
  assert.equal(page.text, 'older text')
  assert.equal(page.revision, head)
  assert.ok(!calls.includes('branches/main'))
  assert.equal((await read({ revision: head.slice(0, 8) })).revision, head)
  tip = head
  assert.equal((await read({})).revision, head)
  tip = moved
  const later = await read({ offset: 3 })
  assert.equal(later.revision, head)
  assert.equal(later.text, 'er text')
  assert.match(String(later.items[0].moved), new RegExp(moved))
  assert.equal((await read({})).revision, moved)
  assert.deepEqual((await read({ offset: 3 })).items, [])
  await assert.rejects(read({ revision: head, path: '.env' }), { outcome: 'denied' })
  await assert.rejects(read({ revision: 'c'.repeat(40) }), /missing/)
})
