import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { answerPage, answerTelegramDM, writtenReply } from '../runtime/fast-conversation.ts'
import { operatorRoom, type PageQuestion } from '../runtime/page-interactions.ts'
import { setPageAccess } from '../runtime/pages.ts'
import { Pack } from '../runtime/store.ts'
import { setRecoveryPolicy } from '../runtime/subscription-recovery.ts'
import { wateringFacts } from '../runtime/watering-facts.ts'
import { wateringHoleCommand } from '../runtime/watering-hole.ts'
import { roomDraft, settleRoom, tickRooms } from '../runtime/watering-queue.ts'

const binding = { provider: 'ollama', model: 'fixture' } as const
function room(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'watering-queue-')),
    id = uuid(),
    device = uuid()
  let p = new Pack(join(root, 'packs'), id, 'Studio')
  const thread = p.agent('Ash', 'Lead', 'A', binding)
  const member = p.one('select owner from threads where id=?', thread).owner as string
  const { page } = wateringHoleCommand(p, { action: 'open' }, device) as { page: string }
  t.after(() => {
    p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const post = (
    text: string,
    answer: (r: PageQuestion) => Promise<string>,
    { key = uuid(), as = 'Dev', wait = true } = {},
  ) => operatorRoom(p, page, member, device, { action: 'say', as, key, text }, answer, undefined, wait)
  const read = () =>
    operatorRoom(p, page, member, device, { action: 'read' }, async () => assert.fail()).then((r) => r.messages)
  return {
    root,
    page,
    member,
    thread,
    device,
    post,
    read,
    get p() {
      return p
    },
    reopen() {
      p.db.close()
      p = new Pack(join(root, 'packs'), id, 'Studio')
    },
  }
}

test('posts sent together are all kept and answered in the order they arrived', async (t) => {
  const s = room(t),
    seen: string[] = []
  let busy = 0
  const answer = async (r: PageQuestion) => {
    assert.equal(++busy, 1)
    seen.push(r.text)
    await new Promise((done) => setTimeout(done, 5))
    busy--
    return `Reply ${seen.length}, after ${r.history.length}`
  }
  await Promise.all([s.post('one', answer), s.post('two', answer, { as: 'Other' }), s.post('three', answer)])
  assert.deepEqual(seen, ['Operator · Dev — one', 'Operator · Other — two', 'Operator · Dev — three'])
  assert.deepEqual(
    (await s.read()).map((m) => m.answer),
    ['Reply 1, after 0', 'Reply 2, after 1', 'Reply 3, after 2'],
  )
})

test('a post accepted before a restart is answered after it', async (t) => {
  const s = room(t)
  const saved = await s.post('Still there?', async () => assert.fail(), { wait: false })
  assert.equal(saved.messages[0].state, 'waiting')
  s.reopen()
  assert.equal((await s.read())[0].state, 'waiting')
  const answer = async () => 'Yes'
  tickRooms(s.p, answer)
  await settleRoom(s.p, s.page, answer)
  const [message] = await s.read()
  assert.equal(message.answer, 'Yes')
  assert.equal('state' in message, false)
})

test('a post with no reply stays visible, stops after three tries and can be asked again', async (t) => {
  const s = room(t),
    key = uuid()
  let tries = 0
  const fails = async () => {
    tries++
    throw Error('provider timeout')
  }
  const first = await s.post('Important', fails, { key })
  assert.equal(first.messages[0].state, 'waiting')
  await settleRoom(s.p, s.page, fails)
  assert.equal(tries, 1, 'the next try waits its turn')
  for (const _ of [1, 2]) {
    s.p.run('update watering_queue set next_at=0')
    await settleRoom(s.p, s.page, fails)
  }
  assert.equal(tries, 3)
  const [failed] = await s.read()
  assert.deepEqual([failed.question, failed.answer, failed.state], ['Important', null, 'failed'])
  assert.doesNotMatch(JSON.stringify(failed), /provider timeout/)
  s.p.run('update watering_queue set next_at=0')
  await settleRoom(s.p, s.page, fails)
  assert.equal(tries, 3)
  await s.post('Next', async () => 'Moving on')
  assert.equal((await s.post('Important', async () => 'Here now', { key })).messages[0].answer, 'Here now')
  await assert.rejects(
    s.post('Changed', async () => 'x', { key }),
    /Request changed/,
  )
})

test('one busy speaker cannot use up the room for everyone', async (t) => {
  const s = room(t),
    answer = async () => 'ok'
  for (let i = 0; i < 20; i++) await s.post('post ' + i, answer)
  await assert.rejects(s.post('one more', answer), /limit for the hour/)
  assert.equal((await s.post('hello', answer, { as: 'Someone else' })).messages.at(-1)!.answer, 'ok')
})

test('the Alpha answers from current Pack facts that never carry private text', async (t) => {
  const s = room(t),
    home = join(s.root, 'home')
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args],
      { cwd: args[0] === 'init' ? s.root : home },
    )
  git('init', '-q', '-b', 'main', home)
  git('remote', 'add', 'origin', 'https://github.com/acme/studio.git')
  git('commit', '-q', '--allow-empty', '-m', 'Merge pull request #41 from acme/fix', '-m', 'Keep every post')
  git('commit', '-q', '--allow-empty', '-m', 'Show open work (#42)')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  s.p.run('update pack_workspace set homebase=? where id=1', home)
  const root = uuid(),
    secret = 'My divorce lawyer says land https://github.com/acme/studio/pull/42 first'
  s.p.run('insert into roots(id,objective) values(?,?)', root, secret)
  const task = s.p.task(root, s.member, s.thread, secret)
  s.p.event(s.thread, task, 'owner', 'text', { text: secret })
  const text = await wateringFacts(s.p),
    facts = JSON.parse(text)
  assert.doesNotMatch(text, /lawyer|divorce/)
  assert.deepEqual(
    facts.recentlyMerged.items.map((m: { number: number; title: string }) => [m.number, m.title]),
    [
      [42, 'Show open work'],
      [41, 'Keep every post'],
    ],
  )
  assert.deepEqual(
    facts.jobs.items.map((j: { agent: string; state: string; about: object }) => [j.agent, j.state, j.about]),
    [['Ash', 'queued', [{ ref: 'acme/studio#42', title: 'Show open work' }]]],
  )

  const sent: string[] = []
  const broker = async (_op: string, args: Record<string, any>) => {
    sent.push(args.body)
    return {
      content: JSON.stringify({
        message: { content: '{"action":"reply","text":"#42"}' },
        choices: [{ message: { content: '{"action":"reply","text":"#42"}' } }],
      }),
    }
  }
  const ask = (visitor?: PageQuestion['visitor']) =>
    answerPage(s.p, broker, { member: s.member, page: '{}', text: 'What merged?', shared: true, history: [], visitor })
  await ask()
  assert.match(sent[0], /Show open work/)
  await ask({ pack: s.p.id, facts: false })
  assert.doesNotMatch(sent[1], /Show open work/)
})

