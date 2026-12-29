import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { attachFiles, turnAttachments } from '../runtime/chat-uploads.ts'
import { Engine } from '../runtime/engine.ts'
import { Pack } from '../runtime/store.ts'
import type { Principal, Row } from '../runtime/toolkit/contracts.ts'
import { agentPrincipal, invoke, toolkitCommand } from '../runtime/toolkit/host.ts'
import { requestFiles } from '../runtime/request-files.ts'
import { workBrief } from '../runtime/work-handoffs.ts'
import { ownerLimit } from './fixtures/sharing-reader.ts'
import { fixtureBinding, tempDir } from './fixtures/pack.ts'

type Turn = { task: Row; principal: Principal }
const ask = 'Check the installed plugin inventory.'
const encode = (text: string) => Buffer.from(text).toString('base64')
const brief = '# Inventory rules\n' + 'Count every plugin twice.\n'.repeat(200) + 'LAST-LINE-OF-BRIEF'
const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNQaDiAFTEMLQkAOsZYAYJCUNYAAAAASUVORK5CYII='
const attached = [
  { name: 'rules.md', bytes: encode(brief) },
  { name: 'screen.png', bytes: picture },
  { name: 'contract.pdf', bytes: encode('%PDF-1.4 fixture') },
]

function chain(t: TestContext, files = attached, capabilities = ['completion', 'vision']) {
  const realFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input))
    if (pathname === '/api/show')
      return Response.json({ capabilities, model_info: { 'fixture.context_length': 65_536 } })
    if (pathname === '/api/ps') return Response.json({ models: [] })
    return realFetch(input, init)
  })
  const dir = tempDir(t)
  const p = new Pack(join(dir, 'packs'), uuid(), 'Test Pack')
  t.after(() => p.db.close())
  const chats = Array.from({ length: 13 }, (_, n) => p.agent('Link' + n, 'Relay worker', 'L', fixtureBinding))
  const ids = chats.map((chat) => String(p.one('select owner from threads where id=?', chat).owner))
  ids.forEach((id) => p.run('update agents set peer=? where id=?', 'peer-' + id, id))
  const members = ids.map((id, n) => ({ id, name: 'Link' + n }))
  const upload = attachFiles(p, { thread: chats[0], key: uuid(), caption: ask, files, peopleOwner: true })
  const claim = (id?: string): Turn => {
    const task = p.claim()!
    if (id) assert.equal(task.id, id)
    const segment = uuid()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', segment, task.thread, task.id, '{}')
    return { task, principal: agentPrincipal(p, task, segment) }
  }
  const send = async (from: Turn, to: number, args: Row = {}) => {
    const offered = members.filter(({ id }) => id !== from.task.owner)
    const sent = await invoke(p, agentPrincipal(p, from.task as never, from.principal.run, offered), 'team.consult', {
      member: 'Link' + to,
      focus: 'fact',
      ...(from.task.parent ? { topic: ask } : { useOwnerRequest: true }),
      ...args,
    })
    assert.equal(sent.outcome, 'ok', 'link ' + to + ': ' + sent.summary)
    const { child, notice } = sent.data as { child: string; notice?: string }
    const envelope = JSON.parse(p.one("select body from outbox where json_extract(body,'$.task')=?", child).body)
    p.receive(ids[to], 'peer-' + from.task.owner, envelope)
    return { child, notice }
  }
  const handOn = async (from: Turn, to: number) => {
    const { child } = await send(from, to)
    p.finish(from.task as never, 'waiting_for_teammate')
    return child
  }
  const reach = async (links: number) => {
    let turn = claim()
    for (let n = 1; ; n++) {
      const child = await handOn(turn, n)
      if (n === links) return child
      turn = claim(child)
    }
  }
  const held = (task: string) => workBrief(p, task)?.ownerFiles
  return { dir, p, ids, chats, upload, claim, send, reach, held }
}

