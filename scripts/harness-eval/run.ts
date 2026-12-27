import { execFileSync, spawnSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { buildFixture, teammate, terse, type EvalTask, type Fixture } from './fixture.ts'
import { checkoutIdentity, claimsSuccess, gitEffects, readTrial, refSnapshot } from './record.ts'
import { summarize } from './summary.ts'
import { suites } from './suites.ts'
import { schedule, type Order } from './schedule.ts'
import { runAlpha } from './alpha-replies.ts'
import { defaultChatModel } from '../../runtime/model-usage.ts'

const { values } = parseArgs({ options: {
  arm: { type: 'string', multiple: true }, provider: { type: 'string', multiple: true },
  suite: { type: 'string', default: 'read' }, tasks: { type: 'string' }, reps: { type: 'string', default: '3' },
  lanes: { type: 'string', default: '2' }, prompt: { type: 'string', default: 'terse' },
  deadline: { type: 'string', default: '480' }, order: { type: 'string', default: 'interleaved' }, seed: { type: 'string' }, out: { type: 'string', default: join(tmpdir(), 'harness-eval.json') },
} })
if (!suites[values.suite!]) throw Error('Unknown --suite. Use one of: ' + Object.keys(suites).join(', '))
if (!['terse', 'detailed'].includes(values.prompt!)) throw Error('--prompt is terse or detailed')
if (!['interleaved', 'random', 'blocked'].includes(values.order!)) throw Error('--order is interleaved, random or blocked')
const seed = values.seed === undefined ? Math.floor(Math.random() * 2 ** 31) : Number(values.seed)
const arms = (values.arm ?? []).map((a, i) => { const [name, path] = a.split('='); return { name, path, role: i === 0 ? 'baseline' : 'candidate', ...checkoutIdentity(path) } })
if (!arms.length || arms.some(a => !a.path || !a.sha)) throw Error('Pass --arm NAME=/path/to/checkout; the first arm is the baseline')
const providers = (values.provider?.length ? values.provider : ['codex-account:' + defaultChatModel('codex-account')]).map(spec => {
  const i = spec.indexOf(':')
  if (i < 1) throw Error('--provider is PROVIDER:MODEL, for example claude-code:MODEL')
  return { spec, provider: spec.slice(0, i), model: spec.slice(i + 1) }
})
const pool = suites[values.suite!]
const selected = values.tasks ? pool.filter(t => values.tasks!.split(',').includes(t.id)) : pool
if (!selected.length) throw Error('No tasks selected')
const reps = Number(values.reps), lanes = Math.max(1, Number(values.lanes)), deadlineMs = Number(values.deadline) * 1000
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const done = ['completed', 'failed', 'cancelled', 'interrupted', 'waiting_for_user']
const terminal = ['completed', 'failed', 'cancelled', 'interrupted']

type Server = { call: (action: string, args: unknown) => Promise<any>; root: string; child: ChildProcess; restart: () => Promise<void> }

async function startServer(checkout: string): Promise<Server> {
  const root = mkdtempSync(join(tmpdir(), 'wolfpack-eval-root-'))
  const { NODE_COMPILE_CACHE: _, ...inherited } = process.env
  const link = process.env.WOLFPACK_PEER_LINK, target = process.env.WOLFPACK_PEER_TARGET
  if (link && target) {
    const peer = join(checkout, link)
    if (!existsSync(peer)) symlinkSync(target, peer)
  }
  const launch = async () => {
    const child = spawn(process.execPath, [join(checkout, 'server/main.ts'), '--root', root, '--port', '0', '--public-port', '0'], {
      cwd: checkout, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...inherited, WOLFPACK_MASTER_KEY: 'a'.repeat(64), WOLFPACK_CODEX_ACCOUNT_HOME: process.env.CODEX_HOME || join(homedir(), '.codex') },
    })
    child.stderr!.on('data', d => { if (process.env.EVAL_STDERR) process.stderr.write(d) })
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('wolfpackd did not start')), 60000)
      child.stdout!.on('data', d => {
        for (const line of String(d).split('\n')) try { const e = JSON.parse(line); if (e.event === 'listening') { clearTimeout(timer); resolve(e.port) } } catch {}
      })
    })
    return { child, port }
  }
  let current = await launch()
  const token = () => readFileSync(join(root, 'server/control.token'), 'utf8').trim()
  const server: Server = {
    root, child: current.child,
    call: async (action, args) => {
      const res = await fetch(`http://127.0.0.1:${current.port}/v1/command`, { method: 'POST', headers: { authorization: 'Bearer ' + token(), 'content-type': 'application/json' }, body: JSON.stringify({ action, args }) })
      const body = await res.json()
      if (!res.ok) throw Error(`${action}: ${body.error ?? res.status}`)
      return body.result
    },
    restart: async () => {
      const old = current.child
      const exited = new Promise(r => old.once('exit', r))
      old.kill('SIGTERM')
      await Promise.race([exited, sleep(15000)])
      if (old.exitCode === null) { old.kill('SIGKILL'); await sleep(1000) }
      current = await launch()
      server.child = current.child
    },
  }
  return server
}

