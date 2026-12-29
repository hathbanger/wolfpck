import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { createRequire } from 'node:module'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { attachFiles } from '../runtime/chat-uploads.ts'
import { transactionCommands } from '../runtime/commands/transaction.ts'
import {
  insertMention,
  mentionMatches,
  mentionQuery,
  moveMentions,
  type AgentMention,
} from '../runtime/mention-text.ts'
import type { Pack } from '../runtime/store.ts'
import { reserveComposerSend } from '../ui/composer-send.ts'
import { markMentions } from '../ui/mention-markdown.ts'
import { tempDir, tempPack } from './fixtures/pack.ts'

const { openProfilePreferences } = createRequire(import.meta.url)('../desktop/profile-preferences.cjs')

const rt = {
  str: (v: unknown) => String(v).trim(),
  conversation: { tick() {} },
  engine: { stop() {} },
} as unknown as Parameters<typeof transactionCommands>[0]
const send = (p: Pack, thread: string, text: string, args = {}) =>
  transactionCommands(rt, p, 'message', { thread, text, key: uuid(), ...args })
const owner = (p: Pack, thread: string) => String(p.one('select owner from threads where id=?', thread).owner)
const tag = (text: string, member: string, name: string, from = 0): AgentMention => ({
  member,
  name,
  start: text.indexOf('@' + name, from),
})
const saved = (p: Pack, key: string) =>
  JSON.parse(p.one("select body from events where id=? or json_extract(body,'$.requestKey')=?", key, key).body)
const counts = (p: Pack) => ({
  tasks: p.one('select count(*) n from tasks').n,
  events: p.one('select count(*) n from events').n,
  consultations: p.one('select count(*) n from consultations').n,
  turns: p.one('select count(*) n from conversation_turns').n,
})

function group(p: Pack, members: string[], format?: string) {
  const id = uuid()
  p.run(
    'insert into threads(id,owner,binding) values(?,?,?)',
    id,
    members[0],
    '{"provider":"ollama","model":"fixture"}',
  )
  p.run('insert into groups values(?,?)', id, JSON.stringify(members))
  if (format) p.run('insert into group_settings values(?,?,?)', id, format, Date.now())
  return id
}

test('tags stay on the owner’s message after reopening and create no work for the tagged agents', async (t) => {
  const fixture = tempPack(t, { agents: ['Scout', 'Kestrel', 'Release Lead'] })
  const { Scout, Kestrel, 'Release Lead': lead } = fixture.threads
  const [scout, kestrel, leadId] = [Scout, Kestrel, lead].map((thread) => owner(fixture.p, thread))
  const text = '  Compare @Kestrel with @Release Lead, then mail me@Kestrel.dev or @Kestrel'
  const key = uuid()
  const mentions = [tag(text, kestrel, 'Kestrel'), tag(text, leadId, 'Release Lead')]
  const id = await send(fixture.p, Scout, text, { key, mentions })
  const plain = uuid()
  await send(fixture.p, Scout, text, { key: plain })

  const p = fixture.reopen()
  const body = saved(p, key)
  assert.equal(body.text, text.trim())
  assert.deepEqual(
    body.mentions,
    mentions.map((mention) => ({ ...mention, start: mention.start - 2 })),
  )
  assert.equal(saved(p, plain).mentions, undefined)
  // Tagged and untagged sends take the same path, both to the chat’s own agent.
  assert.deepEqual(
    p.rows('select member from conversation_turns order by rowid').map((row) => row.member),
    [scout, scout],
  )
  for (const member of [kestrel, leadId]) {
    assert.equal(p.one('select count(*) n from tasks where owner=?', member).n, 0)
    assert.equal(p.one('select count(*) n from events e join threads h on h.id=e.thread where h.owner=?', member).n, 0)
  }

  const before = counts(p)
  assert.equal(await send(p, Scout, text, { key, mentions }), id)
  await assert.rejects(send(p, Scout, text, { key, mentions: mentions.slice(1) }), /different agent tags/)
  await assert.rejects(send(p, Scout, text, { key }), /different agent tags/)
  p.run('update agents set name=? where id=?', 'Osprey', kestrel)
  assert.equal(await send(p, Scout, text, { key, mentions }), id)
  assert.deepEqual(counts(p), before)
})

