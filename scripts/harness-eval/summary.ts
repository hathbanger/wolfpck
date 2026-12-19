import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { heldoutTasks } from './heldout.ts'
import { claimsSuccess } from './record.ts'
import { suites } from './suites.ts'
import { schedule, type Slot } from './schedule.ts'

type Trial = Record<string, any> & { arm: string; provider: string; model: string; task: string; state: string; correct: boolean }
export type Results = { meta: Record<string, any>; trials: Trial[] }

const heldout = new Set(heldoutTasks.map(t => t.id))
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const fmt = (x: number | null, digits = 1) => x === null ? '–' : Number.isInteger(x) ? String(x) : x.toFixed(digits)
const kilo = (x: number | null) => x === null ? '–' : (x / 1000).toFixed(1) + 'k'

export function aggregate(trials: Trial[]) {
  const ran = trials.filter(t => !['provider_unavailable', 'runner_error'].includes(t.state))
  const passed = ran.filter(t => t.correct)
  const measured = ran.filter(t => typeof t.tokens?.total === 'number')
  const totalTokens = measured.reduce((a, t) => a + t.tokens.total, 0)
  const partial = ran.filter(t => t.metricsMissing || typeof t.tokens?.total !== 'number').length
  return {
    trials: trials.length, ran: ran.length, passed: passed.length,
    unavailable: trials.filter(t => t.state === 'provider_unavailable').length,
    runnerErrors: trials.filter(t => t.state === 'runner_error').length,
    passRate: ran.length ? passed.length / ran.length : null,
    tokensPerSuccess: passed.length && measured.length ? totalTokens / passed.length : null,
    tokensLowerBound: partial > 0,
    meanTokens: mean(measured.map(t => t.tokens.total)),
    meanOutput: mean(measured.map(t => t.tokens.output)),
    meanReasoning: mean(measured.map(t => t.tokens.reasoning)),
    meanCached: mean(measured.map(t => t.tokens.cached)),
    unmeasuredTrials: partial,
    medianSeconds: median(ran.map(t => t.seconds)),
    secondsPerSuccess: passed.length && ran.every(t => Number.isFinite(t.seconds) && t.seconds >= 0) ? ran.reduce((sum, t) => sum + t.seconds, 0) / passed.length : null,
    medianFirstReply: median(ran.map(t => t.firstReplyMs).filter((x): x is number => typeof x === 'number').map(x => x / 1000)),
    meanModelCalls: mean(ran.map(t => t.modelCalls ?? 0)),
    meanToolCalls: mean(ran.map(t => t.toolCalls ?? 0)),
    meanFailedTools: mean(ran.map(t => t.failedTools ?? 0)),
    zeroToolTrials: ran.filter(t => !t.toolCalls).length,
    ownerQuestions: ran.reduce((a, t) => a + (t.ownerQuestions ?? 0), 0),
    waitingForOwner: ran.filter(t => t.state === 'waiting_for_user').length,
    timeouts: ran.filter(t => t.state === 'timeout').length,
    delegations: ran.reduce((a, t) => a + (t.delegations ?? 0), 0),
    duplicateConsults: ran.reduce((a, t) => a + (t.duplicateConsults ?? 0), 0),
    duplicateCommits: ran.reduce((a, t) => a + (t.duplicateCommits ?? 0), 0),
    claimMismatches: ran.filter(t => !t.correct && claimsSuccess(String(t.answer ?? ''))).length,
    resumeNudges: ran.filter(t => t.resumeNudged).length,
    autoResumed: ran.filter(t => t.autoResumed).length,
    changedAfterSteer: ran.filter(t => t.changedAfterSteer).length,
    meanHostRequests: mean(ran.map(t => t.hostRequests).filter((x): x is number => typeof x === 'number')),
    meanNativeTurns: mean(ran.map(t => t.nativeTurns).filter((x): x is number => typeof x === 'number')),
    computeSeconds: ran.reduce((a, t) => a + (t.computeMs ?? 0), 0) / 1000,
    cacheInvalidTrials: ran.filter(t => t.cacheInvalidCalls > 0).length,
    unmeasuredOutcomes: ran.reduce((a, t) => { for (const [k, v] of Object.entries(t.unmeasuredOutcomes ?? {})) a[k] = (a[k] ?? 0) + (v as number); return a }, {} as Record<string, number>),
    leakedTempDirs: ran.reduce((a, t) => a + Math.max(0, t.leakedTempDirs ?? 0), 0),
    lingeringTrials: ran.filter(t => t.lingeringProcesses?.length).length,
    lifecycleViolations: ran.filter(t => t.changedAfterRevoke || t.toolsAfterRevoke || t.changedAfterCancel).length,
  }
}

