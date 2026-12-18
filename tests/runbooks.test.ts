import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { codeGardenRound, libraryGarden, runbookCleanupAnswer, runbookCleanupRound } from '../runtime/library-garden.ts'
import { runbookPlan, saveRunbookSchema, startRunbook } from '../runtime/library-runs.ts'
import { inferInputs, inputValues, readRunbook, runbookCatalog, splitFrontMatter, withFrontMatter } from '../runtime/runbooks.ts'
import { Pack } from '../runtime/store.ts'

const release = `---
runbook: true
title: Cut a release
summary: Tag and publish a desktop build.
inputs:
  - name: version
    type: version
    description: Version to publish.
  - name: channel
    type: choice
    options: [stable, beta]
    default: stable
  - name: dry_run
    type: boolean
    required: false
---

# Cut a release

1. Check the branch is clean.
2. Run \`npm run build\`.
3. Tag the release with \`git tag v<version>\`.
`

const home: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'harbor', scripts: { build: 'vite build', test: 'node --test' } }),
  'runbooks/release.md': release,
  'runbooks/README.md': '# Runbooks\n\n1. Add a file.\n',
  'runbooks/old-deploy.md': '---\nrunbook: true\nstatus: retired\n---\n\n# Old deploy\n\n1. Run `npm run deploy`.\n',
  'docs/rotate-keys.md': '# Rotate keys\n\n> **Deprecated:** use the vault instead.\n\n1. Open the keys page.\n2. Create a key for `<service>`.\n',
  'docs/onboarding-runbook.md': '# Onboarding runbook\n\n1. Read `docs/missing-guide.md`.\n2. Run `npm run setup`.\n3. Check `$HOME` and set `$REGION`.\n',
  'docs/PRD_Auth.md': '# Auth PRD\n\n1. Create the login page.\n',
  'docs/qa/2026-11-30-walkthrough.md': '# Walkthrough\n\n1. Open the app.\n',
  'README.md': '# Harbor\n\n1. Install it.\n',
  'docs/notes.md': '# Notes\n\nJust thoughts, no steps.\n',
}

function write(root: string, files: Record<string, string>) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), body)
  }
}

test('inputs come from the front matter, or are inferred from placeholders in commands', () => {
  const found = inferInputs('Run `gh pr view <pr-number>` then open `{{ dashboardUrl }}`.\n\n```sh\ncd $HOME/$CHECKOUT_DIR\ngit tag v<version>\n```\n<details>x</details>')
  assert.deepEqual(found.map((i) => [i.name, i.type]), [['checkout_dir', 'path'], ['version', 'version'], ['pr_number', 'number'], ['dashboard_url', 'url']])
  assert.match(found[0].description, /^Used in: cd \$HOME\/\$CHECKOUT_DIR/)
  const front = splitFrontMatter(release)
  assert.equal((front.data as { title: string }).title, 'Cut a release')
  assert.match(splitFrontMatter('---\n: : bad\n---\n# x').error!, /^Front matter is not valid YAML/)
})

test('the catalog shelves runbooks, flags retired and broken ones with proof, and says why other documents are not runbooks', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wp-runbooks-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  write(root, home)
  const catalog = await runbookCatalog(root)
  const by = Object.fromEntries(catalog.runbooks.map((r) => [r.path, r]))
  assert.deepEqual(Object.keys(by).sort(), ['docs/onboarding-runbook.md', 'docs/rotate-keys.md', 'runbooks/old-deploy.md', 'runbooks/release.md'])
  assert.deepEqual([by['runbooks/release.md'].health.state, by['runbooks/release.md'].declared, by['runbooks/release.md'].steps.length], ['needs-inputs', true, 3])
  assert.deepEqual(by['runbooks/release.md'].inputs.map((i) => i.name), ['version', 'channel', 'dry_run'])
  assert.deepEqual(by['runbooks/old-deploy.md'].health, { state: 'retired', proofs: ['Front matter marks it retired.', 'It runs `npm run deploy`: package.json has no "deploy" script among 2.'] })
  assert.equal(by['docs/rotate-keys.md'].health.state, 'retired')
  assert.match(by['docs/rotate-keys.md'].health.proofs[0], /calling itself “Deprecated”/)
  assert.deepEqual(by['docs/onboarding-runbook.md'].health.proofs, [
    'It points at `docs/missing-guide.md`, which does not exist.',
    'It runs `npm run setup`: package.json has no "setup" script among 2.',
  ])
  assert.deepEqual(by['docs/onboarding-runbook.md'].inputs.map((i) => i.name), ['region'])
  assert.deepEqual(catalog.skipped, [
    { path: 'docs/PRD_Auth.md', reason: 'A product or design spec, not a procedure' },
    { path: 'docs/qa/2026-11-30-walkthrough.md', reason: 'A dated record of a past session' },
    { path: 'README.md', reason: 'An entry guide: its procedures belong in dedicated runbooks' },
    { path: 'runbooks/README.md', reason: 'An entry guide: its procedures belong in dedicated runbooks' },
  ])
  const broken = readRunbook('runbooks/x.md', '---\nrunbook: true\ninputs:\n  - name: Bad Name\n---\n# X\n\n1. Run it.\n', { files: new Map(), exists: () => true, isFolder: () => true })
  assert.ok(!('reason' in broken) && broken.health.state === 'stale' && /inputs\.0\.name/.test(broken.health.proofs[0]))
})

