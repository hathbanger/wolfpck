import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import type { ceremonyTurn } from '../runtime/codex-account.ts'
import {
  librarianAsk,
  librarianDesk,
  librarianHistory,
  librarianQuestions,
} from '../runtime/librarian.ts'
import { Pack } from '../runtime/store.ts'
import { consultPackLibrarian } from '../runtime/librarian-consultation.ts'
import { agentPrincipal } from '../runtime/toolkit/host.ts'

test('project-specific questions, pinned graph evidence and follow-ups stay in their Pack homebase', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'librarian-')),
    home = join(dir, 'project'),
    base = join(dir, 'profile', 'packs'),
    pack = randomUUID()
  let p = new Pack(base, pack, 'Library')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.deepEqual((await librarianDesk(p)).questions, [])
  mkdirSync(home)
  writeFileSync(
    join(home, 'README.md'),
    '# Dispatch\n\nRun the dispatch queue with twilight.',
  )
  p.run('update pack_workspace set homebase=?', home)
  p.run(
    "insert into kit_sources(id,kind,label,location,state,revision,indexed) values('repo','disk','Library',?,'ready','r1',1)",
    home,
  )
  for (const name of ['dispatch.ts', 'queue.ts'])
    p.run(
      "insert into kit_files values('repo',?,'v1',?,1)",
      name,
      'export const queue = "twilight"',
    )
  p.run(
    "insert into kit_graph_snapshot values('repo','graph1','r1',null,2,0,'[]')",
  )
  p.run(
    "insert into kit_graph_edges values('repo','dispatch.ts','queue.ts','imports','source','Source import')",
  )
  const desk = await librarianDesk(p)
  assert.ok(desk.questions.some((q) => q.topic === 'Explore connections'))
  let generated = 0,
    answered = 0
  const turn: typeof ceremonyTurn = async (i) => {
    const data = JSON.parse(i.prompt)
    let result: unknown
    if (i.ceremony === 'library-questions') {
      generated++
      const edge = data.sources.find(
        (s: { kind: string }) => s.kind === 'connection',
      )
      result = {
        questions: [
          {
            text: 'How does dispatch reach the queue?',
            topic: 'Explore connections',
            sources: [edge.id],
          },
        ],
      }
    } else {
      answered++
      if (answered === 1) {
        assert.equal(data.sources[0].kind, 'connection')
        assert.match(data.sources[0].evidence, /imports/)
        assert.match(data.sources[0].evidence, /twilight/)
      } else assert.equal(data.conversation.at(-1).answer, 'It uses twilight.')
      result = { answer: 'It uses twilight.', sources: [0], next: [
        {kind:'deeper', text:'What does the phantom source say?', sources:[9999]},
        {kind:'tidy', text:'Which dispatch dependency could be stale?', sources:[0,9999]},
      ] }
    }
    return { id: randomUUID(), text: JSON.stringify(result), draft: undefined }
  }
  const [q] = await librarianQuestions(p, turn)
  assert.deepEqual(await librarianQuestions(p, turn), [q])
  assert.equal(generated, 1)
  const input = { id: randomUUID(), question: q.text, keys: q.keys }
  const [first, duplicate] = await Promise.all([
    librarianAsk(p, input, turn),
    librarianAsk(p, input, turn),
  ])
  assert.equal(answered, 1)
  assert.deepEqual(first, duplicate)
  assert.equal(first[0].sources[0].kind, 'connection')
  const deeper = first[0].next.find(item=>item.kind==='deeper')!
  assert.notEqual(deeper.text, 'What does the phantom source say?')
  assert.ok(deeper.keys?.length)
  const tidy = first[0].next.find(item=>item.kind==='tidy')!
  assert.equal(tidy.text, 'Which dispatch dependency could be stale?')
  assert.deepEqual(tidy.keys, [first[0].sources[0].key])
  p.db.close()
  p = new Pack(base, pack)
  assert.deepEqual(librarianHistory(p), first)
  await librarianAsk(
    p,
    { id: randomUUID(), question: 'Why is that needed?' },
    turn,
  )
  assert.equal(librarianHistory(p).length, 2)
  const retry = { id: randomUUID(), question: 'What does the README say?' }
  await assert.rejects(
    librarianAsk(p, retry, async () => {
      throw Error('Offline')
    }),
    /Offline/,
  )
  assert.equal(librarianHistory(p).at(-1)?.pending, false)
  await librarianAsk(p, retry, turn)
  assert.equal(librarianHistory(p).length, 3)
  p.run("update kit_sources set revision='r2' where id='repo'")
  assert.ok(
    !(await librarianDesk(p)).questions.some(
      (q) => q.topic === 'Explore connections',
    ),
  )
  p.run("update pack_workspace set homebase=''")
  assert.equal(librarianHistory(p).length, 0)
})