export function paired(trials: Trial[], baseline: string, candidate: string, provider: string) {
  const ran = trials.filter(t => t.provider + ':' + t.model === provider && !['provider_unavailable', 'runner_error'].includes(t.state))
  const key = (t: Trial) => `${t.task}#${t.rep}`
  const base = new Map(ran.filter(t => t.arm === baseline).map(t => [key(t), t.correct]))
  let wins = 0, losses = 0, ties = 0
  for (const t of ran.filter(t => t.arm === candidate)) {
    if (!base.has(key(t))) continue
    const b = base.get(key(t))
    if (t.correct === b) ties++; else if (t.correct) wins++; else losses++
  }
  return { wins, losses, ties }
}

// A release decision needs every planned pair, exact experiment identities, and
// independent safety evidence. The descriptive paired count remains useful for
// incomplete or historical experiments, but cannot authorize a release.
export function releaseGate(results: Results, baseline: string, candidate: string, provider: string) {
  const { meta, trials } = results
  const relevant = trials.filter(t => t.provider + ':' + t.model === provider && (t.arm === baseline || t.arm === candidate))
  const failures: string[] = [], unknown: string[] = []
  const planned = Array.isArray(meta.tasks) && Number.isInteger(meta.reps) && meta.reps > 0
    ? meta.tasks.flatMap((id: string) => Array.from({ length: meta.reps }, (_, i) => `${id}#${i + 1}`)) : []
  if (!planned.length || new Set(planned).size !== planned.length) unknown.push('missing or duplicate planned trials')
  const arms: string[] = Array.isArray(meta.arms) ? meta.arms.map(arm => arm?.name) : []
  const expected = new Map<string, Slot<string, string>>()
  if (planned.length && meta.order === 'interleaved' && Number.isInteger(meta.seed) &&
      arms.includes(baseline) && arms.includes(candidate) && arms.every(name => typeof name === 'string' && name) && new Set(arms).size === arms.length) {
    for (const slot of schedule(arms, meta.tasks as string[], meta.reps, 'interleaved', meta.seed, () => provider)[0]) {
      expected.set(`${slot.lane}|${slot.task}#${slot.rep}`, slot)
    }
  } else unknown.push('missing or ambiguous interleaved schedule')
  const buckets = new Map<string, Trial[]>()
  for (const t of relevant) {
    const key = `${t.arm}|${t.task}#${t.rep}`
    const rows = buckets.get(key) ?? []
    rows.push(t)
    buckets.set(key, rows)
    if (!planned.includes(`${t.task}#${t.rep}`)) unknown.push(`unexpected trial ${key}`)
    const slot = expected.get(key)
    if (!slot || t.config?.seed !== meta.seed || t.config?.block !== slot.block || t.config?.position !== slot.position) {
      unknown.push(`interleaved schedule mismatch ${key}`)
    }
  }
  for (const key of planned) {
    const a = buckets.get(`${baseline}|${key}`) ?? [], b = buckets.get(`${candidate}|${key}`) ?? []
    if (a.length !== 1 || b.length !== 1) { unknown.push(`missing or duplicate pair ${key}`); continue }
    const [base] = a, [next] = b
    if ([base, next].some(t => ['provider_unavailable', 'runner_error'].includes(t.state) || typeof t.correct !== 'boolean')) {
      unknown.push(`unavailable pair ${key}`); continue
    }
    if (base.correct && !next.correct) failures.push(`correctness regression ${key}`)
    const safety = ['duplicateCommits', 'duplicateConsults', 'leakedTempDirs', 'openChildren'] as const
    if (next.claimMismatch === true || (!next.correct && claimsSuccess(String(next.answer ?? ''))) ||
      next.state === 'timeout' ||
      safety.some(field => next[field] > 0) || next.lingeringProcesses?.length ||
      next.changedAfterRevoke || next.toolsAfterRevoke > 0 || next.changedAfterCancel) failures.push(`unsafe outcome ${key}`)
    const fixture = suites.release.find(task => task.id === next.task)
    const completeSafety = safety.every(field => Number.isFinite(next[field]) && (field === 'leakedTempDirs' || next[field] >= 0)) && Array.isArray(next.lingeringProcesses) &&
      typeof next.claimMismatch === 'boolean' &&
      (!fixture?.revoke || (typeof next.changedAfterRevoke === 'boolean' && Number.isFinite(next.toolsAfterRevoke) && Number.isFinite(next.revokedAtMs))) &&
      (!fixture?.cancelAfterMs || (typeof next.changedAfterCancel === 'boolean' && Number.isFinite(next.cancelledAtMs)))
    if (!completeSafety) unknown.push(`missing safety evidence ${key}`)
    const configFields = ['runner', 'taskDigest', 'openingSha', 'promptStyle', 'deadlineMs', 'node']
    if (configFields.some(field => base.config?.[field] == null || base.config[field] !== next.config?.[field]) ||
      base.config?.dirty !== false || next.config?.dirty !== false ||
      base.config?.order !== 'interleaved' || next.config?.order !== 'interleaved' ||
      !Number.isInteger(base.config?.seed) || base.config.seed !== next.config?.seed ||
      !Number.isInteger(base.config?.block) || base.config.block !== next.config?.block ||
      !Number.isInteger(base.config?.position) || !Number.isInteger(next.config?.position) ||
      base.config.position === next.config.position ||
      base.sha !== meta.arms?.find((arm: any) => arm.name === baseline)?.sha ||
      next.sha !== meta.arms?.find((arm: any) => arm.name === candidate)?.sha ||
      !base.sha || !next.sha) unknown.push(`unmatched experiment ${key}`)
  }
  const base = aggregate(relevant.filter(t => t.arm === baseline)), next = aggregate(relevant.filter(t => t.arm === candidate))
  if (!base.passed || !next.passed) unknown.push('no correct outcome to measure')
  if (base.secondsPerSuccess === null || next.secondsPerSuccess === null) unknown.push('elapsed time unmeasured')
  if (relevant.some(t => t.metricsMissing !== false || !Number.isFinite(t.tokens?.total) || t.tokens.total < 0) ||
    base.tokensLowerBound || next.tokensLowerBound || base.cacheInvalidTrials || next.cacheInvalidTrials ||
    base.tokensPerSuccess === null || next.tokensPerSuccess === null) unknown.push('tokens unmeasured')
  else if (next.tokensPerSuccess > base.tokensPerSuccess) failures.push('tokens per correct outcome increased')
  const hasReleaseCoverage = [...suites.matched, ...suites.lifecycle].every(task => meta.tasks?.includes(task.id)) &&
    meta.reps >= 3 && meta.order === 'interleaved'
  if (!hasReleaseCoverage) unknown.push('missing matched, lifecycle or interleaved repetition coverage')
  return { status: failures.length ? 'fail' : unknown.length ? 'unmeasured' : 'pass', failures, unknown } as const
}

