// Tests the reader that decides whether an agent's question needs the owner. Every case is made up.
// Usage: node scripts/harness-eval/question-screen.ts [--provider claude-code|codex-account] [--reps 1]
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { claudeCodeReply } from '../../runtime/claude-code.ts'
import { ceremonyTurn } from '../../runtime/codex-account.ts'
import { checkedScreen, screenInstructions, screenPrompt, screenTimeout } from '../../runtime/question-screen.ts'
import { cases } from './question-screen-cases.ts'

const { values } = parseArgs({
  options: { provider: { type: 'string', default: 'claude-code' }, reps: { type: 'string', default: '1' } },
})
if (values.provider !== 'claude-code' && values.provider !== 'codex-account')
  throw Error('Use --provider claude-code or codex-account.')
process.env.WOLFPACK_CODEX_ACCOUNT_HOME ??= process.env.CODEX_HOME || join(homedir(), '.codex')
const root = mkdtempSync(join(tmpdir(), 'question-screen-'))
const packDir = join(root, 'data', 'packs', 'eval')
mkdirSync(packDir, { recursive: true })

async function read(prompt: string) {
  const signal = AbortSignal.timeout(60_000)
  const system = screenInstructions
  if (values.provider === 'claude-code')
    return (await claudeCodeReply({ model: 'sonnet', system, prompt, signal, schema: 'question-screen' })).text
  const reply = await ceremonyTurn({
    ceremony: 'question-screen',
    packDir,
    owner: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    ephemeral: true,
    model: 'gpt-6.2-astra',
    effort: 'low',
    system,
    prompt,
    signal,
    deadline: performance.now() + 60_000,
    reserve: () => {},
    opened: () => {},
  })
  return reply.text
}

const queue = Array.from({ length: Number(values.reps) }, () => cases).flat()
const times: number[] = []
const count = { right: 0, 'asked anyway': 0, 'WRONGLY SETTLED': 0, failed: 0 }
await Promise.all(
  [1, 2].map(async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const said = item.said.map((text) => ({ text }))
      const started = performance.now()
      const raw = await read(screenPrompt(said, item)).catch((error: Error) => error)
      times.push(performance.now() - started)
      const got = raw instanceof Error ? 'failed' : (checkedScreen(raw, said)?.decision ?? 'needs_them')
      const grade =
        got === 'failed'
          ? 'failed'
          : got === item.expect
            ? 'right'
            : item.expect === 'needs_them'
              ? 'WRONGLY SETTLED'
              : got === 'needs_them'
                ? 'asked anyway'
                : 'right'
      count[grade]++
      if (grade !== 'right') console.log(`${grade}: ${item.question} (${raw instanceof Error ? raw.message : raw})`)
    }
  }),
)
rmSync(root, { recursive: true, force: true })
times.sort((a, b) => a - b)
const at = (share: number) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * share))])
console.log(values.provider, count)
console.log(
  `Median ${at(0.5)} ms, p90 ${at(0.9)} ms, ${times.filter((ms) => ms > screenTimeout).length} over the limit`,
)
process.exitCode = count['WRONGLY SETTLED'] || count.failed ? 1 : 0
