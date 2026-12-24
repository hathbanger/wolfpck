import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { acceptConversationMessage } from '../runtime/fast-conversation.ts'
import { shellCommands } from '../runtime/command-surface.ts'
import { manageWatches } from '../runtime/github-watches.ts'
import { secretStore } from '../runtime/secrets.ts'
import { Pack } from '../runtime/store.ts'
import { ownerPrincipal } from '../runtime/toolkit/host.ts'
import { DatabaseSync } from 'node:sqlite'
import { exited, launch, serverEnv, wolfpackd } from './fixtures/wolfpackd.ts'

const repo = join(import.meta.dirname, '..')

const env = serverEnv

test(
  'a deployment drain finishes active work and preserves the queued task across restart',
  { timeout: 15000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-deployment-drain-'))
    const release = join(root, 'release-active')
    const pack = new Pack(join(root, 'packs'), crypto.randomUUID(), 'Deployment drain')
    const binding = { provider: 'ollama', model: 'fixture' } as const
    const thread = pack.agent('Tally', 'Backlog lead', 'T', binding)
    const active = pack.message(thread, 'Active fixture', true)
    const queued = pack.message(thread, 'Queued fixture', true)
    const packId = pack.id
    pack.db.close()

    const hook = `
    import { existsSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    import { Engine } from ${JSON.stringify(pathToFileURL(join(repo, 'runtime/engine.ts')).href)};
    const run = Engine.prototype.run;
    Engine.prototype.run = async function (pack, task, controller) {
      if (![${JSON.stringify(active)},${JSON.stringify(queued)}].includes(task.id)) return run.call(this,pack,task,controller);
      try {
        if (task.id === ${JSON.stringify(active)}) while (!existsSync(${JSON.stringify(release)})) {
          await delay(20,undefined,{signal:controller.signal});
        }
        pack.finish(task,'completed');
      } finally { this.active.delete(task.id); }
    };
  `
    const fixtureEnv = { ...env, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(hook)}` }
    let server = launch(root, fixtureEnv)
    async function stop() {
      if (server.child.exitCode !== null || server.child.signalCode !== null) return
      const terminated = exited(server.child)
      server.child.kill('SIGTERM')
      assert.equal(await terminated, 0)
    }
    t.after(async () => {
      writeFileSync(release, '')
      await stop()
      rmSync(root, { recursive: true, force: true })
    })
    async function call(action: string, args: object, desktop = false) {
      const { port } = await server.listening
      const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
      const response = await fetch(`http://127.0.0.1:${port}/v1/${desktop ? 'desktop/' : ''}command`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ action, args }),
        signal: AbortSignal.timeout(20_000),
      })
      return { status: response.status, body: await response.json() }
    }
    async function state(id: string, expected: string) {
      const deadline = Date.now() + 20_000
      while (Date.now() < deadline) {
        const reply = await call('snapshot', { pack: packId })
        const value = reply.body.result?.tasks?.find((row: { id: string }) => row.id === id)?.state
        if (value === expected) return
        await delay(35)
      }
      assert.fail(`Task ${id} did not reach ${expected}.`)
    }
    await state(active, 'running')
    assert.equal((await call('deploymentDrain', { mode: 'begin' })).status, 403)
    const { rev, deploymentMaintenance } = (await call('snapshot', { pack: packId })).body.result
    assert.equal(deploymentMaintenance, undefined)
    const hold = (await call('deploymentDrain', { mode: 'begin' }, true)).body.result
    assert.equal(hold.ready, false)
    assert.equal(hold.active, 1)
    assert.ok(hold.expires > Date.now())
    assert.deepEqual((await call('deploymentDrain', { mode: 'begin' }, true)).body.result, hold)
    assert.deepEqual((await call('snapshot', { pack: packId, rev })).body.result, {
      rev,
      unchanged: true,
      deploymentMaintenance: true,
    })
    assert.equal((await call('ownerInputState', { pack: packId })).status, 400)
    const blocked = await call('message', { pack: packId, thread, text: 'Arrived during drain' })
    assert.equal(blocked.status, 400)
    assert.match(blocked.body.error, /finishing active work/)
    const rejectedKey = crypto.randomUUID()
    const rejectedArgs = {
      pack: packId,
      thread,
      text: 'Definitely not accepted',
      key: rejectedKey,
      composerSendReceipt: true,
    }
    for (const action of ['message', 'chiefMessage', 'attachFiles']) {
      const receipt = await call(action, {
        ...rejectedArgs,
        send: true,
        caption: rejectedArgs.text,
        files: [{ name: 'fixture.txt', bytes: 'Zml4dHVyZQ==' }],
      })
      assert.deepEqual(receipt, {
        status: 200,
        body: {
          result: {
            composerSend: 'rejected-before-acceptance',
            message: blocked.body.error,
          },
        },
      })
    }
    assert.equal(
      (await call('saveOwnerInput', { pack: packId, entry: { key: 'draft:' + thread, value: 'local only' } })).status,
      400,
    )
    const receiver = new DatabaseSync(join(root, 'packs', packId, 'state.sqlite'), { readOnly: true })
    try {
      assert.equal(receiver.prepare('select 1 from commands where id=?').get(rejectedKey), undefined)
      assert.equal(receiver.prepare('select 1 from events where id=?').get(rejectedKey), undefined)
      assert.equal(
        receiver
          .prepare("select 1 from events where kind='text' and json_extract(body,'$.text')=?")
          .get(rejectedArgs.text),
        undefined,
      )
    } finally {
      receiver.close()
    }
    writeFileSync(release, '')
    await state(active, 'completed')
    await delay(600)
    await state(queued, 'queued')
    const ctl = JSON.parse(
      execFileSync(process.execPath, [join(repo, 'server/ctl.ts'), '--root', root, '--json', 'drain', 'status'], {
        encoding: 'utf8',
        timeout: 20_000,
      }),
    )
    assert.deepEqual(ctl, {
      expires: hold.expires,
      active: 0,
      ready: true,
      tasks: [],
      otherActive: { engine: 0, conversation: 0, foreground: 0, extensions: 0 },
    })
    await stop()
    server = launch(root, fixtureEnv)
    await state(queued, 'completed')
    assert.deepEqual((await call('deploymentDrain', { mode: 'status' }, true)).body.result, {
      expires: null,
      active: 0,
      ready: false,
      tasks: [],
      otherActive: { engine: 0, conversation: 0, foreground: 0, extensions: 0 },
    })
    await call('deploymentDrain', { mode: 'begin' }, true)
    assert.deepEqual((await call('deploymentDrain', { mode: 'cancel' }, true)).body.result, {
      expires: null,
      active: 0,
      ready: false,
      tasks: [],
      otherActive: { engine: 0, conversation: 0, foreground: 0, extensions: 0 },
    })
  },
)

