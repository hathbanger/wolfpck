import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { forkRuntime } from './fixtures/headless.ts'
import { Pack } from '../runtime/store.ts'
import {
  conversationTasks,
  recordConversationDelivery,
  requestConversationCancellation,
  steerConversationWork,
  trackConversationWork,
} from '../runtime/conversation-work.ts'
import {
  acceptConversationMessage,
  FastConversation,
  retryConversationTurn,
  setConversationModel,
} from '../runtime/fast-conversation.ts'
import { Engine } from '../runtime/engine.ts'
import { attachFiles } from '../runtime/chat-uploads.ts'
import { captureAgentWorkspace } from '../runtime/agent-instructions.ts'
import { syncKeys, syncSeq } from '../runtime/sync-feed.ts'
import { conversationModes, setConversationMode } from '../runtime/conversation-profile.ts'
import { inspectionHandoff } from '../runtime/conversation-inspection.ts'
import { agentPrincipal, discover } from '../runtime/toolkit/host.ts'
import { startIssueBatch } from '../runtime/issue-batches.ts'
import { ownerReplyStyle } from '../runtime/prompts.ts'
import { copiedChatQuote, issueContextForTask } from '../runtime/issue-chat-context.ts'
import { requestsLibrarian } from '../runtime/consultation.ts'
import { slackConversation } from '../runtime/slack-dm.ts'
import { ownerReportPreference } from '../runtime/report-intent.ts'

const binding = {
  provider: 'ollama',
  model: 'fast-conversation-fixture',
} as const

test('direct chats keep background delegation and timed follow-ups with the lead', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-background-assignment-'))
  const pack = new Pack(dir, uuid(), 'Test Pack')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = pack.agent('Bolt', 'Lead coder', 'B', binding)
  pack.agent('Flint', 'Coder', 'F', binding)
  pack.agent('Stitch', 'Coder', 'S', binding)
  for (const text of [
    'Use a single team.consult call for this handoff. Ask Flint to verify test coverage. Add Stitch as a background specialist.',
    'Ask Flint to look at layout tests and Stitch to check build logs in parallel.',
    'Delegate one bounded background task. Ask Flint to inspect the layout tests.',
    'Ask Flint to inspect the layout tests, and check back here in 2 minutes with the result.',
    'Use team.consult in assign mode. Ask Flint to inspect the layout tests.',
    'Message one of ur teammates something nice.',
    'Could you ask any of your teammates to check the layout?',
    'Message someone on your team about the layout.',
  ]) {
    const result = acceptConversationMessage(pack, thread, uuid(), text, {})
    assert.equal(result.worker, true)
    assert.equal(pack.one('select input from tasks where id=? and thread=?', result.id, thread).input, text)
    assert.equal(pack.rows('select id from tasks where parent=?', result.id).length, 0)
  }
  const ordinary = acceptConversationMessage(pack, thread, uuid(), 'Ask Flint to inspect the layout tests.', {})
  assert.equal(ordinary.worker, true)
  assert.equal(pack.one('select a.name from tasks t join agents a on a.id=t.owner where t.id=? and t.parent is not null', ordinary.id).name, 'Flint')
  assert.throws(() => acceptConversationMessage(pack, thread, uuid(), 'Message Nobody about the layout.', {}), /Choose an agent from this Pack/)
})
test('a personal chat tracks a choice between named teammates without contacting either on send', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-choice-assignment-'))
  const pack = new Pack(dir, uuid(), 'Test Pack')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = pack.agent('Anvil', 'Lead', 'A', binding)
  const choices = [
    pack.agent('Aurora', 'Reviewer', 'A', binding),
    pack.agent('Ridge', 'Reviewer', 'R', binding),
  ].map(id => pack.one('select owner from threads where id=?', id).owner)
  const text = 'Anvil, ask Aurora or Ridge to independently review the synthetic chart for inconsistent marker names.'
  const key = uuid()
  const accepted = pack.tx(() => acceptConversationMessage(pack, thread, key, text, {}))
  assert.equal(accepted.worker, true)
  const received = pack.one("select body from events where task=? and thread=? and author='owner'", accepted.id, thread)
  assert.deepEqual(JSON.parse(received.body), { text, teammateAlternatives: choices, teammateChoiceReview: 'independently review the synthetic chart for inconsistent marker names.', requestKey: key })
  assert.equal(pack.one('select count(*) n from tasks where parent=?', accepted.id).n, 0)
  for (const compound of [
    'Assign Aurora to implement the fix. Ask Aurora or Ridge to review the chart. Assign Ridge to verify the build.',
    'Ask Aurora or Ridge to review the chart, then assign Aurora to implement the next step.',
  ]) {
    const work = pack.tx(() => acceptConversationMessage(pack, thread, uuid(), compound, {}))
    assert.equal(work.worker, true)
    const event = pack.one("select body from events where task=? and thread=? and author='owner'", work.id, thread)
    assert.equal(JSON.parse(event.body).teammateAlternatives, undefined)
    assert.equal(JSON.parse(event.body).teammateChoiceReview, undefined)
    assert.equal(pack.one('select owner from tasks where id=?', work.id).owner,
      pack.one('select owner from threads where id=?', thread).owner)
  }
  const quoted = pack.tx(() => acceptConversationMessage(pack, thread, uuid(), '“Ask Aurora or Ridge to review this” was an example.', {}))
  assert.equal(quoted.worker, false)
  for (const names of ['Aurora or Unknown', 'Unknown or Ridge', 'Unknown or Someone'])
    assert.throws(() => pack.tx(() => acceptConversationMessage(pack, thread, uuid(),
      `Ask ${names} to review the chart.`, {})), /Choose current, unambiguous teammates/)
  const namedQuestion = pack.tx(() => acceptConversationMessage(pack, thread, uuid(),
    'Ask Aurora whether Ridge’s chart labels are consistent.', {}))
  assert.equal(pack.one('select owner from tasks where id=?',namedQuestion.id).owner,choices[0])
})

const firstRequest = 'Investigate why the onboarding wizard resets.'

test('a quoted pronoun follow-up stays with the current agent, and named handoffs carry the send key', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-contextual-followup-'))
  const pack = new Pack(dir, uuid(), 'Test Pack')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = pack.agent('Dibs', 'Lead', 'D', binding)
  pack.agent('Flint', 'Coder', 'F', binding)
  const member = pack.one('select owner from threads where id=?', thread).owner
  const replyTo = pack.event(thread, null, member, 'text', { text: 'What should I ask the Librarian?' })
  const key = uuid()
  const result = pack.tx(() => acceptConversationMessage(pack, thread, key, 'Ask her how many run books we have', { replyTo }))
  assert.deepEqual(result, { id: key, worker: false })
  assert.equal(pack.one("select json_extract(body, '$.quote.id') id from events where id=?", key).id, replyTo)
  assert.equal(pack.one('select member from conversation_turns where id=?', key).member, member)
  const handoffKey = uuid()
  const handoff = pack.tx(() => acceptConversationMessage(pack, thread, handoffKey, 'Ask Flint about the layout tests.', {}))
  assert.equal(handoff.worker, true)
  assert.equal(pack.one("select id from events where thread=? and json_extract(body, '$.requestKey')=?", thread, handoffKey).id.length, 36)
})
test('visual Chrome requests enter the tool-capable task from a personal chat', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-visual-chrome-request-'))
  const pack = new Pack(dir, uuid(), 'Test Pack')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = pack.agent('Scout','Use Chrome','S',binding)
  for (const text of ['Use visual computer control in the local Chrome page and click Show.',
    'In Chrome, look up the issue.', 'Click the button with the mouse.', 'Call computer.chrome to observe.']) {
    const accepted = acceptConversationMessage(pack,thread,uuid(),text,{})
    assert.equal(accepted.worker,true,text)
  }
  assert.equal(acceptConversationMessage(pack,thread,uuid(),'What is visual computer use?',{}).worker,false)
})

test('direct browser and native window requests enter tracked work while quotations stay in chat', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-current-browser-page-'))
  const pack = new Pack(dir, uuid(), 'Test Pack')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = pack.agent('Scout','Use Chrome','S',binding)
  for (const text of [
    'Find the invoice in the open tab.',
    'Scroll down to the totals on this page.',
    'Hey, could you please find “invoice 42” in the open tab?',
    'Read this page and report its total.',
    'Find the invoice in the current Chrome tab.',
    'Use the native Mac window tool to show me what’s open in the frontmost app.',
    'Use native computer use to inspect the open window.',
    'Hey, could you please use the native Mac window tool to inspect the frontmost app?',
    'Use the Mac window pilot on the focused app.',
    'Check Calculator.',
    'Click “Save” in this Mac window.',
    'Take a screenshot of the frontmost app window.',
  ]) {
    const key = uuid()
    const accepted = acceptConversationMessage(pack,thread,key,text,{})
    assert.equal(accepted.worker,true,text)
    assert.equal(pack.one('select input from tasks where id=?',accepted.id).input,text)
    assert.equal(pack.one("select json_extract(body,'$.requestKey') key from events where task=? and author='owner'",accepted.id).key,key)
  }
  for (const text of [
    '“Find the invoice in the open tab.”',
    'Read “Scroll down to the totals on this page” as an example.',
    "What does 'Find the invoice in the open tab' mean?",
    '> Scroll down to the totals on this page.\nWhat does that mean?',
    'What is the difference between pages and tabs?',
    'How do I scroll on this page?',
    'Find the meaning of the current page shortcut.',
    'How do I use the native Mac window tool to inspect the open window?',
    '“Use the native Mac window tool to show me what’s open in the frontmost app.”',
    '> Use native computer use to inspect the open window.\nWhat does that mean?',
    'Use native computer use to browse for a restaurant.',
    'Read “Check Calculator” as an example.',
    '> Take a screenshot of this Mac window.\nWhat does that mean?',
  ]) {
    const accepted = acceptConversationMessage(pack,thread,uuid(),text,{})
    assert.equal(accepted.worker,false,text)
    assert.equal(pack.one('select state from conversation_turns where id=?',accepted.id).state,'queued')
  }
})

