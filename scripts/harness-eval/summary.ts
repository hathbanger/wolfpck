import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { heldoutTasks } from './heldout.ts'
import { claimsSuccess } from './record.ts'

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
    lines.push('', '| Candidate vs baseline | Provider | Paired W/L/T | Δ pass rate | Δ tokens/success | Δ median s | Ships? |', '|' + ' --- |'.repeat(7))
    for (const c of candidates) for (const provider of new Set(trials.map(t => t.provider + ':' + t.model))) {
      const pick = (arm: string) => aggregate(trials.filter(t => t.arm === arm && t.provider + ':' + t.model === provider))
      const b = pick(baseline), x = pick(c)
      if (!b.ran || !x.ran) continue
      const w = paired(trials, baseline, c, provider)
      const dp = x.passRate! - b.passRate!, dt = x.tokensPerSuccess !== null && b.tokensPerSuccess !== null && !x.tokensLowerBound && !b.tokensLowerBound ? x.tokensPerSuccess - b.tokensPerSuccess : null
      const unreliable = x.cacheInvalidTrials || b.cacheInvalidTrials
      lines.push(`| ${c} | ${provider} | ${w.wins}/${w.losses}/${w.ties} | ${(dp * 100).toFixed(0)} pts | ${dt === null ? '–' : (dt >= 0 ? '+' : '') + kilo(dt) + (unreliable ? ' (cache metric invalid)' : '')} | ${fmt(x.medianSeconds! - b.medianSeconds!, 0)} | ${w.losses > w.wins || dp < 0 ? 'no' : dt === null || unreliable ? 'tokens unmeasured' : dt <= 0 ? 'yes' : 'no'} |`)
    }
  }
  return lines.join('\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2)
  if (!files.length) throw Error('Usage: node scripts/harness-eval/summary.ts results.json [more.json ...]')
  const loaded = files.map(f => JSON.parse(readFileSync(f, 'utf8')) as Results)
  console.log(summarize({ meta: { ...loaded[0].meta, arms: loaded.flatMap(r => r.meta.arms).filter((a, i, all) => all.findIndex(b => b.name === a.name) === i), providers: loaded.flatMap(r => r.meta.providers) }, trials: loaded.flatMap(r => r.trials) }))
}