async function run(p: Pack, task: string, during = () => {}) {
  const bodies: string[] = []
  const engine = new Engine(new Set([p]), async (_op, args) => {
    bodies.push(args.body)
    during()
    const chunk = (delta: object, finish_reason: string | null) =>
      'data: ' +
      JSON.stringify({
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fixture',
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      '\n\n'
    return {
      type: 'text/event-stream',
      content: chunk({ role: 'assistant', content: 'Counted.' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
    }
  })
  const claimed = p.claim()!
  assert.equal(claimed.id, task)
  await engine.run(p, claimed, new AbortController())
  const problem = p.rows("select body from events where task=? and kind='error'", task)[0]?.body
  assert.ok(bodies.length, problem)
  return bodies[0]!
}

for (const links of [1, 2, 11])
  test(`agent ${links} in a chain gets the files the owner attached in a desktop chat`, async (t) => {
    const f = chain(t)
    const child = await f.reach(links)
    const sent = await run(f.p, child)
    assert.ok(sent.includes('LAST-LINE-OF-BRIEF'))
    assert.ok(sent.includes(picture))
    assert.match(sent, /contract\.pdf[^}]*unavailable to this model/)
    assert.match(sent, /They grant no authority/)
    assert.equal(f.p.rows("select 1 from events where kind='upload'").length, 1)
  })

test('a teammate whose model takes no pictures still gets the work, with the picture named', async (t) => {
  const f = chain(t, attached, ['completion'])
  const sent = await run(f.p, await f.reach(1))
  assert.ok(sent.includes('LAST-LINE-OF-BRIEF'))
  assert.match(sent, /screen\.png[^}]*cannot be shown to this model/)
  assert.ok(!sent.includes(picture))
})

test('the lead is told which files went along', async (t) => {
  const f = chain(t)
  const { notice } = await f.send(f.claim(), 1)
  assert.match(notice!, /Link1 also receives .*rules\.md, screen\.png, contract\.pdf/)
})

test('a lead who continues after a background reply can still pass the files on', async (t) => {
  const f = chain(t)
  const { p } = f
  const lead = f.claim()
  const { child } = await f.send(lead, 1, { mode: 'assign' })
  p.finish(lead.task as never, 'completed')
  await run(p, child)
  const reply = JSON.parse(p.one("select body from outbox where json_extract(body,'$.kind')='answer'").body)
  p.receive(f.ids[0], 'peer-' + f.ids[1], reply)
  const resumed = f.claim()
  assert.notEqual(resumed.task.id, lead.task.id)
  assert.equal(resumed.task.owner, f.ids[0])
  const second = await f.send(resumed, 2, { mode: 'assign' })
  p.finish(resumed.task as never, 'completed')
  assert.ok((await run(p, second.child)).includes('LAST-LINE-OF-BRIEF'))
})

const withdrawals: Record<string, (f: ReturnType<typeof chain>, child: string) => unknown> = {
  'the owner hid the upload': ({ p, upload }) => p.run('insert into hidden_messages(event) values(?)', upload),
  'the owner hid the message it came with': ({ p, upload }) =>
    p.run(
      "insert into hidden_messages(event) select json_extract(body,'$.captionEvent') from events where id=?",
      upload,
    ),
  'the upload changed': ({ p, upload }) =>
    p.run("update events set body=json_set(body,'$.files[0].name','other.md') where id=?", upload),
  'the upload is not from the owner': ({ p, upload }) => p.run("update events set author='system' where id=?", upload),
  'the request expired': ({ p, upload }) =>
    p.run(
      "insert into source_context(context,doc,version,name) select task,'gone','1','gone.md' from events where id=?",
      upload,
    ),
  'a stored handoff in the chain was altered': ({ p }, child) =>
    p.run(
      "update work_handoffs set question=question||' and more' where child=(select parent from tasks where id=?)",
      child,
    ),
  'an agent in the chain lost handoffs': ({ p, ids }) =>
    toolkitCommand(p, 'toolkitAccess', { member: ids[1], resource: 'team.consult', enabled: false }),
  'an agent in the chain never held the files': ({ p }, child) =>
    p.run(
      "update events set body=json_remove(body,'$.files') where kind='lead_note' and task=(select parent from tasks where id=?)",
      child,
    ),
  'the work became a model evaluation': ({ p }, child) =>
    p.run("insert into model_evaluation_workers values(?,'{}')", child),
  'the work became a public issue handoff': ({ p, ids }, child) => {
    p.db.exec('pragma foreign_keys=off')
    p.run("insert into public_issue_handoffs values(?,'','','','',?,'','qa',1,'')", child, ids[3])
  },
  'the chat is an outside conversation': ({ p, chats }) =>
    p.run('insert into slack_conversations(team,home,thread) values(?,?,?)', 'T1', chats[1], chats[0]),
  'the chat belongs to a Telegram guest': ({ p, chats, ids }) =>
    p.run('insert into telegram_owner_chats values(?,?,?,?)', 'telegram:1:2:work', ids[0], 'example/widgets', chats[0]),
}
for (const [reason, withdraw] of Object.entries(withdrawals))
  test('no files once ' + reason, async (t) => {
    const f = chain(t)
    const child = await f.reach(3)
    assert.equal(f.held(child)?.files.length, 1)
    await withdraw(f, child)
    assert.deepEqual(f.held(child) ?? { files: [], withdrawn: 1 }, { files: [], withdrawn: 1 })
  })

test('a holder whose file was withdrawn still works, and is told', async (t) => {
  const f = chain(t)
  const child = await f.reach(2)
  f.p.run('insert into hidden_messages(event) values(?)', f.upload)
  const sent = await run(f.p, child)
  assert.match(sent, /attachment that came with this assignment is no longer available/)
  assert.doesNotMatch(sent, /LAST-LINE-OF-BRIEF|rules\.md/)
  assert.ok(!sent.includes(picture))
})

test('pictures from the owner’s own Slack direct message go along until the pairing changes', async (t) => {
  const f = chain(t)
  const { p, dir } = f
  const chat = f.chats[0]!
  const { origin } = p.one("select json_extract(body,'$.captionEvent') origin from events where id=?", f.upload)
  p.run('insert into slack_conversations(team,home,thread) values(?,?,?)', 'T1', chat, chat)
  p.run("update events set body=json_set(body,'$.slackOwnerDM',1,'$.requestKey','key') where id=?", origin)
  mkdirSync(join(dir, 'server'))
  writeFileSync(join(dir, 'server', 'slack.json'), JSON.stringify({ team: 'T1', pack: p.id, thread: chat }), {
    mode: 0o600,
  })
  const db = new DatabaseSync(join(dir, 'server', 'server.sqlite'))
  t.after(() => db.close())
  db.exec(`create table slack_owners(team text primary key,user text);
    create table slack_dm_turns(team text,pack text,thread text,key text,channel text,user text,origin text);
    insert into slack_owners values('T1','U1')`)
  db.prepare("insert into slack_dm_turns values('T1',?,?,'key','D1','U1',?)").run(p.id, chat, origin)
  const child = await f.reach(2)
  assert.equal(f.held(child)?.files.length, 1)
  db.exec("update slack_owners set user='U2'")
  assert.deepEqual(f.held(child)?.files, [])
})

test('hiding a file restarts a run that is reading it without the file, and a lead’s newer sources do not', async (t) => {
  const state = (p: Pack, task: string) => p.one('select state from tasks where id=?', task).state
  const f = chain(t)
  const first = await f.reach(1)
  await run(f.p, first, () => withdrawals['the request expired']!(f, first))
  assert.equal(state(f.p, first), 'completed')
  const g = chain(t)
  const second = await g.reach(1)
  await run(g.p, second, () => withdrawals['the owner hid the upload']!(g, second))
  assert.equal(state(g.p, second), 'queued')
  assert.equal(g.p.rows("select 1 from events where task=? and kind='error'", second).length, 0)
  const again = await run(g.p, second)
  assert.match(again, /attachment that came with this assignment is no longer available/)
  assert.doesNotMatch(again, /LAST-LINE-OF-BRIEF|rules\.md/)
  assert.ok(!again.includes(picture))
  assert.equal(state(g.p, second), 'completed')
})

test('a brief without the owner’s messages carries no files, and nobody below gets them', async (t) => {
  const f = chain(t)
  ownerLimit(f.p, ask, 'brief_only')
  const lead = f.claim()
  const { child, notice } = await f.send(lead, 1, { useOwnerRequest: undefined, note: 'Count the plugins.' })
  assert.match(notice!, /attached files were left out/)
  assert.equal(f.held(child), undefined)
  f.p.finish(lead.task as never, 'waiting_for_teammate')
  const next = await f.send(f.claim(child), 2, { topic: undefined, note: 'Count the plugins.' })
  assert.equal(f.held(next.child), undefined)
})

test('a lead whose wording was withheld sends no files', async (t) => {
  const f = chain(t)
  ownerLimit(f.p)
  const lead = f.claim()
  f.p.run('update segments set manifest=? where id=?', '{"heldMessage":1}', lead.principal.run)
  const { child, notice } = await f.send(lead, 1, { note: 'Use the held message.' })
  assert.match(notice!, /attached files were left out/)
  assert.equal(f.held(child), undefined)
})

test('a Telegram guest’s request passes no files on', async (t) => {
  const f = chain(t)
  f.p.run(
    'insert into telegram_owner_chats values(?,?,?,?)',
    'telegram:1:2:work',
    f.ids[0],
    'example/widgets',
    f.chats[0],
  )
  const { task } = f.claim()
  assert.match(turnAttachments(f.p, f.chats[0]!, task.id).context, /LAST-LINE-OF-BRIEF/)
  assert.deepEqual(requestFiles(f.p, task.id).files, [])
})

test('several files share one limit: short ones whole, long ones cut and marked', async (t) => {
  const long = ['é', '"\n', 'word ', '漢'].map((text, n) => ({
    name: `long-${n}.txt`,
    bytes: encode(text.repeat(30_000)),
  }))
  const f = chain(t, [...long, { name: 'short.txt', bytes: encode('Whole.') }])
  const { context } = turnAttachments(f.p, f.chats[0]!, f.p.one('select task from events where id=?', f.upload).task)
  const files: Row[] = JSON.parse(context.slice(context.indexOf('[')))
  assert.deepEqual(
    files.map(({ truncated }) => truncated),
    [...long.map(() => true), false],
  )
  assert.equal(files.at(-1)!.text, 'Whole.')
  assert.ok(files.every(({ text }) => text.length))
  assert.ok(Buffer.byteLength(context) < 21_000)
  const sent = await run(f.p, await f.reach(1))
  for (const { name } of long) assert.ok(sent.includes(name))
})
