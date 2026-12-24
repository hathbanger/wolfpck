import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../../runtime/store.ts'
import { trackConversationWork } from '../../runtime/conversation-work.ts'
import { terminalChat, terminalScope } from '../../runtime/terminal-chat.ts'

export const binding = { provider: 'ollama', model: 'fixture' } as const

export const script = join(import.meta.dirname, '../../scripts/terminal-chat.ts')

export function fixture() {
  const profile = mkdtempSync(join(tmpdir(), 'wp-tc-'))
  const p = new Pack(join(profile, 'packs'), randomUUID(), 'Fixture Pack')
  const lead = p.agent('Nova', 'Lead', 'Q', binding)
  const owner = p.one('select owner from threads where id=?', lead).owner
  return { profile, p, lead, owner }
}

export type Fake = { keys: string[], tasks: string[], respondAfter?: number, mode?: 'work' | 'turn', finish?: 'completed' | 'failed' | 'stopped' | 'never', after?: number }

// Plays the service side of 'message': exact key replay, a tracked task or a foreground turn.
export function fakeService(p: Pack, owner: string, f: Fake) {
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

export function serve(profile: string, p: Pack, onSend: (args: Record<string, any>) => Promise<unknown> | unknown, readDelay = 0) {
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

export function run(args: string[], input: string) {
  const child = spawn(process.execPath, [script, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { out += chunk })
  child.stdin.end(input)
  const timer = setTimeout(() => child.kill(), 40_000)
  return new Promise<{ code: number | null, out: string }>(done => child.on('exit', code => { clearTimeout(timer); done({ code, out }) }))
}

export async function withFixture(body: (f: ReturnType<typeof fixture>) => Promise<void>) {
  const f = fixture()
  try { await body(f) } finally { f.p.db.close(); rmSync(f.profile, { recursive: true, force: true }) }
}
