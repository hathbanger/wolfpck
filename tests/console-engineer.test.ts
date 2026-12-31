import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { consoleAgent } from '../server/console/agent.ts'
import { engineer } from '../server/console/engineer.ts'
import { callTool, type ToolDeps } from '../server/console/tools.ts'
import { telemetry } from '../server/telemetry.ts'
import { Pack } from '../runtime/store.ts'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'wp-engineer-')))
const live = join(base, 'live')
const root = join(base, 'root')
const packs = join(root, 'packs')
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
mkdirSync(live, { recursive: true })
mkdirSync(packs, { recursive: true })
sh(live, 'init', '-q', '-b', 'main')
sh(live, 'config', 'user.email', 'test@example.com')
sh(live, 'config', 'user.name', 'Test')
writeFileSync(join(live, 'README.md'), 'live\n')
sh(live, 'add', '-A')
sh(live, 'commit', '-q', '-m', 'start')
const packId = crypto.randomUUID()
const pack = new Pack(packs, packId, 'Live')
pack.agent('Tally', 'Review', 'T', { provider: 'ollama', model: 'fixture' })
pack.db.close()

let restarted = 0
let supervised = false
const e = engineer({ root, live, packs, supervised: () => supervised, restart: () => restarted++ })
const deps = {} as ToolDeps
const approvals: string[] = []
let answer = true
const ctx = {
  approve: async (summary: string) => {
    approvals.push(summary)
    if (!answer) throw Error('The owner declined this.')
  },
  afterTurn: () => {},
  signal: new AbortController().signal,
}
const call = (name: string, input: unknown) => callTool(name, input, deps, ctx)
test.after(() => rmSync(base, { recursive: true, force: true }))

test('the engineer works in its own worktree and stays inside it', async () => {
  const w = (await call('workspace', {})) as { workspace: string; branch: string }
  assert.equal(w.workspace, e.workspace)
  assert.equal(w.branch, 'engineer/workspace')
  await call('write_file', { path: 'src/hello.ts', content: 'export const hi = 1\n' })
  assert.equal(readFileSync(join(e.workspace, 'src/hello.ts'), 'utf8'), 'export const hi = 1\n')
  assert.equal(existsSync(join(live, 'src/hello.ts')), false)
  await call('edit_file', { path: 'src/hello.ts', old_text: '= 1', new_text: '= 2' })
  assert.match(readFileSync(join(e.workspace, 'src/hello.ts'), 'utf8'), /= 2/)
  await assert.rejects(call('write_file', { path: '../escape.txt', content: 'x' }), /inside the checkout/)
  await assert.rejects(call('write_file', { path: '.env', content: 'x' }), /secret/)
  await assert.rejects(call('edit_file', { path: 'src/hello.ts', old_text: 'missing', new_text: 'x' }), /not found/)
})

