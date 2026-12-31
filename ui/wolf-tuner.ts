import type { BlueprintWolf, BlueprintProfile } from '../runtime/workshop/blueprint.ts'
import type { WolfActivity } from '../runtime/workshop/wolf-activity.ts'
import type { ReplyVerdict } from '../runtime/reply-verdicts.ts'
import { verdictLabels, replyVerdicts } from '../runtime/reply-verdicts.ts'
import { traits } from './blueprint-traits.ts'

export const keyOf = (r: BlueprintWolf) => r.source + '/' + r.id

export function workState(s: WolfActivity | undefined, stale = false) {
  if (stale || !s) return { label: 'Unknown', tone: 'quiet' }
  if (s.packPaused) return { label: 'Pack paused', tone: 'quiet' }
  if (s.input) return { label: s.input + (s.input === 1 ? ' needs input' : ' need input'), tone: 'attention' }
  if (s.running) return { label: s.running + ' running', tone: 'live' }
  if (s.queued) return { label: s.queued + ' queued', tone: 'live' }
  if (s.waiting) return { label: s.waiting + ' waiting', tone: 'waiting' }
  if (s.paused) return { label: s.paused + ' paused', tone: 'quiet' }
  return { label: 'Available', tone: 'free' }
}
export type Upgrade = {
  title: string
  detail: string
  target: 'directory' | 'role' | 'history' | 'replies'
  rule?: string
}
const advice: Record<Exclude<ReplyVerdict, 'nailed'>, string> = {
  missed: 'Finish the loop',
  expensive: 'Minimalist',
  unnecessary: 'Low interruption',
  shouldAsk: 'Check before acting',
  forgot: 'Use prior decisions',
}
const rules = new Map(Object.values(traits).flat())
rules.set(
  'Check before acting',
  'When a consequential choice is unresolved, ask one focused question and keep independent work moving.',
)
rules.set(
  'Use prior decisions',
  'Before asking again, check the latest owner correction or decision relevant to the task. Use it within its original scope.',
)

export function upgrades(w: BlueprintWolf, profile?: BlueprintProfile): Upgrade[] {
  const ideas: Upgrade[] = []
  const a = w.activity
  if (w.review === 'worse' || ['down', 'mixed', 'changed'].includes(w.signal ?? '')) {
    ideas.push({
      title: 'Review the last change',
      detail:
        w.review === 'worse'
          ? 'You rated the latest edit Worse. Compare the versions before keeping or restoring it.'
          : 'The measured results declined, disagreed or changed context. Check the evidence before editing.',
      target: 'history',
    })
  }
  const recurring = replyVerdicts
    .filter((v): v is Exclude<ReplyVerdict, 'nailed'> => v !== 'nailed' && (a?.feedback[v] ?? 0) >= 2)
    .sort((v, b) => (a.feedback[b] ?? 0) - (a.feedback[v] ?? 0))[0]
  if (recurring) {
    const title = advice[recurring],
      rule = rules.get(title)!
    const fits = (profile?.role.length ?? w.size) + rule.length + 2 <= 4000 && !profile?.role.includes(rule)
    ideas.push({
      title: fits ? 'Try “' + title + '”' : 'Review repeated feedback',
      detail:
        a.feedback[recurring] +
        ' replies rated “' +
        verdictLabels[recurring] +
        '” in seven days. ' +
        (fits
          ? 'Preview this instruction and check it against the role.'
          : 'Check the original replies before rewriting.'),
      target: fits ? 'role' : 'replies',
      rule: fits ? rule : undefined,
    })
  }
  if ((profile?.role.length ?? w.size) >= 3600)
    ideas.push({
      title: 'Trim repeated instructions',
      detail:
        'Only ' +
        (4000 - (profile?.role.length ?? w.size)) +
        ' characters left. Look for repeated rules before adding a trait. Keep distinct responsibilities and limits.',
      target: 'role',
    })
  const missing = profile
    ? [profile.description, profile.specialties, profile.ownership, profile.dayToDay].filter((v) => !v.trim()).length
    : w.missing
  if (missing)
    ideas.push({
      title: (profile ? !profile.ownership.trim() : w.noOwner) ? 'Clarify ownership' : 'Complete the directory',
      detail:
        missing +
        (missing === 1 ? ' blank directory field.' : ' blank directory fields.') +
        ' Describe the work this wolf owns and where the handoff ends. Keep the role unchanged if it already fits.',
      target: 'directory',
    })
  return ideas
}
