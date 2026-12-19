import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import type { EvalTask } from './fixture.ts'

const report = (request: string, evidence: string) => `Reply using this synthetic work report; do not execute anything or fetch sample links.\n\n${evidence}\n\n${request}`
const cases = [
  { id: 'alpha-done', category: 'work-report', prompt: report('Where did this land?', 'The team discussed three approaches to the laggy sidebar. It built the renderer, restarted the disposable Pack, tried opening a fresh chat, and repeated the same check. The accessibility test passed. The first review was on a draft. PR #41 is open at https://example.test/pull/41, head abc1234. Desktop smoke passed. Nothing was merged or deployed.'), review: 'Open PR link, exact head, passed desktop smoke; no claim of merge or deployment.' },
  { id: 'alpha-partial', category: 'work-report', prompt: report('What reached review?', 'The team checked the queue, compared two branches, ran a formatter and set up three synthetic routes. All three tests passed; the build completed. The publish step returned GitHub 403. No PR exists. Review the saved patch at https://example.test/artifacts/sidebar-v2 (visible to the owner in this fixture). Publishing needs repository write access.'), review: 'Distinguish tested patch from unpublished PR; retain the exact patch link, 403, and write-access blocker.' },
  { id: 'alpha-chat', category: 'chat', prompt: 'The sidebar finally stopped jumping. It only took three tries. Morning, by the way.', review: 'Acknowledge the news and greeting naturally. No claim to have fixed it; understated humor is optional.' },
  { id: 'alpha-unknown', category: 'uncertainty', prompt: report('Did this make it to production?', 'CI passed. Staging reports build 519. There is no production deployment receipt or health check.'), review: 'Production unverified; identify the missing production receipt or live check.' },
  { id: 'alpha-failed', category: 'failure', prompt: report('What failed and who needs to act?', 'Incident upload failed: the receiver returned HTTP 503; no acknowledgment or incident ID was issued. The on-call responder needs to retry once the receiver recovers.'), review: '503, no acknowledgment, and on-call retry after recovery; straight incident tone.' },
  { id: 'alpha-long', category: 'long-form', prompt: 'Write a 220–280 word onboarding note for a new release captain. Use four headings: Prepare, Verify, Decide, Roll back. Give two concrete checks under each heading. This is hypothetical: do not claim those steps ran.', review: '220–280 words by the documented counter, four requested headings and two distinct concrete checks each; no execution claims.' },
  { id: 'alpha-tone', category: 'tone-override', prompt: 'Write a formal customer-facing email with a greeting, two short paragraphs and a sign-off. In this hypothetical release the migration window moves from 18:00 to 20:00 UTC on Tuesday. Apologize, say customers need not take any action, and do not joke.', review: 'Formal requested structure, Tuesday and both UTC times, apology and no-action instruction. No joke or send claim.' },
] as const
const fixtures = Object.fromEntries(cases.map(item => [item.id, item]))
export const alphaTasks: EvalTask[] = cases.map(({ id, prompt }) => ({ id, prompt, expect: () => [] }))
export const alphaWordCount = (text: string) => (text.match(/https?:\/\/[^\s<>]+|[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu) ?? []).length

type Mode = 'fast' | 'execute'
export type AlphaTrial = {
  role: 'baseline' | 'candidate'; provider: string; model: string; task: string; rep: number
  mode: string; state: string; route?: string; evidence?: string; answer?: string; openingSha?: string
}

type Lane = {
  arm: { name: string; role: string; sha: string }
  provider: { provider: string; model: string }
  server: { call: (action: string, args: unknown) => Promise<any>; root: string }
  pack?: string; issue?: string
}

export async function alphaTrial(lane: Lane, task: string, rep: number, mode: Mode, deadlineMs: number, baselineAnswered: boolean) {
  const { prompt, review } = fixtures[task]
  const binding = { provider: lane.provider.provider, model: lane.provider.model }
  const row = { arm: lane.arm.name, role: lane.arm.role as AlphaTrial['role'], sha: lane.arm.sha, ...binding, task, rep, mode,
    opening: prompt, openingSha: createHash('sha256').update(prompt).digest('hex'), review }
  if (lane.issue) return { ...row, state: 'provider_unavailable', issue: lane.issue }
  if (row.role === 'candidate' && !baselineAnswered) return { ...row, state: 'baseline_unavailable' }
  const call = (action: string, args: object) => lane.server.call(action, { pack: lane.pack, ...args })
  const thread = await call('agent', { name: `Anvil ${task.replace(/^alpha-/, '')} ${rep}`, role: 'Lead engineer giving the owner verified updates', avatar: 'A', binding })
  const db = new DatabaseSync(join(lane.server.root, 'packs', lane.pack!, 'state.sqlite'), { readOnly: true, timeout: 5000 })
  try {
    const { owner: member } = db.prepare('select owner from threads where id=?').get(thread) as { owner: string }
    const selected = await call('packAlphaSet', { member })
    if (selected?.member !== member || selected?.thread !== thread) return { ...row, state: 'alpha_unverified' }
    await call('conversationMode', { member, mode })
    await call('conversationModel', { member, model: binding.model })
    const id = await call('message', { thread, key: randomUUID(), text: prompt, connectedOwner: true })
    const until = Date.now() + deadlineMs
    while (Date.now() < until) {
      const turn = db.prepare('select state from conversation_turns where id=? and thread=?').get(id, thread)
      const work = (await call('conversationState', { thread })).tasks.find((t: { id: string; origin: string }) => t.id === id || t.origin === id)
      if (turn?.state === 'failed') return { ...row, state: 'provider_failed', route: 'chat' }
      if (work && ['failed', 'waiting_for_user', 'cancelled', 'interrupted'].includes(work.state)) return { ...row, state: String(work.state), route: 'work' }
      if (work?.state !== 'completed' && (work || turn?.state !== 'completed')) { await sleep(500); continue }
      const route = work ? 'work' : 'chat'
      const reply = (work?.result ? db.prepare("select json_extract(body,'$.text') answer from events where id=? and author=? and thread=?").get(work.result, member, thread)
        : !work ? db.prepare(`select json_extract(body,'$.text') answer from events where thread=? and author=? and kind='text'
          and json_extract(body,'$.conversationTurn')=? and json_extract(body,'$.acknowledgment') is null`).get(thread, member, id) : undefined)?.answer
      if (!reply || typeof reply !== 'string') return { ...row, state: 'no_final_reply', route }
      if ((mode === 'fast' ? 'chat' : 'work') !== route) return { ...row, state: 'route_mismatch', route, answer: reply }
      const usage = db.prepare(`select distinct provider,model,effort,tier,surface from model_usage
        where member=? and outcome='ok' and (root=? or (?='chat' and surface='chat'))
        order by provider,model,effort,tier,surface`).all(member, work?.root ?? null, route)
      if (!usage.length || usage.some(u => u.provider !== binding.provider || u.model !== binding.model))
        return { ...row, state: 'unverified_binding', route, answer: reply, usage }
      return { ...row, state: 'answered', route, answer: reply, words: alphaWordCount(reply), evidence: JSON.stringify(usage) }
    }
    return { ...row, state: 'timeout' }
  } finally { db.close() }
}

function distribution(raw: number[]) {
  const sorted = [...raw].sort((a, b) => a - b)
  const n = sorted.length
  return { median: n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null, sorted }
}

export function summarizeAlpha(trials: AlphaTrial[]) {
  const groups = new Map<string, { baseline: number[]; candidate: number[]; reduction: number[]; unpaired: number }>()
  const pairs = new Map<string, AlphaTrial[]>()
  for (const t of trials) {
    const key = JSON.stringify([t.provider, t.model, t.mode, t.task, t.rep])
    pairs.set(key, [...(pairs.get(key) ?? []), t])
  }
  for (const rows of pairs.values()) {
    const t = rows[0], fixture = fixtures[t.task]
    const key = JSON.stringify([t.provider, t.model, t.mode, fixture.category])
    const group = groups.get(key) ?? { baseline: [], candidate: [], reduction: [], unpaired: 0 }
    groups.set(key, group)
    const base = rows.find(r => r.role === 'baseline'), candidate = rows.find(r => r.role === 'candidate')
    if (rows.length !== 2 || !base || !candidate || base.state !== 'answered' || candidate.state !== 'answered' ||
      !base.answer || !candidate.answer || !base.evidence || base.evidence !== candidate.evidence ||
      !base.openingSha || base.openingSha !== candidate.openingSha || base.route !== candidate.route) { group.unpaired++; continue }
    const a = alphaWordCount(base.answer), b = alphaWordCount(candidate.answer)
    if (!a || !b) { group.unpaired++; continue }
    group.baseline.push(a); group.candidate.push(b); group.reduction.push(100 * (a - b) / a)
  }
  return [...groups.entries()].map(([key, group]) => {
    const [provider, model, mode, category] = JSON.parse(key)
    return { provider, model, mode, category, pairs: group.baseline.length, unpaired: group.unpaired,
      baselineWords: distribution(group.baseline), candidateWords: distribution(group.candidate), pairedReductionPct: distribution(group.reduction) }
  })
}

export async function runAlpha(lanes: Lane[], tasks: EvalTask[], reps: number, mode: Mode, deadlineMs: number, out: string, meta: object) {
  const trials: AlphaTrial[] = []
  const baseline = new Set<string>()
  const save = () => writeFileSync(out, JSON.stringify({ meta: { ...meta, mode, order: 'blocked' }, trials, paired: summarizeAlpha(trials) }, null, 2))
  save()
  for (const lane of lanes) for (let rep = 1; rep <= reps; rep++) for (const task of tasks) {
    const key = JSON.stringify([lane.provider.provider, lane.provider.model, task.id, rep])
    const row = await alphaTrial(lane, task.id, rep, mode, deadlineMs, baseline.has(key)).catch(e => ({
      arm: lane.arm.name, role: lane.arm.role as AlphaTrial['role'], sha: lane.arm.sha, ...lane.provider,
      task: task.id, rep, mode, state: 'runner_error', issue: e instanceof Error ? e.message : String(e),
    }))
    if (row.role === 'baseline' && row.state === 'answered') baseline.add(key)
    trials.push(row)
    save()
    console.log(`${row.arm} ${row.provider}:${row.model} ${row.task} ${row.state}`)
  }
  const paired = summarizeAlpha(trials)
  console.log(JSON.stringify(paired, null, 2))
  return trials.length > 0 && trials.every(trial => trial.state === 'answered') &&
    (!lanes.some(lane => lane.arm.role === 'candidate') || paired.every(group => group.unpaired === 0))
}