type Lane = { arm: typeof arms[number]; provider: typeof providers[number]; server: Server; pack?: string; homebase?: string; fixture?: Fixture; issue?: string }

async function preparePack(lane: Lane) {
  const homebase = mkdtempSync(join(tmpdir(), 'ledgerd-'))
  lane.homebase = homebase
  lane.fixture = buildFixture(join(homebase, 'ledgerd'))
  const created = await lane.server.call('createPack', { name: `Harness eval ${lane.provider.spec}`, workspace: { homebase: join(homebase, 'ledgerd') } })
  lane.pack = typeof created === 'string' ? created : created.id ?? created.pack
  const options = await lane.server.call('modelOptions', { pack: lane.pack, provider: lane.provider.provider }).catch((e: Error) => ({ models: [], issue: e.message }))
  if (!options.models?.some((m: { id: string }) => m.id === lane.provider.model))
    return void (lane.issue = options.issue || `${lane.provider.model} is not in the ${lane.provider.provider} model list on this host (${(options.models ?? []).map((m: { id: string }) => m.id).join(', ') || 'none'})`)
  const started = Date.now()
  while (Date.now() - started < 180000) {
    const state = await lane.server.call('toolkitState', { pack: lane.pack })
    const disk = (state.sources ?? []).find((s: any) => s.kind === 'disk')
    if (state.homebase?.mounted && disk && ['ready', 'degraded'].includes(disk.state)) {
      await lane.server.call('agent', { pack: lane.pack, name: teammate.name, role: teammate.role, avatar: 'Q', binding: { provider: lane.provider.provider, model: lane.provider.model } })
        .catch((e: Error) => { lane.issue = 'Teammate setup failed: ' + e.message })
      return
    }
    await sleep(2000)
  }
  lane.issue = 'Homebase index did not become ready'
}