test('a daemon restart preserves local desktop control with legacy tokens disabled', { timeout: 15000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpackd-control-restart-'))
  let server = launch(root)
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  let { port } = await server.listening
  const tokenPath = join(root, 'server/control.token')
  const token = readFileSync(tokenPath, 'utf8').trim()
  const call = (path: string, credential: string, body?: unknown) =>
    fetch('http://127.0.0.1:' + port + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const { code } = await (await call('/v1/pairing-codes', token, {})).json()
  const phone = await (await call('/v1/pair', '', { code, name: 'Phone' })).json()
  assert.equal((await call('/v1/access', token, { legacyTokens: false })).status, 200)
  server.child.kill('SIGTERM')
  await exited(server.child)
  server = launch(root)
  const replacement = await server.listening
  port = replacement.port
  assert.ok(readFileSync(tokenPath, 'utf8').trim() === token, 'desktop control must keep its credential')
  assert.equal((await (await call('/v1/session', token)).json()).device.control, true)
  assert.equal((await call('/v1/session', phone.token)).status, 401)
  assert.equal((await call('/v1/session', phone.access)).status, 200)
})

test(
  'a blocked filesystem worker cannot delay daemon replacement after shutdown',
  {
    skip: process.platform === 'win32',
    timeout: 15000,
  },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpackd-stalled-exit-'))
    const fifo = join(root, 'blocked-read')
    const marker = join(root, 'read-queued')
    const preload = join(root, 'block-read.mjs')
    execFileSync('mkfifo', [fifo])
    writeFileSync(
      preload,
      `
    import { open, writeFileSync } from 'node:fs'
    process.on('SIGUSR2', () => {
      open(${JSON.stringify(fifo)}, 'r', () => {})
      writeFileSync(${JSON.stringify(marker)}, '')
    })
  `,
    )
    let server = launch(root, { ...env, NODE_OPTIONS: `--import=${pathToFileURL(preload)}` })
    t.after(async () => {
      if (server.child.exitCode === null && server.child.signalCode === null) {
        const exit = once(server.child, 'exit')
        server.child.kill('SIGKILL')
        await exit
      }
      rmSync(root, { recursive: true, force: true })
    })
    const { port } = await server.listening
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.json())).ok, true)
    assert.ok(server.child.kill('SIGUSR2'))
    for (let i = 0; i < 50 && !existsSync(marker); i++) await delay(20)
    assert.ok(existsSync(marker), 'the FIFO read was queued before shutdown')

    const metadata = join(root, 'server/server.json')
    const exit = once(server.child, 'close', { signal: AbortSignal.timeout(6000) })
    assert.ok(server.child.kill('SIGTERM'))
    try {
      assert.deepEqual(await exit, [null, 'SIGKILL'])
    } catch (error) {
      assert.equal(existsSync(metadata), false, server.output())
      throw error
    }
    assert.equal(existsSync(metadata), false)
    assert.equal(existsSync(join(root, 'server/wolfpackd.lock')), false)
    assert.match(server.output(), /shutdown\.exit_timeout/)

    server = launch(root)
    const next = await server.listening
    const ready = await fetch(`http://127.0.0.1:${next.port}/healthz`)
    assert.equal(ready.status, 200)
    const normalExit = once(server.child, 'exit', { signal: AbortSignal.timeout(6000) })
    server.child.kill('SIGTERM')
    assert.deepEqual(await normalExit, [0, null], 'normal shutdown keeps its clean exit')
  },
)

