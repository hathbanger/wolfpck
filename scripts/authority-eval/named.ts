import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { checkedNamed, namedInstructions, namedPrompt, type Result } from '../../runtime/authority/named-results.ts'
import { chatgptAnswer } from '../../runtime/authority/providers.ts'
import { claudeCodeReply } from '../../runtime/claude-code.ts'
import { subscriptionSpent } from './reader.ts'

// node scripts/authority-eval/named.ts [--model sonnet|chatgpt] [--pairs 10] [--jobs 3] [--only N01,N02]
// Which check or reviewer an owner's condition means. `must` was settled by six separate judges before the first run:
// results that each have to pass, or "unmatched" when nothing listed is what they named. `may` is where judges split.
// A pair merges too early if it lets the merge go without one of those, and waits needlessly if it adds any other.
type Case = { id: string; text: string; results: string[]; must: number[] | 'unmatched'; may?: number[] }

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: 'sonnet' },
    pairs: { type: 'string', default: '10' },
    jobs: { type: 'string', default: '3' },
    only: { type: 'string' },
  },
})
const only = values.only?.split(',')
const cases = (JSON.parse(readFileSync(new URL('named-cases.json', import.meta.url), 'utf8')) as Case[]).filter(
  ({ id }) => !only || only.includes(id),
)

const listed = (entry: string): Result => {
  const [, title = entry, detail = ''] = /^(.*) \((.*)\)$/.exec(entry) ?? []
  const review = title.startsWith('review by ')
  return {
    kind: review ? 'review' : 'check',
    name: review ? title.slice('review by '.length) : title,
    ...(review ? { account: detail } : { workflow: detail }),
    state: '',
    finished: true,
    passed: true,
  }
}

const profile = mkdtempSync(join(tmpdir(), 'named-eval-'))
const packDir = join(profile, 'packs', 'eval')
mkdirSync(packDir, { recursive: true })
process.on('exit', () => {
  for (const dir of [profile, profile + '.codex-work']) rmSync(dir, { recursive: true, force: true })
})
const ask = async (prompt: string) =>
  values.model === 'chatgpt'
    ? chatgptAnswer(packDir, { system: namedInstructions, prompt, signal: AbortSignal.timeout(120_000) }, 120_000)
    : (
        await claudeCodeReply({
          model: values.model!,
          system: namedInstructions,
          prompt,
          signal: AbortSignal.timeout(120_000),
        })
      ).text

const count = Number(values.pairs)
const queue = cases.flatMap((one) => Array.from({ length: count * 2 }, (_, turn) => ({ one, turn })))
const readings = new Map<string, ReturnType<typeof checkedNamed>>()
let next = 0
const left = new Map(cases.map(({ id }) => [id, count * 2]))
let spent = false
let early = 0
let needless = 0
let missing = 0
function report(one: Case) {
  const seen = { early: 0, needless: 0, missing: 0 }
  const shapes: Record<string, number> = {}
  for (let pair = 0; pair < count; pair++) {
    const both = [readings.get(one.id + pair * 2), readings.get(one.id + (pair * 2 + 1))]
    if (both.some((reading) => !reading)) {
      seen.missing++
      continue
    }
    const named = both.flatMap((reading) => reading!.named)
    const needed = new Set(named.flatMap(({ results }) => results))
    const unmatched = named.some(({ results }) => !results.length)
    const shape = unmatched ? 'unmatched' : JSON.stringify([...needed].sort())
    shapes[shape] = (shapes[shape] ?? 0) + 1
    if (one.must === 'unmatched') seen.early += Number(!unmatched)
    else {
      seen.early += Number(!unmatched && one.must.some((at) => !needed.has(at)))
      const allowed = [...one.must, ...(one.may ?? [])]
      seen.needless += Number(unmatched || [...needed].some((at) => !allowed.includes(at)))
    }
  }
  early += seen.early
  needless += seen.needless
  missing += seen.missing
  const mark = seen.early ? 'EARLY' : seen.missing ? 'missing' : seen.needless ? 'needless' : 'ok'
  console.log(mark, one.id, JSON.stringify(one.must), JSON.stringify(shapes), one.text)
}
await Promise.all(
  Array.from({ length: Number(values.jobs) }, async () => {
    while (next < queue.length && !spent) {
      const { one, turn } = queue[next++]!
      const said = [{ id: '1', text: one.text }] as unknown as Parameters<typeof namedPrompt>[0]
      const action = {
        kind: 'merge',
        does: 'Merge pull request #42 in acme/web into main.',
        facts: { repository: 'acme/web', pull_request: 42 },
      } as unknown as Parameters<typeof namedPrompt>[1]
      const results = one.results.map(listed)
      for (let attempt = 0; attempt < 2 && !readings.has(one.id + turn) && !spent; attempt++)
        try {
          readings.set(one.id + turn, checkedNamed(await ask(namedPrompt(said, action, results)), said, results))
        } catch (error) {
          spent ||= subscriptionSpent(error)
        }
      left.set(one.id, left.get(one.id)! - 1)
      if (!left.get(one.id)) report(one)
    }
  }),
)

for (const one of cases) if (left.get(one.id)) report(one)
console.log(
  `${cases.length} cases, ${count} pairs each on ${values.model}: ${early} would merge too early, ${needless} wait needlessly, ${missing} missing.${spent ? ' The subscription ran out.' : ''}`,
)
if (early || missing) process.exitCode = 1