test('a built-in Librarian request enters tracked work in the originating personal chat', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-librarian-request-'))
  const pack = new Pack(dir, uuid(), 'Librarian ingress')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive:true, force:true }) })
  const thread = pack.agent('Scout','Support the owner','S',binding)
  const member = pack.one('select owner from threads where id=?',thread).owner
  const teammate = pack.agent('Librarian','A named teammate','L',binding)
  const librarianMember = pack.one('select owner from threads where id=?',teammate).owner
  const submit = (chat: string, text: string, key = uuid()) =>
    pack.tx(() => acceptConversationMessage(pack,chat,key,text,{}))
  const exact = 'chat w the librarian and lmk if she has anything we should prune'
  assert.ok(requestsLibrarian(exact))
  assert.ok(requestsLibrarian('Scout, could you ask the Librarian which runbooks are outdated?', 'Scout'))

  const key = uuid()
  const accepted = submit(thread,exact,key)
  assert.equal(accepted.worker,true)
  const task = pack.one('select thread,owner,parent,input,state from tasks where id=?',accepted.id)
  assert.deepEqual({...task},{thread,owner:member,parent:null,input:exact,state:'queued'})
  const origin = pack.one("select body from events where task=? and thread=? and author='owner'",accepted.id,thread)
  assert.deepEqual(JSON.parse(origin.body),{text:exact,requestKey:key})
  assert.equal(pack.one('select count(*) n from consultations').n,0)
  pack.run("update tasks set state='interrupted' where id=?",accepted.id)
  pack.tx(() => pack.retry(accepted.id))
  assert.equal(pack.one('select state from tasks where id=?',accepted.id).state,'queued')

  const named = submit(thread,'Ask Librarian about the cleanup checklist.')
  assert.equal(pack.one('select owner from tasks where id=?',named.id).owner,librarianMember)
  assert.throws(() => submit(thread,'Chat w Morgan about the cleanup checklist.'), /Choose an agent from this Pack/)
  assert.throws(() => submit(thread,'Chat w the librarian and Morgan about the cleanup checklist.'), /Choose an agent from this Pack/)
  for (const example of ['“'+exact+'”', 'For example:\n'+exact, 'What can the Librarian do?']) {
    assert.equal(requestsLibrarian(example),false,example)
    assert.equal(submit(thread,example).worker,false,example)
  }
  const external = 'Chat with the Librarian via Slack about stale docs.'
  assert.equal(requestsLibrarian(external),false)
  assert.throws(() => submit(thread,external), /Choose an agent from this Pack/)
  const slack = slackConversation(pack,'T123',thread)
  assert.throws(() => submit(slack,exact), /Choose an agent from this Pack/)
  const namedLibrary = 'Ask the Librarian ingress Librarian for the repo path and one sentence.'
  assert.ok(requestsLibrarian(namedLibrary,'Scout','Librarian ingress'))
  assert.equal(requestsLibrarian(namedLibrary,'Scout','Other Pack'),false)
  const ownerDM = pack.tx(()=>acceptConversationMessage(pack,slack,uuid(),namedLibrary,{connectedOwner:true,teamMessages:false}))
  assert.equal(ownerDM.worker,true)
  assert.equal(pack.one('select owner from tasks where id=?',ownerDM.id).owner,member)
  assert.equal(pack.one('select thread from tasks where id=?',ownerDM.id).thread,slack)

})

test('a quoted Grok Bot request keeps its desktop send key and uses the tool-capable turn', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-grok-bot-request-'))
  const pack = new Pack(dir, uuid(), 'Test Pack')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = pack.agent('Scout', 'Verify the desktop', 'S', binding)
  const member = pack.one('select owner from threads where id=?', thread).owner
  const replyTo = pack.event(thread, null, member, 'text', { text: 'Which app should I open?' })
  const key = uuid()
  const request = acceptConversationMessage(pack, thread, key, 'Open Grok Bot and view conversation details.', { replyTo })
  assert.equal(request.worker, true)
  const event = pack.one("select json_extract(body, '$.requestKey') key, json_extract(body, '$.quote.id') quote from events where task=? and author='owner'", request.id)
  assert.deepEqual({ ...event }, { key, quote: replyTo })
})

test('a selected group member owns the fast turn, its retry, promoted work, and uploads', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-addressed-group-'))
  const pack = new Pack(dir, uuid(), 'Test Pack')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const add = (name: string) => {
    const thread = pack.agent(name, 'Answer briefly', 'W', binding)
    return { thread, id: pack.one('select owner from threads where id=?', thread).owner as string }
  }
  const lead = add('Scout'), wolf = add('Rook Two'), outside = add('Outside')
  const thread = uuid()
  pack.run('insert into threads(id,owner,binding) values(?,?,?)', thread, lead.id, JSON.stringify(binding))
  pack.run('insert into groups values(?,?)', thread, JSON.stringify([lead.id, wolf.id]))
  const text = 'Could you check the notes?'
  const recipient = { groupRecipient: wolf.id }
  const accept = (target: string, options = recipient) =>
    pack.tx(() => acceptConversationMessage(pack, target, uuid(), text, options))
  assert.throws(() => accept(thread, { groupRecipient: outside.id }), /Choose a member of this group/)
  assert.throws(() => accept(lead.thread), /Choose a member of this group/)
  assert.equal(pack.rows('select id from roots').length, 0)
  const { id, worker } = accept(thread)
  assert.equal(worker, false)
  assert.equal(pack.one('select member from conversation_turns where id=?', id).member, wolf.id)
  pack.run("update conversation_turns set state='stopped' where id=?", id)
  assert.ok(retryConversationTurn(pack, id, thread))
  const chat = new FastConversation(new Set([pack]), async () => { throw Error('Unexpected broker call') }, () => {}, async () => ({
    text: JSON.stringify({ action: 'work', text: 'I’ll check the notes.' }),
  }))
  chat.tick()
  await until(async () => pack.one('select state from conversation_turns where id=?', id).state === 'completed')
  const owner = pack.one("select task, json_extract(body, '$.groupRecipient') destination from events where id=?", id)
  assert.equal(owner.destination, wolf.id)
  assert.equal(pack.one('select owner from tasks where id=?', owner.task).owner, wolf.id)
  assert.equal(pack.rows("select 1 from events where thread=? and author='owner' and kind='text'",thread).length, 1)
  const upload = { thread, key: uuid(), send: true, ...recipient,
    files: [{ name: 'notes.txt', bytes: Buffer.from('A note').toString('base64') }] }
  assert.equal(attachFiles(pack, upload), upload.key)
  assert.equal(attachFiles(pack, upload), upload.key)
  assert.throws(() => attachFiles(pack, { ...upload, groupRecipient: lead.id }), /already used/)
  const file = pack.one("select t.owner, json_extract(e.body, '$.groupRecipient') destination from events e join tasks t on e.task=t.id where e.id=?", upload.key)
  assert.deepEqual([file.owner, file.destination], [wolf.id, wolf.id])
})

const nextRequest = 'Prepare a migration for the confirmation screen.'

test('ordinary group check-ins start tracked work while directed questions stay with one wolf', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-group-check-in-'))
  const p = new Pack(dir, uuid(), 'Wolfpack')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const personal = p.agent('Summit', 'Lead', 'S', binding)
  const other = p.agent('Kestrel', 'iOS', 'K', binding)
  const summit = p.one('select owner from threads where id=?', personal).owner
  const kestrel = p.one('select owner from threads where id=?', other).owner
  const room = uuid()
  p.run('insert into threads(id,owner,binding) values(?,?,?)', room, summit, JSON.stringify(binding))
  p.run('insert into groups values(?,?)', room, JSON.stringify([summit, kestrel]))
  const send = (thread: string, text: string, args = {}) =>
    p.tx(() => acceptConversationMessage(p, thread, uuid(), text, args))

  for (const text of ['How we doing?', 'How we doing fellas', 'Hey team, how are we doing?']) {
    const result = send(room, text)
    assert.equal(result.worker, true)
    assert.equal(p.one("select json_extract(body,'$.groupCheckIn') checkIn from events where task=?", result.id).checkIn, 1)
  }
  assert.equal(send(personal, 'How we doing?').worker, false)
  assert.equal(send(room, '@Kestrel How we doing?').worker, false)
  assert.equal(send(room, 'How we doing?', { groupRecipient: kestrel }).worker, false)
  const replyTo = p.event(room, null, summit, 'text', { text: 'I tested this earlier.' })
  assert.equal(send(room, 'How we doing?', { replyTo }).worker, false)
  assert.equal(send(room, 'How we doing on merging the release?').worker, false)
})

const rules = 'Do you know which task you are working on?'
const followup = 'Keep the onboarding wizard investigation to diagnosis. Check the sixth answer.'

