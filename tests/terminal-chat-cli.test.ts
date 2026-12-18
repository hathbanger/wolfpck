import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { deploymentDrainMessage } from '../runtime/deployment-maintenance.ts'
import { resolveTerminalTarget, terminalChat, terminalScope } from '../runtime/terminal-chat.ts'
import { installedRoot } from '../profile-fence/supervisor.mts'

const binding = { provider: 'ollama', model: 'fixture' } as const
const script = join(import.meta.dirname, '../scripts/terminal-chat.ts')

function fixture() {
  const profile = mkdtempSync(join(tmpdir(), 'wp-tc-'))
  const p = new Pack(join(profile, 'packs'), randomUUID(), 'Fixture Pack')
  const lead = p.agent('Nova', 'Lead', 'Q', binding)
  const owner = p.one('select owner from threads where id=?', lead).owner
  return { profile, p, lead, owner }
}

test('names resolve to the Pack and personal thread; ambiguity lists candidates', () => {
  const { profile, p, lead, owner } = fixture()
  try {
    const other = new Pack(join(profile, 'packs'), randomUUID(), 'Other')
    other.db.close()
    assert.deepEqual(resolveTerminalTarget(profile, p.id, lead), { pack: p.id, thread: lead, packName: 'Fixture Pack', agent: 'Nova' })
    assert.equal(resolveTerminalTarget(profile, 'fixture pack', 'nova').thread, lead)
    assert.throws(() => resolveTerminalTarget(profile, 'Missing', 'Nova'), /No Pack named "Missing". Packs: .*Fixture Pack/)
    assert.throws(() => resolveTerminalTarget(profile, 'Fixture Pack', 'Nobody'), /No personal chat with "Nobody"/)
    const second = randomUUID()
    p.run('insert into threads(id,owner) values(?,?)', second, owner)
    p.event(second, null, 'owner', 'text', { text: 'newer' })
    assert.throws(() => resolveTerminalTarget(profile, 'Fixture Pack', 'Nova'),
      (e: Error) => /has 2 personal chats/.test(e.message) && e.message.includes(lead) && e.message.includes(second))
    assert.equal(resolveTerminalTarget(profile, 'Fixture Pack', 'Nova', true).thread, second)
    assert.equal(resolveTerminalTarget(profile, 'Fixture Pack', lead, true).thread, lead)
    p.event(lead, null, 'owner', 'text', { text: 'tie' })
    p.run('update events set at=(select max(at) from events) where thread in (?,?)', lead, second)
    assert.throws(() => resolveTerminalTarget(profile, 'Fixture Pack', 'Nova', true), /newest two are tied/)
    p.run("insert into telegram_owner_chats(source,member,repository,thread) values('telegram:1:2',?,'o/r',?)", owner, second)
    assert.equal(resolveTerminalTarget(profile, 'Fixture Pack', 'Nova').thread, lead)
  } finally { p.db.close(); rmSync(profile, { recursive: true, force: true }) }
})

test('installedRoot reads the loaded LaunchAgent stdout path and ignores anything else', () => {
  const job = (output: string, ok = true) => ({ uid: 501, platform: 'darwin' as NodeJS.Platform, run: () => ({ ok, error: '', output }) })
  assert.equal(installedRoot(job('\tstdout path = /x/My Root/server/wolfpackd.stdout.log\n\tpid = 9\n')), '/x/My Root')
  assert.equal(installedRoot(job('\tstdout path = /x/other.log\n')), undefined)
  assert.equal(installedRoot(job('', false)), undefined)
  assert.equal(installedRoot({ ...job('stdout path = /x/server/wolfpackd.stdout.log'), platform: 'linux' }), undefined)
})


type Fake = { keys: string[], tasks: string[], respondAfter?: number, mode?: 'work' | 'turn', finish?: 'completed' | 'failed' | 'stopped' | 'never', after?: number }

