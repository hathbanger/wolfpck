import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  realpathSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { Engine } from '../runtime/engine.ts'
import {
  captureWorkspace,
  resolveWorkspace,
  saveWorkspace,
  storedWorkspace,
} from '../runtime/pack-config.ts'
import {
  captureAgentWorkspace,
  discoverInstructions,
  selectInstructions,
} from '../runtime/agent-instructions.ts'
import { provisionServerWorkspace } from '../runtime/server-workspace.ts'
import { approvedRoot, mount } from '../runtime/toolkit/sources.ts'
import { withRemotePaths } from '../runtime/path-policy.ts'
import { holdRequest } from '../runtime/held-message.ts'
const binding = { provider: 'ollama' as const, model: 'fixture' }
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
function fixture(t: import('node:test').TestContext) {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), 'wolfpack-homebase-test-')),
  )
  const packs = join(root, 'profile', 'packs'),
    repo = join(root, 'Project One')
  mkdirSync(repo)
  mkdirSync(packs, { recursive: true })
  const dbs: Pack[] = []
  const open = (name: string, id: string = randomUUID()) => {
    const p = new Pack(packs, id, name)
    dbs.push(p)
    return p
  }
  t.after(() => {
    for (const p of dbs) if (p.db.isOpen) p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, packs, repo, open }
}
test('v24 upgrade preserves membership, transcript and default cwd; paths are resolved by the host', (t) => {
  const { repo, packs, open, root } = fixture(t)
  const p = open('Original'),
    id = p.id,
    thread = p.agent('Ada', 'Build', 'A', binding)
  const event = p.event(thread, null, 'owner', 'text', {
    text: 'Existing message',
  })
  p.db.exec(
    'DROP TABLE member_instructions; DROP TABLE pack_workspace; PRAGMA user_version=24',
  )
  p.db.close()
  const migrated = open('Ignored', id)
  assert.deepEqual(
    { ...storedWorkspace(migrated) },
    {
      homebase: '',
      location: 'none',
      repository: '',
      instructionMode: 'none',
      instructionFile: '',
      instructionText: '',
    },
  )
  assert.equal(
    migrated.one('select thread from events where id=?', event).thread,
    thread,
  )
  const file = join(repo, 'Brief.md'),
    alias = join(root, 'Shortcut')
  writeFileSync(file, 'First version')
  symlinkSync(repo, alias)
  assert.throws(
    () => resolveWorkspace({ homebase: file }, packs),
    /must be a folder/,
  )
  assert.throws(
    () => resolveWorkspace({ homebase: join(repo, 'missing') }, packs),
    /replacement/,
  )
  assert.throws(
    () =>
      resolveWorkspace(
        {
          homebase: repo,
          instructionMode: 'file',
          instructionFile: 'missing.md',
        },
        packs,
      ),
    /replacement/,
  )
  const cfg = resolveWorkspace(
    {
      homebase: alias,
      instructionMode: 'file',
      instructionText: 'inactive',
      instructionFile: 'Brief.md',
    },
    packs,
  )
  assert.equal(cfg.settings.homebase, repo)
  assert.equal(cfg.settings.instructionFile, file)
  assert.equal(cfg.settings.instructionText, '')
  saveWorkspace(migrated, 'Renamed', cfg.settings)
  migrated.db.close()
  const reopened = open('Ignored', id)
  assert.equal(reopened.one('select name from pack').name, 'Renamed')
  assert.equal(reopened.one('select id from threads').id, thread)
  assert.deepEqual(captureWorkspace(reopened).manifest, cfg.manifest)
  assert.deepEqual(readdirSync(repo), ['Brief.md'])
  const disabled = resolveWorkspace(
    {
      instructionMode: 'none',
      instructionFile: 'missing.md',
      instructionText: 'unused',
    },
    packs,
  )
  assert.equal(disabled.text, '')
  writeFileSync(file, Buffer.alloc(20000, 97))
  assert.throws(() => captureWorkspace(reopened), /16 KB/)
  renameSync(repo, repo + ' moved')
  assert.throws(() => captureWorkspace(reopened), /Homebase.*replacement/)
})