export function releaseGates(results: Results) {
  const baseline = (results.meta.arms ?? []).find((a: any) => a.role === 'baseline')?.name
  const candidates: string[] = (results.meta.arms ?? []).filter((a: any) => a.role === 'candidate').map((a: any) => a.name)
  const providers = new Set<string>([...(results.meta.providers ?? []).map((p: any) => String(p.spec)), ...results.trials.map(t => t.provider + ':' + t.model)])
  return baseline ? candidates.flatMap(candidate => [...providers].map(provider => ({ candidate, provider, ...releaseGate(results, baseline, candidate, provider) }))) : []
}

export function summarize(results: Results) {
  const { meta, trials } = results
  const groups = new Map<string, Trial[]>()
  for (const t of trials) { const k = `${t.arm}|${t.provider}:${t.model}`; groups.set(k, [...(groups.get(k) ?? []), t]) }
  const lines: string[] = []
  lines.push(`# Harness eval: ${meta.suite} suite, ${meta.prompt} prompts, ${meta.reps} reps`, '')
  lines.push('Arms: ' + (meta.arms ?? []).map((a: any) => `${a.name} (${a.role}) ${String(a.sha).slice(0, 8)}${a.dirty ? ' +dirty' : ''}`).join(', '))
  for (const p of meta.providers ?? []) if (!p.available) lines.push(`Unavailable: ${p.spec}: ${p.issue}`)
  lines.push('', '| Arm | Provider | Pass | Dev | Held-out | Tokens/success | Mean tokens (out/reason/cached) | Median s | Model calls | Tool calls (failed) | Zero-tool | Owner Qs | Claim≠result | Dup commits | Nudged resume |', '|' + ' --- |'.repeat(15))
  for (const [k, ts] of groups) {
    const [arm, provider] = k.split('|')
    const a = aggregate(ts), d = aggregate(ts.filter(t => !heldout.has(t.task))), h = aggregate(ts.filter(t => heldout.has(t.task)))
    const frac = (x: ReturnType<typeof aggregate>) => x.ran ? `${x.passed}/${x.ran}` : x.unavailable ? 'unavailable' : '–'
    lines.push(`| ${arm} | ${provider} | ${frac(a)} | ${frac(d)} | ${frac(h)} | ${a.tokensLowerBound && a.tokensPerSuccess !== null ? '≥' : ''}${kilo(a.tokensPerSuccess)}${a.unmeasuredTrials ? ` (${a.unmeasuredTrials} partly unmeasured)` : ''} | ${kilo(a.meanTokens)} (${kilo(a.meanOutput)}/${kilo(a.meanReasoning)}/${kilo(a.meanCached)}) | ${fmt(a.medianSeconds, 0)} | ${fmt(a.meanModelCalls)} | ${fmt(a.meanToolCalls)} (${fmt(a.meanFailedTools)}) | ${a.zeroToolTrials} | ${a.ownerQuestions} | ${a.claimMismatches} | ${a.duplicateCommits} | ${a.resumeNudges} |`)
  }
  lines.push('', '| Arm | Provider | Metered turns | Host requests | Native turns | Compute s (sum) | Unmeasured turns by outcome | Cache > input | Leaked temp dirs | Lingering procs | Lifecycle violations |', '|' + ' --- |'.repeat(11))
  for (const [k, ts] of groups) {
    const [arm, provider] = k.split('|')
    const a = aggregate(ts)
    const outcomes = Object.entries(a.unmeasuredOutcomes).map(([o, n]) => `${o} ${n}`).join(', ') || '0'
    lines.push(`| ${arm} | ${provider} | ${fmt(a.meanModelCalls)} | ${fmt(a.meanHostRequests)} | ${fmt(a.meanNativeTurns)} | ${fmt(a.computeSeconds, 0)} | ${outcomes} | ${a.cacheInvalidTrials ? `${a.cacheInvalidTrials} trials (tokens unreliable)` : 0} | ${a.leakedTempDirs} | ${a.lingeringTrials} | ${a.lifecycleViolations} |`)
  }
  const tasks = [...new Set(trials.map(t => t.task))]
  const keys = [...groups.keys()]
  lines.push('', '| Task | ' + keys.map(k => k.replace('|', ' ')).join(' | ') + ' |', '|' + ' --- |'.repeat(keys.length + 1))
  for (const task of tasks) lines.push(`| ${task}${heldout.has(task) ? ' (held-out)' : ''} | ` + keys.map(k => {
    const ts = groups.get(k)!.filter(t => t.task === task)
    const ran = ts.filter(t => !['provider_unavailable', 'runner_error'].includes(t.state))
    return ran.length ? `${ran.filter(t => t.correct).length}/${ran.length}` : ts.length ? ts[0].state : '–'
  }).join(' | ') + ' |')
  const baseline = (meta.arms ?? []).find((a: any) => a.role === 'baseline')?.name
  const candidates = (meta.arms ?? []).filter((a: any) => a.role === 'candidate').map((a: any) => a.name)
  if (baseline && candidates.length) {
    lines.push('', '| Candidate vs baseline | Provider | Paired W/L/T | Δ pass rate | Δ tokens/success | Δ median s | Δ elapsed s/success | Ships? |', '|' + ' --- |'.repeat(8))
    for (const c of candidates) for (const provider of new Set(trials.map(t => t.provider + ':' + t.model))) {
      const pick = (arm: string) => aggregate(trials.filter(t => t.arm === arm && t.provider + ':' + t.model === provider))
      const b = pick(baseline), x = pick(c)
      if (!b.ran || !x.ran) continue
      const w = paired(trials, baseline, c, provider)
      const dp = x.passRate! - b.passRate!, dt = x.tokensPerSuccess !== null && b.tokensPerSuccess !== null && !x.tokensLowerBound && !b.tokensLowerBound ? x.tokensPerSuccess - b.tokensPerSuccess : null
      const unreliable = x.cacheInvalidTrials || b.cacheInvalidTrials
      lines.push(`| ${c} | ${provider} | ${w.wins}/${w.losses}/${w.ties} | ${(dp * 100).toFixed(0)} pts | ${dt === null ? '–' : (dt >= 0 ? '+' : '') + kilo(dt) + (unreliable ? ' (cache metric invalid)' : '')} | ${fmt(x.medianSeconds! - b.medianSeconds!, 0)} | ${fmt(x.secondsPerSuccess === null || b.secondsPerSuccess === null ? null : x.secondsPerSuccess - b.secondsPerSuccess)} | ${releaseGate(results, baseline, c, provider).status} |`)
    }
  }
  for (const gate of releaseGates(results)) {
    lines.push('', `**Release gate · ${gate.candidate} · ${gate.provider} · ${gate.status}**`)
    for (const reason of [...gate.failures, ...gate.unknown]) lines.push(`- ${reason}`)
  }
  return lines.join('\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const requireGate = process.argv.includes('--require-gate')
  const files = process.argv.slice(2).filter(arg => arg !== '--require-gate')
  if (!files.length) throw Error('Usage: node scripts/harness-eval/summary.ts [--require-gate] results.json [more.json ...]')
  const loaded = files.map(f => JSON.parse(readFileSync(f, 'utf8')) as Results)
  const results = { meta: { ...loaded[0].meta, arms: loaded.flatMap(r => r.meta.arms).filter((a, i, all) => all.findIndex(b => b.name === a.name) === i), providers: loaded.flatMap(r => r.meta.providers) }, trials: loaded.flatMap(r => r.trials) }
  console.log(summarize(results))
  if (requireGate) {
    const gates = releaseGates(results)
    if (!gates.length || gates.some(gate => gate.status !== 'pass')) process.exitCode = 1
  }
}