// Plays the service side of 'message': exact key replay, a tracked task or a foreground turn.
function fakeService(p: Pack, owner: string, f: Fake) {
  const accepted = new Map<string, string>()
  return async (args: Record<string, any>) => {
    f.keys.push(args.key)
    let id = accepted.get(args.key)
    if (!id) {
      if (f.mode === 'turn') {
        id = p.event(args.thread, null, 'owner', 'text', { text: args.text }, args.key)
        p.run("insert into conversation_turns(id,thread,member,options,state,queued) values(?,?,?,'{}','running',?)", id, args.thread, owner, Date.now())
        const turn = id
        if (f.finish !== 'never') setTimeout(() => {
          if (!p.db.isOpen) return
          if (f.finish === 'completed') p.event(args.thread, null, owner, 'text', { text: 'Quick answer', conversationTurn: turn })
          p.run('update conversation_turns set state=? where id=?', f.finish ?? 'completed', turn)
        }, f.after ?? 1500)
      } else {
        const root = randomUUID()
        p.run('insert into roots(id,objective) values(?,?)', root, args.text)
        const task: string = p.task(root, owner, args.thread, args.text, 'running')
        const origin = p.event(args.thread, task, 'owner', 'text', { text: args.text })
        trackConversationWork(p, args.thread, task, args.text, origin)
        id = task
        f.tasks.push(task)
        if (f.finish !== 'never') setTimeout(() => {
          if (!p.db.isOpen) return
          if (f.finish !== 'failed') p.event(args.thread, task, owner, 'text', { text: 'Report ready: https://pages.example/r' })
          p.run('update tasks set state=? where id=?', f.finish === 'failed' ? 'failed' : 'completed', task)
        }, f.after ?? 2500)
      }
      accepted.set(args.key, id)
    }
    if (f.respondAfter) await new Promise(done => setTimeout(done, f.respondAfter))
    return id
  }
}

function serve(profile: string, p: Pack, onSend: (args: Record<string, any>) => Promise<unknown> | unknown, readDelay = 0) {
  const dir = join(profile, 'mcp')
  mkdirSync(dir, { recursive: true })
  const socket = join(dir, 's')
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', async () => {
      const scope = terminalScope(dir, req.headers.authorization?.slice(7))
      if (req.url !== '/chat' || !scope) { res.writeHead(403).end('Chat connection denied.'); return }
      try {
        const body = JSON.parse(raw)
        if (body.action === 'read' && readDelay) await new Promise(done => setTimeout(done, readDelay))
        res.end(JSON.stringify(await terminalChat(p, scope.thread, body, async (name, args) => {
          assert.equal(name, 'message')
          return onSend(args)
        }) ?? null))
      } catch (error) { if (!res.headersSent) res.writeHead(400).end((error as Error).message) }
    })
  })
  return new Promise<typeof server>(done => server.listen(socket, () => { writeFileSync(join(dir, 'endpoint'), socket); done(server) }))
}

function run(args: string[], input: string) {
  const child = spawn(process.execPath, [script, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { out += chunk })
  child.stdin.end(input)
  const timer = setTimeout(() => child.kill(), 40_000)
  return new Promise<{ code: number | null, out: string }>(done => child.on('exit', code => { clearTimeout(timer); done({ code, out }) }))
}

async function withFixture(body: (f: ReturnType<typeof fixture>) => Promise<void>) {
  const f = fixture()
  try { await body(f) } finally { f.p.db.close(); rmSync(f.profile, { recursive: true, force: true }) }
}

test('--wait follows the exact accepted task past unrelated replies and pre-existing work', () => withFixture(async ({ profile, p, lead, owner }) => {
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Older work')
  const older: string = p.task(root, owner, lead, 'Older work', 'running')
  trackConversationWork(p, lead, older, 'Older work', p.event(lead, older, 'owner', 'text', { text: 'Older work' }))
  const f: Fake = { keys: [], tasks: [] }
  const server = await serve(profile, p, fakeService(p, owner, f))
  const chatter = setInterval(() => p.event(lead, null, owner, 'text', { text: 'Unrelated update' }), 400)
  try {
    const key = randomUUID()
    const { code, out } = await run(['--wait=30', '--key', key, profile, 'Fixture Pack', 'Nova'], 'Please send the report\n')
    assert.equal(code, 0, out)
    assert.deepEqual(f.keys, [key])
    assert.equal(f.tasks.length, 1)
    assert.match(out, /Nova: Report ready: https:\/\/pages\.example\/r/)
    assert.equal(p.one('select state from tasks where id=?', older).state, 'running')
  } finally { clearInterval(chatter); server.close() }
}))

test('--wait exits 5 when the exact task fails, and 0 or 5 for a foreground turn', () => withFixture(async ({ profile, p, owner }) => {
  for (const [mode, finish, expected] of [['work', 'failed', 5], ['turn', 'completed', 0], ['turn', 'stopped', 5]] as const) {
    const server = await serve(profile, p, fakeService(p, owner, { keys: [], tasks: [], mode, finish }))
    try {
      const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'hello ' + mode + finish + '\n')
      assert.equal(code, expected, mode + ' ' + finish + ': ' + out)
    } finally { server.close() }
  }
}))

