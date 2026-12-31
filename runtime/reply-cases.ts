import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Pack } from './store.ts'
import { scrub } from './toolkit/contracts.ts'
import { repeatGroups, replySamples } from './reply-samples.ts'
import { focusLabels, verdictLabels } from './reply-verdicts.ts'
import { expectationSchema } from './therapy-schema.ts'

export const feedbackCaseSchema = z.object({
  key: z.string().length(64),
  prompt: z.string().trim().min(1).max(2000),
  expect: expectationSchema,
})

// Owner-only review. Do not copy prompts into shared flags or send them to a
// provider on receipt of a rating. An applied fix starts a fresh observation period.
export function feedbackCases(p: Pack, member: string, pinned?: string[]) {
  const applied = p.rows(
    `select json_extract(incident,'$.feedback.verdict') verdict,max(closed) at
    from therapy_sessions s where member=? and trigger='reply_feedback' and state='applied'
    and not exists(select 1 from therapy_watch w where w.session=s.id and w.state='rolled_back') group by 1`,
    member,
  )
  const since = new Map(applied.map((r) => [r.verdict, r.at]))
  const rows = replySamples(p.db, 0, Number.MAX_SAFE_INTEGER, member).filter(
    (r) => r.replied > (since.get(r.verdict) ?? 0) && (!pinned || pinned.includes(r.event)),
  )
  return repeatGroups(rows).map((group) => {
    const verdict = group[0].verdict
    const pair = group.slice(0, 2)
    const key = createHash('sha256')
      .update(
        JSON.stringify(pair.map((r) => (r.focus ? [r.event, r.at, r.verdict, r.focus] : [r.event, r.at, r.verdict]))),
      )
      .digest('hex')
    const prompts = pair.map(
      (r) =>
        r.request &&
        p.rows(
          `select json_extract(o.body,'$.text') prompt from events o
      join events e on e.id=? and e.thread=o.thread where o.id=? and o.author='owner' and o.kind='text'
      and not exists(select 1 from hidden_messages x where x.event=o.id)
      and not context_expired(o.task) and not context_expired(json_extract(o.body,'$.segment'))`,
          r.event,
          r.request,
        )[0]?.prompt,
    )
    return {
      key,
      events: pair.map((r) => r.event),
      verdict,
      label: verdictLabels[verdict],
      reasons: [...new Set(pair.flatMap((r) => (r.focus ? [focusLabels[r.focus]] : [])))],
      jobs: group.length,
      prompt: scrub(String(prompts.find(Boolean) ?? '')).slice(0, 2000),
      costs: pair.map((r) => r.cost),
    }
  })
}

export function prepareFeedback(p: Pack, member: string, input: z.infer<typeof feedbackCaseSchema>) {
  const source = feedbackCases(p, member).find((c) => c.key === input.key)
  if (!source) throw Error('This feedback changed. Refresh Therapy to review the current examples.')
  if (source.verdict === 'expensive')
    throw Error('Cost improvements require metered runs. A rehearsal cannot prove savings.')
  const prompt = scrub(input.prompt).trim()
  const expect = expectationSchema.parse(input.expect)
  if (!prompt || !expect.appliesTo?.some((k) => prompt.toLowerCase().includes(k.toLowerCase())))
    throw Error('Include a phrase from the test request to identify similar future runs.')
  return { key: source.key, events: source.events, verdict: source.verdict, label: source.label, prompt, expect }
}