const completion = {
  type: 'text/event-stream',
  content:
    [
      { delta: { role: 'assistant', content: 'Done' }, finish_reason: null },
      { delta: {}, finish_reason: 'stop' },
    ]
      .map(
        (choice) =>
          'data: ' +
          JSON.stringify({
            id: 'fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'fixture',
            choices: [{ index: 0, ...choice }],
          }) +
          '\n\n',
      )
      .join('') + 'data: [DONE]\n\n',
}
test(
  'concurrent Pi sessions pin different cwd and briefs; edits, refresh and repair take effect at the next run',
  { timeout: 30000 },
  async (t) => {
    const { repo, packs, open, root } = fixture(t),
      other = join(root, 'Project Two')
    mkdirSync(other)
    const a = open('A'),
      b = open('B'),
      original = process.cwd()
    const file = join(repo, 'AGENTS.md'),
      roleFile = join(repo, 'CLAUDE.md')
    writeFileSync(file, 'Green brief')
    writeFileSync(roleFile, 'Member-only instruction')
    const cfg = (p: Pack, raw: object) =>
      saveWorkspace(p, p.id, resolveWorkspace(raw, packs).settings)
    cfg(a, { homebase: repo, instructionMode: 'file', instructionFile: file })
    cfg(b, {
      homebase: other,
      instructionMode: 'inline',
      instructionText: 'Purple brief',
    })
    const ta = a.agent('Ada', 'Build', 'A', binding),
      tb = b.agent('Ben', 'Review', 'B', binding)
    const member = a.one('select owner from threads where id=?', ta).owner
    a.tx(() => selectInstructions(a, member, [file, roleFile]))
    assert.equal(captureAgentWorkspace(a, member).files.length, 2)
    const observations = new Map<string, string[]>()
    const reached = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>()
    const engine = new Engine(new Set([a, b]), async (_op, args) => {
      const arr = observations.get(args.pack) ?? []
      arr.push(JSON.parse(args.body).messages[0].content)
      observations.set(args.pack, arr)
      if (observations.size === 2) reached.resolve()
      await release.promise
      return completion
    })
    function start(p: Pack, thread: string) {
      const id = p.message(thread, 'Respond in plain text.', true)
      return { id, done: engine.run(p, p.claim()!, new AbortController()) }
    }
    const ar = start(a, ta),
      br = start(b, tb)
    await reached.promise
    writeFileSync(file, 'Gold brief')
    cfg(b, {
      homebase: repo,
      instructionMode: 'inline',
      instructionText: 'Amber brief',
    })
    release.resolve()
    await Promise.all([ar.done, br.done])
    assert.equal(process.cwd(), original)
    const seg = (p: Pack, id: string) =>
      p.one('select * from segments where task=?', id)
    const ver = (p: Pack, id: string) =>
      JSON.parse(seg(p, id).manifest).workspace
    const cwd = (p: Pack, id: string) =>
      JSON.parse(readFileSync(seg(p, id).file, 'utf8').split('\n')[0]).cwd
    assert.equal(cwd(a, ar.id), repo)
    assert.equal(cwd(b, br.id), other)
    assert.equal(ver(a, ar.id).instructionHash, digest('Green brief'))
    assert.equal(ver(b, br.id).instructionHash, digest('Purple brief'))
    assert.equal(observations.get(a.id)![0].split('Green brief').length, 2)
    assert.match(observations.get(a.id)![0], /Member-only instruction/)
    assert.doesNotMatch(observations.get(b.id)![0], /Member-only|Green brief/)
    const nextA = start(a, ta),
      nextB = start(b, tb)
    await Promise.all([nextA.done, nextB.done])
    assert.equal(ver(a, nextA.id).instructionHash, digest('Gold brief'))
    assert.notEqual(seg(a, ar.id).native, seg(a, nextA.id).native)
    assert.equal(cwd(b, nextB.id), repo)
    assert.match(observations.get(b.id)![1], /Amber brief/)
    const ta2 = a.agent('Cora', 'Build', 'C', binding),
      newlyAdded = start(a, ta2)
    await newlyAdded.done
    assert.match(observations.get(a.id)![2], /Gold brief/)
    assert.doesNotMatch(observations.get(a.id)![2], /Member-only/)
    rmSync(file)
    const missing = start(a, ta)
    await missing.done
    assert.equal(
      a.one('select state from tasks where id=?', missing.id).state,
      'blocked',
    )
    assert.equal(
      JSON.parse(
        a.one(
          "select body from events where task=? and kind='error'",
          missing.id,
        ).body,
      ).repairWorkspace,
      true,
    )
    assert.equal(observations.get(a.id)!.length, 3)
    writeFileSync(file, 'Repaired')
    rmSync(roleFile)
    const missingAgent = start(a, ta)
    await missingAgent.done
    assert.equal(
      JSON.parse(
        a.one(
          "select body from events where task=? and kind='error'",
          missingAgent.id,
        ).body,
      ).repairAgent,
      member,
    )
    a.tx(() => selectInstructions(a, member, []))
    const repaired = start(a, ta)
    await repaired.done
    assert.match(observations.get(a.id)![3], /Repaired/)
    assert.deepEqual(readdirSync(repo), ['AGENTS.md'])
    assert.deepEqual(readdirSync(other), [])
  },
)
test('discover personal then project files, deduplicate canonical paths, exclude unrelated Markdown', (t) => {
  const { open, repo, packs, root } = fixture(t),
    p = open('Studio'),
    home = join(root, 'home')
  mkdirSync(join(home, '.claude', 'agents'), { recursive: true })
  writeFileSync(join(home, '.claude', 'agents', 'writer.md'), 'Write')
  writeFileSync(join(repo, 'AGENTS.md'), 'Design')
  symlinkSync(join(repo, 'AGENTS.md'), join(repo, 'CLAUDE.md'))
  writeFileSync(join(repo, 'private-notes.md'), 'Ignore')
  saveWorkspace(
    p,
    'Studio',
    resolveWorkspace({ homebase: repo }, packs).settings,
  )
  const list = discoverInstructions(p, home)
  assert.deepEqual(
    list.map((x) => x.scope),
    ['Personal', 'Project'],
  )
  assert.deepEqual(
    list.map((x) => x.path),
    [join(home, '.claude/agents/writer.md'), join(repo, 'AGENTS.md')],
  )
  const thread = p.agent('Joe', 'Write', 'J', binding),
    member = p.one('select owner from threads where id=?', thread).owner
  assert.throws(
    () =>
      p.tx(() =>
        selectInstructions(p, member, [join(repo, 'private-notes.md')]),
      ),
    /Refresh/,
  )
})
test('private handoffs separate the delivery recipient, secrecy clause and owner recall condition', () => {
  const roster = [
    { id: 'a', name: 'Cedar' },
    { id: 'b', name: 'Lake' },
  ]
  for (const text of [
    "hey will you tell cedar a secret. don't tell me the secret. then have Cedar tell me the secret when i ask for it.",
    'Give Lake a note; surprise me; let them share it with me if I ask.',
    'Leave Cedar a secret and then have her reveal it to me once I ask.',
  ])
    assert.equal(holdRequest(text, roster)?.ownerOnly, true, text)
  for (const text of [
    "Don't tell Cedar a secret. Have her reveal it to me when I ask.",
    'Tell Cedar a secret. Have Lake tell me the secret when I ask.',
    'Give Lake a note. Use my account password. Let them tell me the note if I ask.',
    'Draft this: tell Cedar a secret. Have her tell me when I ask.',
  ])
    assert.equal(holdRequest(text, roster), undefined, text)
})