test('--wait times out with 124 when nothing matches the accepted ID', () => withFixture(async ({ profile, p, owner }) => {
  const server = await serve(profile, p, fakeService(p, owner, { keys: [], tasks: [], finish: 'never' }))
  try {
    const { code, out } = await run(['--wait=3', profile, p.id, 'Nova'], 'hello\n')
    assert.equal(code, 124, out)
    assert.match(out, /Nothing was cancelled; send the same message again with --key [0-9a-f-]{36} --wait/)
  } finally { server.close() }
}))

test('a send that applies after the client times out is confirmed by resending its key, once', () => withFixture(async ({ profile, p, owner }) => {
  const f: Fake = { keys: [], tasks: [], respondAfter: 6000, after: 8000 }
  const service = fakeService(p, owner, f)
  const server = await serve(profile, p, async args => {
    const id = await service(args)
    f.respondAfter = 0
    return id
  })
  try {
    const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'hello\n')
    assert.equal(code, 0, out)
    assert.match(out, /may still have been applied|Wolfpack timed out/)
    assert.match(out, /Wolfpack confirmed the message as/)
    assert.equal(new Set(f.keys).size, 1)
    assert.ok(f.keys.length >= 2)
    assert.equal(f.tasks.length, 1)
  } finally { server.closeAllConnections(); server.close() }
}))

test('a rejected send is not resent and exits 4 with its key', () => withFixture(async ({ profile, p }) => {
  const keys: string[] = []
  const server = await serve(profile, p, args => { keys.push(args.key); throw Error('Rejected') })
  try {
    const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'hello\n')
    assert.equal(code, 4, out)
    assert.equal(keys.length, 1)
    assert.match(out, /Rerun with --key ([0-9a-f-]{36})/)
  } finally { server.close() }
}))

test('a drain hold is retried with the same key until Wolfpack accepts it', () => withFixture(async ({ profile, p, owner }) => {
  const f: Fake = { keys: [], tasks: [] }
  const service = fakeService(p, owner, f)
  let refusals = 2
  const server = await serve(profile, p, args => {
    if (refusals-- > 0) { f.keys.push(args.key); throw Error(deploymentDrainMessage) }
    return service(args)
  })
  try {
    const { code, out } = await run(['--wait=40', profile, p.id, 'Nova'], 'hello\n')
    assert.equal(code, 0, out)
    assert.equal(new Set(f.keys).size, 1)
    assert.equal(f.tasks.length, 1)
  } finally { server.close() }
}))

test('input and EOF that arrive before the first read are not lost', () => withFixture(async ({ profile, p, owner }) => {
  const f: Fake = { keys: [], tasks: [], after: 500 }
  const server = await serve(profile, p, fakeService(p, owner, f), 1500)
  try {
    assert.equal((await run(['--wait=10', profile, p.id, 'Nova'], '')).code, 0)
    const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'early\n')
    assert.equal(code, 0, out)
    assert.equal(f.keys.length, 1)
  } finally { server.close() }
}))

test('explicit IDs without --wait keep the old behavior: EOF exits right after the send', () => withFixture(async ({ profile, p, lead, owner }) => {
  const f: Fake = { keys: [], tasks: [], finish: 'never' }
  const server = await serve(profile, p, fakeService(p, owner, f))
  try {
    const { code } = await run([profile, p.id, lead], 'hello\n')
    assert.equal(code, 0)
    assert.equal(f.keys.length, 1)
  } finally { server.close() }
}))

test('usage errors exit 2 before opening a ticket', () => withFixture(async ({ profile, p }) => {
  assert.equal((await run([profile, p.id], '')).code, 2)
  assert.equal((await run(['--key', 'nope', profile, p.id, 'Nova'], '')).code, 2)
  const { code, out } = await run([profile, 'Nope', 'Nova'], '')
  assert.equal(code, 2)
  assert.match(out, /No Pack named "Nope"/)
}))

test('an unrelated question or blocked task in the chat does not interrupt the tracked report', () => withFixture(async ({ profile, p, lead, owner }) => {
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Other work')
  const other: string = p.task(root, owner, lead, 'Other work', 'waiting_for_input')
  trackConversationWork(p, lead, other, 'Other work', p.event(lead, other, 'owner', 'text', { text: 'Other work' }))
  p.askOwner(p.one('select * from tasks where id=?', other), 'Unrelated question?')
  const blocked: string = p.task(root, owner, lead, 'Blocked work', 'blocked')
  const server = await serve(profile, p, fakeService(p, owner, { keys: [], tasks: [] }))
  try {
    const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'report please\n')
    assert.equal(code, 0, out)
    assert.match(out, /Report ready/)
    assert.equal(p.one('select state from tasks where id=?', blocked).state, 'blocked')
  } finally { server.close() }
}))