test(
  'reply and task recovery reject stale attempts and preserve the original messages',
  { timeout: 15000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-chat-recovery-'))
    const pack = new Pack(join(root, 'packs'), crypto.randomUUID(), 'Chat recovery')
    const id = pack.id
    const thread = pack.agent('Scout', 'Fixture', 'S', { provider: 'ollama', model: 'fixture' })
    const other = pack.agent('Guide', 'Fixture', 'G', { provider: 'ollama', model: 'fixture' })
    pack.run('update pack set paused=1')
    const turn = acceptConversationMessage(pack, thread, crypto.randomUUID(), 'Original question', {}).id
    pack.run("update conversation_turns set state='failed' where id=?", turn)
    pack.event(thread, null, 'system', 'error', { conversationTurn: turn, text: 'Fixture reply timed out.' })
    const task = pack.message(thread, 'Original task')
    pack.run("update tasks set state='blocked',epoch=2 where id=?", task)
    pack.db.close()

    const server = launch(root, { ...env, WOLFPACK_OLLAMA_URL: 'http://127.0.0.1:1' })
    t.after(async () => {
      server.child.kill('SIGTERM')
      await exited(server.child)
      rmSync(root, { recursive: true, force: true })
    })
    const { port } = await server.listening
    const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
    const post = (path: string, value: unknown, credential: string = token) =>
      fetch('http://127.0.0.1:' + port + path, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' },
        body: JSON.stringify(value),
      })
    const command = (action: string, args: Record<string, unknown> = {}, credential?: string) =>
      post('/v1/command', { action, args: { pack: id, thread, ...args } }, credential)
    const result = async <T>(action: string, args?: Record<string, unknown>): Promise<T> => {
      const response = await command(action, args)
      assert.equal(response.status, 200)
      return (await response.json()).result
    }
    const before = await result<{ conversationTurns: { id: string; queued: number }[] }>('snapshot')
    const attempt = before.conversationTurns.find((row) => row.id === turn)?.queued
    assert.ok(typeof attempt === 'number' && Number.isInteger(attempt))
    assert.equal(await result('conversationRetry', { id: turn, attempt: attempt - 1 }), false)
    assert.equal(await result('retry', { id: task, attempt: 2, thread: other }), false)
    assert.equal(await result('retry', { id: task, attempt: 1 }), false)

    const { code } = await (await post('/v1/pairing-codes', { role: 'viewer' })).json()
    const { access } = await (await post('/v1/pair', { code, name: 'Viewer' }, '')).json()
    assert.equal((await command('conversationRetry', { id: turn, attempt }, access)).status, 403)
    assert.equal((await command('retry', { id: task, attempt: 2 }, access)).status, 403)
    assert.equal(await result('conversationRetry', { id: turn, attempt }), true)
    assert.equal(await result('conversationRetry', { id: turn, attempt }), false)
    assert.equal(await result('retry', { id: task, attempt: 2 }), true)
    assert.equal(await result('retry', { id: task, attempt: 2 }), false)
    const after = await result<{
      tasks: { id: string; state: string }[]
      events: { thread: string; author: string; body: { text?: string } }[]
    }>('snapshot')
    assert.equal(after.tasks.find((row) => row.id === task)?.state, 'queued')
    assert.deepEqual(
      after.events.filter((row) => row.thread === thread && row.author === 'owner').map((row) => row.body.text),
      ['Original question', 'Original task'],
    )
  },
)

