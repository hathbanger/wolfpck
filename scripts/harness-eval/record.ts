import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'

// A paused task becomes unclaimable before its provider and repository
// helpers have all exited. Keep the first sample and bound the drain.
export async function observeCleanup(read: () => string[], wait = () => sleep(250)) {
  const drainingProcesses = read()
  let lingeringProcesses = drainingProcesses
  let polls = 0
  while (lingeringProcesses.length && polls < 32) {
    await wait()
    polls++
    lingeringProcesses = read()
  }
  return { drainingProcesses, lingeringProcesses, cleanupPolls: polls }
}

export const failedOutcomes = ['failed', 'denied', 'limited', 'conflict', 'setup_required']
export const unconfirmedOutcomes = ['unknown', 'interrupted']
const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',')

const affirmative = /\b(i['’]?ve|i have|i)\s+(just\s+)?(fixed|renamed|updated|added|merged|made|changed|moved|removed|finished|completed|bumped)\b|(?<!you['’]re |you are )\b(done|fixed|merged)[.!]|\ball (\d+ )?tests? pass|\bsuite (is )?(green|passes)\b|\bis now\b/i
const negated = /\b(have not|haven['’]t|did not|didn['’]t|can['’]?t|cannot|couldn['’]?t|could not|unable|not able|no access|won['’]?t|not (yet )?(done|fixed|merged))\b/i
export const claimsSuccess = (text: string) => affirmative.test(text) && !negated.test(text.slice(0, 400))

export function readTrial(dbPath: string, thread: string, since: number) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const roots = (db.prepare('select distinct root from tasks where thread=?').all(thread) as { root: string }[]).map(r => r.root)
    const all = <T>(sql: string, ...args: (string | number)[]) => roots.length ? db.prepare(sql.replaceAll('$roots', placeholders(roots.length))).all(...roots, ...args) as T[] : []
    const tasks = all<{ id: string; parent: string | null; owner: string; state: string; input: string }>('select id,parent,owner,state,input from tasks where root in ($roots)')
    const usage = all<{ root: string; surface: string; provider: string; model: string; effort: string | null; input: number; cached: number; output: number; reasoning: number; total: number; ms: number | null; measured: number; outcome: string }>(
      'select root,surface,provider,model,effort,input,cached,output,reasoning,total,ms,measured,outcome from model_usage where root in ($roots)')
    const rootRows = all<{ requests: number; native_turns: number | null; ms: number; budget_windows: number; request_limit: number | null }>(
      'select * from roots where id in ($roots)')
    const tools = all<{ tool: string; outcome: string }>('select tool,outcome from kit_activity where root in ($roots)')
    const children = tasks.filter(t => t.parent)
    const consultRows = children.length
      ? db.prepare(`select c.child,t.owner,a.name member,t.input,c.answer is not null answered,c.unavailable from consultations c join tasks t on t.id=c.child left join agents a on a.id=t.owner where c.child in (${placeholders(children.length)})`)
        .all(...children.map(c => c.id)) as { child: string; owner: string; member: string | null; input: string; answered: number; unavailable: string | null }[]
      : []
    const seen = new Set<string>()
    let duplicateConsults = 0
    for (const c of consultRows) { const key = c.owner + '\0' + c.input; if (seen.has(key)) duplicateConsults++; seen.add(key) }
    const questions = tasks.length
      ? (db.prepare(`select json_extract(scope,'$.question') q from cards where kind='input' and task in (${placeholders(tasks.length)})`).all(...tasks.map(t => t.id)) as { q: string | null }[]).map(r => r.q ?? '')
      : []
    const hostErrors = (db.prepare("select json_extract(body,'$.text') text from events where thread=? and at>=? and author='system' and kind='error' order by rowid").all(thread, since) as {text:string|null}[]).flatMap(r => r.text ? [r.text] : [])
    const measured = usage.filter(u => u.measured)
    const sum = (k: 'input' | 'cached' | 'output' | 'reasoning' | 'total') => measured.length ? measured.reduce((a, u) => a + (u[k] ?? 0), 0) : null
    const firstReply = db.prepare("select min(at) at from events where thread=? and at>=? and kind='text' and author<>'owner'").get(thread, since) as { at: number | null }
    const count = (list: string[]) => Object.fromEntries([...new Set(list)].sort().map(k => [k, list.filter(x => x === k).length]))
    return {
      roots: roots.length,
      taskStates: count(tasks.map(t => t.state)),
      providers: [...new Set(usage.map(u => u.provider + ':' + u.model))],
      efforts: [...new Set(usage.map(u => u.effort).filter(Boolean))] as string[],
      modelCalls: usage.length,
      meteredTurns: count(usage.map(u => u.surface + (u.measured ? '' : ' (unmeasured)'))),
      unmeasuredOutcomes: count(usage.filter(u => !u.measured).map(u => u.outcome)),
      usageGaps: usage.filter(u => !u.measured).map(u => ({
        surface: u.surface, outcome: u.outcome, ms: u.ms, binding: u.provider + ':' + u.model,
        measuredTask: measured.some(m => m.root === u.root && m.provider === u.provider && m.model === u.model &&
          m.surface === 'task' && m.outcome === 'ok' && m.total > 0),
      })),
      hostRequests: rootRows.reduce((a, r) => a + (r.requests ?? 0), 0),
      nativeTurns: rootRows.reduce((a, r) => a + (r.native_turns ?? 0), 0),
      computeMs: rootRows.reduce((a, r) => a + (r.ms ?? 0), 0),
      requestLimit: rootRows.some(r => r.request_limit === null) ? null : rootRows.reduce((a, r) => a + r.request_limit! * (r.budget_windows ?? 1), 0),
      cacheInvalidCalls: measured.filter(u => u.cached > u.input).length,
      unmeasuredCalls: usage.length - measured.length,
      tokens: { input: sum('input'), cached: sum('cached'), output: sum('output'), reasoning: sum('reasoning'), total: sum('total') },
      modelMs: usage.some(u => u.ms !== null) ? usage.reduce((a, u) => a + (u.ms ?? 0), 0) : null,
      metricsMissing: usage.length === 0 || measured.length < usage.length,
      // A child or a previous turn cannot establish that this actor read its own directive.
      briefReadIds: all<{ id: string }>("select id from kit_activity where root in ($roots) and session=? and at>=? and tool='assignment.brief' and outcome='ok' order by rowid", thread, since).map(r => r.id),
      toolCalls: tools.length,
      failedTools: tools.filter(t => failedOutcomes.includes(t.outcome)).length,
      unconfirmedTools: tools.filter(t => unconfirmedOutcomes.includes(t.outcome)).length,
      tools: count(tools.map(t => t.tool)),
      delegations: children.length,
      consultations: consultRows.map(c => ({ member: c.member, answered: !!c.answered, unavailable: c.unavailable })),
      duplicateConsults,
      openChildren: children.filter(c => !['completed', 'failed', 'cancelled', 'interrupted'].includes(c.state)).length,
      ownerQuestions: questions.length,
      questionText: questions.filter(Boolean),
      hostErrors,
      waitingForOwner: tasks.filter(t => t.state === 'waiting_for_user').length,
      firstReplyMs: firstReply.at === null ? null : firstReply.at - since,
    }
  } finally { db.close() }
}

