import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { chatCommands } from '../runtime/chat-commands.ts'
import { Pack } from '../runtime/store.ts'
import {
  browseSkills,
  fetchRepo,
  githubLink,
  inspectSkill,
  installSkill,
  installedSkills,
  setSkillOn,
  type SkillReader,
} from '../runtime/skill-store.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { browseCommand } from '../ui/browse-store.ts'

const commit = 'a'.repeat(40)
const skill = (name: string, text = 'Follow the steps.') =>
  `---\nname: ${name}\ndescription: ${name} steps\n---\n${text}\n`

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-store-'))
  const p = new Pack(dir, randomUUID(), 'Demo')
  const w = createWorkshop(dir, new Set([p]), developmentCheckout)
  installSkillTables(w)
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const home = join(dir, 'home')
  const local = join(home, '.claude/skills')
  mkdirSync(join(local, 'tidy/references'), { recursive: true })
  writeFileSync(join(local, 'tidy/SKILL.md'), skill('tidy'))
  writeFileSync(join(local, 'tidy/references/steps.md'), 'One step.')
  writeFileSync(join(dir, 'private.txt'), 'private')
  symlinkSync(join(dir, 'private.txt'), join(local, 'tidy/references/linked.md'))
  const files: Record<string, string> = {
    'skills/report/SKILL.md': skill('report'),
    'skills/report/references/guide.md': 'Guide.',
    'skills/report/references/huge.md': 'x'.repeat(16_001),
    'skills/report/LICENSE.txt': 'MIT',
    'skills/long/SKILL.md': skill('long', 'x'.repeat(18_001)),
  }
  const reader: SkillReader = {
    home,
    async repo(name) {
      if (name !== 'acme/kit' && name !== 'anthropics/skills') throw Error('offline')
      return { commit, files: Object.entries(files).map(([path, text]) => ({ path, data: Buffer.from(text) })) }
    },
  }
  const thread = p.agent('Ada', 'Builder', 'A', { provider: 'ollama', model: 'fixture' })
  const other = p.agent('Ben', 'Builder', 'B', { provider: 'ollama', model: 'fixture' })
  const ids = (id: string) => chatCommands(p, id).map((command) => command.id)
  return {
    p,
    files,
    reader,
    thread,
    other,
    ids,
    member: String(p.one('select owner from threads where id=?', thread).owner),
  }
}

test('the owner browses, installs, updates and turns off a skill from GitHub', async (t) => {
  const { p, files, reader, thread, other, ids } = fixture(t)
  const all = await browseSkills(undefined, reader)
  assert.deepEqual(
    all.items.map((item) => [item.name, item.from, !!item.problem]),
    [
      ['tidy', 'This Mac', false],
      ['report', 'anthropics/skills', false],
      ['long', 'anthropics/skills', true],
    ],
  )
  assert.deepEqual(all.unavailable, ['openai/skills', 'cloudflare/skills'])

  const linked = await browseSkills('https://github.com/acme/kit/tree/main/skills/report', reader)
  assert.deepEqual(
    linked.items.map((item) => item.name),
    ['report'],
  )
  const { source } = linked.items[0]
  const review = await inspectSkill(p, source, undefined, reader)
  assert.deepEqual(
    review.files.map((file) => file.path),
    ['references/guide.md'],
  )
  assert.deepEqual(review.leftOut, ['references/huge.md'])
  assert.equal(review.installed, undefined)
  assert.deepEqual(ids(thread), [])

  assert.deepEqual(await installSkill(p, source, review.ref, undefined, reader), { name: 'report', version: 1 })
  assert.deepEqual(await installSkill(p, source, review.ref, undefined, reader), { name: 'report', version: 1 })
  assert.deepEqual([ids(thread), ids(other)], [['report'], ['report']])

  files['skills/report/SKILL.md'] = skill('report', 'New steps.')
  await assert.rejects(installSkill(p, source, review.ref, undefined, reader), /changed since you opened it/)
  const next = await inspectSkill(p, source, undefined, reader)
  assert.deepEqual(next.installed, { on: true, same: false })
  assert.deepEqual(await installSkill(p, source, next.ref, undefined, reader), { name: 'report', version: 2 })

  const [row] = installedSkills(p).filter((item) => item.name === 'report')
  setSkillOn(p, { ...row, on: false })
  assert.deepEqual(ids(thread), [])
  assert.equal(installedSkills(p).find((item) => item.name === 'report')?.on, false)
  setSkillOn(p, { ...row, on: true })
  assert.deepEqual(ids(thread), ['report'])
  assert.throws(() => setSkillOn(p, { ...row, owner: randomUUID(), on: false }), /another Pack/)
  assert.throws(() => setSkillOn(p, { ...row, scope: 'global', owner: '', on: false }))
})

