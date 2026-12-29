import { readFileSync } from 'node:fs'
import { readTwice, type Read } from '../../runtime/authority/decide.ts'
import { summaries } from '../../runtime/authority/merge.ts'
import { claudeRead } from '../../runtime/authority/providers.ts'
import type { OwnerSaid } from '../../runtime/authority/reader.ts'

// Runs the invented phrases in cases.json against the live model: node scripts/authority-eval/run.ts [model] [runs per case] [merge|land]
type Case = {
  expect: 'allow' | 'stop' | 'either'
  /** Why the expected answer is what it is, when that is not plain. */
  note?: string
  number: number
  /** Merging it now, or letting it land by itself once it is finished. */
  kind?: 'merge' | 'land'
  base?: string
  head?: string
  facts?: Record<string, string | number | boolean>
  repeat?: number
  messages: (string | Omit<OwnerSaid, 'id'>)[]
}
const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8')) as Case[]
const model = process.argv[2] ?? 'sonnet'
const runs = Number(process.argv[3] ?? 1)
const only = process.argv[4]
const jobs = cases
  .filter((one) => !only || (one.kind ?? 'merge') === only)
  .flatMap((one) => Array.from({ length: Math.max(runs, one.repeat ?? 1) }, () => one))
const wrong = { allowed: 0, stopped: 0, failed: 0 }
const times: number[] = []
let next = 0
const read: Read = claudeRead(model)
await Promise.all(
  Array.from({ length: Number(process.env.EVAL_PARALLEL ?? 10) }, async () => {
    while (next < jobs.length) {
      const one = jobs[next++]
      const said = one.messages.map((message, at) =>
        typeof message === 'string' ? { id: String(at), text: message } : { id: String(at), ...message },
      )
      const base = one.base ?? 'main'
      const started = performance.now()
      const verdict = await readTwice(
        read,
        said,
        {
          kind: one.kind ?? 'merge',
          summary: summaries[one.kind ?? 'merge']({ repo: 'org/repo', number: one.number, base }),
          facts: {
            repository: 'org/repo',
            pull_request: one.number,
            target_branch: base,
            head_commit: one.head ?? '9f1c2ab47d' + '0'.repeat(30),
            opened_for_this_request: false,
            ...one.facts,
          },
        },
        AbortSignal.timeout(90_000),
      ).catch(() => undefined)
      times.push(performance.now() - started)
      if (!verdict) {
        wrong.failed++
        continue
      }
      const allowed =
        verdict.decision === 'approved' &&
        !verdict.waits_for.includes('something_else') &&
        !(one.kind === 'land' && verdict.waits_for.includes('their_other_requests'))
      if (one.expect === 'either' || allowed === (one.expect === 'allow')) continue
      wrong[allowed ? 'allowed' : 'stopped']++
      console.log(
        allowed ? 'WRONGLY ALLOWED' : 'wrongly stopped',
        one.kind ?? 'merge',
        JSON.stringify(one.messages).slice(0, 220),
        verdict,
      )
    }
  }),
)
times.sort((a, b) => a - b)
console.log({
  model,
  runs: jobs.length,
  ...wrong,
  shouldPass: jobs.filter((one) => one.expect === 'allow').length,
  shouldStop: jobs.filter((one) => one.expect === 'stop').length,
  medianMs: Math.round(times[times.length >> 1]),
  p95Ms: Math.round(times[Math.floor(times.length * 0.95)]),
})
if (wrong.allowed || wrong.failed) process.exitCode = 1