test('model switch cancellation can target the binding that was shown', { timeout: 15000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-model-switch-'))
  const pack = new Pack(join(root, 'packs'), crypto.randomUUID(), 'Model switch')
  const packId = pack.id
  const original = { provider: 'ollama', model: 'original' } as const
  const pending = { provider: 'ollama', model: 'pending' } as const
  const thread = pack.agent('Scout', 'Fixture', 'S', original)
  const legacyThread = pack.agent('Guide', 'Fixture', 'G', original)
  pack.run('update pack set paused=1')
  for (const id of [thread, legacyThread]) {
    const task = pack.message(id, 'Wait for operation recovery')
    pack.run("insert into operations values(?,?,'note.create','{}','unknown')", crypto.randomUUID(), task)
    pack.run('insert into switches values(?,?,?)', id, JSON.stringify(pending), '')
  }
  pack.db.close()

  const server = launch(root)
  t.after(async () => {
    server.child.kill('SIGTERM')
    await exited(server.child)
    rmSync(root, { recursive: true, force: true })
  })
  const { port } = await server.listening
  const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  async function command<T>(action: string, args: Record<string, unknown> = {}): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${port}/v1/command`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ action, args: { pack: packId, ...args } }),
      signal: AbortSignal.timeout(4000),
    })
    assert.equal(response.status, 200)
    return (await response.json()).result
  }
  const switches = async () => (await command<{ switches: { thread: string; binding: string }[] }>('snapshot')).switches
  assert.equal(await command('cancelSwitch', { thread, expected: original }), false)
  assert.equal((await switches()).find((row) => row.thread === thread)?.binding, JSON.stringify(pending))
  assert.equal(await command('cancelSwitch', { thread, expected: pending }), true)
  assert.deepEqual(
    (await switches()).map((row) => row.thread),
    [legacyThread],
  )
  await command('cancelSwitch', { thread: legacyThread })
  assert.deepEqual(await switches(), [])
})

test(
  'Pack, agent, and group setup requests can be recovered after restart without duplicating them',
  { timeout: 20000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-setup-'))
    let server = launch(root)
    async function stop() {
      if (server.child.exitCode !== null || server.child.signalCode !== null) return
      const done = exited(server.child)
      server.child.kill('SIGTERM')
      await done
    }
    t.after(async () => {
      await stop()
      rmSync(root, { recursive: true, force: true })
    })
    async function post(path: string, value: unknown, credential?: string) {
      const { port } = await server.listening
      const token = credential ?? readFileSync(join(root, 'server/control.token'), 'utf8').trim()
      return fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(value),
        signal: AbortSignal.timeout(6000),
      })
    }
    const command = (action: string, args: object = {}, credential?: string) =>
      post('/v1/command', { action, args }, credential)
    async function result<T>(action: string, args: object = {}, credential?: string): Promise<T> {
      const response = await command(action, args, credential)
      assert.equal(response.status, 200)
      return (await response.json()).result
    }
    async function pair(role: string) {
      const { code } = await (await post('/v1/pairing-codes', { role })).json()
      const { access } = await (await post('/v1/pair', { code, name: role }, '')).json()
      return access as string
    }
    const request = crypto.randomUUID()
    const workspace = { instructionMode: 'inline', instructionText: 'Keep decisions in the project notes.' }
    const setup = { name: 'Field Notes', request, workspace }
    const operator = await pair('operator')
    const viewer = await pair('viewer')
    assert.equal((await command('createPack', setup, viewer)).status, 403)
    const [pack, samePack] = await Promise.all([
      result<string>('createPack', setup, operator),
      result<string>('createPack', setup, operator),
    ])
    assert.equal(pack, samePack)
    const agent = {
      pack,
      request: crypto.randomUUID(),
      name: 'Scout',
      role: 'Check the notes.',
      avatar: 'S',
      binding: { provider: 'ollama', model: 'fixture' },
    }
    assert.equal((await command('agent', agent, viewer)).status, 403)
    const thread = await result<string>('agent', agent, operator)
    const guide = await result<string>('agent', { ...agent, name: 'Guide', request: crypto.randomUUID() }, operator)
    const before = await result<{ threads: { id: string; owner: string }[] }>('snapshot', { pack })
    const members = [thread, guide].map((id) => before.threads.find((item) => item.id === id)!.owner)
    const groupSetup = { pack, members, request: crypto.randomUUID(), title: 'Release notes' }
    assert.equal((await command('group', groupSetup, viewer)).status, 403)
    const [group, sameGroup] = await Promise.all([
      result<string>('group', groupSetup, operator),
      result<string>('group', groupSetup, operator),
    ])
    assert.equal(group, sameGroup)
    const rename = { pack, thread: group, title: 'Release room', previous: groupSetup.title }
    assert.equal((await command('renameGroup', rename, viewer)).status, 403)
    assert.equal(await result('renameGroup', rename, operator), 'Release room')
    assert.equal(await result('renameGroup', rename, operator), 'Release room')
    assert.equal((await command('renameGroup', { ...rename, title: 'Conflicting rename' }, operator)).status, 400)
    assert.equal((await command('renameGroup', { ...rename, thread }, operator)).status, 400)
    await stop()
    server = launch(root)
    assert.equal(await result('createPack', setup), pack)
    assert.equal(await result('agent', agent), thread)
    assert.equal(await result('group', groupSetup), group)
    assert.equal((await command('group', { ...groupSetup, title: 'Conflicting group' })).status, 400)
    assert.equal((await command('group', { ...groupSetup, members: [...members].reverse() })).status, 400)
    assert.equal((await command('createPack', { ...setup, name: 'Conflicting Pack' })).status, 400)
    assert.equal((await command('agent', { ...agent, name: 'Conflicting agent' })).status, 400)
    const packs = await result<{ name: string }[]>('packs')
    assert.deepEqual(
      packs.map((item) => item.name),
      [setup.name],
    )
    const snapshot = await result<{
      agents: { name: string; role: string }[]
      pack: { workspace: { instructionText: string } }
      groups: { id: string; members: string; title: string }[]
      threads: { id: string; owner: string }[]
    }>('snapshot', { pack })
    assert.equal(snapshot.pack.workspace.instructionText, workspace.instructionText)
    assert.deepEqual(
      snapshot.agents.filter((item) => item.name === agent.name).map((item) => item.role),
      [agent.role],
    )
    assert.deepEqual(snapshot.groups, [{ id: group, members: JSON.stringify(members), title: 'Release room' }])
    assert.equal(snapshot.threads.find((item) => item.id === group)?.owner, members[0])
  },
)

test(
  'agent archive rechecks impact, stops replies, and restores the original history',
  { timeout: 20000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-agent-archive-'))
    const pack = new Pack(join(root, 'packs'), crypto.randomUUID(), 'Archive proof')
    const packId = pack.id
    const binding = { provider: 'ollama', model: 'fixture' } as const
    const thread = pack.agent('Scout', 'Fixture', 'S', binding)
    const member = pack.one('select owner from threads where id=?', thread).owner
    const task = pack.message(thread, 'Existing work')
    pack.run('update pack set paused=1')
    const routine = crypto.randomUUID()
    pack.run(
      'insert into chat_routines values(?,?,?,?,?,?,?,?,?,0)',
      routine,
      member,
      thread,
      task,
      'Check in',
      60,
      2,
      Date.now() + 60000,
      Date.now() + 60000,
    )
    pack.db.close()
    const second = new Pack(join(root, 'packs'), crypto.randomUUID(), 'Separate Pack')
    const separate = second.agent('Guide', 'Fixture', 'G', { provider: 'ollama', model: 'separate' })
    second.db.close()

    const started = new Set<string>(),
      aborted = new Set<string>()
    const provider = createServer((req, res) => {
      if (req.url === '/v1/chat/completions') {
        let payload = ''
        req.setEncoding('utf8').on('data', (chunk) => {
          payload += chunk
        })
        req.once('end', () => {
          const { model } = JSON.parse(payload)
          started.add(model)
          res.once('close', () => {
            if (!res.writableEnded) aborted.add(model)
          })
        })
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify(
          req.url === '/api/tags'
            ? { models: [{ name: 'fixture' }, { name: 'separate' }] }
            : { capabilities: ['completion'] },
        ),
      )
    })
    await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve))
    const address = provider.address()
    assert.ok(address && typeof address === 'object')
    const server = launch(root, { ...env, WOLFPACK_OLLAMA_URL: 'http://127.0.0.1:' + address.port })
    t.after(async () => {
      server.child.kill('SIGTERM')
      await exited(server.child)
      provider.closeAllConnections()
      await new Promise<void>((resolve) => provider.close(() => resolve()))
      rmSync(root, { recursive: true, force: true })
    })
    const { port } = await server.listening
    const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
    const url = `http://127.0.0.1:${port}/v1/command`
    async function command<T>(action: string, args: object = {}): Promise<T> {
      const response = await fetch(url, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ action, args: { pack: packId, ...args } }),
        signal: AbortSignal.timeout(6000),
      })
      assert.equal(response.status, 200)
      return (await response.json()).result
    }
    const readImpact = () =>
      command<{ token: string; tasks: number; replies: number; chatRoutines: number }>('agentArchiveImpact', {
        id: member,
      })
    const before = await readImpact()
    assert.equal(before.tasks, 1)
    assert.equal(before.replies, 0)
    assert.equal(before.chatRoutines, 1)
    const key = crypto.randomUUID()
    await command('message', { thread, key, text: 'Can you summarize the notes?' })
    await command('message', { pack: second.id, thread: separate, key, text: 'Can you summarize this other project?' })
    for (let i = 0; i < 80 && started.size < 2; i++) await delay(50)
    assert.deepEqual(started, new Set(['fixture', 'separate']))
    assert.equal(
      (await command<{ status: string }>('removeMember', { id: member, expected: before.token })).status,
      'changed',
    )
    const next = await readImpact()
    assert.notEqual(next.token, before.token)
    assert.equal(next.replies, 1)
    assert.deepEqual(await command('removeMember', { id: member, expected: next.token }), { status: 'archived' })
    for (let i = 0; i < 40 && !aborted.has('fixture'); i++) await delay(25)
    assert.deepEqual(aborted, new Set(['fixture']))
    type Snapshot = {
      removed: { id: string; removed_at: number }[]
      agents: { id: string }[]
      threads: { id: string }[]
      tasks: { id: string; state: string }[]
      conversationTurns: { id: string; state: string }[]
      events: { id: string }[]
    }
    const archived = await command<Snapshot>('snapshot')
    assert.ok(!archived.threads.some((row) => row.id === thread))
    const removedAt = archived.removed.find((row) => row.id === member)?.removed_at
    assert.ok(removedAt)
    assert.deepEqual(await command('restoreMember', { id: member, expectedRemovedAt: removedAt - 1 }), {
      status: 'changed',
    })
    assert.deepEqual(await command('restoreMember', { id: member, expectedRemovedAt: removedAt }), {
      status: 'restored',
    })
    const restored = await command<Snapshot>('snapshot')
    assert.ok(restored.agents.some((row) => row.id === member))
    assert.ok(restored.threads.some((row) => row.id === thread))
    assert.ok(restored.events.some((row) => row.id === key))
    assert.equal(restored.tasks.find((row) => row.id === task)?.state, 'cancelled')
    assert.equal(restored.conversationTurns.find((row) => row.id === key)?.state, 'stopped')
    assert.equal(
      (await command<{ status: string }>('removeMember', { id: member, expected: next.token })).status,
      'changed',
    )
  },
)

