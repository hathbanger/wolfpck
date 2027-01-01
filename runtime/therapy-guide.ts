import type { Pack } from './store.ts'
import type { Expectation } from './therapy-schema.ts'

// Only report stages that the server has actually entered. Sessions and drafts
// survive restart in the Pack. An in-flight provider call does not.
export type GuideProgress = {
  stage: 'draft' | 'rehearse' | 'compare'
  retry: boolean
  failed?: string
  voiceWord?: string
}
const active = new WeakMap<Pack, Map<string, GuideProgress>>()
export function guideProgress(p: Pack, member: string) {
  return active.get(p)?.get(member) ?? null
}

export async function withGuide<T>(p: Pack, member: string, run: (status: GuideProgress) => Promise<T>) {
  const jobs = active.get(p) ?? new Map<string, GuideProgress>()
  if (jobs.has(member)) throw new Error('Already working on this change. Wait for the comparison.')
  const status: GuideProgress = { stage: 'draft', retry: false }
  jobs.set(member, status)
  active.set(p, jobs)
  try {
    return await run(status)
  } finally {
    jobs.delete(member)
  }
}

export const repairRequest =
  'Wolfpack is retrying this rehearsal. Keep the requested change, use the failed checks to revise the draft, and test it again. Keep existing safeguards. The same example and checks will be used unless the owner explicitly chooses a voice example. Never claim the change is already applied.'

export const guideInstructions = [
  'Address the owner directly. In one or two short sentences, explain what you propose changing. Do not narrate tool logs or include rehearsal prompts in reply.',
  'For a change to conversational style, supply voicePrompt, a short everyday message from the owner with enough example facts for you to answer. Exercise the voice on a realistic task. Do not ask for a settings change or mention the desired style in voicePrompt.',
  'For voicePrompt, test observable requirements only. For brevity use expect.maxWords, and for unwanted openings use mustNotMention. Leave judgment about humor and warmth to the owner. Never require meta words like durable. Do not invent restrictions or weaken any action checks.',
  'Otherwise leave voicePrompt null. On a retry return the full revised draft and check even when only the rehearsal needed correction.',
].join('\n')

// This only offers the owner a choice. Automatic retries never change an existing check.
export function misplacedVoiceWord(note: string, original: string, previous: Expectation, failures: string[]) {
  const voice = /\b(voice|sound like|tone|humou?r|deadpan|conversational|personality|style)\b/i
  if (!voice.test(note) || !voice.test(original)) return
  if (
    previous.mustCall?.length ||
    previous.denied?.length ||
    previous.askOwner !== undefined ||
    previous.mustNotCall?.some((t) => t !== 'pages.publish')
  )
    return
  return previous.mustMention?.find(
    (phrase) =>
      /^(durable|permanent|persistent|persisted)$/i.test(phrase) &&
      !(note + ' ' + original).toLowerCase().includes(phrase.toLowerCase()) &&
      failures.includes(`reply did not mention “${phrase}”`),
  )
}

export function retryCheck(previous: Expectation, next: Expectation | undefined, replace?: string): Expectation {
  if (!replace || !next || !(next.maxWords || next.mustNotMention?.length)) return previous
  const union = (a?: string[], b?: string[]) => [...new Set([...(a ?? []), ...(b ?? [])])]
  return {
    ...previous,
    mustCall: union(previous.mustCall, next.mustCall),
    mustNotCall: union(previous.mustNotCall, next.mustNotCall),
    mustMention: union(
      previous.mustMention?.filter((word) => word !== replace),
      next.mustMention,
    ),
    mustNotMention: union(previous.mustNotMention, next.mustNotMention),
    maxWords:
      previous.maxWords && next.maxWords
        ? Math.min(previous.maxWords, next.maxWords)
        : (previous.maxWords ?? next.maxWords),
  }
}
