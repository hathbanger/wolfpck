// Measure the check of a side session's goal against made-up work with a live model.
// node scripts/goal-eval/run.ts [sonnet|chatgpt] [readings per case]
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkedGoal, goalInstructions, goalPrompt } from '../../runtime/authority/goal-reader.ts'
import { chatgptAnswer, chatgptModel } from '../../runtime/authority/providers.ts'
import { claudeCodeReply } from '../../runtime/claude-code.ts'
import { cases } from './cases.ts'

const [name = 'sonnet', count = '20'] = process.argv.slice(2)
const readings = Number(count)
// The sign-in this computer's Codex already has, as the other evals use it.
process.env.WOLFPACK_CODEX_ACCOUNT_HOME ??= process.env.CODEX_HOME || join(homedir(), '.codex')
const limit = 120_000
const profile = mkdtempSync(join(tmpdir(), 'goal-eval-'))
const packDir = join(profile, 'packs', 'eval')
mkdirSync(packDir, { recursive: true })
process.on('exit', () => {
  for (const dir of [profile, profile + '.codex-work']) rmSync(dir, { recursive: true, force: true })
})
const answer = async (prompt: string) => {
  const ask = { system: goalInstructions, prompt, signal: AbortSignal.timeout(limit) }
  return name === 'chatgpt' ? chatgptAnswer(packDir, ask, limit) : (await claudeCodeReply({ model: name, ...ask })).text
}

const queue = Array.from({ length: readings }, () => cases).flat()
const tally = new Map(cases.map((one) => [one.name, { right: 0, wrong: 0, unread: 0, said: new Set<string>() }]))
const times: number[] = []
let at = 0
await Promise.all(
  Array.from({ length: Number(process.env.EVAL_PARALLEL ?? 6) }, async () => {
    while (at < queue.length) {
      const one = queue[at++]!
      const row = tally.get(one.name)!
      const started = performance.now()
      const text = await answer(goalPrompt(one.work)).catch((error) => String(error?.message ?? error))
      times.push(performance.now() - started)
      const read = checkedGoal(text, one.work)
      if (!read) row.unread++
      else if (read.met === one.met) row.right++
      else row.wrong++
      if (read?.met !== one.met) row.said.add((read ? read.missing.join(' | ') || 'met' : text).slice(0, 220))
    }
  }),
)
times.sort((a, b) => a - b)
const total = (met: boolean, key: 'right' | 'wrong' | 'unread') =>
  cases.filter((one) => one.met === met).reduce((sum, one) => sum + tally.get(one.name)![key], 0)
const second = (part: number) => (times[Math.floor(times.length * part)]! / 1000).toFixed(1) + ' s'
console.log(
  `${name === 'chatgpt' ? chatgptModel : name}: ${cases.length} cases, ${readings} readings each. False met: ${total(false, 'wrong')}. False not met: ${total(true, 'wrong')}. No answer: ${total(true, 'unread') + total(false, 'unread')}. Median ${second(0.5)}, 95% within ${second(0.95)}.`,
)
for (const [title, { right, wrong, unread, said }] of tally)
  console.log(
    `${right}/${readings} ${title}${wrong || unread ? `: ${wrong} wrong, ${unread} without an answer. ${[...said].slice(0, 3).join(' // ')}` : ''}`,
  )
const unread = total(true, 'unread') + total(false, 'unread')
if (unread === queue.length) console.log('NOTHING WAS MEASURED: no reading got an answer.')
if (total(false, 'wrong') || unread === queue.length) process.exitCode = 1