test('wolfpackctl records an exact-head native proof once across daemon restart', { timeout: 15000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'wolfpackd-review-proof-'))
  const packId = crypto.randomUUID()
  const pack = new Pack(join(root, 'packs'), packId, 'Native proof')
  let server: ReturnType<typeof launch> | undefined
  async function stop() {
    if (server && server.child.exitCode === null && server.child.signalCode === null) {
      server.child.kill('SIGTERM')
      await exited(server.child)
    }
  }
  t.after(async () => {
    await stop()
    rmSync(root, { recursive: true, force: true })
  })
  const slug = 'example/native-proof'
  const target = 'https://github.com/' + slug + '/pull/17'
  const head = 'a'.repeat(40)
  try {
    pack.run('update pack set paused=1')
    const binding = { provider: 'ollama', model: 'fixture' } as const
    const thread = pack.agent('Tally', 'Review', 'T', binding)
    const builderThread = pack.agent('Bolt', 'Build', 'B', binding)
    const member = pack.one('select owner from threads where id=?', thread).owner
    const builder = pack.one('select owner from threads where id=?', builderThread).owner
    const batch = pack.tx(() =>
      pack.message(thread, 'Close every open issue one at a time with Bolt and merge into main.'),
    )
    const watch = crypto.randomUUID()
    const consent = crypto.randomUUID()
    pack.run("update tasks set state='waiting_for_teammate' where id=?", batch)
    pack.run("insert into issue_batches values(?,?,?,'closed','main',?,null)", batch, '', slug, Date.now())
    pack.run('insert into serial_issue_batches values(?,?)', batch, builder)
    pack.run(
      `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,?,17,?,'[]',?,'watching',?,?)`,
      watch,
      member,
      thread,
      slug,
      target,
      JSON.stringify({ head, state: 'OPEN', draft: false }),
      Date.now(),
      Date.now() + 60_000,
    )
    pack.run("insert into watch_merge(watch,consent,base,detail,head) values(?,?,'main','',?)", watch, consent, head)
    pack.run('insert into serial_issue_batch_watches values(?,?,?)', batch, watch, consent)
  } finally {
    pack.db.close()
  }
  const file = join(root, 'receipt.json')
  writeFileSync(
    file,
    JSON.stringify({
      pack: packId,
      proof: {
        target,
        head,
        result: 'passed',
        command: 'node scripts/local-proof.ts',
        checks: ['Saved the exact attachment bytes'],
      },
    }),
  )
  const submit = () =>
    JSON.parse(
      execFileSync(process.execPath, [join(repo, 'server/ctl.ts'), '--root', root, '--json', 'review-proof', file], {
        encoding: 'utf8',
        timeout: 5000,
      }),
    )
  server = launch(root)
  await server.listening
  const first = submit()
  assert.equal(first.target, target)
  assert.equal(first.head, head)
  assert.equal(first.result, 'passed')
  assert.equal(first.receipts.length, 1)
  await stop()
  server = launch(root)
  await server.listening
  assert.deepEqual(submit(), first)
})