test('a personal task consults the Pack Librarian without sharing the Library conversation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'librarian-consultation-'))
  const home = join(dir, 'project')
  const p = new Pack(join(dir, 'profile', 'packs'), randomUUID(), 'Library consultation')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  mkdirSync(home)
  writeFileSync(join(home, 'README.md'), '# Release docs\n\nCompare retained release notes before pruning.')
  p.run('update pack_workspace set homebase=?', home)
  p.run("insert into kit_sources(id,kind,label,location,state,revision,indexed) values('repo','disk','Library',?,'ready','r1',1)", realpathSync(home))
  await librarianAsk(p, { id: randomUUID(), question: 'Private Library conversation' }, async () => ({
    id: randomUUID(), text: JSON.stringify({ answer: 'Private earlier answer', sources: [0] }), draft: undefined,
  }))
  const thread = p.agent('Prune', 'Check documentation', 'P', { provider: 'ollama', model: 'fixture' })
  const question = 'chat w the librarian and lmk if she has anything we should prune'
  const id = p.message(thread, 'Review release documentation')
  const task = p.claim()!
  assert.equal(task.id, id)
  const segment = randomUUID()
  p.run('insert into segments values(?,?,?,?,?,?,NULL,?)', segment, thread, id, '{}', segment, null, '{}')
  const principal = agentPrincipal(p, task, segment)
  const controller = new AbortController()

  let calls = 0
  const turn: typeof ceremonyTurn = async (input) => {
    calls++
    assert.equal(input.owner, 'library-consultation-' + task.owner)
    const payload = JSON.parse(input.prompt)
    assert.equal(payload.question, question)
    assert.deepEqual(payload.conversation, [])
    assert.match(payload.sources[0].evidence, /retained release notes/)
    assert.doesNotMatch(input.prompt, /Private earlier answer/)
    input.reserve()
    return { id: randomUUID(), text: JSON.stringify({ answer: 'Compare the old release notes.', sources: [0] }), draft: undefined }
  }
  assert.deepEqual(await consultPackLibrarian(p, task, principal, question, controller.signal, turn), {
    state: 'answered',
    answer: 'Compare the old release notes.',
    sources: [{ title: 'Release docs', paths: ['README.md'] }],
  })
  assert.equal(p.one('select requests from roots where id=?', task.root).requests, 1)
  assert.equal(librarianHistory(p).length, 1)

  p.run("update kit_sources set state='indexing' where id='repo'")
  const slackOwner = {...principal,privateAccess:false,externalConversation:true,slackNotesOnly:true,slackProjectReader:true}
  assert.deepEqual(await consultPackLibrarian(p,task,slackOwner,question,controller.signal,turn,randomUUID()), {
    state:'answered', answer:'Compare the old release notes.',sources:[{title:'Release docs',paths:['README.md']}],
  })
  await assert.rejects(consultPackLibrarian(p,task,{...slackOwner,slackProjectReader:false},question,controller.signal,turn,randomUUID()),/unavailable in this assignment/)
  const server = join(dir,'profile','server')
  mkdirSync(server)
  const dm = {team:'T123',home:thread,key:randomUUID(),origin:randomUUID()}
  writeFileSync(join(server,'slack.json'),JSON.stringify({team:dm.team,pack:p.id,thread}),{mode:0o600})
  const db = new DatabaseSync(join(server,'server.sqlite'))
  t.after(()=>db.close())
  db.exec('create table slack_owners(team text primary key,user text); create table slack_dm_turns(team text,pack text,thread text,key text,channel text,user text,origin text)')
  db.prepare('insert into slack_owners values(?,?)').run(dm.team,'U123')
  db.prepare('insert into slack_dm_turns values(?,?,?,?,?,?,?)').run(dm.team,p.id,thread,dm.key,'D123','U123',dm.origin)
  const dmPrincipal = {...principal,externalConversation:true,slackOwnerDM:dm}
  assert.equal((await consultPackLibrarian(p,task,dmPrincipal,question,controller.signal,turn,randomUUID())).state,'answered')
  db.prepare('update slack_owners set user=? where team=?').run('U456',dm.team)
  p.run("update kit_sources set state='ready' where id='repo'")
  await assert.rejects(consultPackLibrarian(p,task,dmPrincipal,question,controller.signal,turn,randomUUID()),/paired Slack owner or original DM/)

  await assert.rejects(consultPackLibrarian(p, task, principal, question, controller.signal, async input => {
    const result = await turn(input)
    p.run("insert into kit_denials values(?,'repo')", task.owner)
    return result
  }), /cannot read the Pack Library source/)
  await assert.rejects(consultPackLibrarian(p, task, principal, question, controller.signal, turn), /cannot read the Pack Library source/)
  assert.equal(calls, 4)
  controller.abort()
  await assert.rejects(consultPackLibrarian(p, task, principal, question, controller.signal, turn), { name: 'AbortError' })
})