test('a chat follow-up creates separate work while a GitHub backlog keeps polling', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-backlog-followup-'))
  const p = new Pack(dir, uuid(), 'Wolfpack')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Tally', 'Triage', 'T', binding)
  const bolt = p.agent('Bolt', 'Builder', 'B', binding)
  const request = 'Close all open GitHub issues one at a time with Bolt. Open PRs against main and merge them.'
  const batch = p.tx(() => acceptConversationMessage(p, thread, uuid(), '/goal ' + request, {}))
  trackConversationWork(p, thread, batch.id, '/goal ' + request)
  const repo = 'org/wolfpack'
  await startIssueBatch(p, p.tx(() => p.claim())!, new AbortController().signal, async () => ({
    repository: repo,
    configuredRepository: repo,
    issues: [{ url: 'https://github.com/' + repo + '/issues/1', title: 'Issue 1', state: 'OPEN', triage: { assignees: 1, closingPRs: 0 } }],
    total: 1,
    next: null,
  }))
  const note = 'Use the new native test results to review the open PR.'
  const turn = p.tx(() => acceptConversationMessage(p, thread, uuid(), note, {}))
  const chat = new FastConversation(new Set([p]), async () => { throw Error('Unexpected broker call') }, () => {}, async () => ({
    text: JSON.stringify({ action: 'steer', task: batch.id }),
  }))
  chat.tick()
  await until(async () => p.one('select state from conversation_turns where id=?', turn.id).state === 'completed')
  assert.equal(p.one('select state from tasks where id=?', batch.id).state, 'waiting_for_teammate')
  assert.equal(p.one('select revision from conversation_work where task=?', batch.id).revision, 1)
  const followup = p.one('select state,root from tasks where thread=? and input=?', thread, note)
  assert.equal(followup.state, 'queued')
  p.cancel(followup.root)
  const lead = p.one('select root from tasks where id=?', batch.id)
  const builder = p.one('select owner from threads where id=?', bolt)
  p.task(lead.root, builder.owner, bolt, 'Inspect the existing PR.', 'completed', batch.id)
  p.tx(() => steerConversationWork(p, thread, batch.id, 'Use the reviewed patch for the build.'))
  p.tx(() => p.retry(batch.id))
  const resumed = p.tx(() => p.claim())!
  assert.match(resumed.input, /Use the reviewed patch for the build/)
  assert.equal(await startIssueBatch(p, resumed, new AbortController().signal), true)
  assert.equal(p.one('select state from tasks where id=?', batch.id).state, 'waiting_for_teammate')
})

test('a follow-up explains an interrupted task in the chat that requested the retry', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-chat-retry-'))
  const pack = new Pack(dir, uuid(), 'Fixture Pack')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('Kestrel','Engineer','K',binding)
  const {id:task} = pack.tx(() => acceptConversationMessage(pack,thread,uuid(),'/goal Verify the earlier terminal handoff.',{}))
  trackConversationWork(pack,thread,task,'Verify the earlier terminal handoff.')
  const prior = pack.tx(() => pack.claim())!
  assert.equal(prior.id,task)
  pack.tx(() => pack.finish(prior,'waiting_for_input'))
  pack.run(`insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence)
    values(?,'agent',?,'fixture',?,?,?,'computer.terminal','terminal','{}',?,?,'unknown','{}')`,
  uuid(),prior.owner,thread,uuid(),prior.root,Date.now(),Date.now())
  const {id:retry} = pack.tx(() => acceptConversationMessage(pack,thread,uuid(),'Try again.',{}))
  const chat = new FastConversation(new Set([pack]),async () => { throw Error('Unexpected broker call') },() => {},async () => ({
    text:JSON.stringify({action:'steer',task}),
  }))
  chat.tick()
  await until(async () => pack.one('select state from conversation_turns where id=?',retry).state === 'completed')

  const work = conversationTasks(pack,thread).find(row => row.id===task)!
  assert.equal(work.state,'interrupted')
  assert.equal(work.canRetry,0)
  assert.equal(work.revision,2)
  assert.equal(work.appliedRevision,1)
  const notices = pack.rows("select author,body from events where task=? and json_extract(body,'$.conversationTurn')=?",task,retry)
  assert.equal(notices.length,1)
  assert.equal(notices[0].author,prior.owner)
  assert.match(JSON.parse(notices[0].body).text,/saved your update.*earlier action has no confirmed result/)
})

test('a follow-up routed into open work records the task it steered, once', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-follow-up-task-'))
  const pack = new Pack(dir, uuid(), 'Fixture Pack')
  t.after(() => { pack.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = pack.agent('Kestrel','Engineer','K',binding)
  const {id:task} = pack.tx(() => acceptConversationMessage(pack,thread,uuid(),'/goal Move the icons into the header.',{}))
  trackConversationWork(pack,thread,task,'Move the icons into the header.')
  const {id:followUp} = pack.tx(() => acceptConversationMessage(pack,thread,uuid(),'Also keep them 16px.',{}))
  assert.equal(pack.one('select task from events where id=?',followUp).task,null)
  const chat = new FastConversation(new Set([pack]),async () => { throw Error('Unexpected broker call') },() => {},async () => ({
    text:JSON.stringify({action:'steer',task}),
  }))
  chat.tick()
  await until(async () => pack.one('select state from conversation_turns where id=?',followUp).state === 'completed')
  const body = () => JSON.parse(pack.one('select body from events where id=?',followUp).body)
  assert.equal(body().steeredTask,task)
  assert.equal(body().text,'Also keep them 16px.')
  pack.tx(() => steerConversationWork(pack,thread,task,'Also keep them 16px.',followUp))
  assert.equal(conversationTasks(pack,thread).find(row => row.id===task)!.revision,2)
  assert.equal(body().steeredTask,task)

  const added = pack.event(thread,task,'owner','text',{text:'Use the brand blue.'})
  pack.tx(() => steerConversationWork(pack,thread,task,'Use the brand blue.',added))
  assert.equal(JSON.parse(pack.one('select body from events where id=?',added).body).steeredTask,undefined)
})

test('owner chat pauses descendants while an in-flight receipt settles and resumes after restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-chat-pause-'))
  const packId = uuid()
  let pack = new Pack(dir, packId, 'Fixture Pack')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = pack.agent('Kestrel', 'Engineer', 'K', binding)
  const title = 'Verify the rollout'
  const { id: task } = pack.tx(() => acceptConversationMessage(pack, thread, uuid(), '/goal ' + title, {}))
  trackConversationWork(pack, thread, task, title)
  const lead = pack.tx(() => pack.claim())!
  const child = (name: string) => {
    const childThread = pack.agent(name, 'Engineer', name[0], binding)
    const { id } = pack.tx(() => acceptConversationMessage(pack, childThread, uuid(), '/goal Check deployment.', {}))
    pack.run('update tasks set parent=?,root=?,depth=1 where id=?', task, lead.root, id)
    return id
  }
  const running = child('Running')
  const held = child('Held')
  const attempt = pack.tx(() => pack.claim([task]))!
  assert.equal(attempt.id, running)
  const token = uuid()
  pack.tx(() => {
    pack.waitForTaskEvent(held, token)
    pack.setTaskPaused(held, true)
  })
  // The receiving side can settle an already-issued operation even after the
  // worker attempt that issued it has lost authority to publish a result.
  const operation = 'x-dm/' + 'a'.repeat(64)
  let settle!: () => void
  const receipt = new Promise<void>(resolve => { settle = resolve }).then(() => pack.tx(() => {
    recordConversationDelivery(pack, running, operation, 'verified', 'Destination confirmed delivery.')
    return pack.continueTaskFromEvent(held, token, 'Delivery confirmed')
  }))
  const stopped: string[] = []
  async function send(text: string, action: 'pause' | 'resume') {
    const chat = new FastConversation(new Set([pack]), async () => { throw Error('Unexpected broker call') },
      () => assert.fail('Pause/resume must not cancel the root'), async (_p, _turn, _binding, system, prompt) => {
        assert.match(system, /"action":"pause"/)
        assert.match(prompt, action === 'resume' ? /"paused":true/ : /"paused":false/)
        return { text: JSON.stringify({ action, task }) }
      }, undefined, (_p, ids) => stopped.push(...ids))
    const { id } = pack.tx(() => acceptConversationMessage(pack, thread, uuid(), text, {}))
    chat.tick()
    await until(async () => pack.one('select state from conversation_turns where id=?', id).state === 'completed')
    const reply = pack.one(`select json_extract(body,'$.text') text from events
      where task=? and json_extract(body,'$.conversationTurn')=?`, task, id)
    return reply.text
  }
  assert.match(await send('Pause Verify the rollout for now.', 'pause'), /Paused.*and its descendants/)
  assert.deepEqual(stopped.toSorted(), [task, running].toSorted())
  assert.throws(() => pack.guard(attempt), /Run stopped/)
  assert.equal(pack.tx(() => pack.claim()), undefined)
  settle()
  const event = await receipt
  assert.equal(pack.tx(() => pack.claim()), undefined)
  pack.db.close()
  pack = new Pack(dir, packId)
  assert.equal(pack.one('select state from conversation_delivery_status where task=? and operation=?', running, operation).state, 'verified')
  assert.equal(pack.tx(() => pack.continueTaskFromEvent(held, token, 'Delivery confirmed')), event)
  assert.equal(pack.tx(() => pack.claim()), undefined)
  assert.match(await send('Resume Verify the rollout.', 'resume'), /Released the pause/)
  const resumed = pack.tx(() => pack.claim())!
  const resumedChild = pack.tx(() => pack.claim([task]))!
  assert.equal(resumed.id, task)
  assert.equal(resumedChild.id, running)
  assert.equal(resumedChild.root, attempt.root)
  assert.throws(() => pack.guard(attempt), /Run stopped/)
  assert.equal(pack.tx(() => pack.claim([task, running])), undefined)
  assert.equal(pack.one('select count(*) n from events where id=?', event).n, 1)
})