test('replaying an old key prints that exact result even when it is not among the latest messages', () => withFixture(async ({ profile, p, lead, owner }) => {
  const f: Fake = { keys: [], tasks: [], after: 200 }
  const server = await serve(profile, p, fakeService(p, owner, f))
  try {
    const key = randomUUID()
    assert.equal((await run(['--wait=30', '--key', key, profile, p.id, 'Nova'], 'first\n')).code, 0)
    for (let i = 0; i < 5; i++) p.event(lead, null, owner, 'text', { text: 'Later chatter ' + i })
    const { code, out } = await run(['--wait=30', '--key', key, profile, p.id, 'Nova'], 'first\n')
    assert.equal(code, 0, out)
    assert.equal(f.tasks.length, 1)
    assert.match(out, /Nova: Report ready: https:\/\/pages\.example\/r/)
    assert.doesNotMatch(out.split('\n').slice(-2).join('\n'), /Later chatter/)
  } finally { server.close() }
}))

test('a completed task whose delivery is unverified exits 6, and waiting delivery keeps following', () => withFixture(async ({ profile, p, owner }) => {
  const f: Fake = { keys: [], tasks: [], after: 200 }
  const server = await serve(profile, p, async args => {
    const id = await fakeService(p, owner, f)(args) as string
    p.run("insert into conversation_deliveries(task,operation,state,detail,updated) values(?,'page','waiting','Publishing',?)", id, Date.now())
    setTimeout(() => { if (p.db.isOpen) p.run("update conversation_deliveries set state='unverified',detail='Page link not verified' where task=?", id) }, 2500)
    return id
  })
  try {
    const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'publish\n')
    assert.equal(code, 6, out)
    assert.match(out, /delivery is unverified: Page link not verified/)
  } finally { server.close() }
}))

test('a teammate handoff accepted as the child task is followed through its lead in this chat, not the latest task', () => withFixture(async ({ profile, p, lead, owner }) => {
  const vox = p.agent('Vox', 'Growth', 'V', binding)
  const voxOwner = p.one('select owner from threads where id=?', vox).owner
  const keys: string[] = []
  let leadTask = ''
  const server = await serve(profile, p, args => {
    keys.push(args.key)
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, args.text)
    leadTask = p.task(root, owner, lead, args.text, 'waiting_for_teammate')
    trackConversationWork(p, lead, leadTask, args.text, p.event(lead, leadTask, 'owner', 'text', { text: args.text }))
    const child: string = p.task(root, voxOwner, vox, 'Traffic report', 'running', leadTask)
    const decoyRoot = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', decoyRoot, 'Decoy')
    const decoy: string = p.task(decoyRoot, owner, lead, 'Decoy', 'running')
    trackConversationWork(p, lead, decoy, 'Decoy', p.event(lead, decoy, 'owner', 'text', { text: 'Decoy' }))
    setTimeout(() => { if (!p.db.isOpen) return
      p.event(lead, decoy, owner, 'text', { text: 'Decoy done' })
      p.run("update tasks set state='completed' where id=?", decoy) }, 300)
    setTimeout(() => { if (!p.db.isOpen) return
      p.run("update tasks set state='completed' where id=?", child)
      p.event(lead, leadTask, owner, 'text', { text: 'Vox published https://pages.example/traffic' })
      p.run("update tasks set state='completed' where id=?", leadTask) }, 3000)
    return child
  })
  try {
    const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'traffic report\n')
    assert.equal(code, 0, out)
    assert.equal(keys.length, 1)
    assert.match(out, /Nova: Vox published https:\/\/pages\.example\/traffic/)
    assert.ok(out.lastIndexOf('Vox published') > out.lastIndexOf('Decoy done'))
  } finally { server.close() }
}))

