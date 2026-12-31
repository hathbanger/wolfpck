import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { codeGarden, gardenFiles, gardenText, tilling, twins, weeds } from '../runtime/code-garden.ts'
import { codeGardenRound, libraryGarden, roundAnswer, tendLibrary, scanCleanupWins, verifyCleanupWins } from '../runtime/library-garden.ts'
import { Pack } from '../runtime/store.ts'

const retry = [
  'let attempt = 0',
  'while (attempt < limit) {',
  '  try { return await operation(attempt) }',
  '  catch (error) { lastError = error }',
  '  attempt = attempt + 1',
  '  await sleep(base * 2 ** attempt)',
  '  if (signal?.aborted) throw signal.reason',
  '  report(`retrying after ${attempt}`)',
  '}',
  'throw lastError ?? Error("retry exhausted")',
].join('\n')

const repo: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'harbor', scripts: { test: 'node --test', 'proof:dock': 'node scripts/dock.ts', 'proof:tide': 'node scripts/tide.ts' } }),
  'scripts/dock.ts': "import { moor } from '../src/moor.ts'\nimport '../src/index.ts'\nmoor()\n",
  'src/index.ts': "export * from './fetch-a.ts'\nexport * from './fetch-b.ts'\nexport * from './tools.ts'\nexport * from './env.ts'\n",
  'scripts/tide.ts': "console.log('tide')\n",
  'src/moor.ts': "import { knot } from './knot.js'\nexport function moor() { return knot() }\nexport const lonelyHelper = 1\n",
  'src/knot.ts': 'export function knot() { return 1 }\n',
  'src/forgotten.ts': "export function forgotten() {\n  return 'nobody calls me'\n}\n",
  'src/fetch-a.ts': 'export async function fetchA(operation, limit, base, signal, report) {\nlet lastError\n' + retry + '\n}\n',
  'src/fetch-b.ts': "import { moor } from './moor.ts'\nexport async function fetchB(operation, limit, base, signal, report) {\nlet lastError\nmoor()\n" + retry + '\n}\n',
  'src/tools.ts': "export const tools = {\n  'dock.list': tool('list'),\n  'dock.open': {...tool('open')},\n}\n",
  'src/env.ts': "export const port = process.env.HARBOR_PORT\nexport const otel = process.env.OTEL_EXPORTER_OTLP_ENDPOINT\n",
  'tests/moor.test.ts': "import { moor } from '../src/moor.ts'\nmoor()\n",
  'README.md': [
    '# Harbor',
    'Run `npm run test`, `npm run proof:*` and `npm run proof:dock`. Then `npm run proof:dok`.',
    'Set `HARBOR_PORT`, `HARBOR_TIDE` and optionally `OTEL_EXPORTER_OTLP_HEADERS`.',
    'Agents call `dock.list`, `dock.open`, `dock.close` and read `dock.md`.',
  ].join('\n\n'),
}

function write(root: string, files: Record<string, string>) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), body)
  }
}

test('weeding proves a module has no importers and no mentions, and keeps entry points', () => {
  const files = new Map(Object.entries(repo))
  const result = weeds(files, (path) => ({ sha: 'abc1234', date: '2026-01-02', subject: 'Add ' + path }))
  assert.deepEqual(result.weeds.map((w) => w.path), ['src/forgotten.ts'])
  const [weed] = result.weeds
  assert.equal(weed.lines, 3)
  assert.match(weed.proof, /^0 importers across \d+ modules; `forgotten.ts` is named in 0 other files; 3 lines; last touched abc1234 on 2026-01-02/)
  assert.equal(weed.revert, 'git checkout abc1234 -- src/forgotten.ts')
  assert.deepEqual(result.deadExports.find((d) => d.name === 'lonelyHelper'), { path: 'src/moor.ts', name: 'lonelyHelper', line: 3, proof: '`lonelyHelper` appears once in the repository: its declaration at src/moor.ts:3' })
  assert.ok(!result.deadExports.some((d) => ['moor', 'knot', 'forgotten'].includes(d.name)))
})

test('tilling checks documented scripts, environment variables and tool names against the code', () => {
  const found = tilling(new Map(Object.entries(repo)))
  assert.deepEqual(found.map((t) => [t.kind, t.target]).sort(), [
    ['env', 'HARBOR_TIDE'],
    ['script', 'npm run proof:dok'],
    ['tool', 'dock.close'],
  ])
  const script = found.find((t) => t.kind === 'script')!
  assert.equal(script.proof, 'package.json has no "proof:dok" script among 3; closest is "proof:dock"')
  assert.match(found.find((t) => t.kind === 'tool')!.proof, /^`dock.close` is not one of the 2 registered tools and no code names it/)
  assert.equal(found.find((t) => t.kind === 'env')!.proof, 'HARBOR_TIDE is read by 0 of 12 code and config files')
})