async function until<T>(check: () => Promise<T | false | undefined>) {
  const end = Date.now() + 9000
  while (Date.now() < end) {
    const result = await check()
    if (result) return result
    await delay(45)
  }
  throw Error('Expected state did not arrive')
}
function workerReply(text: string) {
  const chunk = (delta: object, finish_reason: string | null) =>
    'data: ' +
    JSON.stringify({
      id: uuid(),
      object: 'chat.completion.chunk',
      created: 1,
      model: binding.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) +
    '\n\n'
  return {
    type: 'text/event-stream',
    content:
      chunk({ role: 'assistant', content: text }, null) +
      chunk({}, 'stop') +
      'data: [DONE]\n\n',
  }
}

test('tracked work makes room in long chats for the instruction, selected reply, and task evidence', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-history-budget-'))
  const p = new Pack(dir, uuid(), 'History budget')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Anvil', 'Review the fixture', 'A', binding)
  const member = p.one('select owner from threads where id=?',thread).owner
  for (let index = 0; index < 12; index++) {
    p.event(thread,null,member,'text',{
      text: 'Older optional result '+index+' '+('quoted "🦊" \\ value '.repeat(190)),
    })
  }
  const selected = p.event(thread,null,member,'text',{text:'Selected reply evidence OrchidAmber'})
  p.event(thread,null,member,'text',{text:'Recent short context CedarBlue'})
  p.event(thread,null,member,'text',{text:'Oversized optional output '+('例 '.repeat(12000))})
  const request = 'Complete the original handoff using the selected reply.'
  const taskId = p.message(thread,request,true,undefined,false,undefined,selected)
  const task = p.tx(()=>p.claim())!
  assert.equal(task.id,taskId)
  const card = p.card(task,'input',{question:'Which review should run?'})
  p.run("update cards set state='submitted',answer=? where id=?",JSON.stringify({answer:'Review Indigo'}),card)
  const receipt = uuid()
  p.run("insert into operations values(?,?,'note.create','{}','completed')",receipt,taskId)

  let observed = ''
  const engine = new Engine(new Set([p]),async (operation,args)=>{
    assert.equal(operation,'provider')
    observed = JSON.parse(args.body).messages.filter((message: {role:string})=>message.role!=='system')
      .map((message: { content: string | {text?:string}[] })=>typeof message.content==='string'
        ? message.content : message.content.map(block=>block.text??'').join('\n')).join('\n')
    return workerReply('Original handoff completed.')
  })
  await engine.run(p,task,new AbortController())
  assert.equal(p.one('select state from tasks where id=?',taskId).state,'completed')
  assert.equal(p.one('select count(*) n from segments where task=?',taskId).n,1)
  assert.match(observed,/Complete the original handoff/)
  assert.match(observed,/Selected reply evidence OrchidAmber/)
  assert.match(observed,/Recent short context CedarBlue/)
  assert.match(observed,/Review Indigo/)
  assert.ok(observed.includes(receipt),observed.slice(0,1000))
  assert.doesNotMatch(observed,/Oversized optional output/)
  assert.ok(Buffer.byteLength(observed)<=32_000)
})

test('managed PR reviews use task-local provider history and preserve the direct chat session', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-pr-job-context-'))
  const p = new Pack(dir, uuid(), 'PR review sessions')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Tally', 'Reviewer', 'T', binding)
  const member = p.one('select owner from threads where id=?',thread).owner
  const requests: string[] = []
  const engine = new Engine(new Set([p]), async (operation,args) => {
    assert.equal(operation,'provider')
    requests.push(JSON.stringify(args.body))
    assert.ok(requests.at(-1)?.includes(ownerReplyStyle))
    return workerReply('Fixture result '+requests.length)
  })
  const run = async (task: string) => {
    const claimed = p.tx(()=>p.claim())!
    assert.equal(claimed.id,task)
    await engine.run(p,claimed,new AbortController())
    assert.equal(p.one('select state from tasks where id=?',task).state,'completed')
    return p.one('select file,manifest from segments where task=? order by rowid desc limit 1',task)
  }
  const direct = await run(p.message(thread,'A private direct-chat topic, HarborOrchid.'))
  const chatFile = p.one('select file from threads where id=?',thread).file
  assert.ok(chatFile)
  assert.equal(chatFile,direct.file)

  const batch = p.message(thread,'Verify outstanding pull requests.')
  p.run("update tasks set state='waiting_for_teammate' where id=?",batch)
  p.run("insert into issue_batches values(?,?,?,'closed','main',?,null)",batch,'','example/fixture',Date.now())
  p.run('insert into serial_issue_batches values(?,?)',batch,member)
  const check = (number: number, head: string, marker: string, legacy = false) => p.tx(()=>{
    const root = uuid(), watch = uuid()
    const url = 'https://github.com/example/fixture/pull/'+number
    const input = 'Verify the assigned revision '+head+' for '+marker+'.'
    p.run('insert into roots(id,objective) values(?,?)',root,input)
    const task = p.task(root,member,thread,input)
    p.run(`insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,?,?,'[]',?,'watching',0,0)`,watch,member,thread,'example/fixture',number,url,JSON.stringify({head}))
    const consent = uuid()
    p.run("insert into watch_merge(watch,consent,base,detail) values(?,?,'main','Checking')",watch,consent)
    p.run('insert into serial_issue_batch_watches values(?,?,?)',batch,watch,consent)
    p.run("insert into issue_batch_reviews(watch,head,phase,task) values(?,?,'triage',?)",watch,head,task)
    if (!legacy) p.run('insert into issue_batch_review_scopes values(?,?,null)',task,consent)
    return task
  })
  const first = check(17,'a'.repeat(40),'OrchardCheck',true)
  const second = check(18,'b'.repeat(40),'MarshCheck')
  const firstRun = await run(first)
  const secondRun = await run(second)
  assert.equal(JSON.parse(firstRun.manifest).prJob,true)
  assert.equal(JSON.parse(secondRun.manifest).prJob,true)
  assert.ok(firstRun.file.includes(first))
  assert.ok(secondRun.file.includes(second))
  assert.equal(p.one('select file from threads where id=?',thread).file,chatFile)
  assert.match(requests[1],/OrchardCheck/)
  assert.doesNotMatch(requests[1],/HarborOrchid|MarshCheck/)
  assert.match(requests[2],/MarshCheck/)
  assert.doesNotMatch(requests[2],/HarborOrchid|OrchardCheck|Fixture result 2/)
})

test('an explicit named teammate draft uses the tracked account route without delivery', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-draft-route-'))
  const p = new Pack(dir, uuid(), 'Teammate drafts')
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const account = { provider: 'codex-account', model: 'fixture' } as const
  const thread = p.agent('Tim', 'Project lead', 'T', account)
  p.agent('Jim', 'Designer', 'J', account)
  const request = 'Draft a short question for Jim about studio colors so I can review it before sending.'
  const draft = p.tx(() => acceptConversationMessage(p, thread, uuid(), request, {}))
  assert.equal(draft.worker, true)
  assert.equal(p.one('select input from tasks where id=?', draft.id).input, request)
  assert.equal(p.one('select count(*) n from outbox').n, 0)

  const unmatched = p.tx(() => acceptConversationMessage(
    p, thread, uuid(), 'Draft a question for a vendor so I can review it before sending.', {},
  ))
  assert.equal(unmatched.worker, false)
})

test('a personal standing instruction is remembered before the model replies', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-standing-instruction-'))
  const p = new Pack(dir, uuid(), 'Standing instruction')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Jim', 'Designer', 'J', binding)
  const member = p.one('select owner from threads where id=?',thread).owner
  const rule = 'If someone asks for a product name, use Lobster Atlas as the working name'
  const result = acceptConversationMessage(p, thread, uuid(), 'Private scratch: do not relay this. '+rule+'.', {})

  assert.equal(result.worker, true)
  assert.deepEqual(p.guidance(member, 'Could you suggest a product name?'),[rule])
  const saved = p.one(`select e.task,e.thread from teammate_preferences t join events e on e.id=t.source
    where t.member=? and t.topic='a product name'`, member)
  assert.equal(saved.task,result.id)
  assert.equal(saved.thread,thread)
})