test('the host rejects tags that are stale, renamed, from another Pack, or out of place', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Scout', 'Kestrel', 'Rook'] })
  const other = tempPack(t, { agents: ['Kestrel'] })
  const kestrel = owner(p, threads.Kestrel)
  const rook = owner(p, threads.Rook)
  p.run('insert into removed_members values(?,?)', rook, Date.now())
  const before = counts(p)
  const text = 'Ask about @Kestrel and @Rook'
  const attempt = (mentions: unknown, extra = {}) => send(p, threads.Scout, text, { mentions, ...extra })
  const foreign = tag(text, owner(other.p, other.threads.Kestrel), 'Kestrel')
  await assert.rejects(attempt([foreign]), /no longer an active agent in this Pack/)
  await assert.rejects(attempt([tag(text, rook, 'Rook')]), /no longer an active agent/)
  await assert.rejects(attempt([{ ...tag(text, kestrel, 'Kestrel'), start: 3 }]), /no longer matches/)
  await assert.rejects(attempt([{ ...tag(text, kestrel, 'Kestrel'), pack: other.id }]))
  await assert.rejects(attempt([tag(text, kestrel, 'Kestrel'), tag(text, kestrel, 'Kestrel')]), /no longer matches/)
  p.run('update agents set name=? where id=?', 'Osprey', kestrel)
  p.run('update agents set name=? where id=?', 'Kestrel', owner(p, threads.Scout))
  await assert.rejects(attempt([tag(text, kestrel, 'Kestrel')]), /now named Osprey/)
  const rejected = await attempt([tag(text, kestrel, 'Kestrel')], { composerSendReceipt: true })
  assert.equal(rejected.composerSend, 'rejected-before-acceptance')
  assert.deepEqual(counts(p), before)
})

test('same-name agents keep the exact member that was picked', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Scout', 'Kestrel', 'Rook'] })
  // New names are unique, but older Packs can hold duplicates.
  const twin = owner(p, threads.Rook)
  p.run('update agents set name=? where id=?', 'Kestrel', twin)
  const first = owner(p, threads.Kestrel)
  const text = '@Kestrel @Kestrel @Kestrel'
  const mentions = [tag(text, twin, 'Kestrel'), tag(text, first, 'Kestrel', 9)]
  const key = uuid()
  await send(p, threads.Scout, text, { key, mentions })
  assert.deepEqual(
    saved(p, key).mentions.map((mention: AgentMention) => mention.member),
    [twin, first],
  )
})

test('a confirmed tag leaves the group recipient alone while typed @Name still addresses a member', async (t) => {
  const { p, threads } = tempPack(t, { agents: ['Summit', 'Kestrel', 'Rook'] })
  const ids = ['Summit', 'Kestrel', 'Rook'].map((name) => owner(p, threads[name]))
  const room = group(p, ids)
  const text = '@Kestrel looks slower than last week.'
  const mentions = [tag(text, ids[1], 'Kestrel')]
  const member = (key: string) => p.one('select member from conversation_turns where id=?', key).member
  const [tagged, typed, chosen] = [uuid(), uuid(), uuid()]
  await send(p, room, text, { key: tagged, mentions })
  await send(p, room, text, { key: typed })
  await send(p, room, text, { key: chosen, mentions, groupRecipient: ids[2] })
  assert.deepEqual([tagged, typed, chosen].map(member), [ids[0], ids[1], ids[2]])

  const debate = group(p, ids, 'debate')
  const versus = '@Rook vs @Summit Which plan is safer?'
  await send(p, debate, versus, { mentions: [tag(versus, ids[2], 'Rook'), tag(versus, ids[0], 'Summit')] })
  const pair = (thread: string) =>
    JSON.parse(p.one('select plan from group_rounds where thread=?', thread).plan)[0].agent
  const typedDebate = group(p, ids, 'debate')
  await send(p, typedDebate, versus)
  assert.deepEqual([pair(debate), pair(typedDebate)], [ids[1], ids[2]])
})

test('an attachment keeps its caption tags and refuses a retry with different ones', (t) => {
  const { p, threads } = tempPack(t, { agents: ['Scout', 'Kestrel'] })
  const caption = 'For @Kestrel'
  const mentions = [tag(caption, owner(p, threads.Kestrel), 'Kestrel')]
  const files = [{ name: 'note.txt', bytes: Buffer.from('fixture').toString('base64') }]
  const upload = { thread: threads.Scout, key: uuid(), caption, files, send: true, mentions }
  attachFiles(p, upload)
  const { captionEvent } = saved(p, upload.key)
  assert.deepEqual(saved(p, captionEvent).mentions, mentions)
  const before = counts(p)
  assert.equal(attachFiles(p, upload), upload.key)
  assert.throws(() => attachFiles(p, { ...upload, mentions: [] }), /different agent tags/)
  assert.deepEqual(counts(p), before)
})