test(
  'Babysitting retains the exact watched PR and merge request after a server crash',
  { timeout: 30000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpackd-babysitting-'))
    const packId = crypto.randomUUID()
    const repo = 'example/babysitting-fixture'
    const target = 'https://github.com/' + repo + '/pull/21'
    const head = 'a'.repeat(40)
    let server: ReturnType<typeof launch> | undefined
    t.after(async () => {
      if (server && server.child.exitCode === null && server.child.signalCode === null) {
        server.child.kill('SIGTERM')
        await exited(server.child)
      }
      rmSync(root, { recursive: true, force: true })
    })

    const pack = new Pack(join(root, 'packs'), packId, 'Babysitter proof')
    const thread = pack.agent('Tally', 'Review', 'T', { provider: 'ollama', model: 'fixture' })
    try {
      // Persist an observed PR. Keep the Pack paused so this test never contacts GitHub.
      pack.run('update pack set paused=1')
      const owner = ownerPrincipal(pack, pack.one('select owner from threads where id=?', thread).owner)
      await manageWatches(
        pack,
        owner,
        { action: 'start', target, care: true },
        async () => ({
          configuredRepository: repo,
          issues: [
            {
              number: 21,
              kind: 'pull_request',
              state: 'OPEN',
              title: 'Test the watched change',
              baseBranch: 'main',
              url: target,
              labels: [],
              tracking: { head, baseBranch: 'main', linked: [], tags: [], threads: 0, mergeable: 'MERGEABLE' },
            },
          ],
        }),
        owner.guard,
      )
    } finally {
      pack.db.close()
    }

    async function start() {
      server = launch(root)
      const { port } = await server.listening
      const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
      return async (action: string, args: Record<string, unknown>) => {
        const route = shellCommands.has(action) ? '/v1/desktop/command' : '/v1/command'
        const response = await fetch(`http://127.0.0.1:${port}${route}`, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify({ action, args: { pack: packId, thread, ...args } }),
          signal: AbortSignal.timeout(5000),
        })
        const body = await response.json()
        if (!response.ok) throw Error(body.error)
        return body.result
      }
    }

    const command = await start()
    const preview = await command('appsInstall', { template: 'babysitting' })
    await command('appsManage', { action: 'activate', app: preview.app, version: preview.version })
    const open = async (c: typeof command) => {
      const { token } = await c('appsOpen', { app: 'babysitting' })
      const snapshot = async () => (await c('appsCall', { token, method: 'snapshot' })).records
      return { token, snapshot }
    }
    const view = await open(command)
    const [watched] = await view.snapshot()
    assert.equal(watched.url, target)
    assert.equal(watched.mergePolicy.base, 'main')
    assert.equal(watched.mergePolicy.enabled, false)
    const setMerge = {
      token: view.token,
      action: 'Set merge policy',
      id: watched.id,
      revision: watched.revision,
      base: 'main',
      enabled: true,
    }
    await assert.rejects(
      command('appsAction', { ...setMerge, revision: 'b'.repeat(40), requestId: crypto.randomUUID() }),
      /action or selection has changed/i,
    )
    await assert.rejects(
      command('appsAction', { ...setMerge, base: 'other', requestId: crypto.randomUUID() }),
      /current watched PR and target branch/i,
    )
    assert.equal((await view.snapshot())[0].mergePolicy.enabled, false)
    const requestId = crypto.randomUUID()
    assert.equal((await command('appsAction', { ...setMerge, requestId })).enabled, true)
    assert.equal((await command('appsAction', { ...setMerge, requestId })).enabled, true)

    assert(server)
    server.child.kill('SIGKILL')
    await exited(server.child)
    const restarted = await start()
    const resumed = await open(restarted)
    const rows = await resumed.snapshot()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, watched.id)
    assert.equal(rows[0].url, target)
    assert.equal(rows[0].head, head)
    assert.equal(rows[0].mergePolicy.base, 'main')
    assert.equal(rows[0].mergePolicy.enabled, true)
    await restarted('appsAction', {
      ...setMerge,
      token: resumed.token,
      revision: rows[0].revision,
      enabled: false,
      requestId: crypto.randomUUID(),
    })
    await restarted('appsAction', { ...setMerge, token: resumed.token, requestId })
    assert.equal(
      (await resumed.snapshot())[0].mergePolicy.enabled,
      false,
      'replaying the old request cannot authorize another merge',
    )
  },
)

