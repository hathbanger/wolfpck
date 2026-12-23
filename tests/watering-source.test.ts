import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { answerPage } from '../runtime/fast-conversation.ts'
import { operatorRoom, type PageQuestion } from '../runtime/page-interactions.ts'
import { setPageAccess } from '../runtime/pages.ts'
import { Pack } from '../runtime/store.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { wateringSource } from '../runtime/watering-source.ts'

function room(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'watering-source-')),
    home = join(root, 'home'),
    device = uuid()
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args],
      { cwd: args[0] === 'init' ? root : home },
    )
  git('init', '-q', '-b', 'main', home)
  for (const folder of ['src', 'lib', 'config']) mkdirSync(join(home, folder))
  const filler = (from: number) => Array.from({ length: 400 }, (_, i) => `const filler${from + i} = ${i}`)
  writeFileSync(
    join(home, 'src/gate.ts'),
    [...filler(0), 'function canBabysit(care) { return care.open }', ...filler(400)].join('\n'),
  )
  writeFileSync(join(home, 'src/same.ts'), 'export const one = 1\n')
  writeFileSync(join(home, 'lib/same.ts'), 'export const two = 2\n')
  writeFileSync(join(home, 'config/credentials.ts'), 'export const hidden = "do-not-show"\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'Start')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  writeFileSync(join(home, 'src/gate.ts'), 'uncommitted\n')
  const p = new Pack(join(root, 'packs'), uuid(), 'Studio')
  const thread = p.agent('Ash', 'Lead', 'A', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner as string
  p.run('update pack_workspace set homebase=? where id=1', home)
  const { page } = wateringHoleCommand(p, { action: 'open' }, device) as { page: string }
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { p, page, member, device }
}

test('a room question that names a file gets the committed lines it asks about', async (t) => {
  const { p } = room(t)
  const { files } = JSON.parse((await wateringSource(p, 'Can gate.ts babysit while care is closed?'))!)
  assert.equal(files[0].path, 'src/gate.ts')
  const text = files[0].excerpts.map((part: { text: string }) => part.text).join('\n')
  assert.match(text, /function canBabysit/)
  assert.doesNotMatch(text, /uncommitted/)
  assert.ok(text.length < 10_000)
  assert.match(text, /^401\| function canBabysit/m)
})

test('protected, ambiguous and missing files are named without their contents', async (t) => {
  const { p } = room(t)
  const source = await wateringSource(p, 'Compare config/credentials.ts, same.ts, src/same.ts and gone.ts')
  assert.doesNotMatch(source!, /do-not-show/)
  assert.deepEqual(
    JSON.parse(source!).files.map((file: { path?: string; problem?: string }) => file.path ?? file.problem),
    ['not available in a room', '2 files have this name', 'src/same.ts', 'not on this branch'],
  )
  assert.equal(await wateringSource(p, 'How did the week go?'), undefined)
})

test('source is read only while the owner is the room’s only reader', async (t) => {
  const { p, page, member, device } = room(t)
  const sent: string[] = []
  const broker = async (_op: string, args: Record<string, any>) => {
    sent.push(args.body)
    const content = '{"action":"reply","text":"ok"}'
    return { content: JSON.stringify({ message: { content }, choices: [{ message: { content } }] }) }
  }
  const answer = (request: PageQuestion) => answerPage(p, broker, request)
  const say = () =>
    operatorRoom(
      p,
      page,
      member,
      device,
      { action: 'say', as: 'Dev', key: uuid(), text: 'What does canBabysit check in src/gate.ts?' },
      answer,
    )
  await say()
  assert.match(sent.at(-1)!, /care\.open/)
  setPageAccess(p, page, { mode: 'signed-in', allow: ['ada@example.test'] })
  await say()
  assert.doesNotMatch(sent.at(-1)!, /care\.open/)
})

test('words quoted from a file find their line among many better keyword matches', async (t) => {
  const { p } = room(t)
  const source = await wateringSource(p, 'In src/gate.ts, filler filler const: who checks "return care.open"?')
  assert.match(source!, /401\| function canBabysit/)
})

test('an agent can ask once for code its excerpts missed, and the room never sees the request', async (t) => {
  const { p, member } = room(t)
  const sent: string[] = [],
    shown: string[] = []
  const replies = ['LOOK: src/gate.ts "canBabysit"; config/credentials.ts "hidden"', 'It checks care.open.']
  const broker = async (_op: string, args: Record<string, any>) => {
    sent.push(args.body)
    const content = JSON.stringify({ action: 'reply', text: replies[Math.min(sent.length, replies.length) - 1] })
    return { content: JSON.stringify({ message: { content }, choices: [{ message: { content } }] }) }
  }
  const request = { member, page: '{}', text: 'What does src/same.ts guard?', shared: true, code: true, history: [] }
  assert.equal(await answerPage(p, broker, request, (text) => shown.push(text)), 'It checks care.open.')
  assert.equal(sent.length, 2)
  assert.doesNotMatch(sent[0], /function canBabysit/)
  assert.match(sent[1], /function canBabysit/)
  assert.doesNotMatch(sent[1], /do-not-show/)
  assert.ok(shown.every((text) => !text.startsWith('LOOK')))

  sent.length = 0
  replies[1] = replies[0]
  await assert.rejects(answerPage(p, broker, request), /Could not get a Page reply/)
  assert.equal(sent.length, 2)
})

test('an agent that was given no code can look it up by its text alone', async (t) => {
  const { p, member } = room(t)
  const sent: string[] = []
  const broker = async (_op: string, args: Record<string, any>) => {
    sent.push(args.body)
    const text = sent.length === 1 ? 'LOOK: "return care.open"; "do-not-show"' : 'It checks care.open.'
    const content = JSON.stringify({ action: 'reply', text })
    return { content: JSON.stringify({ message: { content }, choices: [{ message: { content } }] }) }
  }
  const request = { member, page: '{}', text: 'Who may babysit?', shared: true, code: true, history: [] }
  assert.equal(await answerPage(p, broker, request), 'It checks care.open.')
  assert.match(sent[1], /401\| function canBabysit/)
  assert.doesNotMatch(sent[1], /config\/credentials|hidden/)
  assert.match(sent[1], /not found on this branch/)

  sent.length = 0
  await answerPage(p, broker, { ...request, code: false })
  assert.equal(sent.length, 1)
})
