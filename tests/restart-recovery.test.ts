import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { saveWorkspace } from '../runtime/pack-config.ts'
import { noteRestart, restartLimit, resumeAfterRestart } from '../runtime/restart-recovery.ts'
import { Pack } from '../runtime/store.ts'
import { agentPrincipal, invoke, maintain, toolkitCommand } from '../runtime/toolkit/host.ts'
import { refreshMounts } from '../runtime/toolkit/mount-identity.ts'
import { mountedRoot, queue, tick } from '../runtime/toolkit/sources.ts'

const binding = { provider: 'ollama', model: 'fixture' } as const

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'wolf-restart-')))
  const packs = join(dir, 'packs'),
    id = randomUUID(),
    homebase = join(dir, 'workspaces', id)
  await mkdir(packs)
  await mkdir(homebase, { recursive: true })
  await writeFile(join(homebase, 'README.md'), 'Same checkout')
  let p = new Pack(packs, id, 'Restart fixture')
  t.after(async () => {
    p.db.close()
    await rm(dir, { recursive: true, force: true })
  })
  saveWorkspace(p, 'Restart fixture', {
    homebase,
    location: 'server',
    repository: 'https://github.com/example/fixture',
    instructionMode: 'none',
    instructionFile: '',
    instructionText: '',
  })
  const source = await toolkitCommand(p, 'toolkitHomebase', { expected: homebase })
  await tick(p)
  const thread = p.agent('Reader', 'Reads source', 'R', binding)
  return {
    get p() {
      return p
    },
    dir,
    homebase,
    thread,
    source: () => p.one('select * from kit_sources where id=?', source),
    // What a reboot does: the volume returns under another number.
    renumber: () => p.run('update kit_sources set device=device+1 where id=?', source),
    restart() {
      p.db.close()
      p = new Pack(packs, id)
      return p
    },
    start(text: string) {
      const thread = p.agent('Worker ' + randomUUID().slice(0, 8), 'Works', 'W', binding)
      const task = p.message(thread, text),
        row = p.claim()!
      assert.equal(row.id, task)
      const run = randomUUID()
      p.run(
        'insert into segments(id,thread,task,manifest) values(?,?,?,?)',
        run,
        thread,
        task,
        JSON.stringify({ workspace: { homebase } }),
      )
      return { task, thread, root: row.root as string, run, principal: agentPrincipal(p, row, run) }
    },
    activity: (work: { root: string; run: string; thread: string }, tool: string, outcome: string) =>
      p.run(
        `insert into kit_activity(id,actor,member,profile,session,run,root,tool,provider,config,at,finished,outcome,evidence)
        values(?,'agent',(select owner from threads where id=?),'default',?,?,?,?,'native',0,?,null,?,'[]')`,
        randomUUID(),
        work.thread,
        work.thread,
        work.run,
        work.root,
        tool,
        Date.now(),
        outcome,
      ),
    state: (task: string) => p.one('select state from tasks where id=?', task).state,
  }
}

test('approved folders survive any number of volume renumberings without the owner', async (t) => {
  const f = await fixture(t)
  assert.ok(f.source().birth)
  for (let reboot = 0; reboot < 5; reboot++) {
    f.renumber()
    await assert.rejects(mountedRoot(f.p, f.source()), /mount was replaced/)
    f.restart()
    assert.equal(refreshMounts(f.p), 1)
    assert.equal(await mountedRoot(f.p, f.source()), f.homebase)
    await tick(f.p)
    assert.equal(f.source().state, 'ready')
  }
  assert.equal(refreshMounts(f.p), 0)
  assert.equal(f.p.one("select count(*) n from kit_receipts where kind='toolkit.source.remount'").n, 5)
})

test('a source approved before creation times were saved reconnects only across a real boot', async (t) => {
  const f = await fixture(t)
  f.renumber()
  f.p.run('update kit_sources set birth=null')
  assert.equal(refreshMounts(f.p, f.source().indexed - 1), 0)
  assert.equal(refreshMounts(f.p, f.source().indexed + 1), 1)
  assert.ok(f.source().birth)
})

test('a replaced folder that cannot be matched to the approved one still needs the owner', async (t) => {
  const f = await fixture(t)
  await rename(f.homebase, join(f.dir, 'previous'))
  await mkdir(f.homebase)
  f.renumber()
  assert.equal(refreshMounts(f.p, Date.now() + 1000), 0)
  await assert.rejects(mountedRoot(f.p, f.source()), /mount was replaced/)

  const stat = await import('node:fs').then((fs) => fs.statSync(f.homebase, { bigint: true }))
  f.p.run('update kit_sources set inode=?', Number(stat.ino))
  assert.equal(
    refreshMounts(f.p, Date.now() + 1000),
    0,
    'a reused inode with another creation time is a different folder',
  )
})