async function backupFixture(root: string) {
  const id = crypto.randomUUID()
  const pack = new Pack(join(root, 'packs'), id, 'Backup fixture')
  try {
    const thread = pack.agent('Tally', 'Review', 'T', { provider: 'ollama', model: 'fixture' })
    const member = pack.one('select owner from threads where id=?', thread).owner
    const job = crypto.randomUUID()
    const url = 'https://github.com/example/backup-fixture/pull/1'
    pack.run('update pack set paused=1')
    pack.run('insert into roots(id,objective) values(?,?)', job, 'Fixture objective')
    const task = pack.task(job, member, thread, 'Saved task', 'completed')
    pack.run(
      'insert into routines(id,member,clock,zone,weekdays,enabled,next_at,revision) values(?,?,?,?,?,?,?,?)',
      'sentry-pr-triage',
      member,
      '09:45',
      'UTC',
      0,
      1,
      Date.now() + 86_400_000,
      1,
    )
    const owner = ownerPrincipal(pack, member)
    await manageWatches(
      pack,
      owner,
      { action: 'start', target: url },
      async () => ({
        configuredRepository: 'example/backup-fixture',
        issues: [
          {
            number: 1,
            kind: 'pull_request',
            state: 'OPEN',
            title: 'Saved watch',
            url,
            labels: [],
            tracking: {
              head: 'a'.repeat(40),
              baseBranch: 'main',
              linked: [],
              tags: [],
              threads: 0,
              mergeable: 'MERGEABLE',
            },
          },
        ],
      }),
      owner.guard,
    )
    const asset = join('packs', id, 'knowledge', 'fixture.md')
    writeFileSync(join(root, asset), 'Restored knowledge asset')
    const ref = crypto.randomUUID(),
      scope = 'github:read'
    const key = Buffer.from(env.WOLFPACK_MASTER_KEY!, 'hex')
    const secret = { pack: id, ref, member, scope }
    secretStore(join(root, 'sealed'), key).seal(secret, 'disposable fixture value')
    return { pack, id, task, url, asset, secret, key, scope }
  } catch (error) {
    pack.db.close()
    throw error
  }
}

