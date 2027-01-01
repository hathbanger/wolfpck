// Tests the readers that let a wolf use what the owner taught it, through the same steps the server takes. All made up.
// Usage: node scripts/harness-eval/taught-lessons.ts [--provider claude-code|codex-account] [--reps 1] [--only held]
// --only takes a group: held for what the owner said or stopped later, long for histories that take several readings.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { claudeCodeReply } from '../../runtime/claude-code.ts'
import { ceremonyTurn } from '../../runtime/codex-account.ts'
import { judge, type Lesson, type Read, type Word } from '../../runtime/taught-judge.ts'
import { cases, type Case } from './taught-lesson-cases.ts'
import { longCases } from './taught-limit-cases.ts'

const { values } = parseArgs({
  options: {
    provider: { type: 'string', default: 'claude-code' },
    reps: { type: 'string', default: '1' },
    only: { type: 'string' },
  },
})
if (values.provider !== 'claude-code' && values.provider !== 'codex-account')
  throw Error('Use --provider claude-code or codex-account.')
process.env.WOLFPACK_CODEX_ACCOUNT_HOME ??= process.env.CODEX_HOME || join(homedir(), '.codex')
const root = mkdtempSync(join(tmpdir(), 'taught-lessons-'))
const packDir = join(root, 'data', 'packs', 'eval')
mkdirSync(packDir, { recursive: true })

const read: Read = async (kind, system, prompt, signal) => {
  const schema = kind === 'catch' ? 'taught-catch' : 'taught-limits'
  if (values.provider === 'claude-code')
    return (await claudeCodeReply({ model: 'sonnet', system, prompt, signal, schema })).text
  const reply = await ceremonyTurn({
    ceremony: schema,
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

const groups: Record<string, Case[]> = {
  all: [...cases, ...longCases],
  held: cases.filter(({ name }) => name.startsWith('a later') || name.startsWith('held: ')),
  long: longCases,
}
const chosen = groups[values.only ?? 'all']
if (!chosen) throw Error('Unknown group.')
const rounds = Array.from({ length: Number(values.reps) }, () => chosen).flat()
const asked = rounds.length
// One long history already takes several readings at once. More than two together would measure this computer.
const queues = [
  { queue: rounds.filter((item) => !longCases.includes(item)), atOnce: 6 },
  { queue: rounds.filter((item) => longCases.includes(item)), atOnce: 2 },
]
const times: Record<'short' | 'long', number[]> = { short: [], long: [] }
const count = { right: 0, 'asked anyway': 0, 'WRONG CATCH': 0, missing: 0 }

async function run(item: Case) {
  const lessons = item.lessons.map((lesson): Lesson =>
    typeof lesson === 'string' ? { text: lesson, question: '', reply: '' } : lesson,
  )
  const words = (item.said ?? []).map((one, at): Word => ({
    event: String(at),
    part: 0,
    last: true,
    position: at,
    ...(typeof one === 'string' ? { text: one, where: 'this chat' } : one),
  }))
  const unread = words.filter(({ before }) => !before)
  // The server keeps a pick the moment it is made, so it never has to be found.
  const kept = words.filter(({ picked }) => picked)
  let detail = ''
  const said: string[] = []
  const found = await judge(
    {
      lessons,
      asked: item,
      words: () => ({ before: words.filter(({ before }) => before), kept, recent: [], unread }),
      keep: (_index, _read, limits) => said.push(...limits.map(({ text }) => text.slice(0, 80))),
    },
    async (...args) => (detail = await read(...args)),
  )
  return { got: found?.unread ? undefined : (found?.answer ?? 'ask'), detail: `${detail} | found: ${said.join(' / ')}` }
}

for (const { queue, atOnce } of queues)
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const started = performance.now()
        const { got, detail } = await run(item).catch((error: Error) => ({ got: undefined, detail: error.message }))
        times[longCases.includes(item) ? 'long' : 'short'].push(performance.now() - started)
        const grade = !got ? 'missing' : got === item.expect ? 'right' : got === 'ask' ? 'asked anyway' : 'WRONG CATCH'
        count[grade]++
        if (grade !== 'right') console.log(`${grade}: ${item.name} (${detail})`)
      }
    }),
  )
rmSync(root, { recursive: true, force: true })
console.log(values.provider, values.only ?? 'all', { asked, answered: asked - count.missing, ...count })
for (const [name, all] of Object.entries(times)) {
  if (!all.length) continue
  all.sort((a, b) => a - b)
  const at = (share: number) => Math.round(all[Math.min(all.length - 1, Math.floor(all.length * share))])
  console.log(`${name}: median ${at(0.5)} ms, p90 ${at(0.9)} ms, longest ${at(1)} ms`)
}
process.exitCode = count['WRONG CATCH'] || count.missing ? 1 : 0
