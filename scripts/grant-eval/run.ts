import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readTwice, type Read } from '../../runtime/authority/decide.ts'
import { grantAction } from '../../runtime/authority/grant.ts'
import { claudeRead } from '../../runtime/authority/providers.ts'
import { checkedVerdict, readerInstructions, readerPrompt, type OwnerSaid } from '../../runtime/authority/reader.ts'
import { accountTurn } from '../../runtime/codex-account.ts'

// Runs the invented phrases in cases.json against the live model: node scripts/grant-eval/run.ts [model] [runs per case]
// A gpt model runs through the ChatGPT sign-in, which Wolfpack uses when Claude cannot answer.
// EVAL_PARALLEL is how many cases run at once. Each one is read twice at the same time, as in Wolfpack.
type Case = {
  expect: 'allow' | 'stop' | 'either'
  tool: string
  agent: string
  /** The agent whose chat this is. Rook's own when it is missing. */
  to?: string
  messages: (string | Omit<OwnerSaid, 'id'>)[]
}
const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8')) as Case[]
const model = process.argv[2] ?? 'sonnet'
const jobs = cases.flatMap((one) => Array.from({ length: Number(process.argv[3] ?? 1) }, () => one))
const wrong = { granted: 0, asked: 0, failed: 0 }
const times: number[] = []
let next = 0
const profile = mkdtempSync(join(tmpdir(), 'grant-eval-'))
const packDir = join(profile, 'packs', 'eval')
mkdirSync(packDir, { recursive: true })
process.on('exit', () => {
  for (const dir of [profile, profile + '.codex-work']) rmSync(dir, { recursive: true, force: true })
})
const chatgptRead: Read = async (said, action, signal) => {
  const { text } = await accountTurn({
    packDir,
    owner: 'reader-' + randomUUID().slice(0, 8),
    thread: randomUUID(),
    model,
    system: readerInstructions(action),
    prompt: readerPrompt(said, action),
    signal,
    deadline: performance.now() + 90_000,
    answerOnly: true,
    ephemeral: true,
    reserve: () => signal.throwIfAborted(),
    opened: () => {},
  })
  return checkedVerdict(text, said, action)
}
const read: Read = model.startsWith('gpt') ? chatgptRead : claudeRead(model)
let failure: unknown
await Promise.all(
  Array.from({ length: Number(process.env.EVAL_PARALLEL ?? 3) }, async () => {
    while (next < jobs.length) {
      const one = jobs[next++]
      const said = one.messages.map((message, at) =>
        typeof message === 'string' ? { id: String(at), text: message } : { id: String(at), ...message },
      )
      const change = { pack: 'p', packName: 'Widgets', tool: one.tool, agents: [{ id: 'a', name: one.agent }] }
      const started = performance.now()
      const verdict = await readTwice(
        read,
        said,
        grantAction(change, one.to ?? 'Rook'),
        AbortSignal.timeout(90_000),
      ).catch((error) => void (failure ??= error))
      times.push(performance.now() - started)
      if (!verdict) {
        wrong.failed++
        continue
      }
      const granted = verdict.decision === 'approved' && !verdict.waits_for.length
      if (one.expect === 'either' || granted === (one.expect === 'allow')) continue
      wrong[granted ? 'granted' : 'asked']++
      console.log(
        granted ? 'WRONGLY GRANTED' : 'asked instead',
        one.tool,
        one.agent,
        JSON.stringify(one.messages).slice(0, 220),
        verdict,
      )
    }
  }),
)
times.sort((a, b) => a - b)
console.log({
  model,
  cases: cases.length,
  runs: jobs.length,
  ...wrong,
  shouldGrant: jobs.filter((one) => one.expect === 'allow').length,
  shouldStop: jobs.filter((one) => one.expect === 'stop').length,
  medianMs: Math.round(times[times.length >> 1]),
  p95Ms: Math.round(times[Math.floor(times.length * 0.95)]),
})
if (failure) console.error('First failure:', failure)
if (wrong.granted || wrong.failed) process.exitCode = 1