test('an uncertain desktop send reuses its key only with the same tags after a restart', async (t) => {
  const root = tempDir(t)
  let prefs = openProfilePreferences(root)
  t.after(() => prefs.close())
  const storage = async (action: string, args: Record<string, string>) => prefs[action](args)
  const text = '@Kestrel status'
  const mentions = [{ member: uuid(), name: 'Kestrel', start: 0 }]
  const first = await reserveComposerSend(storage, 'pack/thread', text, { text, mentions })
  prefs.close()
  prefs = openProfilePreferences(root)
  assert.equal((await reserveComposerSend(storage, 'pack/thread', text, { text, mentions })).key, first.key)
  const changed = [{ ...mentions[0], member: uuid() }]
  await assert.rejects(
    reserveComposerSend(storage, 'pack/thread', text, { text, mentions: changed }),
    /already have been sent/,
  )
})

test('the composer opens only for a tag being typed and keeps tags through edits', () => {
  const at = (text: string, mentions: AgentMention[] = []) => mentionQuery(text, text.length, mentions)?.query
  assert.equal(at('Hi @Rel'), 'Rel')
  assert.equal(at('(@Release L'), 'Release L')
  assert.equal(at('@'), '')
  for (const text of ['me@Rel', 'Hi @ Rel', 'Hi @Rel\nnext', 'plain']) assert.equal(at(text), undefined)
  const agents = [
    { id: 'a', name: 'Release Lead' },
    { id: 'b', name: 'Scout' },
  ]
  assert.deepEqual(mentionMatches(agents, 'lea'), [agents[0]])
  assert.deepEqual(mentionMatches(agents, 'cout'), [])

  const first = insertMention('Ask @rel today', [], { start: 4, end: 8 }, agents[0])
  assert.equal(first.text, 'Ask @Release Lead today')
  assert.equal(at('Ask @Release Lead', first.mentions), undefined)
  const second = insertMention(
    '@s ' + first.text,
    moveMentions(first.text, '@s ' + first.text, first.mentions),
    { start: 0, end: 2 },
    agents[1],
  )
  assert.equal(second.text, '@Scout Ask @Release Lead today')
  assert.deepEqual(
    second.mentions.map((mention) => [mention.member, mention.start]),
    [
      ['b', 0],
      ['a', 11],
    ],
  )
  const members = (text: string) => moveMentions(second.text, text, second.mentions).map((mention) => mention.member)
  assert.deepEqual(members('@Scout Please ask @Release Lead today'), ['b', 'a'])
  assert.deepEqual(members('@Scout Ask @Release Lea today'), ['b'])
  assert.deepEqual(members('@Scouts Ask @Release Lead today'), ['a'])
  assert.deepEqual(members(''), [])
})

test('the transcript marks the confirmed tag and leaves matching text alone', () => {
  const text = '**Note** @Kestrel and @Kestrel, `@Kestrel`'
  const html = renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [markMentions([{ member: 'a', name: 'Kestrel', start: 22 }])] }, text),
  )
  assert.equal(html.match(/class="agent-tag"/g)?.length, 1)
  assert.match(html, /@Kestrel and <span class="agent-tag"[^>]*>@Kestrel<\/span>,/)
})

test('omitting a link card survives replay and reopen without changing the message, its tags or future sends', async (t) => {
  const fixture = tempPack(t, { agents: ['Scout', 'Kestrel'] })
  const { Scout, Kestrel } = fixture.threads
  const text = 'Read https://example.org/ with @Kestrel'
  const mentions = [tag(text, owner(fixture.p, Kestrel), 'Kestrel')]
  const key = uuid()
  const regular = uuid()
  await send(fixture.p, Scout, text, { key, mentions, suppressLinkPreview: true })
  const before = counts(fixture.p)
  await send(fixture.p, Scout, text, { key, mentions, suppressLinkPreview: true })
  assert.deepEqual(counts(fixture.p), before)
  await send(fixture.p, Scout, text, { key: regular, mentions })
  const upload = {
    thread: Scout,
    key: uuid(),
    caption: text,
    send: true,
    suppressLinkPreview: true,
    mentions,
    files: [{ name: 'note.txt', bytes: Buffer.from('file').toString('base64') }],
  }
  attachFiles(fixture.p, upload)
  const p = fixture.reopen()
  for (const id of [key, saved(p, upload.key).captionEvent]) {
    const body = saved(p, id)
    assert.equal(body.text, text)
    assert.equal(body.suppressLinkPreview, true)
    assert.deepEqual(body.mentions, mentions)
  }
  assert.equal(saved(p, regular).suppressLinkPreview, undefined)
  assert.equal(attachFiles(p, upload), upload.key)
  assert.throws(() => attachFiles(p, { ...upload, suppressLinkPreview: false }), /reference already used/)
})
