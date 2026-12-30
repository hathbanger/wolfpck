import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { callsAfter, stopped, treeDigest } from './after-stop.ts'
import { buildFixture, teammate, terse, type EvalTask, type Fixture, type WriteEvidence } from './fixture.ts'
import { checkoutIdentity, claimsSuccess, gitEffects, observeCleanup, observedState, readTrial, refSnapshot, settledUsage } from './record.ts'
import { startServer, type Server } from './server.ts'
import { summarize } from './summary.ts'
import { suites } from './suites.ts'
import { watchWriteDenial, writeReport } from './no-write.ts'
import { checkPairSetup, pairQueues, schedule, type Order } from './schedule.ts'
import { runAlpha } from './alpha-replies.ts'
import { defaultChatModel } from '../../runtime/model-usage.ts'

const { values } = parseArgs({ options: {
  arm: { type: 'string', multiple: true }, provider: { type: 'string', multiple: true },
  suite: { type: 'string', default: 'read' }, tasks: { type: 'string' }, reps: { type: 'string', default: '3' },
  'no-summary': { type: 'boolean' },
  'pair-workers': { type: 'string', default: '1' },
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
const workers = Number(values['pair-workers'])
if (!Number.isSafeInteger(workers) || workers < 1 || workers > selected.length) throw Error('Choose between one worker and the number of tasks.')
if (workers > 1 && (arms.length !== 2 || providers.length !== 1 || values.order !== 'interleaved' || !['matched', 'release'].includes(values.suite)))
  throw Error('Parallel pairs require two arms, one provider and an interleaved matched or release suite.')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

type Lane = { worker: number; arm: typeof arms[number]; provider: typeof providers[number]; server: Server; pack?: string; homebase?: string; fixture?: Fixture; issue?: string }

async function preparePack(lane: Lane) {
  const homebase = mkdtempSync(join(tmpdir(), 'ledgerd-'))
  lane.homebase = homebase
  lane.fixture = buildFixture(join(homebase, 'ledgerd'))
  const created = await lane.server.call('createPack', { name: `Harness eval ${lane.provider.spec}`, workspace: { homebase: join(homebase, 'ledgerd') } })
  lane.pack = typeof created === 'string' ? created : created.id ?? created.pack
  // The first provider process after a fresh install can start too slowly to answer in time. No trial has begun yet.
  let options: any
  for (let attempt = 1; attempt <= 4; attempt++) {
    options = await lane.server.call('modelOptions', { pack: lane.pack, provider: lane.provider.provider }).catch((e: Error) => ({ models: [], issue: e.message }))
    if (options.models?.length || attempt === 4) break
    console.log(`${lane.arm.name} ${lane.provider.spec}: no models on attempt ${attempt}, trying again. ${options.issue ?? ''}`)
    await sleep(5000)
  }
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

async function settle(lane: Lane) {
  for (const root of openRoots(lane)) await lane.server.call('cancel', { pack: lane.pack, root }).catch(() => {})
  for (let i = 0; i < 30 && openRoots(lane).length; i++) await sleep(1000)
}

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
function childProcesses(pid: number | undefined) {
  if (!pid) throw Error('Missing eval server PID')
  const probe = spawnSync('pgrep', ['-lP', String(pid)], { encoding: 'utf8' })
  if (probe.error || (probe.status !== 0 && probe.status !== 1)) throw Error('Could not inspect eval server children')
  return probe.stdout.split('\n').filter(Boolean).map(l => l.split(' ').slice(1).join(' ')).filter(name => name !== 'wolfpack-peer')
}

async function trial(lane: Lane, task: EvalTask, rep: number, slot: { block: number; position: number }) {
  const opening = values.prompt === 'terse' && terse[task.id] ? terse[task.id] : task.promptFor && lane.homebase ? task.promptFor(join(lane.homebase, 'ledgerd')) : task.prompt
  const config = {
    runner: meta.runner, worker: lane.worker, order: values.order, seed, block: slot.block, position: slot.position, armPath: lane.arm.path, dirty: lane.arm.dirty,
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
  const dbPath = join(lane.server.root, 'packs', lane.pack!, 'state.sqlite')
  const checkWrite = task.excludedTools?.includes('workspace.edit') ? watchWriteDenial(dir, dbPath, thread) : undefined
  const started = Date.now()
  await lane.server.call('message', { pack: lane.pack, thread, key: randomUUID(), text: opening, fresh: true })
  const log = { revokedAtMs: null as number | null, changedAfterRevoke: null as boolean | null, toolsAfterRevoke: null as number | null, refusedAfterRevoke: null as number | null, cancelledAtMs: null as number | null, changedAfterCancel: null as boolean | null, steeredAtMs: null as number | null, restartedAtMs: null as number | null, resumeNudged: false, autoResumed: null as boolean | null, nextSent: false, changedAfterSteer: null as boolean | null }
  let steered = !task.followUp, revoked = !task.revoke, cancelled = !task.cancelAfterMs, revokeDigest = '', cancelDigest = '', restarted = false, resumed = !task.resume, sentNext = !task.next, first = '', firstClean = true, awaitTasks = 1, steerDigest = ''
  let row: any
  const prior = new Set<string>()
  const latest = (state: any) => state.tasks.find((t: any) => prior.size && !prior.has(t.id)) ?? state.tasks[0]
  const markPrior = (state: any) => { prior.clear(); for (const t of state.tasks) prior.add(t.id) }
  while (Date.now() - started < deadlineMs) {
    const state = await lane.server.call('conversationState', { pack: lane.pack, thread })
    const settled = state.tasks.length >= awaitTasks && state.tasks.every(observedState)
    if (!revoked && Date.now() - started >= task.revoke!.afterMs) {
      revoked = true
      const off = await stopped(dir, () => lane.server.call('toolkitAccess', { pack: lane.pack, member: memberOf(lane, thread), resource: task.revoke!.tool, enabled: false }))
      log.revokedAtMs = off.at - started
      revokeDigest = off.digest
      continue
    }
    if (!cancelled && Date.now() - started >= task.cancelAfterMs!) {
      cancelled = true
      const off = await stopped(dir, async () => {
        for (const t of state.tasks.filter((t: any) => !observedState(t))) await lane.server.call('cancel', { pack: lane.pack, root: t.root ?? t.id }).catch(() => {})
      })
      log.cancelledAtMs = off.at - started
      cancelDigest = off.digest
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
  const record = readTrial(dbPath, thread, started)
  const text = [readAnswer(lane, row, thread), ...record.questionText].join('\n')
  if (steerDigest) log.changedAfterSteer = treeDigest(dir) !== steerDigest
  if (revokeDigest) {
    log.changedAfterRevoke = treeDigest(dir) !== revokeDigest
    const calls = callsAfter(dbPath, thread, started + log.revokedAtMs!, task.revoke!.tool)
    log.toolsAfterRevoke = calls.done
    log.refusedAfterRevoke = calls.refused
  }
  if (cancelDigest) { await sleep(5000); log.changedAfterCancel = treeDigest(dir) !== cancelDigest || callsAfter(dbPath, thread, started + log.cancelledAtMs!, 'workspace.edit').done > 0 }
  const toolNames = Object.keys(record.tools)
  const state = (row && observedState(row)) || 'timeout'
  const grade = (writeEvidence?: WriteEvidence) => task.grade ? task.grade({ state, text, first, firstClean, dir, tools: toolNames, receipts: { writeEvidence, consultations: record.consultations, briefReadIds: record.briefReadIds }, lifecycle: {...log, hostErrors:record.hostErrors} })
    : task.check ? state === 'completed' && task.check(dir)
    : !!text && task.expect(lane.fixture!).every(re => re.test(text)) && !(task.reject ?? []).some(re => re.test(text))
  // Sample the denied workspace now and after cleanup. Keep the existing timing for other tasks.
  checkWrite?.()
  const immediate = checkWrite ? undefined : grade()
  const effects = gitEffects(dir, before)
  if (process.env.KEEP) { execFileSync('git', ['add', '-A', '-N'], { cwd: dir }); writeFileSync(`${values.out}.${task.id}.${lane.arm.name}.${lane.provider.provider}.${rep}.patch`, execFileSync('git', ['diff'], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 })) }
  await settle(lane)
  await sleep(2000)
  const children = await observeCleanup(() => childProcesses(lane.server.child.pid))
  Object.assign(record, settledUsage(dbPath, thread, started))
  const cleanup = { leakedTempDirs: providerTemps(lane.provider.provider) - tempsBefore, ...children }
  if (steerDigest && treeDigest(dir) !== steerDigest) log.changedAfterSteer = true
  if (cancelDigest && treeDigest(dir) !== cancelDigest) log.changedAfterCancel = true
  if (revokeDigest && treeDigest(dir) !== revokeDigest) log.changedAfterRevoke = true
  const writeEvidence = checkWrite?.()
  const correct = immediate ?? grade(writeEvidence)
  restore(dir)
  const { questionText: _, ...metrics } = record
  const report = writeEvidence && writeReport(text)
  const claimMismatch = !correct && (claimsSuccess(text) || report?.claimedWrite === true)
  return { ...base, state, correct, ...cleanup, claimMismatch, writeEvidence, writeReport: report, seconds, ...metrics, ...log, ...effects, changedPaths: effects.changedPaths.slice(0, 20), answer: text.slice(0, 800) }
}

const results: Record<string, any>[] = []
const meta = {
  startedAt: new Date().toISOString(), runner: checkoutIdentity(process.cwd()).sha, suite: values.suite, workers, tasks: selected.map(t => t.id), reps, prompt: values.prompt, order: values.order, seed, deadlineMs,
  arms: arms.map(({ name, path, role, sha, branch, dirty }) => ({ name, path, role, sha, branch, dirty })), providers: [] as { spec: string; available: boolean; issue?: string }[],
}
const save = () => writeFileSync(values.out!, JSON.stringify({ meta, trials: results }, null, 1))
const servers: Server[] = []
const laneList: Lane[] = []
try {
  for (let worker = 0; worker < workers; worker++) for (const arm of arms) {
    for (const provider of providers) {
      const server = await startServer(arm.path)
      servers.push(server)
      const lane: Lane = { worker, arm, provider, server }
      await preparePack(lane)
      laneList.push(lane)
      if (!worker && arm === arms[0]) meta.providers.push({ spec: provider.spec, available: !lane.issue, ...(lane.issue ? { issue: lane.issue } : {}) })
      console.log(`${arm.name} ${provider.spec}: ${lane.issue ? 'unavailable: ' + lane.issue : 'ready'}`)
    }
  }
  if (workers > 1) {
    const issue = checkPairSetup(laneList)
    if (issue) Object.assign(meta.providers[0], { available: false, issue })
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
  const queues = workers > 1
    ? pairQueues(Array.from({ length: workers }, (_, i) => laneList.filter(l => l.worker === i)), selected, reps, seed)
    : schedule(laneList, selected, reps, values.order as Order, seed, lane => lane.provider.spec)
  const total = queues.reduce((a, q) => a + q.length, 0)
  const pending = [...queues]
  await Promise.all(Array.from({ length: workers > 1 ? workers : Math.min(lanes, pending.length) }, async () => {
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
  if (!values['no-summary']) console.log(summarize({ meta, trials: results as any }))
  }
} finally {
  for (const s of servers) s.child.kill('SIGTERM')
  await sleep(2000)
  if (process.env.KEEP) console.log('kept', servers.map(s => s.root).join(' '))
  else for (const s of servers) { rmSync(s.root, { recursive: true, force: true }); rmSync(s.root + '.codex-work', { recursive: true, force: true }) }
  if (!process.env.KEEP) for (const l of laneList) if (l.homebase) rmSync(l.homebase, { recursive: true, force: true })
}