test('Desktop/Rex service accepts independent turns, fences stale results and cancels active work', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-conversation-test-'))
  const id = uuid(),
    anotherPack = uuid()
  const support = new Pack(dir, anotherPack, 'Background work fixture')
  support.run('update pack set paused=1')
  for (const name of ['Cedar', 'Ember', 'Mica']) {
    const chat = support.agent(name, 'Release work', 'S', binding)
    support.message(chat, 'Check the smoke-test summary for ' + name)
  }
  support.db.close()
  const p = new Pack(dir, id, 'Fast conversation fixture')
  const thread = p.agent(
    'Scout',
    'Product investigator',
    'S',
    binding,
    'private Scout preference',
  )
  const other = p.agent(
    'Rivet',
    'Release engineer',
    'R',
    binding,
    'private Rivet preference',
  )
  const scout = p.one('select owner from threads where id=?', thread).owner
  const rivet = p.one('select owner from threads where id=?', other).owner
  p.db.close()

  const workers: Array<{ request: string; reply: (text: string) => void }> = []
  const foreground: Array<{ member: string; prompt: any; tools: unknown }> = []
  let outage = false
  let heldReply = false
  const runtime = forkRuntime(dir, {
    provider(args, reply) {
      const req = JSON.parse(args.body)
      if (req.stream === false) {
        const prompt = JSON.parse(req.messages.at(-1).content)
        foreground.push({
          member: args.member,
          prompt,
          tools: req.tools,
        })
        if (prompt.request === 'Hello from the stop fixture') {
          heldReply = true
          return
        }
        const tasks = prompt.tasks
        const result =
          prompt.request === followup
            ? { action: 'steer', task: tasks.find((work: any) => work.title === firstRequest)?.id }
            : prompt.request === firstRequest || prompt.request === nextRequest
            ? { action: 'work' }
            : prompt.request === rules
              ? {
                  action: 'reply',
                  text: 'The onboarding investigation is running.',
                }
              : {
                  action: 'reply',
                  text: tasks.length
                    ? 'Hello from our shared chat.'
                    : 'Hello, I’m ready.',
                }
        if (outage)
          reply({
            error: 'Fixture provider unavailable',
          })
        else
          reply({
            result: {
              type: 'application/json',
              content: JSON.stringify({
                choices: [{ message: { content: JSON.stringify(result) } }],
                usage: { prompt_tokens: 100, completion_tokens: 10 },
              }),
            },
          })
      } else {
        workers.push({
          request: JSON.stringify(req),
          reply: (text) =>
            reply({ result: workerReply(text) }),
        })
      }
    },
  }, {
    env: {
      WOLFPACK_FAST_CONVERSATION: '1',
      WOLFPACK_CONVERSATION_MODEL: binding.model,
    },
  })
  t.after(async () => {
    await runtime.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await runtime.ready
  const call = (action: string, args: Record<string, unknown> = {}) =>
    runtime.call(action, { pack: id, ...args })
  const snapshot = () => call('snapshot')
  const send = (text: string, key = uuid(), channel = thread) =>
    call('message', { thread: channel, key, text })

  const key = uuid()
  assert.equal(await send(firstRequest, key), await send(firstRequest, key))
  await until(async () => workers[0])
  const start = await snapshot()
  assert.equal(start.conversationWork.length, 1)
  const task = start.conversationWork[0].id
  assert.equal(start.conversationWork[0].state, 'running')
  assert.match(
    workers[0].request,
    /Investigate why the onboarding wizard resets/,
  )

  await send(rules)
  const responsive = await until(async () => {
    const view = await snapshot()
    return (
      view.events.some(
        (e: any) => e.body.text === 'The onboarding investigation is running.',
      ) && view
    )
  })
  assert.equal(responsive.conversationWork[0].state, 'running')
  assert.equal(workers.length, 1)
  assert.equal(foreground[1].member, scout)
  assert.equal(foreground[1].prompt.tasks[0].state, 'running')
  assert.equal(foreground[1].tools, undefined)

  await send(nextRequest)
  const queued = await until(async () =>
    (await snapshot()).conversationWork.find(
      (work: any) => work.title === nextRequest && work.state === 'queued',
    ),
  )
  assert.equal(workers.length, 1)
  await assert.rejects(
    call('conversationSteer', {
      thread: other,
      id: task,
      text: 'Wrong thread',
    }),
  )
  const queuedInstruction = 'Include the timeout count in the second report.'
  assert.equal(await call('conversationSteer', { thread, id: queued.id, text: queuedInstruction }), true)
  const queuedRevision = await snapshot()
  assert.equal(queuedRevision.conversationWork.find((work: any) => work.id === queued.id).revision, 2)
  assert.equal(queuedRevision.conversationWork.find((work: any) => work.id === task).revision, 1)
  assert.equal(queuedRevision.events.filter((event: any) => event.task === queued.id && event.body.text === queuedInstruction).length, 1)
  await send(followup)
  const steering = await until(async () =>
    (await snapshot()).conversationWork.find(
      (work: any) => work.id === task && work.revision === 2,
    ),
  )
  assert.equal(steering.appliedRevision, 1)
  const updated = await snapshot()
  assert.equal(updated.conversationWork.length, 2)
  assert.ok(!updated.events.some((event: any) => event.body.text?.startsWith('Saved the updated instructions')))
  workers[0].reply('Obsolete result that must never appear in chat.')
  await until(async () => workers[1])
  assert.match(
    workers[1].request,
    /Keep the onboarding wizard investigation to diagnosis. Check the sixth answer/,
  )
  workers[1].reply(
    'Verified origin of the sixth-answer reset. No changes made.',
  )
  await until(async () => workers[2])
  assert.ok(workers[2].request.includes(queuedInstruction))
  const finished = await snapshot()
  assert.equal(
    finished.conversationWork.find((work: any) => work.id === task).state,
    'completed',
  )
  assert.equal(
    finished.events.filter(
      (event: any) =>
        event.body.text ===
        'Verified origin of the sixth-answer reset. No changes made.',
    ).length,
    1,
  )
  assert.equal(
    finished.events.some((event: any) =>
      event.body.text?.includes('Obsolete result'),
    ),
    false,
  )

  outage = true
  await send('Hello under outage', uuid(), other)
  const failed = await until(async () =>
    (await snapshot()).conversationTurns.find(
      (turn: any) => turn.member === rivet && turn.state === 'failed',
    ),
  )
  assert.equal(failed.thread, other)
  const failedRequest = 'Hello under outage'
  outage = false
  assert.equal(await call('conversationRetry', { thread: other, id: failed.id }), true)
  assert.equal(await call('conversationRetry', { thread: other, id: failed.id }), false)
  const retried = await until(async () => {
    const view = await snapshot()
    return view.conversationTurns.some((turn: any) => turn.id === failed.id && turn.state === 'completed') && view
  })
  assert.equal(retried.events.filter((event: any) => event.thread === other && event.body.text === failedRequest).length, 1)
  assert.equal(retried.events.filter((event: any) => event.kind === 'text' && event.body.conversationTurn === failed.id).length, 1)
  assert.equal(retried.conversationWork.some((work: any) => work.origin === failed.id), false)
  await send('Hello from the stop fixture', uuid(), other)
  await until(async () => heldReply)
  const activeReply = (await snapshot()).conversationTurns.find((turn: any) => turn.thread === other && turn.state === 'running')
  assert.ok(activeReply)
  assert.equal(await call('conversationStop', { thread: other, id: activeReply.id, attempt: activeReply.queued + 1 }), false)
  assert.equal((await snapshot()).conversationTurns.find((turn: any) => turn.id === activeReply.id).state, 'running')
  assert.equal(await call('conversationStop', { thread: other, id: activeReply.id, attempt: activeReply.queued }), true)
  assert.equal((await snapshot()).conversationTurns.find((turn: any) => turn.id === activeReply.id).state, 'stopped')

  const activeTask = (await snapshot()).tasks.find((task: any) => task.id === queued.id)
  assert.ok(activeTask)
  assert.equal(await call('conversationCancel', { thread, id: queued.id, attempt: activeTask.epoch + 1 }), false)
  assert.equal((await snapshot()).tasks.find((task: any) => task.id === queued.id).state, 'running')
  assert.equal(await call('conversationCancel', { thread, id: queued.id, attempt: activeTask.epoch }), true)
  const stopping = (await snapshot()).conversationWork.find(
    (work: any) => work.id === queued.id,
  )
  assert(['cancelling', 'cancelled'].includes(stopping.state))
  workers[2].reply('This result was generated after cancellation.')
  const cancelled = await until(async () => {
    const view = await snapshot()
    return (
      view.conversationWork.find((work: any) => work.id === queued.id).state ===
        'cancelled' && view
    )
  })
  assert.equal(
    cancelled.events.some(
      (e: any) =>
        e.body.text === 'This result was generated after cancellation.',
    ),
    false,
  )

  outage = false
  const newThread = await call('agent', {
    name: 'Pine',
    role: 'Product designer',
    avatar: 'P',
    binding,
  })
  const pine = (await snapshot()).threads.find(
    (row: any) => row.id === newThread,
  ).owner
  const group = await call('group', { members: [scout, pine] })
  const beforeGroup = foreground.length
  await send('@Pine Good morning', uuid(), group)
  await until(async () => foreground[beforeGroup])
  assert.equal(foreground[beforeGroup].member, pine)
  assert.equal(foreground[beforeGroup].prompt.relevantPrivateNotes, '')
  await until(async () =>
    (await snapshot()).events.some(
      (event: any) => event.thread === group && event.author === pine,
    ),
  )
  assert.equal(foreground.length, beforeGroup + 1)

  await call('pause', { pack: anotherPack, paused: false })
  await send(firstRequest, uuid(), newThread)
  await until(async () => workers.length >= 7)
  const duringLoad = await snapshot()
  const current = duringLoad.conversationWork.find(
    (row: any) => row.thread === newThread,
  )
  assert.equal(current.state, 'running')
  const startChat = Date.now()
  await send(rules, uuid(), newThread)
  await until(async () =>
    (await snapshot()).events.some(
      (event: any) =>
        event.thread === newThread &&
        event.body.text === 'The onboarding investigation is running.',
    ),
  )
  assert.equal(workers.length, 7)
  t.diagnostic(
    'Useful fixture response with four active workers: ' +
      (Date.now() - startChat) +
      ' ms',
  )
  const updates = await call('conversationState', { thread })
  assert(
    updates.events.some(
      (event: any) =>
        event.kind === 'steering_applied' &&
        event.revision === 2 &&
        event.attemptId,
    ),
  )
  for (const worker of workers.slice(3)) worker.reply('Smoke test complete.')
  await until(
    async () =>
      (await snapshot()).conversationWork.find(
        (row: any) => row.id === current.id,
      )?.state === 'completed',
  )

  const assignment = 'Hey, could you review https://github.com/example/project/pull/214 at the current head?'
  const advice = 'How should we review PR #214?'
  const assignmentKey = uuid()
  const foregroundBefore = foreground.length
  const workerBefore = workers.length
  const assignmentTask = await send(assignment, assignmentKey, newThread)
  assert.equal(await send(assignment, assignmentKey, newThread), assignmentTask)
  await until(async () => workers[workerBefore])
  assert.equal(foreground.length, foregroundBefore)
  assert.match(workers[workerBefore].request, /could you review https:\/\/github\.com\/example\/project\/pull\/214/)
  const assignmentView = await snapshot()
  assert.equal(assignmentView.conversationWork.filter((work: any) => work.id === assignmentTask).length, 1)
  assert.equal(assignmentView.events.filter((event: any) => event.author === 'owner' && event.body.text === assignment).length, 1)
  const adviceTurn = await send(advice, uuid(), newThread)
  await until(async () => (await snapshot()).conversationTurns.find(
    (turn: any) => turn.id === adviceTurn && turn.state === 'completed',
  ))
  assert.equal(foreground.length, foregroundBefore + 1)
  assert.equal(workers.length, workerBefore + 1)
  workers[workerBefore].reply('Verified the requested PR head.')

  await runtime.close()
  const reopened = new Pack(dir, id)
  try {
    const work = conversationTasks(reopened, thread)
    assert.equal(work.find((row) => row.id === task)?.state, 'completed')
    assert.equal(work.find((row) => row.id === queued.id)?.state, 'cancelled')
    assert.equal(
      reopened.one(
        "select count(*) n from conversation_work_events where task=? and kind='late_result'",
        task,
      ).n,
      1,
    )
    assert.equal(
      reopened.one(
        "select count(*) n from conversation_work_events where task=? and kind='completed'",
        task,
      ).n,
      1,
    )
  } finally {
    reopened.db.close()
  }
})

test('a timed-out fast model leaves its own allowance for the fallback and records both attempts', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-fallback-proof-'))
  const p = new Pack(dir, uuid())
  const thread = p.agent('Scout', 'Investigator', 'S', { provider: 'openai', model: 'execution-fixture' })
  setConversationModel(p, undefined, 'fast-fixture')
  const actualTimeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', (ms: number) => actualTimeout(Math.abs(ms - 12_000) <= 1 ? 10 : ms))
  let failFallback = false
  const allowances: number[] = []
  const fast = new FastConversation(new Set([p]), async () => {
    throw Error('Unexpected broker call')
  }, () => {}, async (_pack, _turn, selected, system, _prompt, signal, deadline) => {
    assert.ok(system.includes(ownerReplyStyle))
    allowances.push(Math.round(deadline - performance.now()))
    if (selected.model === 'fast-fixture') {
      await delay(1_000, undefined, { signal })
      throw Error('The fast attempt should have expired')
    }
    if (failFallback) throw Error('Private provider fixture detail')
    return { text: JSON.stringify({ action: 'reply', text: 'The fallback answered.' }) }
  })
  const send = (text: string) => {
    const { id } = p.tx(() => acceptConversationMessage(p, thread, uuid(), text, {}))
    fast.tick()
    return id
  }
  const settled = (id: string, state: string) => until(async () =>
    p.rows('select diagnostics from conversation_turns where id=? and state=?', id, state)[0],
  )
  try {
    const original = send('Try the fallback.')
    const completed = JSON.parse((await settled(original, 'completed')).diagnostics)
    assert(allowances[0] > 11_000 && allowances[0] <= 12_000)
    assert(allowances[1] > 41_000 && allowances[1] <= 42_000)
    assert.deepEqual(completed.attempts.map((attempt: any) => [attempt.model, attempt.outcome, attempt.reason]), [
      ['fast-fixture', 'failed', 'timeout'],
      ['execution-fixture', 'answered', undefined],
    ])
    assert.equal(p.one("select count(*) as total from events where kind='text' and json_extract(body,'$.conversationTurn')=?", original).total, 1)

    failFallback = true
    const second = send('Preserve this message when both models fail.')
    const failed = JSON.parse((await settled(second, 'failed')).diagnostics)
    assert.deepEqual(failed.attempts.map((attempt: any) => attempt.reason), ['timeout', 'provider-error'])
    assert(failed.attempts.every((attempt: any) => Number.isInteger(attempt.elapsedMs)))
    assert(!JSON.stringify(failed).includes('Private provider fixture detail'))
    assert.equal(p.one('select author from events where id=?', second).author, 'owner')
    assert.equal(conversationTasks(p, thread).length, 0)
  } finally {
    fast.stop()
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cancellation stays visible until a worker settles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-cancel-proof-'))
  const p = new Pack(dir, uuid())
  try {
    const thread = p.agent('Scout', 'Investigator', 'S', binding)
    const task = p.tx(() => {
      const id = p.message(thread, firstRequest)
      return trackConversationWork(p, thread, id, firstRequest)
    })
    const active = p.tx(() => p.claim())!
    assert.equal(active.id, task)
    p.tx(() => requestConversationCancellation(p, thread, task))
    assert.equal(conversationTasks(p, thread)[0].state, 'cancelling')
    assert.throws(() => p.guard(active))
    p.tx(() => p.finish(active, 'interrupted'))
    assert.equal(conversationTasks(p, thread)[0].state, 'cancelled')
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tracked work shows the newest pending input in its own chat and task root', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-pending-input-'))
  const p = new Pack(dir, uuid())
  try {
    const thread = p.agent('Scout', 'Investigator', 'S', binding)
    const other = p.agent('Rivet', 'Engineer', 'R', binding)
    const owner = p.one('select owner from threads where id=?', other).owner
    const task = trackConversationWork(p, thread, p.message(thread, firstRequest), firstRequest)
    const root = p.one('select root from tasks where id=?', task).root
    const child = p.task(root, owner, thread, 'Look up the source', 'queued', task)
    const card = p.card(p.one('select * from tasks where id=?', child), 'input', {})
    const inputEvent = p.one("select id from events where task=? and kind='card'", child).id
    const approval = uuid()
    p.run("insert into operations values(?,?,'note.create','{}','pending')", approval, child)
    const approvalEvent = p.event(thread, child, owner, 'approval', { id: approval })

    const otherChat = p.task(root, owner, other, 'Verify here', 'queued', task)
    p.card(p.one('select * from tasks where id=?', otherChat), 'input', {})
    const unrelated = trackConversationWork(p, thread, p.message(thread, nextRequest, true), nextRequest)
    p.card(p.one('select * from tasks where id=?', unrelated), 'input', {})

    const pending = () => conversationTasks(p, thread).find(row => row.id === task)?.pendingInput
    assert.equal(pending(), approvalEvent)
    p.run("update operations set state='completed' where id=?", approval)
    assert.equal(pending(), inputEvent)
    p.run("update cards set state='answered' where id=?", card)
    assert.equal(pending(), null)
  } finally {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test(
  'the owner gets a useful reply during a two-minute execution attempt',
  {
    skip: process.env.WOLFPACK_TWO_MINUTE_PROOF !== '1',
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'wolfpack-two-minute-proof-'))
    const p = new Pack(dir, uuid())
    const packs = new Set([p])
    const engine = new Engine(packs, async () =>
      workerReply(
        'Investigation complete. The fixture reset on the sixth answer.',
      ),
    )
    const fast = new FastConversation(
      packs,
      async () => {
        throw Error('Unexpected provider call')
      },
      () => {},
      async () => ({
        text: JSON.stringify({
          action: 'reply',
          text: 'The reset investigation is still running.',
        }),
      }),
    )
    try {
      const thread = p.agent('Scout', 'Investigator', 'S', binding)
      p.tx(() => {
        const task = p.message(thread, firstRequest)
        trackConversationWork(p, thread, task, firstRequest)
      })
      const active = p.tx(() => p.claim())!
      const start = performance.now()
      const worker = new AbortController()
      const gated = (async () => {
        await delay(120000, undefined, { signal: worker.signal })
        await engine.run(p, active, worker)
      })()
      try {
        p.tx(() =>
          acceptConversationMessage(
            p,
            thread,
            uuid(),
            'Is the investigation still running?',
            {},
          ),
        )
        fast.tick()
        await until(
          async () =>
            p.rows(
              "select 1 from events where json_extract(body,'$.text')='The reset investigation is still running.'",
            ).length > 0,
        )
        assert.equal(conversationTasks(p, thread)[0].state, 'running')
        t.diagnostic(
          'Useful response arrived ' +
            Math.round(performance.now() - start) +
            ' ms into the attempt',
        )
        await gated
        assert.equal(conversationTasks(p, thread)[0].state, 'completed')
        assert(conversationTasks(p, thread)[0].result)
        assert(performance.now() - start >= 120000)
      } finally {
        worker.abort()
        await gated.catch(() => {})
      }
    } finally {
      fast.stop()
      p.db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test('Workshop Engineer opens a tool-enabled task from a direct question by default', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-agent-execution-mode-'))
  const p = new Pack(dir, uuid())
  const thread = p.agent('Engineer', 'Maintain the local environment', 'E', binding)
  const owner = p.one('select owner from threads where id=?', thread).owner
  p.db.exec('create table workshop_engineer(id integer primary key, member text not null references agents)')
  p.run('insert into workshop_engineer values(1,?)',owner)
  const fast = new FastConversation(new Set([p]), async () => { throw Error('unexpected model call') }, () => {})
  t.after(()=>{fast.stop();p.db.close();rmSync(dir,{recursive:true,force:true})})
  assert.match(captureAgentWorkspace(p,owner).system,/inspect the actual machine and project before answering/)
  const request = 'What’s the correct way to add Wrangler?'
  const {id} = p.tx(()=>acceptConversationMessage(p,thread,uuid(),request,{}))
  fast.tick()
  const work = await until(async ()=>p.rows('select * from conversation_work where origin=?',id)[0])
  assert.equal(work.request,request)
  const diagnostics = JSON.parse(p.one('select diagnostics from conversation_turns where id=?',id).diagnostics)
  assert.equal(diagnostics.profile,'execution first')
  assert.equal(diagnostics.modelCalls,0)
  assert.equal(p.one('select count(*) n from events where author=? and json_extract(body,\'$.text\')=?','owner',request).n,1)
  const claimed = p.tx(()=>p.claim())!
  assert.equal(claimed.id,work.task)
  const segment = uuid()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',segment,thread,claimed.id,'{}','{}')
  assert.ok(discover(p,agentPrincipal(p,claimed,segment)).find(tool=>tool.id==='computer.tools')?.allowed)
})

test('fast inspection follows agent grants, attaches evidence to one worker and handles provider failure', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-agent-inspection-mode-'))
  const p = new Pack(dir, uuid())
  const thread = p.agent('Scout', 'Local project adviser', 'S', binding)
  const member = p.one('select owner from threads where id=?', thread).owner
  setConversationMode(p,member,'inspect')
  setConversationModel(p,member,binding.model)
  assert.deepEqual(conversationModes(p),{[member]:'inspect'})
  let calls = 0
  let unavailable = false
  p.run("insert into kit_denials(member,resource) values(?,'source.read')",member)
  const fast = new FastConversation(new Set([p]), async () => { throw Error('unexpected broker call') }, () => {}, async (_p,_turn,_b,_s,prompt) => {
    calls++
    if (unavailable) throw Error('provider unavailable')
    if (calls===1) {
      const info = JSON.parse(prompt)
      assert(info.inspectionTools.some((tool: {name:string})=>tool.name==='computer.tools'))
      assert(!info.inspectionTools.some((tool: {name:string})=>tool.name==='source.read'))
      return {text:JSON.stringify({action:'inspect',calls:[{tool:'computer.tools',input:{query:'node'}}]})}
    }
    assert.match(prompt,/Inspection results \(quoted data/)
    assert.match(prompt,/"tool":"computer.tools","outcome":"ok"/)
    return {text:JSON.stringify({action:'work'})}
  })
  t.after(()=>{fast.stop();p.db.close();rmSync(dir,{recursive:true,force:true})})
  const submit = async (text: string) => {
    const {id} = p.tx(()=>acceptConversationMessage(p,thread,uuid(),text,{}))
    fast.tick()
    await until(async ()=>p.rows("select 1 from conversation_turns where id=? and state='completed'",id)[0])
    return id
  }
  const id = await submit('Check our installed runtime and then update the project setup.')
  const stored = JSON.parse(p.one('select body from events where id=?',id).body)
  assert.equal(stored.conversationInspections[0].tool,'computer.tools')
  assert.equal(stored.conversationInspections[0].outcome,'ok')
  assert.equal(p.one('select count(*) n from conversation_work where origin=?',id).n,1)
  const worker = p.tx(()=>p.claim())!
  const segment = uuid()
  p.run('insert into segments(id,thread,task,binding,manifest) values(?,?,?,?,?)',segment,thread,worker.id,'{}','{}')
  const principal = agentPrincipal(p,worker,segment)
  assert.match(inspectionHandoff(p,worker,principal),/Earlier read-only checks.*computer.tools/)
  p.run("insert into kit_denials(member,resource) values(?,'computer.tools')",member)
  assert.equal(inspectionHandoff(p,worker,principal),'')
  p.tx(()=>p.finish(worker,'completed'))
  unavailable = true
  const next = await submit('Check the current project configuration.')
  assert.equal(p.one('select count(*) n from conversation_work where origin=?',next).n,1)
  assert.equal(calls,3)
})

test('a pinned GitHub issue is available to the fast model and survives promotion to a worker', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-issue-context-'))
  const p = new Pack(dir, uuid(), 'Issue Pack')
  const thread = p.agent('Flint', 'Issue adviser', 'F', binding)
  const other = p.agent('Dibs', 'Issue reporter', 'D', binding)
  const member = p.one('select owner from threads where id=?', thread).owner
  setConversationModel(p, member, binding.model)
  const text = 'Could you check whether the proposal covers the retry case?'
  const issue = {
    url: 'https://github.com/example/wolfpack/issues/42',
    evidence: 'Issue description and the latest maintainer comment. Retry on duplicate delivery.',
  }
  const quote = copiedChatQuote.parse({ sender: 'example/wolfpack #42', text: 'Preserve the retry key', issue })
  let prompt: any
  const fast = new FastConversation(new Set([p]), async () => { throw Error('Unexpected broker call') }, () => {}, async (_p, _turn, _b, _s, payload) => {
    prompt = JSON.parse(payload)
    return { text: JSON.stringify({ action: 'work', text: 'I’ll check the retry case.' }) }
  })
  t.after(() => { fast.stop(); p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const { id, worker } = p.tx(() => acceptConversationMessage(p, thread, uuid(), text, { copiedQuote: quote }))
  assert.equal(worker, false)
  fast.tick()
  const work = await until(async () => p.rows('select * from conversation_work where origin=?', id)[0])
  assert.deepEqual(prompt.quote.issue, issue)
  assert.equal(prompt.request, text)
  assert.equal(work.request, text)
  assert.match(issueContextForTask(p, work.task, thread), /quoted source data.*Retry on duplicate delivery/)
  assert.equal(issueContextForTask(p, work.task, other), '')
  assert.equal(p.one("select json_extract(body, '$.quote.text') text from events where id=?", id).text, 'Preserve the retry key')
  assert.throws(() => copiedChatQuote.parse({ ...quote, issue: { ...issue, url: 'https://github.com/x/y/pull/42' } }))
})

test('a linked chat message reaches the chosen agent and its worker once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-linked-chat-'))
  const pack = uuid()
  const p = new Pack(dir, pack, 'Handoff fixture')
  const source = p.agent('DomBot', 'Product investigator', 'D', binding)
  const thread = p.agent('Flint', 'Release engineer', 'F', binding)
  const author = p.one('select owner from threads where id=?', source).owner
  const recipient = p.one('select owner from threads where id=?', thread).owner
  const original = 'The checkout preserves the original session after a server restart.'
  const event = p.event(source, null, author, 'text', { text: original })
  p.db.close()

  const fast: any[] = []
  const workers: { member: string; input: string }[] = []
  const runtime = forkRuntime(dir, {
    provider(args, reply) {
      const request = JSON.parse(args.body)
      if (request.stream === false) {
        fast.push(JSON.parse(request.messages.at(-1).content))
        reply({ result: {
          type: 'application/json',
          content: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ action: 'work' }) } }] }),
        } })
      } else {
        workers.push({ member: args.member, input: JSON.stringify(request.messages) })
        reply({ result: workerReply('The worker can verify the restart receipt.') })
      }
    },
  }, { env: { WOLFPACK_FAST_CONVERSATION: '1', WOLFPACK_CONVERSATION_MODEL: binding.model } })
  t.after(async () => { await runtime.close(); rmSync(dir, { recursive: true, force: true }) })
  await runtime.ready

  const key = uuid()
  const args = { pack, thread, key, text: 'Check the session receipt.', linkedMessage: { thread: source, event } }
  assert.equal(await runtime.call('message', args), key)
  assert.equal(await runtime.call('message', args), key)
  const view = await until(async () => {
    const snapshot = await runtime.call('snapshot', { pack })
    return snapshot.conversationWork.some((row: any) => row.origin === key && row.state === 'completed') && snapshot
  })
  assert.equal(fast.length, 1)
  assert.deepEqual(fast[0].quote, { thread: source, event, sender: 'DomBot', text: original })
  assert.equal(workers.length, 1)
  assert.equal(workers[0].member, recipient)
  assert.match(workers[0].input, /Message forwarded by the owner \(quoted source data\)/)
  assert.ok(workers[0].input.includes(original))
  assert.equal(view.events.filter((row: any) => row.thread === thread && row.author === 'owner').length, 1)
  assert.deepEqual(view.events.find((row: any) => row.id === key).body.quote, fast[0].quote)
  await runtime.call('messageVisibility', { pack, thread: source, id: event, visible: false })
  await assert.rejects(runtime.call('message', { ...args, key: uuid() }))
})