test('shell commands are sandboxed to the workspace, localhost and no credentials', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-test-should-not-leak'
  try {
    const env = (await call('shell', { command: 'echo "key=[$ANTHROPIC_API_KEY]"; pwd' })) as { code: number; output: string }
    assert.equal(env.code, 0)
    assert.match(env.output, /key=\[\]/)
    assert.match(env.output, new RegExp(e.workspace.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  } finally {
    delete process.env.ANTHROPIC_API_KEY
  }
  const inside = (await call('shell', { command: 'echo ok > made.txt && cat made.txt' })) as { code: number; output: string }
  assert.equal(inside.code, 0)
  const outside = join(base, 'outside.txt')
  const blocked = (await call('shell', { command: `echo no > "${outside}"` })) as { code: number }
  assert.notEqual(blocked.code, 0)
  assert.equal(existsSync(outside), false)
  const net = (await call('shell', {
    command: `"${process.execPath}" -e "require('net').connect(443,'1.1.1.1').on('connect',()=>{console.log('reached');process.exit(0)}).on('error',(e)=>{console.log(e.code);process.exit(3)})"`,
    timeout_s: 20,
  })) as { code: number; output: string }
  assert.doesNotMatch(net.output, /reached/)
  const local = (await call('shell', {
    command: `"${process.execPath}" -e "const s=require('net').createServer(c=>c.end('hi')).listen(0,'127.0.0.1',()=>require('net').connect(s.address().port,'127.0.0.1').on('data',d=>{console.log(String(d));process.exit(0)}))"`,
    timeout_s: 20,
  })) as { code: number; output: string }
  assert.equal(local.code, 0, local.output)
  assert.match(local.output, /hi/)
})

test('shell commands reach the socket files of their own tests and no others', async (t) => {
  const listen = (path: string) => {
    const server = createServer((connection) => connection.end('reached'))
    t.after(() => server.close())
    return new Promise<string>((ok) => server.listen(path, () => ok(path)))
  }
  const connect = async (path: string) => {
    const script = `require('net').connect('${path}').on('data',d=>console.log(String(d))).on('error',e=>console.log(e.code))`
    return ((await call('shell', { command: `"${process.execPath}" -e "${script}"`, timeout_s: 20 })) as { output: string }).output
  }
  const outside = mkdtempSync('/tmp/wp-sock-')
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  assert.match(await connect(await listen(`/tmp/wolfpack-${crypto.randomUUID()}.sock`)), /reached/)
  assert.match(await connect(await listen(join(outside, 'a.sock'))), /EPERM/)
  const own = "const s=require('net').createServer(c=>c.end('reached')).listen('own.sock',()=>require('net').connect('own.sock').on('data',d=>{console.log(String(d));process.exit()}))"
  assert.match(((await call('shell', { command: `"${process.execPath}" -e "${own}"`, timeout_s: 20 })) as { output: string }).output, /reached/)
})

test('commits need a feature branch and carry attribution', async () => {
  rmSync(join(e.workspace, 'made.txt'), { force: true })
  await assert.rejects(call('git_branch', { name: 'main' }), /feature branch/)
  await call('git_branch', { name: 'engineer/hello' })
  const out = (await call('git_commit', { message: 'Add hello\n\nA greeting for the test.' })) as string
  assert.match(out, /Add hello/)
  assert.match(sh(e.workspace, 'log', '-1', '--format=%B'), /Co-Authored-By: Claude Opus 5\.5/)
  assert.equal(sh(live, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  assert.equal(existsSync(join(live, 'src/hello.ts')), false)
})

test('publishing waits for the owner and stops when declined', async () => {
  approvals.length = 0
  answer = false
  await assert.rejects(call('git_push', { branch: 'engineer/hello' }), /declined/)
  assert.match(approvals[0], /Push branch `engineer\/hello`/)
  await assert.rejects(call('git_push', { branch: 'main' }), /not allowed/)
  assert.equal(approvals.length, 1)
  answer = true
})

test('live Pack writes need approval and apply in one transaction', async () => {
  const count = () => {
    const db = new DatabaseSync(join(packs, packId, 'state.sqlite'), { readOnly: true })
    try {
      return (db.prepare('select count(*) n from agents').get() as { n: number }).n
    } finally {
      db.close()
    }
  }
  answer = false
  await assert.rejects(call('write_pack', { pack: packId, sql: 'delete from agents', why: 'Test a decline' }), /declined/)
  assert.equal(count(), 1)
  answer = true
  await assert.rejects(call('write_pack', { pack: packId, sql: "update agents set name = 'Gone'; select * from no_such_table", why: 'Test a rollback' }), /no such table/)
  assert.equal(count(), 1)
  const r = (await call('write_pack', { pack: packId, sql: "update agents set name = 'Tally 2'", why: 'Rename' })) as { committed: boolean; rowsChanged: number }
  assert.equal(r.committed, true)
  assert.equal(r.rowsChanged, 1)
  await assert.rejects(call('write_pack', { pack: packId, sql: "attach database 'x' as y", why: 'Nope nope' }), /not allowed/)
})

test('deploy refuses without a supervisor, with uncommitted work, or when it is not a fast-forward', async () => {
  supervised = false
  await assert.rejects(call('deploy', {}), /not running under the desktop app or its LaunchAgent/)
  supervised = true
  writeFileSync(join(e.workspace, 'dirty.txt'), 'x')
  await assert.rejects(call('deploy', {}), /Commit or discard/)
  rmSync(join(e.workspace, 'dirty.txt'))
  writeFileSync(join(live, 'other.md'), 'diverged\n')
  sh(live, 'add', '-A')
  sh(live, 'commit', '-q', '-m', 'live moved on')
  await assert.rejects(call('deploy', {}), /does not contain the live commit/)
  assert.equal(restarted, 0)
})

test('the assistant holds a gated tool until the owner answers in the console', async () => {
  const replies = [
    { content: [{ type: 'tool_use', id: 'tu_1', name: 'write_pack', input: { pack: packId, sql: "update agents set name = 'Approved'", why: 'Owner asked' } }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' },
  ]
  const fake = {
    beta: {
      messages: {
        stream: () => {
          const m = { ...replies.shift()!, usage: { input_tokens: 1, output_tokens: 1 } }
          return { on: () => {}, finalMessage: async () => m }
        },
      },
    },
  }
  const dir = join(base, 'chats')
  const agent = consoleAgent(dir, { ...deps, telemetry: await telemetry() } as never, () => fake as never)
  const events: Record<string, unknown>[] = []
  const turn = agent.turn(undefined, 'rename Tally', (ev) => events.push(ev), new AbortController().signal)
  let pending: { id: string; tool: string }[] = []
  for (let i = 0; i < 100 && !pending.length; i++) {
    await new Promise((r) => setTimeout(r, 20))
    pending = agent.approvals()
  }
  assert.equal(pending.length, 1)
  assert.equal(pending[0].tool, 'write_pack')
  assert.ok(events.some((ev) => ev.type === 'approval'))
  assert.equal(agent.decide(pending[0].id, true), true)
  await turn
  assert.ok(events.some((ev) => ev.type === 'approval_result' && ev.approved === true))
  assert.ok(events.some((ev) => ev.type === 'tool_result' && ev.ok === true))
  assert.equal(agent.approvals().length, 0)
  const db = new DatabaseSync(join(packs, packId, 'state.sqlite'), { readOnly: true })
  assert.equal((db.prepare('select name from agents').get() as { name: string }).name, 'Approved')
  db.close()
})