test('a follow-up can recover a missed handoff only from the same owner conversation, once', (t) => {
  const { open } = fixture(t),
    p = open('Team')
  const chat = p.agent('Hilly', 'Lead', 'H', binding)
  const peerChat = p.agent('Jilly', 'Writer', 'J', binding)
  const speaker = p.one('select owner from threads where id=?', chat).owner
  const asked =
    "Tell Jilly a secret. Don't tell me the secret. Then have Jilly tell me the secret when I ask for it."
  const original = p.message(chat, 'Earlier turn')
  p.run(
    "update tasks set state='completed',input=? where id=?",
    asked,
    original,
  )
  p.run(
    "update events set body=? where task=? and author='owner'",
    JSON.stringify({ text: asked }),
    original,
  )
  p.event(chat, original, speaker, 'text', {
    text: 'I could not leave that message.',
  })
  const reminder = 'nah just tell jilly to remember it.'
  // An older version handled the pronoun as another standalone completed job.
  const legacyFollowUp = p.message(chat, 'Legacy follow-up', true)
  p.run(
    "update tasks set state='completed',input=? where id=?",
    reminder,
    legacyFollowUp,
  )
  p.run(
    "update events set body=? where task=? and author='owner'",
    JSON.stringify({ text: reminder }),
    legacyFollowUp,
  )
  assert.notEqual(
    p.one('select root from tasks where id=?', original).root,
    p.one('select root from tasks where id=?', legacyFollowUp).root,
  )
  const handoff = p.message(chat, reminder)
  const h = p.one('select * from message_handoffs where task=?', handoff)
  assert.equal(h.owner_only, 1)
  assert.equal(h.label, 'secret')
  assert.equal(
    p.one('select state from tasks where id=?', handoff).state,
    'queued',
  )
  p.message(chat, reminder)
  assert.equal(p.one('select count(*) n from message_handoffs').n, 1)
  const reply = p.one(
    "select body from events where author=? and kind='text' order by rowid desc limit 1",
    speaker,
  )
  assert.match(JSON.parse(reply.body).text, /in progress/)
  p.message(peerChat, 'Tell Hilly to remember it')
  assert.equal(
    p.one('select count(*) n from message_handoffs where label=?', 'secret').n,
    1,
  )
  const missing = p.one(
    'select state from tasks where thread=? order by rowid desc limit 1',
    peerChat,
  )
  assert.equal(missing.state, 'waiting_for_input')
  p.message(peerChat, 'An ordinary line')
  assert.equal(p.one('select count(*) n from outbox').n, 1)
})