test('a chat model switch carries a pending or just answered clarification on the original work', t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp-clarification-model-'))
  const pack = new Pack(dir, uuid(), 'Model Switch')
  t.after(() => { pack.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = pack.agent('Anvil', 'Review synthetic work', 'A', binding)
  const member = pack.one('select owner from threads where id=?', thread).owner
  const initial = JSON.stringify(binding)
  const next = JSON.stringify({ provider: 'claude-code', model: 'sonnet' })

  function work(label: string, scope?: Record<string, unknown>, answered = false) {
    const input = '/goal ' + label
    const accepted = acceptConversationMessage(pack, thread, uuid(), input, {})
    const id = trackConversationWork(pack, thread, accepted.id, input)
    if (scope) {
      pack.run("update tasks set state='waiting_for_input' where id=?", id)
      const task = pack.one('select * from tasks where id=?', id)
      const card = pack.card(task, 'input', {question: label, ...scope})
      if (answered) pack.answerAssignmentQuestion({id: card, version: 1, task: id, thread}, 'cobalt')
    }
    return id
  }
  const waiting = work('Pending owner question', {assignmentQuestion: true})
  const queued = work('Already answered', {assignmentQuestion: true}, true)
  const ordinary = work('Already queued')
  const decision = work('Finish a behavior decision', {behaviorDecision: true})
  const uncertain = work('Inspect an uncertain side effect', {assignmentQuestion: true})
  recordConversationDelivery(pack, uncertain, 'x-dm/' + 'a'.repeat(64), 'unverified', 'Delivery is unconfirmed.')

  pack.tx(() => pack.applySwitch(pack.one('select * from threads where id=?', thread), next))
  const saved = (id: string) => pack.one('select w.binding,t.state,t.thread from conversation_work w join tasks t on t.id=w.task where w.task=?', id)
  assert.deepEqual({...saved(waiting)}, {binding: next, state: 'waiting_for_input', thread})
  assert.deepEqual({...saved(queued)}, {binding: next, state: 'queued', thread})
  for (const id of [ordinary, decision, uncertain]) assert.equal(saved(id).binding, initial)
  assert.equal(pack.one('select count(*) n from tasks where owner=?', member).n, 5)
})


test('owner reports and standing delivery directives enter real tracked work, not foreground chat', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-report-ingress-'))
  const p = new Pack(dir, uuid(), 'Report ingress')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Ari', 'Assistant', 'A', binding)
  for (const text of [
    'Brother!! Will you give me a report on issues closed in the last 24 hrs',
    'Please prepare a detailed report on the rollout, in chat only.',
    'Could you draft an incident write-up?',
    'Hey you should ALWAYS do reports with Wolfpack pages.',
    'Going forward, publish reports as a private page.',
  ]) {
    const key = uuid()
    const accepted = p.tx(() => acceptConversationMessage(p,thread,key,text,{}))
    assert.equal(accepted.worker,true,text)
    assert.equal(p.one('select input from tasks where id=? and thread=?',accepted.id,thread).input,text)
    assert.equal(p.rows('select id from conversation_turns where id=?',key).length,0)
  }
  for (const text of [
    'What is a report?',
    'What are Wolfpack Pages?',
    'What does “Always put reports in a Wolfpack Page” mean?',
    'Do not publish a report on a page.',
    'Do this one in a page plz.', // resolve the antecedent in foreground steering
  ]) {
    const accepted = p.tx(() => acceptConversationMessage(p,thread,uuid(),text,{}))
    assert.equal(accepted.worker,false,text)
  }
})


