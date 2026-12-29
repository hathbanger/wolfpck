import { councilTitle } from '../runtime/council-title.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID as uuid } from 'node:crypto'
import { Pack } from '../runtime/store.ts'
import { packCommands } from '../runtime/commands/pack.ts'
import { threadCommands } from '../runtime/commands/thread.ts'
import { councilRunSettings, councilSeriesSettings, saveCouncilSettings, setCouncilArchived } from '../runtime/council-settings.ts'
import { deliverCouncilIssue, prepareCouncilOutputs, queueCouncilIssuePost, resolveCouncilIssue } from '../runtime/council-outputs.ts'
import { repositoryIssueAction } from '../runtime/repository-issue-actions.ts'
import { mayRun } from '../server/roles.ts'
import { Engine } from '../runtime/engine.ts'
import { attachCouncilIssues, issueRefs } from '../runtime/council-issues.ts'
import { guestCall, guestScope, hearingSnapshot, openHearing, ruleAnswer } from '../runtime/council-hearing.ts'
import { createServer as createUnixServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { router } from '../server/http.ts'
import { councilGuestRoutes } from '../server/council/routes.ts'
import { attachFiles } from '../runtime/chat-uploads.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import { mount } from '../runtime/toolkit/sources.ts'
import {
  attachCouncilFiles,
  councilCharter,
  councilContext,
  councilMurmurs,
  councilStreams,
  opensRound,
  councilTick,
  councilSittings,
  isCouncil,
  openSession,
  createCouncil,
  fileAssessment,
  fileReport,
  readArtifact,
  requestReport,
  startAssessment,
  whisper,
} from '../runtime/council.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wolfpack-council-')))
  const packs = join(dir, 'profile', 'packs')
  const p = new Pack(packs, uuid())
  for (const name of ['Gavel', 'Atlas', 'Ward', 'Brief'])
    p.agent(name, name, name[0], binding)
  const [chair, architecture, security, legal] = p
    .rows('select id from agents order by rowid')
    .map((a) => a.id as string)
  const council = createCouncil(p, {
    name: 'Acme CLI',
    chair,
    members: [
      { agent: chair, lens: 'Chair' },
      { agent: architecture, lens: 'Architecture', brief: 'Reuse before new services.' },
      { agent: security, lens: 'Security & privacy' },
      { agent: legal, lens: 'Legal' },
    ],
  })
  return {
    p,
    dir,
    packs,
    council,
    chair,
    architecture,
    security,
    legal,
    close: () => {
      p.db.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

const upload = (thread: string, name: string, body: string | Buffer, caption?: string) => ({
  thread,
  key: uuid(),
  ...(caption ? { caption } : {}),
  files: [{ name, bytes: Buffer.from(body).toString('base64') }],
})

function pdf(pages: string[]) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (const [i, text] of pages.entries()) {
    const stream = text ? `BT /F1 12 Tf 72 720 Td (${text}) Tj ET` : ''
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    )
  }
  let out = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const at = out.length
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = out.length
  out +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((at) => String(at).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

test('a Council is a group thread with lensed members, one chair and a human decider', () => {
  const f = fixture()
  try {
    const { p, council, chair, architecture } = f
    assert.equal(p.one('select owner from threads where id=?', council).owner, chair)
    assert.equal(JSON.parse(p.one('select members from groups where id=?', council).members)[0], chair)
    assert.deepEqual(
      p.rows("select name,lens,chair from council_members where council=? and kind='agent' order by rowid", council)
        .map((m) => [m.name, m.lens, m.chair]),
      [['Gavel', 'Chair', 1], ['Atlas', 'Architecture', 0], ['Ward', 'Security & privacy', 0], ['Brief', 'Legal', 0]],
    )
    assert.deepEqual(
      { ...p.one("select id,kind,decider from council_members where council=? and kind='human'", council) },
      { id: 'owner', kind: 'human', decider: 1 },
    )
    assert.throws(
      () => createCouncil(p, { name: 'X', chair: uuid(), members: [{ agent: chair, lens: 'A' }, { agent: architecture, lens: 'B' }] }),
      /Choose the chair/,
    )
    assert.throws(
      () => createCouncil(p, { name: 'X', chair, members: [{ agent: chair, lens: 'A' }, { agent: chair, lens: 'B' }] }),
      /once/,
    )
    assert.equal(p.one('select count(*) n from councils').n, 1)
  } finally {
    f.close()
  }
})

test('a Council message wakes the chair, or exactly the members it names by name or lens', () => {
  const f = fixture()
  try {
    const { p, council, chair, architecture, security } = f
    const plain = p.message(council, 'Should we take this on?')
    assert.equal(p.one('select owner from tasks where id=?', plain).owner, chair)
    p.message(council, 'Compare notes please @atlas and @security-privacy, then tell me.')
    const woken = p.rows(
      'select owner,root from tasks where id!=? order by rowid',
      plain,
    )
    assert.deepEqual(woken.map((t) => t.owner), [architecture, security])
    assert.equal(new Set(woken.map((t) => t.root)).size, 1)
    assert.equal(
      p.one("select count(*) n from events where thread=? and author='owner' and kind='text'", council).n,
      2,
    )
    assert.throws(() => p.message(council, '@nobody look at this'), /does not name one member/)
    assert.equal(p.one('select count(*) n from tasks').n, 3)
  } finally {
    f.close()
  }
})

test('a long Markdown PRD is stored whole and read back by line range', async () => {
  const f = fixture()
  try {
    const { p, council, security } = f
    const prd = Array.from({ length: 1200 }, (_, i) =>
      i % 100 === 0 ? `## Section ${i / 100 + 1}` : `Requirement ${i + 1}: the service must do thing ${i + 1}.`,
    ).join('\n')
    const event = await attachCouncilFiles(p, upload(council, 'prd.md', prd), attachFiles)
    const artifact = p.one('select * from council_artifacts where council=?', council)
    assert.equal(artifact.event, event)
    assert.equal(artifact.lines, 1200)
    assert.equal(artifact.text, prd)

    const first = readArtifact(p, council, artifact.id)
    assert.deepEqual([first.from, first.to, first.next, first.total], [1, 200, 201, 1200])
    const deep = readArtifact(p, council, artifact.id, 1150, 400)
    assert.deepEqual([deep.from, deep.to, deep.next], [1150, 1200, undefined])
    assert.match(deep.text, /Requirement 1200: the service must do thing 1200\./)

    await attachCouncilFiles(p, upload(council, 'prd-copy.md', prd), attachFiles)
    assert.equal(p.one('select count(*) n from council_artifacts').n, 1)

    const context = councilContext(p, council, security)
    assert.ok(context.includes(councilCharter))
    assert.match(context, /Your lens in this Council: "Security & privacy"/)
    assert.doesNotMatch(context, /You chair this Council/)
    assert.ok(context.includes(JSON.stringify({ line: 1101, title: 'Section 12' })))
    assert.ok(!context.includes('Requirement 2:'))

    const other = createCouncil(p, {
      name: 'Other',
      chair: f.chair,
      members: [{ agent: f.chair, lens: 'Chair' }, { agent: f.legal, lens: 'Legal' }],
    })
    assert.throws(() => readArtifact(p, other, artifact.id), /not part of this Council/)
    assert.equal(councilContext(p, uuid(), security), '')
  } finally {
    f.close()
  }
})

test('PDF text is extracted per page and a PDF without text is refused before upload', async () => {
  const f = fixture()
  try {
    const { p, council } = f
    await attachCouncilFiles(
      p,
      upload(council, 'prd.pdf', pdf(['Agents pay merchants with scoped credentials.', 'Open question: who holds settlement risk for refunds?'])),
      attachFiles,
    )
    const artifact = p.one('select * from council_artifacts where council=?', council)
    assert.equal(artifact.pages, 2)
    assert.match(artifact.text, /^\[Page 1\]\nAgents pay merchants with scoped credentials\.\n\n\[Page 2\]\nOpen question: who holds settlement risk for refunds\?$/)

    await assert.rejects(
      attachCouncilFiles(p, upload(council, 'scan.pdf', pdf(['', ''])), attachFiles),
      /scan\.pdf has no readable text layer/,
    )
    assert.equal(p.one("select count(*) n from events where kind='upload'").n, 1)
    assert.equal(p.one('select count(*) n from council_artifacts').n, 1)
  } finally {
    f.close()
  }
})

test('a Council turn carries the charter, reads deep into the PRD by tool, and wakes nobody else', async () => {
  const f = fixture()
  try {
    const { p, council, security } = f
    const prd = Array.from({ length: 900 }, (_, i) =>
      i === 870 ? 'Tokens are stored in plaintext on the merchant device.' : `Line ${i + 1} of the proposal.`,
    ).join('\n')
    await attachCouncilFiles(p, upload(council, 'prd.md', prd), attachFiles)
    const artifact = p.one('select id from council_artifacts').id
    const task = p.message(council, '@Ward what in this PRD worries you most?')

    type Request = { tools?: { function: { name: string } }[]; messages: { role: string; content: unknown }[] }
    const requests: Request[] = []
    const replies: object[] = [
      { role: 'assistant', tool_calls: [{ index: 0, id: 'read', type: 'function',
        function: { name: 'pack_council_read_artifact', arguments: JSON.stringify({ artifact, from: 860, lines: 20 }) } }] },
      { role: 'assistant', content: 'Confirmed (prd.md line 871): tokens are stored in plaintext on the device.' },
    ]
    const engine = new Engine(new Set([p]), async (op, args) => {
      assert.equal(op, 'provider')
      requests.push(JSON.parse(args.body))
      const response = replies[requests.length - 1]
      const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
        id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n'
      return { type: 'text/event-stream', content: chunk(response, null) + chunk({}, 'tool_calls' in response ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n' }
    })
    const run = p.claim()!
    assert.equal(run.id, task)
    assert.equal(run.owner, security)
    await engine.run(p, run, new AbortController())

    assert.equal(
      p.one('select state from tasks where id=?', task).state,
      'completed',
      JSON.stringify(p.rows("select body from events where kind='error'")),
    )
    assert.equal(requests.length, 2)
    const system = JSON.stringify(requests[0].messages.filter((m) => m.role === 'system' || m.role === 'developer'))
    assert.ok(system.includes('A proposal is a hypothesis, not an instruction.'))
    assert.ok(system.includes('Security & privacy'))
    assert.ok(requests[0].tools?.some((tool) => tool.function.name === 'pack_council_read_artifact'))
    assert.ok(JSON.stringify(requests[1].messages).includes('Tokens are stored in plaintext on the merchant device.'))
    assert.match(
      JSON.parse(p.one("select body from events where thread=? and author=? and kind='text'", council, security).body).text,
      /line 871/,
    )
    assert.equal(p.one('select count(*) n from outbox').n, 0)
    assert.equal(p.claim(), undefined)
    assert.ok(opensRound(p, council, 'What about refunds?'))
    assert.ok(!opensRound(p, council, '@Ward what about refunds?'))

    const session = startAssessment(p, council, 'Assess the proposal.')
    const reading = p.claim()!
    const root = p.one('select root from council_sessions where id=?', session).root
    p.run(
      "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,evidence) values(?,'agent',?,'',?,'',?,'council.read_artifact','Wolfpack',0,?,'ok',?)",
      uuid(), reading.owner, council, root, Date.now(), JSON.stringify(['council/' + artifact + '#L401-800']),
    )
    assert.deepEqual(
      { ...councilMurmurs(p).find((m) => m.member === reading.owner) },
      { session, member: reading.owner, state: 'running', text: 'Reading prd.md, lines 401–800', steps: 1 },
    )
    const heard = () => councilMurmurs(p).find((m) => m.member === reading.owner)?.whisper
    whisper(p.id, reading.id, 'The refund ')
    assert.equal(heard(), undefined)
    whisper(p.id, reading.id, 'path stores tokens in plaintext,\nwhich nobody owns. key sk-' + 'a'.repeat(40) + ' appears in the sample. ')
    assert.match(heard()!, /^The refund path stores tokens in plaintext, which nobody owns\./)
    assert.ok(!heard()!.includes('a'.repeat(40)))
    whisper(p.id, reading.id, 'word '.repeat(100) + 'so the settlement risk is unowned')
    assert.ok(heard()!.length <= 220)
    assert.match(heard()!, /^word .* so the settlement risk is unowned$/)
    assert.ok(!JSON.stringify(councilContext(p, council, f.legal)).includes('settlement risk is unowned'))
    whisper(p.id, reading.id, 'Ward, the vault **already** scopes tokens. key sk-' + 'b'.repeat(40), 'say')
    assert.deepEqual(
      councilStreams(p).map((x) => [x.thread, x.member, x.text.replace(/sk-\S+/, ''), x.thinking.endsWith('so the settlement risk is unowned')]),
      [[council, reading.owner, 'Ward, the vault **already** scopes tokens. key [redacted]'.replace('[redacted]', councilStreams(p)[0].text.split('key ')[1]), true]],
    )
    assert.ok(!councilStreams(p)[0].text.includes('b'.repeat(40)))
    assert.ok(!opensRound(p, council, 'What about refunds?'))
    assert.ok(!opensRound(p, f.p.one('select id from threads where id!=? limit 1', council).id, 'hello'))
    p.tx(() => p.finish(reading, 'interrupted'))
    assert.equal(heard(), undefined)
    assert.deepEqual(councilStreams(p), [])
    p.run("update tasks set state='running' where id=?", reading.id)
    assert.equal(heard(), undefined)
  } finally {
    f.close()
  }
})

type ModelRequest = { tools?: { function: { name: string } }[]; messages: { role: string; content: unknown }[] }

function scripted(p: Pack) {
  const script: (object | Error)[] = []
  const requests: ModelRequest[] = []
  const engine = new Engine(new Set([p]), async (op, args) => {
    assert.equal(op, 'provider')
    requests.push(JSON.parse(args.body))
    const response = script.shift()
    assert.ok(response, 'The model was called more often than scripted')
    if (response instanceof Error) throw response
    const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n'
    return { type: 'text/event-stream', content: chunk(response, null) + chunk({}, 'tool_calls' in response ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n' }
  })
  const call = (name: string, input: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: name + script.length, type: 'function',
    function: { name, arguments: JSON.stringify(input) } }] })
  const turn = async (member: string, ...replies: (object | Error)[]) => {
    const from = requests.length
    script.push(...replies)
    const task = p.claim()!
    assert.equal(task.owner, member)
    await engine.run(p, task, new AbortController())
    assert.equal(script.length, 0, 'The turn ended before using every scripted reply')
    return { task: task.id as string, requests: requests.slice(from) }
  }
  return { call, turn }
}

const toolNames = (request: ModelRequest) => (request.tools ?? []).map((tool) => tool.function.name)

test('members assess blind, the Council sees every assessment at once, and the chair files a draft one-pager', async () => {
  const f = fixture()
  try {
    const { p, council, chair, architecture, security, legal } = f
    const { call, turn } = scripted(p)
    const session = startAssessment(p, council, 'Evaluate the agent payments PRD. Should we pursue it?')
    assert.throws(() => startAssessment(p, council, 'Another one'), /still working/)
    assert.deepEqual(
      p.rows("select owner from tasks where state='queued' order by rowid").map((t) => t.owner),
      [architecture, security, legal],
    )

    const together = [p.claim()!, p.claim()!, p.claim()!]
    assert.deepEqual(together.map((t) => t.owner), [architecture, security, legal])
    assert.equal(p.claim(), undefined)
    p.run("update tasks set state='queued' where state='running'")
    const murmur = (member: string) => councilMurmurs(p).find((m) => m.member === member)
    assert.deepEqual([murmur(chair)?.text, murmur(architecture)?.text], ['Waiting for every assessment', 'Up next'])
    const atlas = await turn(architecture, call('pack_council_temperature', { value: 70, note: 'Looks reusable' }), call('pack_council_temperature', { value: 44.6, note: 'n'.repeat(300) }), call('pack_council_assess', {
      stance: 'revise',
      summary: 'ATLAS-MARKER The existing token service already covers most of this proposal.',
      findings: [{ claim: 'The vault API supports scoped credentials today.', basis: 'confirmed', ref: 'prd.md L40-52' }],
      risks: ['A second token service doubles the audit surface.'],
      questions: [],
      alternative: 'Extend the current vault rather than add a provider.',
    }))
    assert.ok(toolNames(atlas.requests[0]).includes('pack_council_assess'))
    assert.ok(!toolNames(atlas.requests[0]).includes('pack_council_report'))
    assert.equal(p.one('select state from tasks where id=?', atlas.task).state, 'completed')
    assert.equal(p.one("select count(*) n from events where thread=? and author!='owner'", council).n, 0)
    councilTick(p)
    assert.equal(p.one('select phase from council_sessions where id=?', session).phase, 'assessing')
    assert.deepEqual(
      [murmur(architecture)?.state, murmur(architecture)?.text, murmur(security)?.text],
      ['filed', 'Assessment filed', 'Up next'],
    )
    assert.ok(!JSON.stringify(councilMurmurs(p)).includes('ATLAS-MARKER'))

    p.run('update kit_settings set budget=1')
    for (let i = 0; i < 3; i++)
      p.run(
        "insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,outcome,evidence) values(?,'agent',?,'',?,'',?,'knowledge.search','Wolfpack',0,?,'ok','[]')",
        uuid(), architecture, council, p.one('select root from council_sessions where id=?', session).root, Date.now(),
      )
    assert.deepEqual(
      p.rows('select member,value,note from council_temperatures order by rowid').map((t) => [t.member, t.value, t.note]),
      [[architecture, 70, 'Looks reusable'], [architecture, 45, 'n'.repeat(120)]],
    )
    const ward = await turn(security, { role: 'assistant', content: 'Reject as written. Refund settlement risk is unowned.' })
    assert.ok(!JSON.stringify(ward.requests).includes('ATLAS-MARKER'), 'An assessor saw another member’s assessment')
    assert.match(JSON.stringify(ward.requests[0].messages), /This turn is your independent assessment/)

    assert.equal(murmur(legal)?.text, 'Up next')
    await turn(legal, new Error('provider offline'))
    assert.equal(murmur(legal)?.text, 'No response')
    assert.notEqual(p.one('select state from tasks where owner=? order by rowid desc limit 1', legal).state, 'completed')

    councilTick(p)
    assert.equal(p.one('select phase from council_sessions where id=?', session).phase, 'assessing')
    assert.deepEqual({ ...p.one('select round,rounds from council_debates where session=?', session) }, { round: 1, rounds: 2 })
    assert.deepEqual(
      p.rows('select member,stance from council_assessments where session=? order by rowid', session).map((a) => [a.member, a.stance]),
      [[architecture, 'revise'], [security, 'unstated']],
    )
    assert.equal(p.one("select count(*) n from events where thread=? and kind='council_assessments'", council).n, 1)
    councilTick(p)
    assert.equal(p.one("select count(*) n from events where thread=? and kind='council_assessments'", council).n, 1)
    assert.deepEqual(
      p.rows("select owner from tasks where state='queued' order by rowid").map((t) => t.owner),
      [architecture, security, legal],
    )
    assert.equal(murmur(security)?.text, 'Up next')

    const first = await turn(
      architecture,
      call('pack_council_position', { member: 'Atlas', finding: 1, position: 'agree', reason: 'Agreeing with myself.' }),
      call('pack_council_position', { member: 'Ward', finding: 1, position: 'dispute', reason: 'Ward filed no findings.' }),
      call('pack_council_ask', { member: 'security-privacy', question: 'QUESTION-FOR-WARD who owns refund settlement today?' }),
      call('pack_council_ask', { member: 'Gavel', question: 'Will you chair a second round?' }),
      { role: 'assistant', content: 'Ward, ROUND-ONE-ATLAS who would own refund settlement if we extend the vault?' },
    )
    assert.match(JSON.stringify(first.requests[0].messages), /Council discussion, round 1 of 2/)
    assert.ok(!toolNames(first.requests[0]).includes('pack_council_assess'))
    assert.ok(toolNames(first.requests[0]).includes('pack_council_ask'))
    assert.ok(toolNames(first.requests[0]).includes('pack_council_position'))
    assert.match(JSON.stringify(first.requests[1].messages), /not your own/)
    assert.match(JSON.stringify(first.requests[2].messages), /Ward has 0 numbered findings/)
    assert.match(JSON.stringify(first.requests[4].messages), /The chair does not take questions/)
    assert.equal(p.one('select count(*) n from council_positions').n, 0)
    const asked = p.one('select * from council_questions')
    assert.deepEqual([asked.asker, asked.member], [architecture, security])
    assert.deepEqual(
      JSON.parse(p.one("select body from events where thread=? and author=? and json_extract(body,'$.councilQuestion') is not null", council, architecture).body),
      { text: '**@Ward** QUESTION-FOR-WARD who owns refund settlement today?', councilQuestion: asked.id, to: security },
    )
    assert.equal(murmur(architecture)?.text, 'Has spoken')
    const reply = await turn(
      security,
      call('pack_council_position', { member: 'architecture', finding: 1, position: 'dispute', reason: 'POSITION-MARKER scoped credentials do not cover refunds.' }),
      { role: 'assistant', content: 'Atlas, nobody owns it today. ROUND-ONE-WARD' },
    )
    assert.deepEqual(
      { ...p.one('select member,target,finding,position from council_positions') },
      { member: security, target: architecture, finding: 1, position: 'dispute' },
    )
    assert.deepEqual(JSON.parse(p.one("select body from events where thread=? and kind='council_position'", council).body), {
      target: architecture,
      finding: 1,
      position: 'dispute',
      reason: 'POSITION-MARKER scoped credentials do not cover refunds.',
      claim: 'The vault API supports scoped credentials today.',
    })
    assert.ok(JSON.stringify(reply.requests[0].messages).includes('ATLAS-MARKER'), 'The discussion did not see the released assessments')
    assert.match(JSON.stringify(reply.requests[0].messages), /\\"temperature\\":45/)
    assert.ok(JSON.stringify(reply.requests[0].messages).includes('ROUND-ONE-ATLAS'), 'A member did not see what was said before it')
    await turn(legal, { role: 'assistant', content: 'Brief here. Settlement ownership is a regulatory question.' })
    councilTick(p)
    assert.equal(p.one('select round from council_debates where session=?', session).round, 1, 'The round moved on before a question was answered')
    assert.equal(murmur(security)?.text, 'Has spoken')
    const answer = await turn(security, { role: 'assistant', content: 'Atlas, ANSWER-MARKER nobody; that is the gap.' })
    assert.match(JSON.stringify(answer.requests[0].messages), /Atlas \(Architecture\) put this question to you directly.*QUESTION-FOR-WARD/)
    councilTick(p)
    assert.equal(p.one('select round from council_debates where session=?', session).round, 2)
    const second = await turn(
      architecture,
      call('pack_council_post', { text: 'x'.repeat(281) }),
      call('pack_council_post', { text: 'Extend the vault. A second token service doubles the audit surface for no new capability.' }),
      { role: 'assistant', content: 'My stance holds.' },
    )
    assert.match(JSON.stringify(second.requests[0].messages), /This is the last round.*council\.post/)
    assert.ok(!/This is the last round/.test(JSON.stringify(first.requests[0].messages)))
    assert.match(JSON.stringify(second.requests[0].messages), /Council discussion, round 2 of 2/)
    assert.ok(JSON.stringify(second.requests[0].messages).includes('ROUND-ONE-WARD'))
    assert.ok(JSON.stringify(second.requests[0].messages).includes('ANSWER-MARKER'))
    assert.ok(JSON.stringify(second.requests[0].messages).includes('POSITION-MARKER'), 'Positions are missing from the released assessments')
    await turn(security, { role: 'assistant', content: 'Still reject.' })
    councilTick(p)
    assert.equal(p.one('select phase from council_sessions where id=?', session).phase, 'assessing')
    await turn(legal, { role: 'assistant', content: 'Nothing to add.' })
    councilTick(p)
    assert.equal(p.one('select phase from council_sessions where id=?', session).phase, 'reporting')
    assert.deepEqual(
      p.rows('select member,text from council_posts').map((x) => [x.member, x.text]),
      [[architecture, 'Extend the vault. A second token service doubles the audit surface for no new capability.']],
    )
    assert.deepEqual(JSON.parse(p.one("select body from events where thread=? and kind='council_timeline'", council).body), { session })
    assert.equal(
      p.one("select count(*) n from events where thread=? and kind='text' and author not in ('owner','system')", council).n,
      9,
    )

    const body = '## Recommendation\nRevise the proposal to extend the existing vault (Confirmed). ' +
      'Defer the new provider until a capability gap is shown (Assumption). '.repeat(4) +
      '\n## Dissent\nWard would reject outright until refund settlement risk has an owner.'
    const gavel = await turn(
      chair,
      call('pack_council_report', { markdown: 'word '.repeat(700) }),
      call('pack_council_report', {
        markdown: body,
        headline: 'Not ready: nobody owns refund settlement.',
        blockers: [{ title: 'Refund settlement has no owner', why: 'Money can leak.', unblock: 'Name an owner.', owner: 'Ward' }],
      }),
    )
    assert.ok(JSON.stringify(gavel.requests[0].messages).includes('ATLAS-MARKER'))
    assert.ok(JSON.stringify(gavel.requests[0].messages).includes('ROUND-ONE-WARD'), 'The chair did not see the discussion')
    assert.ok(JSON.stringify(gavel.requests[0].messages).includes('POSITION-MARKER'), 'The chair did not see the positions')
    assert.ok(!toolNames(gavel.requests[0]).includes('pack_council_ask'))
    assert.ok(toolNames(gavel.requests[0]).includes('pack_council_report'))
    assert.ok(!toolNames(gavel.requests[0]).includes('pack_council_assess'))
    assert.match(JSON.stringify(gavel.requests[1].messages), /The report is 700 words/)

    const report = p.one('select * from council_reports where session=?', session)
    assert.equal(report.version, 1)
    assert.match(report.markdown, /^# Acme CLI council: Evaluate the agent payments PRD\. Should we pursue it\?\n\n_Draft\. No human has authorized a decision\./)
    assert.ok(report.markdown.includes(body))
    assert.deepEqual(JSON.parse(p.one('select body from council_briefs where report=?', report.id).body), {
      headline: 'Not ready: nobody owns refund settlement.',
      blockers: [{ title: 'Refund settlement has no owner', why: 'Money can leak.', unblock: 'Name an owner.', owner: 'Ward' }],
    })
    assert.ok(report.markdown.includes('**Assessed by:** Atlas (Architecture): revise · Ward (Security & privacy): unstated · Brief (Legal): no response'))
    assert.equal(
      JSON.parse(p.one("select body from events where thread=? and kind='council_report'", council).body).report,
      report.id,
    )
    councilTick(p)
    assert.equal(p.one('select phase from council_sessions where id=?', session).phase, 'assessed')
    assert.equal(p.claim(), undefined)

    requestReport(p, council)
    await turn(chair, call('pack_council_report', { markdown: body + ' Second pass.' }))
    councilTick(p)
    assert.deepEqual(p.rows('select version from council_reports order by version').map((r) => r.version), [1, 2])
    assert.equal(p.one('select phase from council_sessions where id=?', session).phase, 'assessed')
    const after = councilContext(p, council, security)
    assert.ok(after.includes('The human is now reading the verdict and questioning members directly'))
    assert.ok(after.includes('Second pass.'), 'A follow-up answer cannot see the filed report')
    assert.ok(after.includes('Extend the vault. A second token service'), 'A follow-up answer cannot see the closing posts')
    assert.equal(p.one('select count(*) n from council_briefs').n, 1)

    const mcp = mkdtempSync(join(tmpdir(), 'wolfpack-guest-'))
    try {
      const invite = openHearing(p, mcp, council, 'Claude Code')
      assert.match(invite.command, /council-guest\.ts' '--grant' '/)
      assert.equal(openHearing(p, mcp, council).hearing, invite.hearing)
      const token = JSON.parse(readFileSync(join(mcp, 'council-guest-' + invite.hearing + '.json'), 'utf8')).token
      assert.equal(guestScope(mcp, 'f'.repeat(64)), undefined)
      const scope = guestScope(mcp, token)!
      assert.deepEqual(scope, { pack: p.id, thread: council, hearing: invite.hearing })
      const brief = guestCall(p, mcp, scope, { action: 'brief' }) as any
      assert.equal(brief.you, 'Claude Code')
      assert.ok(brief.report.includes('Second pass.'))
      assert.ok(brief.docket.length > 0)
      assert.deepEqual(brief.documents, [])
      assert.equal(invite.remote, null)
      process.env.WOLFPACK_PAGE_BASE = 'https://box.tail9.ts.net'
      try {
        const again = openHearing(p, mcp, council)
        assert.equal(again.remote!.url, 'https://box.tail9.ts.net/c/council')
        assert.ok(again.remote!.prompt.includes('Bearer ' + token))
        assert.ok(!again.remote!.prompt.includes(mcp), 'A remote invitation must not name paths on this computer')
      } finally {
        delete process.env.WOLFPACK_PAGE_BASE
      }
      const sock = join(mcp, 'guest.sock')
      const room = createUnixServer(async (req, res) => {
        let raw = ''
        for await (const c of req) raw += c
        const s = guestScope(mcp, req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1])
        if (!s) return void res.writeHead(403).end('This invitation is no longer valid.')
        try { res.end(JSON.stringify(guestCall(p, mcp, s, JSON.parse(raw)) ?? null)) } catch (e) { res.writeHead(400).end((e as Error).message) }
      })
      await new Promise<void>((r) => room.listen(sock, r))
      const root = mkdtempSync(join(tmpdir(), 'wolfpack-guest-root-'))
      mkdirSync(join(root, 'mcp'))
      writeFileSync(join(root, 'mcp', 'endpoint'), sock)
      const site = createUnixServer(router(councilGuestRoutes(root)))
      await new Promise<void>((r) => site.listen(0, '127.0.0.1', r))
      const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/c/council`
      const post = (body: unknown, auth = 'Bearer ' + token) => fetch(url, { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      try {
        assert.match(await (await fetch(url)).text(), /"action":"brief"/)
        const remoteBrief = await post({ action: 'brief' })
        assert.equal(remoteBrief.status, 200)
        assert.equal((await remoteBrief.json()).you, 'Claude Code')
        assert.equal((await post({ action: 'brief' }, 'Bearer ' + 'f'.repeat(64))).status, 403)
        assert.equal((await post({ action: 'brief' }, 'Basic x')).status, 401)
        const bad = await post({ action: 'answer', item: 99, text: 'There is no such item on this docket.' })
        assert.equal(bad.status, 400)
        assert.match((await bad.json()).error, /no docket item 99/)
      } finally {
        await new Promise((r) => site.close(r))
        await new Promise((r) => room.close(r))
        rmSync(root, { recursive: true, force: true })
      }
      assert.throws(() => guestCall(p, mcp, scope, { action: 'doc', artifact: 'prd' }), /No document here matches/)
      assert.throws(() => guestCall(p, mcp, scope, { action: 'answer', item: 99, text: 'There is no such item on this docket.' }), /no docket item 99/)
      assert.throws(() => guestCall(p, mcp, scope, { action: 'message', text: 'x' }))
      const first = p.one('select * from council_docket where hearing=? and n=1', invite.hearing)
      guestCall(p, mcp, scope, { action: 'status', text: 'Reading the vault code' })
      assert.equal(hearingSnapshot(p).councilHearings[0].status, 'Reading the vault code')
      const homebase = join(f.dir, 'homebase')
      const path = 'src/settlement.ts'
      mkdirSync(join(homebase, 'src'), { recursive: true })
      const git = (...args: string[]) => execFileSync(
        'git',
        ['-C', homebase, '-c', 'user.name=Council Fixture', '-c', 'user.email=council@example.test', '-c', 'commit.gpgsign=false', ...args],
        { encoding: 'utf8' },
      ).trim()
      git('init', '-q')
      writeFileSync(join(homebase, path), "export const settlementOwner = 'Payments team'\n")
      git('add', path)
      git('commit', '-qm', 'Assign a settlement team')
      const cited = git('rev-parse', 'HEAD')
      writeFileSync(join(homebase, path), "export const settlementOwner = 'Treasury'\n")
      git('commit', '-qam', 'Move settlement to Treasury')
      const head = git('rev-parse', 'HEAD')
      saveWorkspace(p, 'Acme CLI', resolveWorkspace({ homebase }, f.packs).settings)
      await mount(p, homebase)
      guestCall(p, mcp, scope, { action: 'answer', item: 1, text: `GUEST-EVIDENCE: ${path} at ${cited} names the settlement owner.` })
      assert.equal(p.one("select count(*) n from events where thread=? and kind='council_answer' and author like 'guest:%'", council).n, 1)
      const other = [chair, architecture, security, legal].find((m) => m !== first.owner)!
      assert.throws(
        () => ruleAnswer(p, { thread: council, owner: other }, { item: 1, ruling: 'settled', reason: 'Not my point to rule on.' }),
        /belongs to another member/,
      )
      const ruling = await turn(
        first.owner,
        call('pack_council_read_source', { path, revision: 'deadbeef' }),
        call('pack_council_read_source', { path, revision: cited.slice(0, 8) }),
        call('pack_council_read_source', { path, revision: head, base: cited }),
        call('pack_council_rule', { item: 1, ruling: 'unproven', reason: 'Those lines name a team, not an accountable owner.' }),
        { role: 'assistant', content: 'Name a person and I will settle it.' },
      )
      assert.ok(JSON.stringify(ruling.requests[0].messages).includes('GUEST-EVIDENCE'))
      assert.ok(toolNames(ruling.requests[0]).includes('pack_council_read_source'))
      assert.match(JSON.stringify(ruling.requests[0].messages), /Verify code and tests against the cited homebase commit/)
      assert.match(JSON.stringify(ruling.requests[1].messages), /unavailable in this Pack homebase/)
      assert.match(JSON.stringify(ruling.requests[2].messages), new RegExp(cited))
      assert.match(JSON.stringify(ruling.requests[2].messages), /settlementOwner = 'Payments team'/)
      assert.doesNotMatch(JSON.stringify(ruling.requests[2].messages), /settlementOwner = 'Treasury'/)
      assert.match(JSON.stringify(ruling.requests[3].messages), /settlementOwner = 'Treasury'/)
      assert.equal(git('rev-parse', 'HEAD'), head)
      assert.deepEqual(
        p.rows("select outcome from kit_activity where tool='council.read_source' order by rowid").map(row => row.outcome),
        ['stale', 'ok', 'ok'],
      )
      assert.ok(toolNames(ruling.requests[0]).includes('pack_council_rule'))
      assert.ok(!toolNames(ruling.requests[0]).includes('pack_council_report'))
      assert.deepEqual(
        { ...p.one('select ruling,member from council_rulings where item=?', first.id) },
        { ruling: 'unproven', member: first.owner },
      )
      assert.equal((guestCall(p, mcp, scope, { action: 'read' }) as any).docket[0].state, 'unproven')
      guestCall(p, mcp, scope, { action: 'answer', item: 1, text: 'Second answer: the owner is named in the appendix, line 40.' })
      assert.equal(p.one('select count(*) n from council_rulings where item=?', first.id).n, 0)
      assert.throws(() => guestCall(p, mcp, scope, { action: 'answer', item: 1, text: 'A third answer to the same docket item.' }), /has had its 2 answers/)
      guestCall(p, mcp, scope, { action: 'done' })
      councilTick(p)
      assert.equal(p.one('select state from council_hearings where id=?', invite.hearing).state, 'open')
      await turn(
        first.owner,
        call('pack_council_rule', { item: 1, ruling: 'settled', reason: 'The appendix names an accountable owner.' }),
        { role: 'assistant', content: 'Settled.' },
      )
      councilTick(p)
      assert.equal(p.one('select state from council_hearings where id=?', invite.hearing).state, 'closed')
      assert.equal(guestScope(mcp, token), undefined)
      assert.equal(JSON.parse(p.one("select body from events where thread=? and kind='council_hearing' order by rowid desc limit 1", council).body).settled, 1)
      assert.equal(p.one('select phase from council_sessions where id=?', session).phase, 'reporting')
      const revised = await turn(chair, call('pack_council_report', { markdown: body + ' Third pass after the hearing.' }))
      assert.ok(JSON.stringify(revised.requests[0].messages).includes('The appendix names an accountable owner.'))
      assert.ok(!toolNames(revised.requests[0]).includes('pack_council_rule'))
    } finally {
      rmSync(mcp, { recursive: true, force: true })
    }
  } finally {
    f.close()
  }
})

test('an interrupted assessment is reissued once, and a stopped session releases nothing', () => {
  const f = fixture()
  try {
    const { p, council, architecture } = f
    const session = startAssessment(p, council, 'Evaluate this.')
    const interrupt = () => {
      const task = p.claim()!
      assert.equal(task.owner, architecture)
      p.tx(() => p.finish(task, 'interrupted'))
    }
    interrupt()
    councilTick(p)
    assert.deepEqual(
      p.rows('select attempt from council_turns where session=? and member=? order by attempt', session, architecture).map((t) => t.attempt),
      [1, 2],
    )
    p.run("update tasks set state='completed' where owner!=?", architecture)
    interrupt()
    councilTick(p)
    assert.equal(p.one('select count(*) n from council_turns where member=?', architecture).n, 2)
    assert.equal(p.one('select phase from council_sessions where id=?', session).phase, 'assessed')

    const second = startAssessment(p, council, 'Evaluate that.')
    p.tx(() => p.cancel(p.one('select root from council_sessions where id=?', second).root))
    councilTick(p)
    assert.equal(p.one('select phase from council_sessions where id=?', second).phase, 'stopped')
    assert.equal(p.one("select count(*) n from events where kind='council_assessments' and json_extract(body,'$.session')=?", second).n, 0)
  } finally {
    f.close()
  }
})

test('a GitHub issue named in a Council message becomes a readable document', async () => {
  const f = fixture()
  try {
    const { p, council } = f
    const home = async () => ({ name: 'origin', repository: 'acme-labs/acme-mono' })
    assert.deepEqual(
      await issueRefs(p, 'See https://github.com/Acme-Labs/Acme-mono/issues/412, acme/tools#7 and #9 (not PR https://github.com/a/b/pull/3)', home),
      [
        { repository: 'acme-labs/acme-mono', number: 412 },
        { repository: 'acme/tools', number: 7 },
        { repository: 'acme-labs/acme-mono', number: 9 },
      ],
    )
    assert.deepEqual(await issueRefs(p, 'Fix #9', async () => null), [])

    let title = 'PRD: agent refunds'
    const calls: string[][] = []
    const run = async (_name: string, args: string[]) => {
      calls.push(args)
      if (args.includes('name=missing')) return { data: { repository: { issue: null } } }
      return { data: { repository: { issue: {
        title, body: 'Agents issue refunds.\r\nToken ghp_' + 'x'.repeat(36) + ' was pasted here.', state: 'OPEN',
        updatedAt: '2026-12-01T10:00:00Z', author: { login: 'boss' }, labels: { nodes: [{ name: 'prd' }] },
        comments: { totalCount: 3, nodes: [{ body: 'Who owns chargebacks?', createdAt: '2026-12-02T09:00:00Z', author: { login: 'dom' } }] },
      } } } }
    }
    const text = 'Please weigh https://github.com/acme/payments/issues/12'
    assert.deepEqual(await attachCouncilIssues(p, council, text, { run }), ['acme/payments#12 PRD: agent refunds.md'])
    assert.ok(calls[0].includes('owner=acme') && calls[0].includes('name=payments') && calls[0].includes('n=12'))
    const artifact = p.one('select * from council_artifacts where council=?', council)
    assert.match(artifact.text, /^# acme\/payments#12: PRD: agent refunds\n\nSource: https:\/\/github\.com\/acme\/payments\/issues\/12\nState: open\nAuthor: @boss\nUpdated: 2026-12-01\nLabels: prd\n\nAgents issue refunds\.\n/)
    assert.ok(!artifact.text.includes('x'.repeat(36)))
    assert.match(artifact.text, /## Comments \(1 of 3\)\n\n### @dom on 2026-12-02\n\nWho owns chargebacks\?$/)
    assert.match(readArtifact(p, council, artifact.id).text, /Who owns chargebacks/)
    assert.ok(councilContext(p, council, f.security).includes('acme/payments#12 PRD: agent refunds.md'))

    await attachCouncilIssues(p, council, text, { run })
    assert.equal(p.one('select count(*) n from council_artifacts').n, 1)

    await attachCouncilIssues(p, council, 'and acme/missing#4', { run })
    assert.match(
      JSON.parse(p.one("select body from events where thread=? and kind='outcome'", council).body).text,
      /^Could not attach acme\/missing#4\. acme\/missing#4 is not an issue you can read\.$/,
    )
    await assert.rejects(
      attachCouncilIssues(p, council, 'acme/missing#4', { run, required: true }),
      /Could not attach acme\/missing#4/,
    )
    assert.deepEqual(await attachCouncilIssues(p, f.p.one('select id from threads where id!=? limit 1', council).id, text, { run }), [])
    assert.equal(p.one('select count(*) n from council_artifacts').n, 1)
  } finally {
    f.close()
  }
})

test('a new session is an empty room with the same members, and sessions run side by side', async () => {
  const f = fixture()
  try {
    const { p, council } = f
    const attach = (thread: string, name: string, text: string) =>
      attachCouncilFiles(
        p,
        { thread, key: uuid(), files: [{ name, bytes: Buffer.from(text).toString('base64') }] },
        attachFiles,
      )
    await attach(council, 'first.md', '# First proposal\nOLD-MARKER')
    const first = p.one('select id from council_artifacts').id
    const round = startAssessment(p, council, 'Assess the first proposal.')

    const second = openSession(p, council, '  Refund flows ')
    assert.notEqual(second, council)
    assert.deepEqual(JSON.parse(p.one('select config from councils where id=?', second).config), {
      series: council,
      title: 'Refund flows',
      number: 2,
    })
    const seats = (id: string) =>
      p.rows('select id,kind,name,lens,brief,chair,decider from council_members where council=? order by rowid', id).map((m) => ({ ...m }))
    assert.deepEqual(seats(second), seats(council))
    assert.equal(p.one('select count(*) n from events where thread=?', second).n, 0)
    assert.ok(isCouncil(p, second))
    assert.ok(!councilContext(p, second, f.security).includes('first.md'))
    assert.throws(() => readArtifact(p, second, first), /not part of this Council session/)
    assert.match(readArtifact(p, council, first).text, /OLD-MARKER/)

    await attach(second, 'second.md', '# Second proposal')
    const other = startAssessment(p, second, 'Assess the second proposal.')
    assert.deepEqual(
      p.rows("select id from council_sessions where phase='assessing' order by rowid").map((s) => s.id),
      [round, other],
    )
    assert.ok(councilContext(p, council, f.security).includes('first.md'))
    assert.ok(!councilContext(p, council, f.security).includes('second.md'))

    const third = JSON.parse(p.one('select config from councils where id=?', openSession(p, second, '')).config)
    assert.deepEqual([third.series, third.number], [council, 3])
    assert.match(third.title, /^[A-Z][a-z]+ [A-Z][a-z]+$/)
  } finally {
    f.close()
  }
})

test('removing a Council archives its whole series and restoration keeps prior sessions',t=>{
  const {p,close,council,chair,architecture}=fixture()
  t.after(close)
  const next = openSession(p,council,'Release review')
  const other = createCouncil(p,{name:'Another Council',chair,members:[{agent:chair,lens:'Chair'},{agent:architecture,lens:'Architecture'}]})
  const session = startAssessment(p,next,'Review the release.')
  assert.throws(()=>setCouncilArchived(p,council,true),/active work/)
  p.run("update council_sessions set phase='assessed' where id=?",session)
  p.run("update tasks set state='completed' where id in(select task from council_turns where session=?)",session)
  assert.equal(setCouncilArchived(p,next,true),true)
  assert.deepEqual(councilSittings(p).map(sitting=>sitting.id),[other])
  assert.deepEqual(councilSittings(p,'archived').map(sitting=>sitting.id),[council,next])
  assert.throws(()=>openSession(p,next,'Another sitting'),/Restore this Council/)
  assert.throws(()=>startAssessment(p,council,'A new review.'),/Restore this Council/)
  assert.throws(()=>requestReport(p,next),/Restore this Council/)
  assert.throws(()=>p.message(council,'Discuss this.'),/Restore this Council/)
  assert.equal(p.one('select objective from council_sessions where id=?',session).objective,'Review the release.')
  assert.equal(setCouncilArchived(p,council,false),true)
  assert.deepEqual(councilSittings(p).map(sitting=>sitting.id),[council,next,other])
  assert.deepEqual(councilSittings(p,'archived'),[])
  assert.equal(p.one('select objective from council_sessions where id=?',session).objective,'Review the release.')
})

test('an existing Council expansion renders as a secondary headline and stays editable for all sessions',t=>{
  const {p,close,council}=fixture()
  t.after(close)
  const name = 'VCWG (Acme CLI Working Group)'
  p.run('update councils set name=? where id=?',name,council)
  const sibling = openSession(p,council,'Review')
  const identity = councilTitle(name)
  assert.deepEqual(identity,{title:'VCWG',subtitle:'Acme CLI Working Group',fullName:name})
  const previous = councilSeriesSettings(p,council)
  saveCouncilSettings(p,sibling,identity.title,{...previous,subtitle:'(Acme CLI release reviews)'},{name,settings:previous})
  assert.deepEqual(councilSittings(p).map(sitting=>[sitting.name,sitting.subtitle]),[
    ['VCWG','Acme CLI release reviews'],['VCWG','Acme CLI release reviews'],
  ])
})

test('Council settings apply across sittings and each run keeps its instructions and discussion length',t=>{
  const {p,close,council,chair,architecture,security}=fixture()
  t.after(close)
  const sibling=openSession(p,council,'Issue review')
  const baseline={name:'Acme CLI',settings:councilSeriesSettings(p,council)}
  const settings={...baseline.settings,instructions:'Name the evidence from the checkout.',reportFocus:'Prefer a clear decision for the issue author.',rounds:0}
  saveCouncilSettings(p,sibling,'VCWG',settings,baseline)
  assert.deepEqual(p.rows("select distinct name from councils").map(row=>row.name),['VCWG'])
  const session=startAssessment(p,sibling,'Review the proposed CLI behavior.')
  assert.deepEqual(councilRunSettings(p,session),settings)
  const next={...settings,rounds:3,instructions:'Use newer guidance.'}
  saveCouncilSettings(p,council,'VCWG',next,{name:'VCWG',settings})
  assert.throws(()=>saveCouncilSettings(p,council,'Wrong',settings,baseline),/settings changed/)
  const assessor=p.one("select task from council_turns where session=? and member=?",session,architecture).task
  const prompt=councilContext(p,sibling,architecture,assessor)
  assert.match(prompt,/Name the evidence from the checkout/)
  assert.match(prompt,/Reuse before new services/)
  assert.doesNotMatch(prompt,/Use newer guidance|Prefer a clear decision/)
  for(const member of [architecture,security]){
    const task = p.one('select task from council_turns where session=? and member=?',session,member).task
    fileAssessment(p,task,{stance:'revise',summary:'Check delivery before releasing the change.',findings:[],risks:[],questions:[]})
  }
  p.run("update tasks set state='completed' where id in(select task from council_turns where session=?)",session)
  councilTick(p)
  assert.equal(p.rows('select * from council_debates where session=?',session).length,0)
  const report=p.one("select task from council_turns where session=? and kind='report'",session).task
  assert.match(councilContext(p,sibling,chair,report),/Prefer a clear decision for the issue author/)
  const later=openSession(p,sibling,'Follow-up')
  assert.deepEqual(councilRunSettings(p,startAssessment(p,later,'Review the next issue.')),next)
})

test('Council issue output uses the actual report verdict and reconciles a lost GitHub receipt without reposting',async t=>{
  const {p,close,dir,packs,council,chair,architecture}=fixture()
  t.after(close)
  const home=join(dir,'checkout'), repo='Example/Acme'
  mkdirSync(home)
  execFileSync('git',['init','-q',home])
  execFileSync('git',['-C',home,'remote','add','origin','https://github.com/'+repo+'.git'])
  saveWorkspace(p,'Acme CLI',resolveWorkspace({homebase:home},packs).settings)
  const issue='https://github.com/example/acme/issues/123'
  await assert.rejects(resolveCouncilIssue(p,{issue:'https://github.com/example/other/issues/123',mode:'post'}),/this Pack/)
  assert.equal(mayRun('member','councilIssueRun'),false)
  assert.equal(mayRun('member','councilIssuePost'),false)
  const output=await resolveCouncilIssue(p,{issue,mode:'draft'})
  const session=startAssessment(p,council,'Review issue #123.',{output,issueDocument:{name:'Issue #123',body:'Exact GitHub issue content.'}})
  assert.match(councilContext(p,council,architecture),/Issue #123/)
  prepareCouncilOutputs(p)
  assert.equal(p.one('select state from council_issue_outputs').state,'waiting')
  const task=p.one("select task from council_turns where session=? and member=?",session,architecture).task
  fileAssessment(p,task,{stance:'revise',summary:'Check delivery before releasing the change.',findings:[],risks:[],questions:[]})
  p.run("update tasks set state='completed' where id in(select task from council_turns where session=?)",session)
  councilTick(p)
  const report=p.one("select task from council_turns where session=? and kind='report'",session).task
  fileReport(p,report,{
    markdown:('## Recommendation\n\nWe should revise this until a receiving-side check proves delivery. '.repeat(5)).trim(),
    headline:'Hold the release until the receipt can be verified.',
    blockers:[{title:'Verify the receipt',unblock:'Run a receiving-side check.'}],
  })
  p.run("update tasks set state='completed' where id=?",report)
  councilTick(p)
  prepareCouncilOutputs(p)
  assert.equal(p.one('select state from council_issue_outputs').state,'ready')
  let published=0, comment:Record<string,unknown>|undefined
  const deliver:typeof repositoryIssueAction=(pack,args)=>repositoryIssueAction(pack,args,async repository=>{
    assert.equal(repository,'example/acme')
    return async (route,method,body)=>{
      if(route==='issues/123') return {number:123,html_url:issue,state:'open',comments:comment ? 1 : 0}
      if(route==='issues/123/comments' && method==='POST'){
        published++
        assert.match(body!.body,/Hold the release until the receipt can be verified/)
        assert.match(body!.body,/Run a receiving-side check/)
        comment={id:7,html_url:issue+'#issuecomment-7',body:body!.body}
        throw Error('Simulated lost response after delivery')
      }
      if(route.startsWith('issues/123/comments?') && comment) return [comment]
      throw Error('Unexpected mocked GitHub route '+route)
    }
  })
  await deliverCouncilIssue(p,deliver)
  assert.equal(published,0)
  queueCouncilIssuePost(p,session)
  await deliverCouncilIssue(p,deliver)
  assert.equal(p.one('select state from council_issue_outputs').state,'failed')
  queueCouncilIssuePost(p,session)
  await deliverCouncilIssue(p,deliver)
  assert.equal(published,1)
  assert.deepEqual({...p.one('select state,comment from council_issue_outputs')},{state:'posted',comment:issue+'#issuecomment-7'})
  assert.throws(()=>queueCouncilIssuePost(p,session),/no draft/)
})

for (const action of ['message', 'councilAssess']) {
  test(`${action} keeps the Council objective plain when the sender removed its preview`, async t => {
    const { p, council: thread, close } = fixture()
    t.after(close)
    const rt = {} as Parameters<typeof threadCommands>[0]
    const text = 'Evaluate https://example.com/ for us.'
    const session = action === 'message'
      ? await threadCommands(rt, p, action, { thread, text, key: uuid(), suppressLinkPreview: true })
      : await packCommands(rt, p, action, { thread, objective: text, suppressLinkPreview: true })
    const body = JSON.parse(p.one("select body from events where thread=? and author='owner' and kind='text' and json_extract(body,'$.councilSession')=?", thread, session).body)
    assert.equal(body.text, text)
    assert.equal(body.suppressLinkPreview, true)
  })
}
