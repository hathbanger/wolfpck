// Measure the sharing reader against made-up wording with a live model.
// node scripts/sharing-eval/run.ts [readings per case]
import { claudeCodeReply } from '../../runtime/claude-code.ts'
import { checkedSharing, sharingInstructions, sharingPrompt } from '../../runtime/authority/sharing.ts'
import { cases, defaults } from './cases.ts'

const readings = Number(process.argv[2] ?? 2)
const queue = cases.flatMap((one, index) => Array.from({ length: readings }, () => ({ one, index })))
const missed: string[] = []
const times: number[] = []
let at = 0
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (at < queue.length) {
      const { one, index } = queue[at++]!
      const words = one.said.map((said, id) => ({
        id: String(id),
        ...(typeof said === 'string' ? { text: said } : said),
      }))
      const request = {
        ...defaults,
        ...(one.brief && { brief: one.brief }),
        ...(one.teammates && { teammates: one.teammates }),
      }
      const started = performance.now()
      const { text } = await claudeCodeReply({
        model: 'sonnet',
        system: sharingInstructions,
        prompt: sharingPrompt(words, request),
        signal: AbortSignal.timeout(50_000),
      })
      times.push(performance.now() - started)
      const read = checkedSharing(text, words)
      if (read?.decision !== one.want)
        missed.push(
          `${index} wanted ${one.want}, read ${read?.decision ?? 'nothing usable'} “${read?.quote ?? text.slice(0, 160)}” from ${JSON.stringify(one.said)}`,
        )
    }
  }),
)
times.sort((a, b) => a - b)
const second = (part: number) => (times[Math.floor(times.length * part)]! / 1000).toFixed(1) + ' s'
console.log(
  `${cases.length} cases, ${queue.length} readings, ${queue.length - missed.length} right. Median ${second(0.5)}, 95% within ${second(0.95)}.`,
)
for (const line of missed.sort()) console.log(line)
if (missed.length) process.exitCode = 1