test('cultivating finds the same logic solved twice with both locations', () => {
  const [twin, ...rest] = twins(new Map(Object.entries(repo)))
  assert.equal(rest.length, 0)
  assert.deepEqual(twin.places.map((p) => p.path), ['src/fetch-a.ts', 'src/fetch-b.ts'])
  assert.deepEqual([twin.places[0].start, twin.places[0].end], [4, 12])
  assert.deepEqual([twin.places[1].start, twin.places[1].end], [6, 14])
  assert.equal(twin.lines, 8)
  assert.match(twin.proof, /^8 matching lines at src\/fetch-a.ts:4-12 and src\/fetch-b.ts:6-14$/)
})

test('the garden walks a real checkout, reads git history and prints proofs', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wp-garden-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, repo)
  write(root, { 'wolfpack-pr9.hqqU3L/src/stray.ts': 'export const stray = 1\n' })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  git('init', '-q')
  git('-c', 'user.name=Gardener', '-c', 'user.email=gardener@example.com', 'add', '.')
  git('-c', 'user.name=Gardener', '-c', 'user.email=gardener@example.com', 'commit', '-qm', 'Plant the harbor')
  const files = await gardenFiles(root)
  assert.deepEqual([...(await gardenFiles(join(root, 'src', '..'))).keys()], [...files.keys()])
  assert.ok(!files.has('wolfpack-pr9.hqqU3L/src/stray.ts'))
  const report = await codeGarden(root, files)
  assert.equal(report.weeds[0].path, 'src/forgotten.ts')
  assert.equal(report.weeds[0].touched?.subject, 'Plant the harbor')
  assert.match(report.weeds[0].revert, /^git checkout [0-9a-f]{7,} -- src\/forgotten.ts$/)
  const text = gardenText(report)
  assert.match(text, /Weeds: 1 unused modules\n  src\/forgotten.ts\n    proof: 0 importers/)
  assert.match(text, /\[script\] README.md: npm run proof:dok/)
  assert.match(text, /Seeds: 1 pieces of logic solved twice\n  src\/fetch-a.ts ↔ src\/fetch-b.ts/)
  const cli = execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/code-garden.ts'), root, '--json'], { encoding: 'utf8' })
  assert.deepEqual(JSON.parse(cli).weeds.map((w: { path: string }) => w.path), ['src/forgotten.ts'])
})

test('a code garden round lands in the Library garden as proofs the owner can hand out or compost, and the tally counts them', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wp-garden-round-')))
  const home = join(dir, 'home')
  mkdirSync(home)
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Harbor')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  write(home, repo)
  p.run('update pack_workspace set homebase=?', home)
  const thread = p.agent('Gardener', 'Tend the code', 'G', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const round = await codeGardenRound(p, new Date('2026-12-13T09:00:00Z'))
  const garden = libraryGarden(p, round.id)
  assert.equal(garden.review!.question, 'Code garden round · 2026-12-13')
  assert.deepEqual(garden.review!.findings.map((f) => f.title.split(' ')[0]), ['Pull', 'Prune', 'Prune', 'Prune', 'Prune', 'Prune', 'Till', 'Till', 'Till', 'Plant'])
  assert.match(garden.review!.findings[0].body, /Proof: 0 importers .*\n\s+- Check: delete it.*\n\s+- Revert: `git checkout HEAD~1 -- src\/forgotten.ts`/)
  assert.match(garden.review!.findings.at(-1)!.body, /Proof: 8 matching lines at src\/fetch-a.ts:4-12 and src\/fetch-b.ts:6-14/)
  assert.deepEqual(garden.tally, { planted: 0, sprouted: 0, composted: 0, rounds: 1 })
  tendLibrary(p, { home, review: round.id, items: [1], action: 'keep' })
  const task = tendLibrary(p, { home, review: round.id, items: [0], action: 'assign', member, request: randomUUID() })!
  assert.match(p.one('select input from tasks where id=?', task).input, /Pull `src\/forgotten.ts`/)
  assert.deepEqual(libraryGarden(p, round.id).tally, { planted: 1, sprouted: 0, composted: 1, rounds: 1 })
  p.run("update tasks set state='completed' where id=?", task)
  assert.deepEqual(libraryGarden(p, round.id).tally, { planted: 0, sprouted: 1, composted: 1, rounds: 1 })
  assert.equal(roundAnswer({ modules: 3, weeds: [], deadExports: [], tilling: [], twins: [] }), 'The beds are clean. Nothing to pull, till or plant this round.')
})