test('piped commands wait for the first read, and a failed command exits 1', () => withFixture(async ({ profile, p, lead, owner }) => {
  const root = randomUUID()
  p.run('insert into roots(id,objective) values(?,?)', root, 'Review')
  const task: string = p.task(root, owner, lead, 'Review', 'running')
  trackConversationWork(p, lead, task, 'Review', p.event(lead, task, 'owner', 'text', { text: 'Review' }))
  const steered: string[] = []
  const dir = join(profile, 'mcp')
  mkdirSync(dir, { recursive: true })
  const socket = join(dir, 's')
  let reads = 0
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', async () => {
      const scope = terminalScope(dir, req.headers.authorization?.slice(7))
      const body = JSON.parse(raw)
      if (!scope) { res.writeHead(403).end(); return }
      if (body.action === 'read' && reads++ < 1) { await new Promise(done => setTimeout(done, 6000)); if (!res.destroyed) res.end('null'); return }
      if (body.action === 'steer') { steered.push(body.id); res.end('true'); return }
      res.end(JSON.stringify(await terminalChat(p, scope.thread, body, async () => undefined)))
    })
  })
  await new Promise<void>(done => server.listen(socket, () => { writeFileSync(join(dir, 'endpoint'), socket); done() }))
  try {
    const ok = await run([profile, p.id, lead], '/steer ' + task.slice(0, 8) + ' focus on the PR\n')
    assert.equal(ok.code, 0, ok.out)
    assert.deepEqual(steered, [task])
    const bad = await run([profile, p.id, lead], '/steer nomatch do it\n')
    assert.equal(bad.code, 1, bad.out)
    assert.match(bad.out, /Use \/steer ID instruction/)
  } finally { server.closeAllConnections(); server.close() }
}))

test('--message-file sends a multi-line body once, never as commands, from a file or stdin', () => withFixture(async ({ profile, p, owner }) => {
  const sent: string[] = []
  const f: Fake = { keys: [], tasks: [], after: 200 }
  const service = fakeService(p, owner, f)
  const server = await serve(profile, p, args => { sent.push(args.text); return service(args) })
  const body = 'Line one\n/steer abc not a command\n\nLast line'
  const file = join(profile, 'message.txt')
  writeFileSync(file, body + '\n')
  try {
    const fromFile = await run(['--wait=30', '--message-file', file, profile, p.id, 'Nova'], '')
    assert.equal(fromFile.code, 0, fromFile.out)
    const fromStdin = await run(['--wait=30', '--message-file', '-', profile, p.id, 'Nova'], body)
    assert.equal(fromStdin.code, 0, fromStdin.out)
    assert.deepEqual(sent, [body, body])
    assert.equal(f.tasks.length, 2)
    assert.equal((await run(['--message-file', join(profile, 'missing.txt'), profile, p.id, 'Nova'], '')).code, 2)
  } finally { server.close() }
}))

test('a lead that completes at handoff is followed until the teammate work settles and its reply arrives', () => withFixture(async ({ profile, p, lead, owner }) => {
  const vox = p.agent('Vox', 'Growth', 'V', binding)
  const voxOwner = p.one('select owner from threads where id=?', vox).owner
  let child = ''
  const server = await serve(profile, p, args => {
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, args.text)
    const task: string = p.task(root, owner, lead, args.text, 'running')
    trackConversationWork(p, lead, task, args.text, p.event(lead, task, 'owner', 'text', { text: args.text }))
    child = p.task(root, voxOwner, vox, 'Publish report', 'running', task)
    setTimeout(() => { if (!p.db.isOpen) return
      p.event(lead, task, owner, 'text', { text: 'Vox’s assignment is queued; no Page yet.' })
      p.run("update tasks set state='completed' where id=?", task) }, 300)
    setTimeout(() => { if (!p.db.isOpen) return
      p.run("update tasks set state='completed' where id=?", child)
      p.event(lead, task, owner, 'text', { text: 'Verified Page: https://pages.example/traffic' }) }, 4000)
    return task
  })
  try {
    const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'report\n')
    assert.equal(code, 0, out)
    assert.match(out, /no Page yet/)
    assert.match(out, /Nova: Verified Page: https:\/\/pages\.example\/traffic/)
    assert.ok(out.indexOf('Verified Page') > out.indexOf('no Page yet'))
  } finally { server.close() }
}))

test('a completed lead with teammate work still open times out instead of reporting the acknowledgement', () => withFixture(async ({ profile, p, lead, owner }) => {
  const vox = p.agent('Vox', 'Growth', 'V', binding)
  const voxOwner = p.one('select owner from threads where id=?', vox).owner
  const server = await serve(profile, p, args => {
    const root = randomUUID()
    p.run('insert into roots(id,objective) values(?,?)', root, args.text)
    const task: string = p.task(root, owner, lead, args.text, 'running')
    trackConversationWork(p, lead, task, args.text, p.event(lead, task, 'owner', 'text', { text: args.text }))
    p.task(root, voxOwner, vox, 'Publish report', 'running', task)
    p.event(lead, task, owner, 'text', { text: 'Queued for Vox.' })
    p.run("update tasks set state='completed' where id=?", task)
    return task
  })
  try {
    const { code, out } = await run(['--wait=4', profile, p.id, 'Nova'], 'report\n')
    assert.equal(code, 124, out)
  } finally { server.close() }
}))