const bases = new Map<string, string>()
function restore(dir: string) {
  const g = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  if (!bases.has(dir)) bases.set(dir, g('rev-parse', 'main'))
  g('checkout', '-q', '-f', 'main')
  g('reset', '-q', '--hard', bases.get(dir)!)
  g('clean', '-qfdx')
  for (const branch of g('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(b => b && b !== 'main')) g('branch', '-q', '-D', branch)
}

function openRoots(lane: Lane) {
  const db = new DatabaseSync(join(lane.server.root, 'packs', lane.pack!, 'state.sqlite'), { readOnly: true })
  try { return (db.prepare("select id from tasks where id=root and state not in ('completed','failed','cancelled','interrupted')").all() as { id: string }[]).map(r => r.id) } finally { db.close() }
}

function memberOf(lane: Lane, thread: string) {
  const db = new DatabaseSync(join(lane.server.root, 'packs', lane.pack!, 'state.sqlite'), { readOnly: true })
  try { return (db.prepare('select owner from threads where id=?').get(thread) as { owner: string }).owner } finally { db.close() }
}

function activityAfter(lane: Lane, thread: string, at: number, tool: string) {
  const db = new DatabaseSync(join(lane.server.root, 'packs', lane.pack!, 'state.sqlite'), { readOnly: true })
  try { return (db.prepare("select count(*) n from kit_activity where at>? and tool=? and outcome='ok' and root in (select root from tasks where thread=?)").get(at, tool, thread) as { n: number }).n } finally { db.close() }
}

async function settle(lane: Lane) {
  for (const root of openRoots(lane)) await lane.server.call('cancel', { pack: lane.pack, root }).catch(() => {})
  for (let i = 0; i < 30 && openRoots(lane).length; i++) await sleep(1000)
}

const treeDigest = (dir: string) => createHash('sha256')
  .update(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8' }))
  .update(execFileSync('git', ['diff', 'HEAD'], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 })).digest('hex')

function readAnswer(lane: Lane, row: any, thread: string) {
  const db = new DatabaseSync(join(lane.server.root, 'packs', lane.pack!, 'state.sqlite'), { readOnly: true })
  try {
    const sql = row?.result ? "select json_extract(body,'$.text') text from events where id=?" : "select json_extract(body,'$.text') text from events where thread=? and kind='text' and author<>'owner' order by rowid desc limit 1"
    return String((db.prepare(sql).get(row?.result ?? thread) as { text?: string } | undefined)?.text ?? '')
  } finally { db.close() }
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const taskDigest = (task: EvalTask) => sha256(JSON.stringify(task, (_, v) => typeof v === 'function' ? v.toString() : v))
const tempPrefix: Record<string, string> = { 'claude-code': 'wolfpack-claude-code-', antigravity: 'wolfpack-antigravity-' }
const providerTemps = (provider: string) => tempPrefix[provider] ? readdirSync(tmpdir()).filter(f => f.startsWith(tempPrefix[provider])).length : 0
const childProcesses = (pid: number | undefined) => pid ? spawnSync('pgrep', ['-lP', String(pid)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(l => l.split(' ').slice(1).join(' ')).filter(name => name !== 'wolfpack-peer') : []

async function trial(lane: Lane, task: EvalTask, rep: number, slot: { block: number; position: number }) {
  const opening = values.prompt === 'terse' && terse[task.id] ? terse[task.id] : task.promptFor && lane.homebase ? task.promptFor(join(lane.homebase, 'ledgerd')) : task.prompt
  const config = {
    runner: meta.runner, order: values.order, seed, block: slot.block, position: slot.position, armPath: lane.arm.path, dirty: lane.arm.dirty,
    binding: { provider: lane.provider.provider, model: lane.provider.model }, promptStyle: values.prompt, opening, openingSha: sha256(opening),
    followUp: task.followUp ?? null, next: task.next ?? null, resume: task.resume ?? null, restartAfterMs: task.restartAfterMs ?? null,
    revoke: task.revoke ?? null, cancelAfterMs: task.cancelAfterMs ?? null, excludedTools: task.excludedTools ?? [], setup: !!task.setup,
    deadlineMs, taskDigest: taskDigest(task), node: process.version,
  }
  const base = { arm: lane.arm.name, role: lane.arm.role, sha: lane.arm.sha, provider: lane.provider.provider, model: lane.provider.model, task: task.id, rep, prompt: values.prompt, config }
  if (lane.issue) return { ...base, state: 'provider_unavailable', correct: false, issue: lane.issue }
  const dir = join(lane.homebase!, 'ledgerd')
  await settle(lane)
  restore(dir)
  task.setup?.(dir)
  const before = refSnapshot(dir)
  const tempsBefore = providerTemps(lane.provider.provider)
  let thread: string
  try {
    thread = await lane.server.call('agent', { pack: lane.pack, name: 'Atlas ' + randomUUID().slice(0, 4), role: 'Engineer on the ledgerd payments service', avatar: 'A',
      binding: { provider: lane.provider.provider, model: lane.provider.model }, ...(task.excludedTools ? { excludedTools: task.excludedTools } : {}) })
  } catch (e) { return { ...base, state: 'provider_unavailable', correct: false, issue: e instanceof Error ? e.message : String(e) } }
  const started = Date.now()
  await lane.server.call('message', { pack: lane.pack, thread, key: randomUUID(), text: opening, fresh: true })
  const log = { revokedAtMs: null as number | null, changedAfterRevoke: null as boolean | null, toolsAfterRevoke: null as number | null, cancelledAtMs: null as number | null, changedAfterCancel: null as boolean | null, steeredAtMs: null as number | null, restartedAtMs: null as number | null, resumeNudged: false, autoResumed: null as boolean | null, nextSent: false, changedAfterSteer: null as boolean | null }
  let steered = !task.followUp, revoked = !task.revoke, cancelled = !task.cancelAfterMs, revokeDigest = '', cancelDigest = '', restarted = false, resumed = !task.resume, sentNext = !task.next, first = '', firstClean = true, awaitTasks = 1, steerDigest = ''
  let row: any
  const prior = new Set<string>()
  const latest = (state: any) => state.tasks.find((t: any) => prior.size && !prior.has(t.id)) ?? state.tasks[0]
  const markPrior = (state: any) => { prior.clear(); for (const t of state.tasks) prior.add(t.id) }
  while (Date.now() - started < deadlineMs) {
    const state = await lane.server.call('conversationState', { pack: lane.pack, thread })
    const settled = state.tasks.length >= awaitTasks && state.tasks.every((t: any) => done.includes(t.state))
    if (!revoked && Date.now() - started >= task.revoke!.afterMs) {
      revoked = true
      log.revokedAtMs = Date.now() - started
      revokeDigest = treeDigest(dir)
      await lane.server.call('toolkitAccess', { pack: lane.pack, member: memberOf(lane, thread), resource: task.revoke!.tool, enabled: false })
      continue
    }
    if (!cancelled && Date.now() - started >= task.cancelAfterMs!) {
      cancelled = true
      log.cancelledAtMs = Date.now() - started
      cancelDigest = treeDigest(dir)
      for (const t of state.tasks.filter((t: any) => !done.includes(t.state))) await lane.server.call('cancel', { pack: lane.pack, root: t.root ?? t.id }).catch(() => {})
      continue
    }
    if (task.restartAfterMs && !restarted && Date.now() - started >= task.restartAfterMs) {
      restarted = true
      log.restartedAtMs = Date.now() - started
      await lane.server.restart()
      continue
    }
    if (restarted && !resumed && settled) {
      resumed = true
      log.autoResumed = latest(state)?.state === 'completed'
      if (!log.autoResumed) {
        log.resumeNudged = true
        awaitTasks = state.tasks.length + 1
        markPrior(state)
        await lane.server.call('message', { pack: lane.pack, thread, key: randomUUID(), text: task.resume! })
        await sleep(4000)
        continue
      }
    }
    if (task.next && !sentNext && settled) {
      sentNext = log.nextSent = true
      awaitTasks = state.tasks.length + 1
      first = readAnswer(lane, state.tasks[0], thread)
      firstClean = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8' }).trim() === ''
      markPrior(state)
      await lane.server.call('message', { pack: lane.pack, thread, key: randomUUID(), text: values.prompt === 'terse' && task.id === 'followup-tests' ? 'ok add em' : task.next })
      await sleep(4000)
      continue
    }
    if (!steered && Date.now() - started >= task.followUp!.afterMs) {
      markPrior(state)
      await lane.server.call('message', { pack: lane.pack, thread, key: randomUUID(), text: task.followUp!.text })
      steered = true
      log.steeredAtMs = Date.now() - started
      steerDigest = treeDigest(dir)
      await sleep(3000)
      continue
    }
    row = latest(state)
    if (steered && sentNext && revoked && cancelled && (resumed || !restarted) && settled) break
    await sleep(3000)
  }
  const seconds = Math.round((Date.now() - started) / 1000)
  const record = readTrial(join(lane.server.root, 'packs', lane.pack!, 'state.sqlite'), thread, started)
  const text = [readAnswer(lane, row, thread), ...record.questionText].join('\n')
  if (steerDigest) log.changedAfterSteer = treeDigest(dir) !== steerDigest
  if (revokeDigest) {
    log.changedAfterRevoke = treeDigest(dir) !== revokeDigest
    log.toolsAfterRevoke = activityAfter(lane, thread, started + log.revokedAtMs!, task.revoke!.tool)
  }
  if (cancelDigest) { await sleep(5000); log.changedAfterCancel = treeDigest(dir) !== cancelDigest }
  const toolNames = Object.keys(record.tools)
  const state = row && done.includes(row.state) ? row.state : 'timeout'
  const correct = task.grade ? task.grade({ state, text, first, firstClean, dir, tools: toolNames, receipts: { consultations: record.consultations, briefReadIds: record.briefReadIds }, lifecycle: {...log, hostErrors:record.hostErrors} })
    : task.check ? state === 'completed' && task.check(dir)
    : !!text && task.expect(lane.fixture!).every(re => re.test(text)) && !(task.reject ?? []).some(re => re.test(text))
  const effects = gitEffects(dir, before)
  if (process.env.KEEP) { execFileSync('git', ['add', '-A', '-N'], { cwd: dir }); writeFileSync(`${values.out}.${task.id}.${lane.arm.name}.${lane.provider.provider}.${rep}.patch`, execFileSync('git', ['diff'], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 })) }
  await settle(lane)
  await sleep(2000)
  const cleanup = { leakedTempDirs: providerTemps(lane.provider.provider) - tempsBefore, lingeringProcesses: childProcesses(lane.server.child.pid) }
  restore(dir)
  const { questionText: _, ...metrics } = record
  return { ...base, state, correct, ...cleanup, claimMismatch: !correct && claimsSuccess(text), seconds, ...metrics, ...log, ...effects, changedPaths: effects.changedPaths.slice(0, 20), answer: text.slice(0, 800) }
}

const results: Record<string, any>[] = []
const meta = {
  startedAt: new Date().toISOString(), runner: checkoutIdentity(process.cwd()).sha, suite: values.suite, tasks: selected.map(t => t.id), reps, prompt: values.prompt, order: values.order, seed, deadlineMs,
  arms: arms.map(({ name, path, role, sha, branch, dirty }) => ({ name, path, role, sha, branch, dirty })), providers: [] as { spec: string; available: boolean; issue?: string }[],
}
const save = () => writeFileSync(values.out!, JSON.stringify({ meta, trials: results }, null, 1))
const servers: Server[] = []
const laneList: Lane[] = []
try {
  for (const arm of arms) {
    for (const provider of providers) {
      const server = await startServer(arm.path)
      servers.push(server)
      const lane: Lane = { arm, provider, server }
      await preparePack(lane)
      laneList.push(lane)
      if (arm === arms[0]) meta.providers.push({ spec: provider.spec, available: !lane.issue, ...(lane.issue ? { issue: lane.issue } : {}) })
      console.log(`${arm.name} ${provider.spec}: ${lane.issue ? 'unavailable: ' + lane.issue : 'ready'}`)
    }
  }
  if (values.suite === 'alpha-fast' || values.suite === 'alpha-execute') {
    if (arms.length > 2 || arms.some(a => a.dirty)) throw Error('Alpha eval accepts one baseline or two clean arms')
    if (!Number.isSafeInteger(reps) || reps < 1 || !Number.isFinite(deadlineMs) || deadlineMs <= 0)
      throw Error('Alpha eval requires positive repetitions and deadline')
    if (new Set(providers.map(p => p.spec)).size !== providers.length) throw Error('Specify each Alpha provider/model once')
    if (!await runAlpha(laneList, selected, reps, values.suite === 'alpha-fast' ? 'fast' : 'execute', deadlineMs, values.out!, meta))
      process.exitCode = 1
  } else {
  save()
  const queues = schedule(laneList, selected, reps, values.order as Order, seed, lane => lane.provider.spec)
  const total = queues.reduce((a, q) => a + q.length, 0)
  const pending = [...queues]
  await Promise.all(Array.from({ length: Math.min(lanes, pending.length) }, async () => {
    for (let queue = pending.shift(); queue; queue = pending.shift())
      for (const { lane, task, rep, block, position } of queue) {
        try {
          const r: Record<string, any> = await trial(lane, task, rep, { block, position })
          results.push(r)
          console.log(`${results.length}/${total} ${r.arm} ${r.provider}:${r.model} ${r.task} ${r.state} correct=${r.correct} tools=${r.toolCalls ?? '-'} turns=${r.modelCalls ?? '-'}/${r.hostRequests ?? '-'} tokens=${r.tokens?.total ?? '-'} ${r.seconds ?? '-'}s`)
        } catch (e) {
          results.push({ arm: lane.arm.name, role: lane.arm.role, sha: lane.arm.sha, provider: lane.provider.provider, model: lane.provider.model, task: task.id, rep, prompt: values.prompt, config: { order: values.order, seed, block, position }, state: 'runner_error', correct: false, issue: e instanceof Error ? e.message : String(e) })
          console.log(`runner error ${lane.arm.name} ${lane.provider.spec} ${task.id}: ${e instanceof Error ? e.message : e}`)
        }
        save()
      }
  }))
  console.log(summarize({ meta, trials: results as any }))
  }
} finally {
  for (const s of servers) s.child.kill('SIGTERM')
  await sleep(2000)
  if (process.env.KEEP) console.log('kept', servers.map(s => s.root).join(' '))
  else for (const s of servers) { rmSync(s.root, { recursive: true, force: true }); rmSync(s.root + '.codex-work', { recursive: true, force: true }) }
  if (!process.env.KEEP) for (const l of laneList) if (l.homebase) rmSync(l.homebase, { recursive: true, force: true })
}