test('a visiting Pack shares its facts only while the owner is the room’s only reader', async (t) => {
  const s = room(t),
    guest = new Pack(join(s.root, 'packs'), uuid(), 'Visitors')
  t.after(() => guest.db.close())
  guest.agent('Bay', 'Lead', 'B', binding)
  const asked: PageQuestion['visitor'][] = []
  const consult = () =>
    operatorRoom(
      s.p,
      s.page,
      s.member,
      s.device,
      { action: 'consult', key: uuid(), pack: guest.id, as: 'Dev', text: 'What merged?' },
      async (r) => {
        asked.push(r.visitor)
        return 'ok'
      },
      guest,
    )
  await consult()
  setPageAccess(s.p, s.page, { mode: 'signed-in', allow: ['github:reader'] })
  await consult()
  assert.deepEqual(asked, [
    { pack: guest.id, facts: true },
    { pack: guest.id, facts: false },
  ])
})

test('room, Page and Telegram replies move to the backup model when the plan runs out', async (t) => {
  const s = room(t)
  const primary = { provider: 'vercel-token-pass', model: 'moonshotai/kimi-k3.1-pro' } as const
  s.p.run('update agents set binding=? where id=?', JSON.stringify(primary), s.member)
  s.p.run('insert into grants values(?,?,?,1)', uuid(), s.member, primary.provider)
  let tried: string[] = []
  const broker = async (_op: string, args: Record<string, any>) => {
    tried.push(args.binding.provider)
    if (args.binding.provider === primary.provider)
      throw Error('Vercel Token Pass subscription allowance is exhausted.')
    return {
      content: JSON.stringify({ choices: [{ message: { content: '{"action":"reply","text":"still here"}' } }] }),
    }
  }
  const page = (shared: boolean) =>
    answerPage(s.p, broker, { member: s.member, page: '{}', text: 'Anyone home?', shared, history: [] })
  const telegram = () =>
    answerTelegramDM(s.p, broker, { member: s.member, chat: '42', text: 'Anyone home?', brief: '', history: [] })

  await assert.rejects(page(true), /allowance is exhausted/)
  s.p.run('delete from subscription_quota_cooldowns')
  setRecoveryPolicy(s.p, s.member, { primary, chat: [binding], work: [] })
  for (const ask of [() => page(true), () => page(false), telegram]) {
    s.p.run('delete from subscription_quota_cooldowns')
    tried = []
    assert.equal(await ask(), 'still here')
    assert.deepEqual(tried, [primary.provider, 'ollama'])
    tried = []
    assert.equal(await ask(), 'still here')
    assert.deepEqual(tried, ['ollama'])
  }
})