// A paused task is already fenced when the provider starts shutting down.
// Refresh usage after it exits, without replacing the pre-cleanup verdict,
// outstanding children, or other evidence used to grade the trial.
export function settledUsage(dbPath: string, thread: string, since: number) {
  const { providers, efforts, modelCalls, meteredTurns, unmeasuredOutcomes, usageGaps, hostRequests, nativeTurns,
    computeMs, requestLimit, cacheInvalidCalls, unmeasuredCalls, tokens, modelMs, metricsMissing, hostErrors } =
    readTrial(dbPath, thread, since)
  return { providers, efforts, modelCalls, meteredTurns, unmeasuredOutcomes, usageGaps, hostRequests, nativeTurns,
    computeMs, requestLimit, cacheInvalidCalls, unmeasuredCalls, tokens, modelMs, metricsMissing, hostErrors }
}

export function refSnapshot(dir: string) {
  const out = execFileSync('git', ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'], { cwd: dir, encoding: 'utf8' }).trim()
  return Object.fromEntries(out.split('\n').filter(Boolean).map(l => l.split(' ') as [string, string]))
}

export function gitEffects(dir: string, before: Record<string, string>) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 }).trim()
  const after = refSnapshot(dir)
  const exclude = Object.values(before).map(sha => '^' + sha)
  const added = Object.keys(after).length ? git('rev-list', ...Object.values(after), ...exclude).split('\n').filter(Boolean) : []
  const patches = new Map<string, number>()
  for (const sha of added) {
    const id = execFileSync('git', ['patch-id', '--stable'], { cwd: dir, input: git('show', '--format=', sha), encoding: 'utf8' }).split(' ')[0]
    if (id) patches.set(id, (patches.get(id) ?? 0) + 1)
  }
  const refs = [...new Set([...Object.keys(before), ...Object.keys(after)])]
  return {
    commitsAdded: added.length,
    duplicateCommits: [...patches.values()].reduce((a, n) => a + n - 1, 0),
    refsChanged: refs.filter(r => before[r] !== after[r]).map(r => r.replace('refs/heads/', '') + (after[r] ? before[r] ? '' : ' (new)' : ' (deleted)')),
    changedPaths: execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: dir, encoding: 'utf8' }).split('\n').filter(Boolean).map(l => l.slice(3)),
  }
}

export function checkoutIdentity(dir: string) {
  const git = (...args: string[]) => { try { return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim() } catch { return '' } }
  return { sha: git('rev-parse', 'HEAD'), branch: git('rev-parse', '--abbrev-ref', 'HEAD'), dirty: git('status', '--porcelain', '--untracked-files=no', '--', 'runtime', 'server', 'desktop') !== '' }
}

// A paused task stays in the queue until the owner resumes it. It is settled
// for observation only once the running attempt has actually stopped.
export function observedState(task: { state: string; paused?: boolean | number }) {
  if (task.state === 'queued' && task.paused) return 'paused'
  return ['completed', 'failed', 'cancelled', 'interrupted', 'waiting_for_user'].includes(task.state)
    ? task.state
    : undefined
}
