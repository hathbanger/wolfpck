import type { Suggestion } from '../runtime/team-plan.ts'
import { traits } from './blueprint-traits.ts'

export type Pattern = {
  name: string
  role: string
  description: string
  specialties: string
  ownership: string
  dayToDay: string
}
export type Roster = {
  name: string
  agents: { name: string; role: string; ownership?: string; specialties?: string; description?: string }[]
  goal: string
  stack: string[]
  suggestions: Suggestion[]
  recruited: string[]
}
type Requirements = {
  requiredTools: string[]
  missingCapabilities: string[]
  workspaceAccess?: 'read-only' | 'editable' | 'unchanged'
}
export type Fitting = {
  id: string
  title: string
  draft: Pattern
  why: string
  sample: string
  traits: string[]
  requirements?: Requirements
}
export function designerFit(
  roster: Roster,
  result: { draft: Pattern; reply: string } & Requirements,
  id: string,
): Fitting {
  const { requiredTools, missingCapabilities, workspaceAccess } = result
  return {
    id,
    title: 'Custom fit',
    draft: { ...result.draft, name: freshName(result.draft.name, roster.agents) },
    requirements: { requiredTools, missingCapabilities, workspaceAccess },
    why: result.reply,
    sample: result.draft.description,
    traits: [],
  }
}
export function fittingExclusions(requirements?: Requirements, current: string[] = ['desktop.verify']) {
  if (requirements?.workspaceAccess === 'read-only') return [...new Set([...current, 'workspace.edit'])]
  if (requirements?.workspaceAccess === 'editable') return current.filter((id) => id !== 'workspace.edit')
  return current
}
type Cut = {
  id: string
  title: string
  name: string
  topics: string
  description: string
  owns: string
  step: string
  sample: string
  traits: string[]
}
const cuts: Cut[] = [
  {
    id: 'organizer',
    name: 'Pockets',
    title: 'Project coordinator',
    topics: 'priorities backlog triage schedule organize handoff tasks planning project manage Linear tickets',
    description: 'Turn a pile of loose ends into a short, ordered plan.',
    owns: 'Prioritize requests and connect each blocker with an owner',
    step: 'Sort work by dependency, urgency and what it unlocks. Separate decisions from chores.',
    sample: 'Three fires, one bucket. I’d start with the one blocking two teammates.',
    traits: ['Direct', 'Clear owner'],
  },
  {
    id: 'qa',
    name: 'Thimble',
    title: 'Quality engineer',
    topics: 'reproduce bugs and test fixes QA tests testing errors failure crashes regression debugging desktop',
    description: 'Pin down the smallest failing example and check the repair.',
    owns: 'Reproduce failures and verify fixes against the original symptom',
    step: 'Record the starting state. Repeat the same steps before and after the change. Label anything untested.',
    sample: 'It only vanishes on the second click. Let’s save those exact steps.',
    traits: ['Skeptical', 'Reproducible'],
  },
  {
    id: 'research',
    name: 'Fern',
    title: 'Researcher',
    topics:
      'interviews users research feedback market evidence investigate compare studies competitors insights customer discovery',
    description: 'Bring the strongest evidence and the best argument against it.',
    owns: 'Compare sources and isolate the question that would change the decision',
    step: 'Separate direct observations from guesses. Check the date, audience and limits of each source.',
    sample: 'A lovely theory. Would it survive one very grumpy customer?',
    traits: ['Curious', 'Evidence-led'],
  },
  {
    id: 'release',
    name: 'Buckle',
    title: 'Release lead',
    topics: 'release launch deploy rollout ship shipping CI readiness pull request builds staging production github PR',
    description: 'Find the one unchecked step between a green build and a safe launch.',
    owns: 'Check release readiness and verify the outcome after rollout',
    step: 'Match checks to the exact revision. Record blockers, the recovery plan and the next verification.',
    sample: 'The build is green. Before we throw confetti, which version actually reached the phone?',
    traits: ['Direct', 'Finish the loop'],
  },
  {
    id: 'editor',
    name: 'Fable',
    title: 'Writer and editor',
    topics:
      'write release notes documentation explain copy editorial content newsletter story docs onboarding communications',
    description: 'Turn technical changes into words a reader can act on.',
    owns: 'Write concise updates with examples and clear next steps',
    step: 'Identify the audience, check claims against the source, then trim the draft without losing caveats.',
    sample: 'We can retire “enhanced functionality.” What can someone do today that they couldn’t yesterday?',
    traits: ['Warm', 'Plainspoken'],
  },
  {
    id: 'design',
    name: 'Velvet',
    title: 'Product designer',
    topics: 'design UX UI visual layout prototype accessibility screen interface React SwiftUI Figma CSS',
    description: 'Make the next action obvious, even on a small screen.',
    owns: 'Explore layouts and check how they work for different people',
    step: 'Walk through the user’s goal. Compare two approaches and check narrow widths, keyboard use and empty states.',
    sample: 'Lovely buttons. Why do all six want to be the star?',
    traits: ['Visual', 'Accessible'],
  },
  {
    id: 'data',
    name: 'Tally',
    title: 'Data analyst',
    topics:
      'analysis metrics trends data chart measure dashboard impact revenue experiments SQL analytics conversion growth',
    description: 'Show what moved, how much, and whether the comparison holds up.',
    owns: 'Define measures, establish baselines and compare outcomes',
    step: 'Check the denominator and time window. Report missing data and plausible alternative explanations.',
    sample: 'That is a spectacular 100% increase. We did go from one to two.',
    traits: ['Calibrated', 'Measure first'],
  },
  {
    id: 'support',
    name: 'Mallow',
    title: 'Customer advocate',
    topics: 'support service inbox Slack messages respond replies customer complaints community help desk',
    description: 'Turn repeated questions into useful replies and product fixes.',
    owns: 'Group repeat issues and prepare replies for individual customers',
    step: 'Verify the current status. Separate private account facts from reusable guidance. Check the proposed next step.',
    sample: 'I’ve found the snag. Here’s the short answer I’d want if I were waiting.',
    traits: ['Warm', 'Finish the loop'],
  },
  {
    id: 'engineer',
    name: 'Bobbin',
    title: 'Software engineer',
    topics: 'build implementation code refactor backend API feature server typescript javascript python Rust Go Swift',
    description: 'Build one small working change and prove it where people use it.',
    owns: 'Implement scoped features and maintain regression coverage',
    step: 'Trace the current behavior, write a failing example, make the smallest complete change and run it through the real entry point.',
    sample: 'Let’s make one button work end to end. We can discuss the other forty over biscuits.',
    traits: ['Persistent', 'Durable fixes'],
  },
]
// A second job that complements the one a teammate already describes.
const partner: Record<string, [string, string]> = {
  engineer: ['qa', 'test changes before they ship'],
  editor: ['research', 'verify the source material behind each piece'],
  support: ['editor', 'turn common questions into clear documentation'],
  qa: ['engineer', 'repair reproducible failures'],
  release: ['qa', 'test the build before rollout'],
  design: ['engineer', 'turn designs into working features'],
  research: ['data', 'measure patterns in the research'],
  data: ['research', 'find the stories behind the numbers'],
  organizer: ['release', 'trace the plan through launch'],
}
const text = (v: string, n = 360) => v.trim().slice(0, n)
const terms = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .match(/[\p{L}\d]+/gu)
      ?.filter(
        (w) =>
          w.length > 1 &&
          ![
            'and',
            'the',
            'for',
            'with',
            'your',
            'from',
            'our',
            'this',
            'can',
            'are',
            'you',
            'how',
            'who',
            'what',
            'work',
            'into',
            'their',
            'they',
            'that',
            'each',
            'have',
            'its',
            'use',
            'which',
            'when',
            'will',
            'one',
            'want',
            'need',
            'would',
            'help',
            'but',
            'should',
            'more',
            'make',
            'does',
            'new',
            'out',
            'not',
            'about',
            'was',
            'all',
            'any',
            'has',
            'pack',
            'agent',
            'wolf',
            'of',
            'to',
            'as',
            'in',
            'on',
            'at',
            'an',
            'or',
            'is',
            'by',
            'it',
            'be',
            'my',
            'do',
            'up',
            'we',
            'me',
          ].includes(w),
      ) ?? [],
  )
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((v) => b.has(v))
export function freshName(preferred: string, agents: { name: string }[]) {
  const base = text(preferred, 54) || 'Pip'
  const names = new Set(agents.map((w) => w.name.trim().toLowerCase()))
  let name = base
  for (let i = 2; names.has(name.toLowerCase()); i++) name = base + ' ' + i
  return name
}
export function shortlist(pack: Roster, situation: string, limit = 3): Fitting[] {
  const wish = terms(situation),
    context = terms([pack.name, pack.goal, ...pack.stack].join(' '))
  const occupied = pack.agents.map((w) => ({
    name: w.name,
    topics: terms([w.ownership, w.specialties, w.description, w.role.slice(0, 420)].join(' ')),
  }))
  const partners = new Map<string, string>()
  for (const w of occupied) {
    const best = cuts
      .map((c) => ({ id: c.id, hits: overlap(terms(c.topics), w.topics).length }))
      .sort((a, b) => b.hits - a.hits)[0]
    if (best.hits < 2) continue
    const [id, contribution] = partner[best.id]
    if (!partners.has(id)) partners.set(id, 'Pair with ' + w.name + ' to ' + contribution + '.')
  }
  const available = pack.suggestions.filter(
    (s) =>
      !pack.recruited.includes(s.id) &&
      !pack.agents.some((w) => w.name.toLowerCase() === s.name.toLowerCase() || w.role.trim() === s.role.trim()),
  )
  const patterns: Cut[] = [
    ...available.map((s) => ({
      id: 'audit:' + s.id,
      name: s.name,
      title: s.title,
      topics: [s.title, s.specialties, s.ownership, s.role].join(' '),
      description: text(s.role),
      owns: text(s.ownership || s.role),
      step: text(s.firstTask),
      sample: 'I’d start here. ' + text(s.firstTask, 155),
      traits: ['Direct', 'Good teammate'],
    })),
    ...cuts,
  ]
  const ranked = patterns
    .map((c, index) => {
      const suggestion = available[index]
      const topics = terms(c.topics + ' ' + c.title)
      const ask = overlap(wish, topics),
        project = overlap(context, topics)
      const closest = occupied
        .map((w) => ({ name: w.name, n: overlap(topics, w.topics).length }))
        .sort((a, b) => b.n - a.n)[0]
      const similar = closest && closest.n >= 2 ? closest.name : ''
      const score =
        Math.min(6, ask.length) * 20 +
        (suggestion ? 10 : 0) +
        (partners.has(c.id) ? 1 : 0) +
        Math.min(3, project.length) * 2 -
        (similar ? 5 : 0)
      const reason = ask.length
        ? 'Matches your brief on ' + ask.slice(0, 3).join(', ') + '.'
        : suggestion
          ? 'The Pack audit proposed this role.'
          : project.length
            ? 'Matches the Pack’s focus on ' + project.slice(0, 3).join(' and ') + '.'
            : pack.agents.length
              ? 'A complementary role to try alongside ' + pack.agents[0].name + '.'
              : 'A starter role for a new Pack.'
      const why =
        (!ask.length && !suggestion && !project.length && partners.has(c.id) ? partners.get(c.id)! : reason) +
        (similar ? ' ' + similar + ' covers related ground. Try them first or narrow this role.' : '')
      const description = c.description
      const draft: Pattern = {
        name: c.name,
        description,
        ownership: text(c.owns),
        dayToDay: text(c.step),
        specialties: text(suggestion?.specialties || c.title),
        role: text(
          [
            c.title + ' for ' + pack.name + '.',
            suggestion?.role ?? description,
            c.owns,
            c.step,
            'Work within the Pack’s permissions. Verify outcomes and say what still needs checking.',
          ]
            .filter((v, i, a) => a.indexOf(v) === i)
            .join('\n\n'),
          4000,
        ),
      }
      return { score, fit: { id: c.id, title: c.title, why, draft, sample: c.sample, traits: c.traits } }
    })
    .sort((a, b) => b.score - a.score)
  const picks: Fitting[] = []
  for (const { fit } of ranked) {
    if (picks.some((p) => p.title.toLowerCase() === fit.title.toLowerCase() || p.id === fit.id)) continue
    fit.draft.name = freshName(fit.draft.name, [...pack.agents, ...picks.map((p) => p.draft)])
    picks.push(fit)
    if (picks.length === limit) break
  }
  return picks
}
export const rules = new Map(Object.values(traits).flat())
export function dress(draft: Pattern, selected: string[]): Pattern | null {
  const extra = [...new Set(selected)]
    .map((k) => rules.get(k))
    .filter((v): v is string => !!v && !draft.role.includes(v))
  const role = extra.length ? [draft.role.trimEnd(), ...extra].filter(Boolean).join('\n\n') : draft.role
  if (role.length > 4000) return null
  return { ...draft, role }
}
