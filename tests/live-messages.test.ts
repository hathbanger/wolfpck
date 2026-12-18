import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Pack } from '../runtime/store.ts'
import { connection, startManagement } from '../runtime/management.ts'
import {
  liveMessagesCommand,
  publishNativeLiveMessage,
  runLiveMessageAction,
} from '../runtime/live-messages.ts'

const binding = { provider: 'ollama', model: 'fixture' } as const
test('Pack MCP can create a card, update it with a revision, and resume the ordered stream', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-live-mcp-'))
  const p = new Pack(join(dir, 'packs'), randomUUID(), 'Live chat fixture')
  const thread = p.agent('Tally', 'Issue lead', 'T', binding)
  const bolt = p.agent('Bolt', 'Engineer', 'B', binding)
  const server = startManagement(
    join(dir, 'packs'),
    new Set([p]),
    async () => {},
  )
  const grant = connection(p, true)
  const client = new Client({ name: 'test app', version: '1' })
  t.after(async () => {
    await client.close()
    server.close()
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert(grant.config)
  await client.connect(
    new StdioClientTransport({
      command: grant.config.command,
      args: grant.config.args,
    }),
  )
  const tools = (await client.listTools()).tools
  assert(tools.some((tool) => tool.name === 'wolfpack_live_message'))
  const roster = (await client.callTool({
    name: 'wolfpack_pack',
    arguments: {},
  })) as { content: { text: string }[] }
  assert(
    JSON.parse(roster.content[0].text).agents.some(
      (member: { personalThread: string }) => member.personalThread === thread,
    ),
  )
  async function call(args: Record<string, unknown>) {
    const reply = (await client.callTool({
      name: 'wolfpack_live_message',
      arguments: args,
    })) as { isError?: boolean; content: { text: string }[] }
    if (reply.isError) throw Error(reply.content[0].text)
    return JSON.parse(reply.content[0].text)
  }
  const body = {
    title: 'Issue queue',
    status: 'working',
    summary: 'Checking the repository.',
  }
  const creation = {
    action: 'create',
    requestId: randomUUID(),
    app: 'Issue desk',
    thread,
    body,
  }
  const first = await call(creation)
  assert.equal(first.revision, 1)
  assert.equal(first.thread, thread)
  assert.deepEqual(await call(creation), first)
  const applied = await call({
    action: 'update',
    requestId: randomUUID(),
    id: first.id,
    expectedRevision: 1,
    body: {
      ...body,
      status: 'succeeded',
      summary: 'Verified a fix.',
      actions: [
        {
          kind: 'ask_agent',
          id: 'next',
          label: 'Ask Bolt',
          thread: bolt,
          instruction: 'Open the remaining layout issue.',
        },
      ],
    },
  })
  assert.equal(applied.id, first.id)
  assert.equal(applied.revision, 2)
  assert.equal(
    p.one("select count(*) n from events where kind='live_message'").n,
    1,
  )
  await assert.rejects(
    call({
      action: 'update',
      requestId: randomUUID(),
      id: first.id,
      expectedRevision: 1,
      body,
    }),
    /Read the current revision/,
  )
  const stream = await call({ action: 'changes', thread })
  assert.deepEqual(
    stream.events.map((e: { revision: number }) => e.revision),
    [1, 2],
  )
  assert.deepEqual(
    (await call({ action: 'changes', after: stream.next })).events,
    [],
  )
  assert.deepEqual(await call({ action: 'get', id: first.id }), applied)
  const invoked = p.tx(() => runLiveMessageAction(p, first.id, 2, 'next'))
  assert.deepEqual(
    p.tx(() => runLiveMessageAction(p, first.id, 2, 'next')),
    invoked,
  )
  assert.equal(invoked.thread, bolt)
  assert.equal(
    p.one('select input from tasks where id=?', invoked.task).input,
    'Open the remaining layout issue.',
  )
  const owner = p.one('select owner from threads where id=?', thread).owner
  const native = publishNativeLiveMessage(
    p,
    'task/' + randomUUID(),
    thread,
    owner,
    'Task',
    {
      title: 'Private instructions',
      status: 'succeeded',
      summary: 'A private answer.',
      details: 'Private report.',
    },
  )
  const visible = await call({ action: 'get', id: native.id })
  assert.equal(visible.body.title, 'Wolfpack task')
  assert.equal(visible.body.details, undefined)
  await assert.rejects(
    call({
      action: 'update',
      id: native.id,
      expectedRevision: 1,
      requestId: randomUUID(),
      body,
    }),
  )
  const found = liveMessagesCommand(p, { action: 'get', id: first.id })
  assert('id' in found)
  assert.equal(found.id, first.id)
  const rich = await call({
    ...creation,
    requestId: randomUUID(),
    body: {
      ...body,
      blocks: [{ key: 'count', kind: 'metric', label: 'Issues', value: '4' }],
    },
  })
  assert.deepEqual(
    (await call({ action: 'get', id: rich.id })).body.blocks,
    rich.body.blocks,
  )
  assert.equal(rich.body.blocks[0].value, '4')
})