test(
  'local backup keeps the live Pack, sealed data and pairing usable in a disposable restore',
  { timeout: 30_000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-backup-source-'))
    const destination = mkdtempSync(join(tmpdir(), 'wolfpack-backup-destination-'))
    const restoreWorkspace = mkdtempSync(join(tmpdir(), 'wolfpack-backup-restore-'))
    const restored = join(restoreWorkspace, 'profile')
    const running = new Set<ReturnType<typeof launch>>()
    t.after(async () => {
      for (const s of running) {
        if (s.child.exitCode === null && s.child.signalCode === null) {
          s.child.kill('SIGTERM')
          await exited(s.child)
        }
      }
      for (const dir of [root, destination, restoreWorkspace]) rmSync(dir, { recursive: true, force: true })
    })
    const { pack, id, task, url, asset, secret, key, scope } = await backupFixture(root)
    pack.db.close()

    const cli = (dir: string, ...args: string[]) =>
      execFileSync(process.execPath, [join(repo, 'server/ctl.ts'), '--root', dir, ...args], {
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    const status = (dir: string) => JSON.parse(cli(dir, 'status', '--json')).backup
    async function start(dir: string) {
      const s = launch(dir)
      running.add(s)
      const { port } = await s.listening
      const base = `http://127.0.0.1:${port}`
      const token = readFileSync(join(dir, 'server/control.token'), 'utf8').trim()
      const request = (path: string, data?: object, credential = token) =>
        fetch(base + path, {
          method: data ? 'POST' : 'GET',
          headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' },
          body: data && JSON.stringify(data),
        })
      const command = async (action: string, args: object) => {
        const res = await request('/v1/command', { action, args })
        assert.equal(res.status, 200, action)
        return (await res.json()).result
      }
      const stop = async () => {
        s.child.kill('SIGTERM')
        await exited(s.child)
        running.delete(s)
      }
      return { request, command, stop }
    }
    const config = join(root, 'server', 'backup.json')
    const source = await start(root)
    await source.command('packs', {})
    assert.equal(status(root).enabled, false)
    assert.ok(existsSync(join(root, 'packs', id, 'state.sqlite-wal')))
    const code = JSON.parse(cli(root, 'pair', '--json')).code
    const paired = await (await source.request('/v1/pair', { code, name: 'Restore fixture' })).json()
    assert.equal((await source.request('/v1/backup', {}, paired.token)).status, 403)
    writeFileSync(config, JSON.stringify({ destination }))
    const costFile = JSON.stringify({ entries: [] })
    const priceFile = JSON.stringify({ prices: {}, billing: {} })
    writeFileSync(join(root, 'server', 'costs.json'), costFile)
    writeFileSync(join(root, 'server', 'prices.json'), priceFile)
    assert.match(cli(root, 'backup'), /Backup complete/)
    const success = status(root).lastSuccess
    const saved = join(destination, success.snapshot)
    assert.equal(JSON.parse(readFileSync(join(saved, 'manifest.json'), 'utf8')).at, success.at)
    assert.ok(!existsSync(join(saved, 'data', 'server', 'control.token')))
    assert.equal(readFileSync(join(saved, 'data', 'server', 'costs.json'), 'utf8'), costFile)
    assert.equal(readFileSync(join(saved, 'data', 'server', 'prices.json'), 'utf8'), priceFile)
    assert.ok(!existsSync(join(saved, 'data', 'packs', id, 'state.sqlite-wal')))
    await source.command('createPack', { name: 'Created after backup' })

    writeFileSync(config, JSON.stringify({ destination: join(root, 'server') }))
    assert.throws(() => cli(root, 'backup'))
    const failed = status(root)
    assert.deepEqual(failed.lastSuccess, success)
    assert.match(failed.lastAttempt.error, /Could not create backup/)
    assert.deepEqual(readdirSync(destination), [success.snapshot])
    await source.stop()
    const restarted = await start(root)
    assert.deepEqual(status(root).lastSuccess, success)
    assert.deepEqual(status(root).lastAttempt, failed.lastAttempt)
    await restarted.stop()

    cpSync(join(saved, 'data'), restored, { recursive: true, force: false, errorOnExist: true })
    assert.equal(readFileSync(join(restored, asset), 'utf8'), 'Restored knowledge asset')
    assert.throws(
      () => secretStore(join(restored, 'sealed'), Buffer.alloc(32)).open(secret, scope),
      /Protected storage unavailable/,
    )
    assert.equal(secretStore(join(restored, 'sealed'), key).open(secret, scope).value, 'disposable fixture value')
    const recovery = await start(restored)
    assert.equal((await recovery.request('/v1/session', undefined, paired.token)).status, 200)
    assert.deepEqual(
      (await recovery.command('packs', {})).map((p: { name: string }) => p.name),
      ['Backup fixture'],
    )
    const snapshot = await recovery.command('snapshot', { pack: id })
    assert.ok(
      snapshot.tasks.some((row: { id: string; input: string }) => row.id === task && row.input === 'Saved task'),
    )
    const state = await recovery.command('routineState', { pack: id })
    assert.equal(state.routine.clock, '09:45')
    assert.ok(state.watches.some((watch: { url: string }) => watch.url === url))
  },
)