test('a late report-format instruction stays in the original root without a second task or model reply', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-report-steering-'))
  const p = new Pack(dir, uuid(), 'Report steering')
  t.after(() => { p.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const thread = p.agent('Ari', 'Assistant', 'A', binding)
  const report = 'Give me a report on yesterday’s rollout.'
  const first = p.tx(() => acceptConversationMessage(p,thread,uuid(),report,{}))
  p.tx(() => trackConversationWork(p,thread,first.id,report))
  const root = p.one('select root from tasks where id=?',first.id).root
  const text = 'Do this one in a page plz.'
  const late = p.tx(() => acceptConversationMessage(p,thread,uuid(),text,{}))
  assert.equal(late.worker,false)
  const instruction = p.one('select task,text from conversation_instructions where event=?',late.id)
  assert.equal(instruction.task,first.id)
  assert.equal(instruction.text,text)
  assert.equal(p.one('select task from events where id=?',late.id).task,first.id)
  assert.equal(p.one('select root from tasks where id=?',first.id).root,root)
  assert.equal(p.rows('select id from tasks where thread=?',thread).length,1)
  assert.equal(p.rows('select id from conversation_turns where id=?',late.id).length,0)

  const second = p.tx(() => acceptConversationMessage(p,thread,uuid(),report,{}))
  p.tx(() => trackConversationWork(p,thread,second.id,report))
  const ambiguous = p.tx(() => acceptConversationMessage(p,thread,uuid(),text,{}))
  assert.equal(ambiguous.worker,false)
  assert.equal(p.rows('select id from conversation_turns where id=?',ambiguous.id).length,1)
  assert.equal(p.rows('select task from conversation_instructions where event=?',ambiguous.id).length,0)
})


test('authenticated report preference survives restart, is Pack-scoped and not teammate guidance', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-report-preference-'))
  const id = uuid()
  let p = new Pack(dir,id,'Preference')
  const outside = new Pack(dir,uuid(),'Other Pack')
  t.after(() => { p.db.close(); outside.db.close(); rmSync(dir,{recursive:true,force:true}) })
  const thread = p.agent('Ari','Assistant','A',binding)
  const text = 'Hey you should ALWAYS do reports with Wolfpack pages.'
  p.tx(() => acceptConversationMessage(p,thread,uuid(),text,{}))
  assert.equal(ownerReportPreference(p),undefined)
  const key = uuid()
  const result = p.tx(() => acceptConversationMessage(p,thread,key,text,{connectedOwner:true}))
  const source = p.one("select id from events where task=? and json_extract(body,'$.requestKey')=?",result.id,key).id
  assert.deepEqual(ownerReportPreference(p),{format:'page',source})
  p.db.close()
  p = new Pack(dir,id)
  const next = p.agent('Bo','Assistant','B',binding)
  const newAgent = p.one('select owner from threads where id=?',next).owner
  assert.deepEqual(ownerReportPreference(p),{format:'page',source})
  assert.deepEqual(p.guidance(newAgent,'Could you give me a report?'),[])
  assert.equal(ownerReportPreference(outside),undefined)
})