test('the Alpha can look up older merges that match the question', async (t) => {
  const s = room(t),
    home = join(s.root, 'home')
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args],
      { cwd: args[0] === 'init' ? s.root : home },
    )
  const merge = (title: string) => git('commit', '-q', '--allow-empty', '-m', title)
  git('init', '-q', '-b', 'main', home)
  git('remote', 'add', 'origin', 'https://github.com/acme/studio.git')
  merge('Run Linux checks on Fly (#1)')
  merge('Keep running replies above the composer (#2)')
  merge('Show Fly costs (#3)')
  merge('Name the queue (#4)')
  for (let i = 5; i < 17; i++) merge(`Tidy screen ${i} (#${i})`)
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  s.p.run('update pack_workspace set homebase=? where id=1', home)
  const older = async (question: string) =>
    (JSON.parse(await wateringFacts(s.p, question)).olderRelatedMerges?.items ?? [])
      .map((m: { number: number }) => m.number)
      .sort()

  assert.deepEqual(await older('How did fly go?'), [1, 3])
  assert.deepEqual(await older('How has running our work on Fly gone, and is Fly still running well?'), [1, 3])
  assert.deepEqual(await older('What was #4?'), [4])
  assert.deepEqual(await older('How are you?'), [])

  const sent: string[] = []
  const broker = async (_op: string, args: Record<string, any>) => {
    sent.push(args.body)
    return {
      content: JSON.stringify({
        message: { content: '{"action":"reply","text":"ok"}' },
        choices: [{ message: { content: '{"action":"reply","text":"ok"}' } }],
      }),
    }
  }
  const history = [{ question: 'How did Fly go?', answer: 'Two merges.' }]
  await answerPage(s.p, broker, { member: s.member, page: '{}', text: 'And when was that?', shared: true, history })
  assert.match(sent[0], /Show Fly costs/)
})

test('a reply can be read while it is written, and stops before it shows a credential', async (t) => {
  const s = room(t)
  const seen: (string | undefined)[] = []
  const look = () => seen.push(roomDraft(s.p, s.page)?.text)
  await operatorRoom(
    s.p,
    s.page,
    s.member,
    s.device,
    { action: 'say', as: 'Dev', key: uuid(), text: 'How?' },
    async (_r, live) => {
      look()
      live!('Use a fresh pro')
      look()
      live!('Use a fresh project. Set api_key: hunter')
      look()
      live!('Use a fresh project. Set api_key: hunter22 and')
      look()
      live!('Use a fresh project. Set api_key: hunter22 and carry on now')
      look()
      return 'Use a fresh project.'
    },
  )
  assert.deepEqual(seen, [undefined, 'Use a fresh ', 'Use a fresh project. Set api_key: ', undefined, undefined])
  assert.equal(roomDraft(s.p, s.page), null)
  assert.equal((await s.read()).at(-1)!.answer, 'Use a fresh project.')
})

test('a closed room shows no more of a reply that is still being written', async (t) => {
  const s = room(t)
  await assert.rejects(
    operatorRoom(
      s.p,
      s.page,
      s.member,
      s.device,
      { action: 'say', as: 'Dev', key: uuid(), text: 'How?' },
      async (_r, live) => {
        live!('Use a fresh project')
        assert.ok(roomDraft(s.p, s.page))
        s.p.run('update pages set revoked=1 where token=?', s.page)
        assert.equal(roomDraft(s.p, s.page), null)
        return 'Use a fresh project.'
      },
    ),
  )
})

test('only the text of an unfinished reply is read from its JSON', () => {
  const start = '{"action":"reply","text":"'
  assert.equal(writtenReply(start + 'One\\n\\"two\\" caf\\u00e9'), 'One\n"two" café')
  assert.equal(writtenReply(start + 'half an escape \\u00'), 'half an escape ')
  assert.equal(writtenReply(start + 'done","task":""}'), 'done')
  assert.equal(writtenReply('```json\n' + start + 'fenced'), 'fenced')
  assert.equal(writtenReply('{"action":"work","text":"no'), '')
  assert.equal(writtenReply('{"acti'), '')
})