test('a fresh clone at the homebase path is approved without the owner, but another project is not', async (t) => {
  const f = await fixture(t)
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim()
  git(f.homebase, 'init', '-q')
  git(f.homebase, 'add', '.')
  git(f.homebase, 'commit', '-qm', 'Approved')
  queue(f.p, f.source().id)
  await tick(f.p)
  assert.equal(f.source().commit_hash, git(f.homebase, 'rev-parse', 'HEAD'))
  const original = join(f.dir, 'original')
  const before = f.source()
  await rename(f.homebase, original)

  await mkdir(f.homebase)
  git(f.homebase, 'init', '-q')
  git(f.homebase, 'commit', '-qm', 'Unrelated', '--allow-empty')
  assert.equal(refreshMounts(f.p), 0)
  await rm(f.homebase, { recursive: true })

  git(f.dir, 'clone', '-q', original, f.homebase)
  assert.equal(refreshMounts(f.p), 1)
  assert.equal(await mountedRoot(f.p, f.source()), f.homebase)
  assert.notEqual(f.source().inode, before.inode)
  assert.equal(f.p.one("select count(*) n from kit_receipts where kind='toolkit.source.replace'").n, 1)
  await tick(f.p)
  assert.equal(f.source().state, 'ready')
})

test('many tasks blocked by one unavailable folder ask once and all continue when it returns', async (t) => {
  const f = await fixture(t)
  const offline = join(f.dir, 'offline')
  await rename(f.homebase, offline)
  queue(f.p, f.source().id)
  await tick(f.p)
  assert.equal(f.source().state, 'failed')
  const tasks: string[] = []
  for (let n = 0; n < 4; n++) {
    const work = f.start(`Reproduce fault ${n}`)
    const failed = await invoke(f.p, work.principal, 'computer.run', {
      command: 'git',
      args: ['status'],
      location: 'workspace',
    })
    assert.equal(failed.outcome, 'stale', failed.summary)
    const asked = await invoke(f.p, work.principal, 'team.ask_owner', {
      question: 'Will you approve the replacement checkout in Toolkit → Sources for this test?',
    })
    assert.equal(asked.outcome, 'ok', asked.summary)
    tasks.push(work.task)
  }
  assert.deepEqual(tasks.map(f.state), [
    'waiting_for_input',
    'waiting_for_event',
    'waiting_for_event',
    'waiting_for_event',
  ])
  assert.equal(f.p.one("select count(*) n from cards where state='pending'").n, 1)
  await rename(offline, f.homebase)
  f.restart()
  for (let n = 0; n < 4 && f.p.rows("select 1 from tasks where state!='queued'").length; n++) {
    queue(f.p, f.source().id)
    await maintain(f.p)
  }
  assert.deepEqual(tasks.map(f.state), Array(4).fill('queued'))
  assert.equal(f.p.one("select count(*) n from cards where state='pending'").n, 0)
})

test('work running at a restart continues by itself, unless an action that nobody can check may have landed', async (t) => {
  const f = await fixture(t)
  const plain = f.start('Summarize the release notes')
  const reading = f.start('Read the source')
  f.activity(reading, 'source.read', 'running')
  const sending = f.start('Publish the update')
  f.activity(sending, 'connections.send', 'running')
  const command = f.start('Run the build')
  f.activity(command, 'computer.terminal', 'running')
  const stopped = f.start('Drop this one')
  f.restart()
  f.p.cancel(stopped.root)
  assert.deepEqual(resumeAfterRestart(f.p), { resumed: 2, held: 2 })
  assert.deepEqual(
    [plain, reading, command, sending, stopped].map((x) => f.state(x.task)),
    ['queued', 'queued', 'interrupted', 'interrupted', 'cancelled'],
  )
  assert.deepEqual(resumeAfterRestart(f.p), { resumed: 0, held: 0 })
})

test('a clean shutdown also resumes, and a task that keeps stopping the server does not loop', async (t) => {
  const f = await fixture(t)
  const work = f.start('Long job')
  for (let n = 0; n < restartLimit; n++) {
    noteRestart(f.p)
    f.p.finish(f.p.one('select * from tasks where id=?', work.task), 'interrupted')
    f.restart()
    assert.deepEqual(resumeAfterRestart(f.p), { resumed: 1, held: 0 })
    assert.equal(f.p.claim()!.id, work.task)
  }
  f.restart()
  assert.deepEqual(resumeAfterRestart(f.p), { resumed: 0, held: 1 })
  assert.equal(f.state(work.task), 'interrupted')
})