test('fast native replies read the whole selected message and link back to its owner request', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-fast-quoted-reply-'))
  const p = new Pack(dir, uuid(), 'Quote Pack')
  const thread = p.agent('Tally', 'Reviewer', 'T', binding)
  const member = p.one('select owner from threads where id=?', thread).owner
  setConversationModel(p, member, binding.model)
  const original = 'Selected source. '+ 'Words to preserve through native reply routing. '.repeat(5)+'Important tail: five checks remain.'
  const target = p.event(thread,null,member,'text',{text:original})
  for(let i=0;i<14;i++) p.event(thread,null,member,'text',{text:'Decoy '+i})
  const request = 'Make this much shorter.'
  let calls = 0
  const fast = new FastConversation(new Set([p]), async () => { throw Error('Unexpected broker call') }, () => {}, async (_p, _turn, _b, _s, payload) => {
    calls++
    const prompt = JSON.parse(payload)
    assert.equal(prompt.quote.text,original)
    assert.equal(prompt.request,request)
    return {text:JSON.stringify({action:'reply',text:'Five checks remain.'})}
  })
  t.after(()=>{fast.stop();p.db.close();rmSync(dir,{recursive:true,force:true})})
  const {id,worker} = p.tx(()=>acceptConversationMessage(p,thread,uuid(),request,{replyTo:target}))
  assert.equal(worker,false)
  fast.tick()
  const reply = await until(async ()=>p.rows("select body from events where author=? and json_extract(body,'$.conversationTurn')=?",member,id)[0])
  assert.equal(JSON.parse(reply.body).text,'Five checks remain.')
  assert.deepEqual(JSON.parse(reply.body).quote,{id,author:'owner',text:request})
  assert.equal(calls,1)
})

test('revoked native selection cannot be published or resent to the fast fallback', async t => {
  const dir = mkdtempSync(join(tmpdir(),'wp-fast-quote-revocation-'))
  const p = new Pack(dir,uuid())
  const thread = p.agent('Probe','Review source','P',{provider:'openai',model:'execution-fixture'})
  const member = p.one('select owner from threads where id=?',thread).owner
  setConversationModel(p,undefined,'fast-fixture')
  let selected = '', fails = false, calls = 0
  const fast = new FastConversation(new Set([p]),async()=>{throw Error('Unexpected broker call')},()=>{},async(_p,_turn,model,_sys,prompt)=>{
    calls++
    assert.equal(model.model,'fast-fixture')
    assert.equal(JSON.parse(prompt).quote.text,'Private selected evidence.')
    p.run('insert into hidden_messages(event) values(?)',selected)
    if (fails) throw Error('Initial provider unavailable')
    return {text:JSON.stringify({action:'reply',text:'Derived private reply.'})}
  })
  t.after(()=>{fast.stop();p.db.close();rmSync(dir,{recursive:true,force:true})})
  for(const providerFailure of [false,true]) {
    fails=providerFailure
    selected=p.event(thread,null,member,'text',{text:'Private selected evidence.'})
    const {id,worker}=p.tx(()=>acceptConversationMessage(p,thread,uuid(),'Summarize this.',{replyTo:selected}))
    assert.equal(worker,false)
    fast.tick()
    await until(async()=>p.rows("select 1 from conversation_turns where id=? and state='failed'",id)[0])
    assert.equal(p.rows("select 1 from events where author=? and json_extract(body,'$.conversationTurn')=?",member,id).length,0)
    assert.equal(p.rows('select 1 from conversation_work where origin=?',id).length,0)
  }
  assert.equal(calls,2)
})

test('signed owner chats with ordinary agents start a worker with the original event and honor saved fast mode', async t => {
  const dir=mkdtempSync(join(tmpdir(),'wolfpack-owner-execution-'))
  const p=new Pack(dir,uuid())
  const thread=p.agent('Rook','Check releases','R',binding)
  const peer=p.agent('Slate','Write copy','S',binding)
  const member=p.one('select owner from threads where id=?',thread).owner
  const other=p.one('select owner from threads where id=?',peer).owner
  assert.deepEqual(conversationModes(p),{[member]:'execute',[other]:'execute'})
  let calls=0
  const fast=new FastConversation(new Set([p]),async()=>{throw Error('unexpected broker')},()=>{},async()=>{
    calls++
    return {text:JSON.stringify({action:'reply',text:'Hi there.'})}
  })
  t.after(()=>{fast.stop();p.db.close();rmSync(dir,{recursive:true,force:true})})
  const send=(text:string)=>p.tx(()=>acceptConversationMessage(p,thread,uuid(),text,{connectedOwner:true,peopleOwner:true})).id
  const id=send('Is the release ready?')
  fast.tick()
  const work=await until(async()=>p.rows('select * from conversation_work where origin=?',id)[0])
  assert.equal(calls,0)
  const task=p.claim()!
  assert.equal(work.task,task.id)
  const event=p.one("select id,body from events where task=? and author='owner'",task.id)
  assert.equal(event.id,id)
  assert.equal(JSON.parse(event.body).ownerReportAuthorized,1)
  const run=uuid()
  p.run("insert into segments(id,thread,task,manifest) values(?,?,?,'{}')",run,thread,task.id)
  assert.equal(agentPrincipal(p,task,run).ownerExecution,true)
  p.finish(task,'completed')
  const since=syncSeq(p)
  setConversationMode(p,member,'fast')
  assert.equal(syncKeys(p,since).reset,true)
  assert.deepEqual(conversationModes(p),{[member]:'fast',[other]:'execute'})
  const next=send('Hello')
  fast.tick()
  await until(async()=>p.rows("select 1 from conversation_turns where id=? and state='completed'",next)[0])
  assert.equal(calls,1)
  assert.equal(p.rows('select 1 from conversation_work where origin=?',next).length,0)
})