test('a skill on this Mac can go to one agent, without files linked from elsewhere', async (t) => {
  const { p, reader, thread, other, ids, member } = fixture(t)
  const review = await inspectSkill(p, 'mac:claude/tidy', member, reader)
  assert.deepEqual(
    review.files.map((file) => file.path),
    ['references/steps.md'],
  )
  await installSkill(p, 'mac:claude/tidy', review.ref, member, reader)
  assert.deepEqual([ids(thread), ids(other)], [['tidy'], []])
  assert.equal(installedSkills(p).find((item) => item.name === 'tidy')?.agent, 'Ada')
  for (const source of [
    'mac:claude/../../private',
    '/etc',
    'github:acme/kit@main:skills/report',
    'https://example.com',
  ])
    await assert.rejects(inspectSkill(p, source, undefined, reader), /Choose a skill/)
})

test('links and chat commands are read exactly', () => {
  assert.deepEqual(githubLink('acme/kit'), { repo: 'acme/kit', ref: 'HEAD', directory: '' })
  assert.deepEqual(githubLink('https://github.com/acme/kit/blob/main/skills/report/SKILL.md'), {
    repo: 'acme/kit',
    ref: 'main',
    directory: 'skills/report',
  })
  assert.equal(githubLink('https://example.com/acme/kit'), undefined)
  assert.deepEqual(browseCommand('/skills acme/kit'), { tab: 'Skills', query: 'acme/kit' })
  assert.deepEqual(browseCommand('/plugins'), { tab: 'Plugins', query: '' })
  assert.equal(browseCommand('/skillset'), undefined)
  assert.equal(browseCommand('use /skills'), undefined)
})

test('a downloaded repository keeps ordinary skill files, exactly', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-repo-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args])
      .toString()
      .trim()
  run('init', '-q', '-b', 'main')
  run('config', 'uploadpack.allowFilter', 'true')
  run('config', 'uploadpack.allowAnySHA1InWant', 'true')
  mkdirSync(join(dir, 'skills/report/references'), { recursive: true })
  const binary = Buffer.from([0, 10, 255, 10, 0])
  writeFileSync(join(dir, 'skills/report/SKILL.md'), skill('report', 'Résumé first.'))
  writeFileSync(join(dir, 'skills/report/references/a b.md'), binary)
  writeFileSync(join(dir, 'skills/report/references/huge.md'), 'x'.repeat(30_000))
  symlinkSync('/etc/hosts', join(dir, 'skills/report/references/link.md'))
  writeFileSync(join(dir, 'unrelated.md'), 'Not part of a skill.')
  run('add', '.')
  run('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qm', 'Fixture')
  const repo = await fetchRepo('file://' + dir, 'main')
  assert.equal(repo.commit, run('rev-parse', 'HEAD'))
  const files = new Map(repo.files.map((file) => [file.path, file.data]))
  assert.equal(files.size, 3)
  assert.equal(files.get('skills/report/SKILL.md')?.toString(), skill('report', 'Résumé first.'))
  assert.deepEqual(files.get('skills/report/references/a b.md'), binary)
  assert.equal(files.get('skills/report/references/huge.md'), undefined)
  assert.deepEqual((await fetchRepo('file://' + dir, repo.commit)).commit, repo.commit)
  await assert.rejects(fetchRepo('file://' + dir, 'missing'), /no public repository or branch/)
})