test('URL homebases mount only the Pack’s own server checkout, including for paired clients', async t => {
  const { packs, repo, open } = fixture(t)
  const owner = open('Server project')
  const other = open('Other project')
  const url = 'https://github.com/example/fixtures'
  const prepare = async (bin: string, args: string[]) => {
    assert.equal(bin, '/usr/bin/git')
    assert.deepEqual(args.slice(-3, -1), ['--', url + '.git'])
    const target = args.at(-1)!
    mkdirSync(join(target, '.git'), { recursive: true })
    writeFileSync(join(target, 'AGENTS.md'), 'Review the fixture.')
    return ''
  }
  const result = await withRemotePaths([repo], () => provisionServerWorkspace(packs, owner.id, {
    repositoryUrl: url, instructionMode: 'file', instructionFile: 'AGENTS.md',
  }, prepare))
  assert.equal(result.settings.location, 'server')
  assert.equal(result.text, 'Review the fixture.')
  saveWorkspace(owner, 'Server project', result.settings)
  assert.equal(captureWorkspace(owner).text, result.text)
  const source = await withRemotePaths([repo], () => mount(owner, result.settings.homebase))
  assert.equal(owner.one('select location from kit_sources where id=?', source).location, result.settings.homebase)
  await assert.rejects(approvedRoot(other, result.settings.homebase))
  assert.throws(() => resolveWorkspace({ homebase: result.settings.homebase, location: 'server' }, packs), /outside Wolfpack/)
  const unread = () => { throw Error('An invalid URL reached git') }
  await assert.rejects(provisionServerWorkspace(packs, other.id, { repositoryUrl: 'https://github.com@elsewhere.example/a/b' }, unread), /HTTPS GitHub/)
  await assert.rejects(provisionServerWorkspace(packs, other.id, { repositoryUrl: url, instructionMode: 'file', instructionFile: '../AGENTS.md' }, prepare))
  assert.deepEqual(readdirSync(join(result.settings.homebase, '..')), [owner.id])
  const id = owner.id
  owner.db.close()
  const restored = open('Ignored', id)
  assert.equal(storedWorkspace(restored).homebase, result.settings.homebase)
  assert.equal(captureWorkspace(restored).text, result.text)
})

test('the v75 workspace migration preserves exact local paths and linked instruction settings', t => {
  const { packs, repo, open } = fixture(t)
  const old = open('Existing Pack')
  const file = join(repo, 'AGENTS.md')
  writeFileSync(file, 'Preserve the operating brief.')
  saveWorkspace(old, 'Existing Pack', resolveWorkspace({
    homebase: repo, instructionMode: 'file', instructionFile: 'AGENTS.md',
  }, packs).settings)
  const { id } = old
  // Rewind the dependent named migration as well: v75 predates this trigger and its tables.
  old.db.exec(`
    drop trigger remember_merge_owner_repository;
    drop trigger clear_saved_merge_approval;
    drop table merge_owner_repositories;
    drop table merge_decisions; drop table saved_merge_approvals;
    alter table watch_merge drop column needs_saved_approval;
    delete from schema_migrations where name='saved-merge-approvals';
    alter table pack_workspace drop column location;
    alter table pack_workspace drop column repository;
    pragma user_version=75;
  `)
  old.db.close()
  const current = open('Ignored', id)
  assert.deepEqual({ ...storedWorkspace(current) }, {
    homebase: repo, instructionMode: 'file', instructionText: '', instructionFile: file,
    location: 'local', repository: '',
  })
  assert.equal(captureWorkspace(current).text, 'Preserve the operating brief.')
})
