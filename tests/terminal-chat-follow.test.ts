import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { trackConversationWork } from '../runtime/conversation-work.ts'
import { terminalChat, terminalScope } from '../runtime/terminal-chat.ts'
import { binding, type Fake, fakeService, serve, run, withFixture } from './fixtures/terminal-chat.ts'

test('an unrelated question or blocked task in the chat does not interrupt the tracked report', () =>
  withFixture(async ({ profile, p, lead, owner }) => {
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
    } finally {
      server.close()
    }
  }))

test('a completed task whose delivery is unverified exits 6, and waiting delivery keeps following', () =>
  withFixture(async ({ profile, p, owner }) => {
    const f: Fake = { keys: [], tasks: [], after: 200 }
    const server = await serve(profile, p, async (args) => {
      const id = (await fakeService(p, owner, f)(args)) as string
      p.run(
        "insert into conversation_deliveries(task,operation,state,detail,updated) values(?,'page','waiting','Publishing',?)",
        id,
        Date.now(),
      )
      setTimeout(() => {
        if (p.db.isOpen)
          p.run(
            "update conversation_deliveries set state='unverified',detail='Page link not verified' where task=?",
            id,
          )
      }, 2500)
      return id
    })
    try {
      const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'publish\n')
      assert.equal(code, 6, out)
      assert.match(out, /delivery is unverified: Page link not verified/)
    } finally {
      server.close()
    }
  }))

test('a teammate handoff accepted as the child task is followed through its lead in this chat, not the latest task', () =>
  withFixture(async ({ profile, p, lead, owner }) => {
    const vox = p.agent('Vox', 'Growth', 'V', binding)
    const voxOwner = p.one('select owner from threads where id=?', vox).owner
    const keys: string[] = []
    let leadTask = ''
    const server = await serve(profile, p, (args) => {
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
      setTimeout(() => {
        if (!p.db.isOpen) return
        p.event(lead, decoy, owner, 'text', { text: 'Decoy done' })
        p.run("update tasks set state='completed' where id=?", decoy)
      }, 300)
      setTimeout(() => {
        if (!p.db.isOpen) return
        p.run("update tasks set state='completed' where id=?", child)
        p.event(lead, leadTask, owner, 'text', { text: 'Vox published https://pages.example/traffic' })
        p.run("update tasks set state='completed' where id=?", leadTask)
      }, 3000)
      return child
    })
    try {
      const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'traffic report\n')
      assert.equal(code, 0, out)
      assert.equal(keys.length, 1)
      assert.match(out, /Nova: Vox published https:\/\/pages\.example\/traffic/)
      assert.ok(out.lastIndexOf('Vox published') > out.lastIndexOf('Decoy done'))
    } finally {
      server.close()
    }
  }))

test('piped commands wait for the first read, and a failed command exits 1', () =>
  withFixture(async ({ profile, p, lead, owner }) => {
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
      req.on('data', (chunk) => {
        raw += chunk
      })
      req.on('end', async () => {
        const scope = terminalScope(dir, req.headers.authorization?.slice(7))
        const body = JSON.parse(raw)
        if (!scope) {
          res.writeHead(403).end()
          return
        }
        if (body.action === 'read' && reads++ < 1) {
          await new Promise((done) => setTimeout(done, 6000))
          if (!res.destroyed) res.end('null')
          return
        }
        if (body.action === 'steer') {
          steered.push(body.id)
          res.end('true')
          return
        }
        res.end(JSON.stringify(await terminalChat(p, scope.thread, body, async () => undefined)))
      })
    })
    await new Promise<void>((done) =>
      server.listen(socket, () => {
        writeFileSync(join(dir, 'endpoint'), socket)
        done()
      }),
    )
    try {
      const ok = await run([profile, p.id, lead], '/steer ' + task.slice(0, 8) + ' focus on the PR\n')
      assert.equal(ok.code, 0, ok.out)
      assert.deepEqual(steered, [task])
      const bad = await run([profile, p.id, lead], '/steer nomatch do it\n')
      assert.equal(bad.code, 1, bad.out)
      assert.match(bad.out, /Use \/steer ID instruction/)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  }))

test('a lead that completes at handoff is followed until the teammate work settles and its reply arrives', () =>
  withFixture(async ({ profile, p, lead, owner }) => {
    const vox = p.agent('Vox', 'Growth', 'V', binding)
    const voxOwner = p.one('select owner from threads where id=?', vox).owner
    let child = ''
    const server = await serve(profile, p, (args) => {
      const root = randomUUID()
      p.run('insert into roots(id,objective) values(?,?)', root, args.text)
      const task: string = p.task(root, owner, lead, args.text, 'running')
      trackConversationWork(p, lead, task, args.text, p.event(lead, task, 'owner', 'text', { text: args.text }))
      child = p.task(root, voxOwner, vox, 'Publish report', 'running', task)
      setTimeout(() => {
        if (!p.db.isOpen) return
        p.event(lead, task, owner, 'text', { text: 'Vox’s assignment is queued; no Page yet.' })
        p.run("update tasks set state='completed' where id=?", task)
      }, 300)
      setTimeout(() => {
        if (!p.db.isOpen) return
        p.run("update tasks set state='completed' where id=?", child)
        p.event(lead, task, owner, 'text', { text: 'Verified Page: https://pages.example/traffic' })
      }, 4000)
      return task
    })
    try {
      const { code, out } = await run(['--wait=30', profile, p.id, 'Nova'], 'report\n')
      assert.equal(code, 0, out)
      assert.match(out, /no Page yet/)
      assert.match(out, /Nova: Verified Page: https:\/\/pages\.example\/traffic/)
      assert.ok(out.indexOf('Verified Page') > out.indexOf('no Page yet'))
    } finally {
      server.close()
    }
  }))

test('a completed lead with teammate work still open times out instead of reporting the acknowledgement', () =>
  withFixture(async ({ profile, p, lead, owner }) => {
    const vox = p.agent('Vox', 'Growth', 'V', binding)
    const voxOwner = p.one('select owner from threads where id=?', vox).owner
    const server = await serve(profile, p, (args) => {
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
    } finally {
      server.close()
    }
  }))