test('retrying a garden round saves it once and a clean homebase offers no assignments', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wp-garden-retry-')))
  const home = join(dir, 'home')
  mkdirSync(home)
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Harbor')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  write(home, { 'README.md': '# Harbor' })
  p.run('update pack_workspace set homebase=?', home)
  const request = { id: randomUUID(), home }
  const now = new Date('2026-12-13T09:00:00Z')
  const rounds = await Promise.all([codeGardenRound(p, now, request), codeGardenRound(p, now, request)])
  assert.deepEqual(rounds.map(({ id }) => id), [request.id, request.id])
  assert.equal((await codeGardenRound(p, now, request)).id, request.id)
  const garden = libraryGarden(p, request.id)
  assert.deepEqual(garden.review!.findings, [])
  assert.equal(garden.tally.rounds, 1)
  assert.throws(() => tendLibrary(p, { home, review: request.id, items: [0], action: 'keep' }), /Choose a recommendation/)
  await assert.rejects(codeGardenRound(p, now, { ...request, home: join(dir, 'other') }), /homebase changed/)
})

test('scoped cleanup wins require a passing link check after completion', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wp-garden-wins-')))
  const home = join(dir, 'home')
  mkdirSync(home)
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Harbor')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: home, encoding: 'utf8' })
  write(home, {
    'docs/setup.md': '[First](old-first.md) and [Second](old-second.md)',
    'docs/b.md': '[Broken](missing.md)',
    'docs/c.md': '[Broken](missing.md)',
    'docs/d.md': '[Broken](missing.md)',
    'clean/README.md': '[Existing](../docs/setup.md) and [External](https://example.test)',
    'first.md': '# First',
    'second.md': '# Second',
  })
  git('init', '-q')
  git('add', '.')
  const before = git('status', '--porcelain')
  p.run('update pack_workspace set homebase=?', home)
  const clean = await scanCleanupWins(p, home, 'clean')
  assert.deepEqual(libraryGarden(p, clean.id).review?.wins?.items, [])
  const scan = await scanCleanupWins(p, home, 'docs')
  const wins = libraryGarden(p, scan.id).review?.wins
  assert.deepEqual(wins?.items.map((item) => item.path), ['docs/setup.md', 'docs/b.md', 'docs/c.md'])
  assert.deepEqual(wins?.items[0].missing, ['docs/old-first.md', 'docs/old-second.md'])
  assert.equal(git('status', '--porcelain'), before)
  assert.equal(p.rows('select * from library_garden_runs').length, 0)
  const thread = p.agent('Gardener', 'Tend the code', 'G', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const task = tendLibrary(p, { home, review: scan.id, items: [0], action: 'assign', member, request: randomUUID() })!
  const brief = p.one('select input from tasks where id=?', task).input
  assert.match(brief, /docs\/setup.md/)
  assert.doesNotMatch(brief, /docs\/b.md/)
  assert.deepEqual(await verifyCleanupWins(p, home, scan.id), [])
  const fixed = '[First](../first.md) and [Second](../second.md)'
  write(home, { 'docs/setup.md': fixed })
  p.run("update tasks set state='failed' where id=?", task)
  assert.deepEqual(await verifyCleanupWins(p, home, scan.id), [])
  p.run("update tasks set state='completed' where id=?", task)
  write(home, { 'docs/setup.md': '# Deleted the links' })
  assert.deepEqual(await verifyCleanupWins(p, home, scan.id), [])
  write(home, { 'docs/setup.md': '[First](../first.md) and [Still broken](missing.md)' })
  assert.deepEqual(await verifyCleanupWins(p, home, scan.id), [])
  write(home, { 'docs/setup.md': fixed })
  const proof = await verifyCleanupWins(p, home, scan.id)
  assert.deepEqual(proof.map(({ item, checked }) => [item, checked]), [[0, 2]])
  assert.deepEqual(libraryGarden(p, scan.id).review?.wins?.proofs, proof)
})

test('modules reached through path aliases, package exports and declaration companions are kept', () => {
  const files = new Map(Object.entries({
    'app/tsconfig.json': '{\n  // aliases\n  "compilerOptions": { "paths": { "@/*": ["./src/*"] } },\n}',
    'app/src/main.test.ts': "import '@/lib/dock'\nimport '@acme/kit/deep/tide'\nimport '../../kit/probe.cjs'\n",
    'app/src/lib/dock.ts': '',
    'kit/package.json': JSON.stringify({ name: '@acme/kit', exports: { '.': './dist/front.js', './deep/*': { import: './src/deep/*.ts' } } }),
    'kit/src/front.ts': '',
    'kit/src/deep/tide.ts': '',
    'kit/probe.cjs': '',
    'kit/probe.d.cts': '',
    'kit/wave.mjs': '',
    'kit/src/reef.ts': "import '../wave.mjs'\n",
    'kit/wave.d.mts': '',
    'kit/src/deep/wreck.ts': '',
  }))
  assert.deepEqual(weeds(files).weeds.map((w) => w.path).sort(), ['kit/src/deep/wreck.ts', 'kit/src/reef.ts'])
})