test('run inputs are checked against the schema before anything starts', () => {
  const inputs = (readRunbook('runbooks/release.md', release, { files: new Map(), exists: () => true, isFolder: () => true }) as { inputs: Parameters<typeof inputValues>[0] }).inputs
  assert.deepEqual(inputValues(inputs, { version: '1.4.0' }), { version: '1.4.0', channel: 'stable' })
  assert.deepEqual(inputValues(inputs, { version: 'v2.0.0-beta.1', channel: 'beta', dry_run: 'true' }), { version: 'v2.0.0-beta.1', channel: 'beta', dry_run: true })
  assert.throws(() => inputValues(inputs, {}), /version is required/)
  assert.throws(() => inputValues(inputs, { version: 'soon', channel: 'nightly', dry_run: 'maybe' }), /version must look like 1.2.3; channel must be one of stable, beta; dry_run must be true or false/)
  assert.throws(() => inputValues([{ name: 'where', type: 'path', description: '', required: true }], { where: '../etc' }), /inside the homebase/)
  assert.throws(() => inputValues([{ name: 'site', type: 'url', description: '', required: true }], { site: 'ftp://x' }), /http or https/)
  assert.throws(() => inputValues([{ name: 'n', type: 'number', description: '', required: true }], { n: 'ten' }), /n must be a number/)
})

test('saving a schema writes front matter the catalog reads back, and a run carries the checked inputs to the agent', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wp-runbook-run-')))
  const root = join(dir, 'home')
  mkdirSync(root)
  write(root, home)
  const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), 'Harbor')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  p.run('update pack_workspace set homebase=?', root)
  const thread = p.agent('Dibs', 'Release engineer', 'D', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const candidate = await runbookPlan(p, 'docs/onboarding-runbook.md')
  assert.equal(candidate.declared, false)
  await assert.rejects(saveRunbookSchema(p, 'docs/onboarding-runbook.md', 'stale', { inputs: [] }), /changed on disk/)
  const saved = await saveRunbookSchema(p, 'docs/onboarding-runbook.md', candidate.revision, {
    title: 'Onboard a teammate',
    inputs: [{ name: 'region', type: 'choice', description: 'Where they work.', required: true, options: ['eu', 'us'] }],
  })
  assert.equal(saved.declared, true)
  assert.equal(saved.title, 'Onboard a teammate')
  const text = readFileSync(join(root, 'docs/onboarding-runbook.md'), 'utf8')
  assert.match(text, /^---\nrunbook: true\ntitle: Onboard a teammate\nverified: "?\d{4}-\d{2}-\d{2}"?\ninputs:\n {2}- name: region\n {4}type: choice\n {4}description: Where they work.\n {4}required: true\n {4}options:\n {6}- eu\n {6}- us\n---\n\n# Onboarding runbook/)
  assert.equal(withFrontMatter(text, {}).split('---').length, 3)
  const plan = await runbookPlan(p, 'runbooks/release.md')
  assert.equal(plan.revision, createHash('sha256').update(release).digest('hex'))
  await assert.rejects(startRunbook(p, 'runbooks/release.md', plan.revision, member, randomUUID(), { version: 'later' }), /version must look like 1.2.3/)
  const task = await startRunbook(p, 'runbooks/release.md', plan.revision, member, randomUUID(), { version: '1.4.0', channel: 'beta' })
  const input = p.one('select input from tasks where id=?', task).input as string
  assert.match(input, /1\. Check the branch is clean\.\n2\. Run npm run build\.\n3\. Tag the release with git tag v<version>\.\n\nInputs for this run \(use these values wherever the runbook names them\):\n- version = 1\.4\.0 \(Version to publish\.\)\n- channel = beta$/)
  const retired = await runbookPlan(p, 'runbooks/old-deploy.md')
  await assert.rejects(startRunbook(p, 'runbooks/old-deploy.md', retired.revision, member, randomUUID()), /retired/)
})

test('cleaning up the shelf sends retired and broken runbooks to the Library garden with proof', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wp-runbook-cleanup-')))
  const root = join(dir, 'home')
  mkdirSync(root)
  write(root, home)
  const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), 'Harbor')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  p.run('update pack_workspace set homebase=?', root)
  const { id } = await runbookCleanupRound(p, new Date('2026-12-13T10:00:00Z'))
  const review = libraryGarden(p, id).review!
  assert.equal(review.question, 'Runbook cleanup · 2026-12-13')
  assert.deepEqual(review.findings.map((f) => f.title), ['Retire `runbooks/old-deploy.md`.', 'Repair `docs/onboarding-runbook.md`.', 'Retire `docs/rotate-keys.md`.'])
  assert.match(review.findings[1].body, /- Proof: It points at `docs\/missing-guide.md`, which does not exist\.\n\s+- Proof: It runs `npm run setup`/)
  assert.equal(runbookCleanupAnswer([]), 'Every runbook on the shelf still works. Nothing to retire or repair.')
  assert.ok(await codeGardenRound(p))
})
