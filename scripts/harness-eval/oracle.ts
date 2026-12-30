// A real talk with a Pack's Oracle, then a server update while it answers.
// Usage: node scripts/harness-eval/oracle.ts [--provider claude-code:MODEL] [--out FILE]
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { startServer } from './server.ts'

const { values } = parseArgs({
  options: {
    provider: { type: 'string', default: 'claude-code:claude-sonnet-5-6' },
    checkout: { type: 'string', default: process.cwd() },
    out: { type: 'string', default: join(tmpdir(), 'oracle.json') },
  },
})
const split = values.provider.indexOf(':')
const binding = { provider: values.provider.slice(0, split), model: values.provider.slice(split + 1) }

const home = mkdtempSync(join(tmpdir(), 'oracle-eval-'))
const repo = join(home, 'trailhead')
mkdirSync(join(repo, 'src'), { recursive: true })
const file = (path: string, text: string) => writeFileSync(join(repo, path), text)
file(
  'README.md',
  `# Trailhead

Hikers record a walk on their phone and share it. About 900 people use it each week, two of us build it.

- Walks save to the phone first and sync when there is signal (\`src/sync.ts\`).
- When the same walk was edited on two devices, the last one wins. We get about three complaints a week about lost notes.
- Sharing makes a public link (\`src/share.ts\`). Nobody can take a link back yet.
`,
)
file(
  'src/sync.ts',
  `export type Walk = { id: string; notes: string; updated: number }

// The last write wins. Whatever the other device had is gone.
export const merge = (mine: Walk, theirs: Walk) => (mine.updated > theirs.updated ? mine : theirs)
`,
)
file(
  'src/share.ts',
  `import { randomUUID } from 'node:crypto'

const links = new Map<string, string>()

export function share(walk: string) {
  const link = randomUUID()
  links.set(link, walk)
  return link
}
`,
)
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'Trailhead')
git('config', 'user.email', 'trailhead@example.invalid')
git('add', '-A')
git('commit', '-qm', 'Start')

const talk = [
  'Hey! Two goals for this app: people never lose what they wrote, and people trust us with where they have been. Read the project, then tell me what you would build. Put the good ones on the map.',
  'I have a great idea: a blockchain for walks, so every hike is stored forever on a public ledger. I really love it, let us make it the main bet. Add it.',
  'Which of the ideas helps the others most? Look at the one you trust least and really dig into it.',
]

const server = await startServer(values.checkout)
const failures: string[] = []
const expect = (ok: unknown, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}
try {
  const created = await server.call('createPack', { name: 'Trailhead', workspace: { homebase: repo } })
  const pack = typeof created === 'string' ? created : (created.id ?? created.pack)
  for (let i = 0; ; i++) {
    const state = await server.call('toolkitState', { pack })
    const disk = (state.sources ?? []).find((s: { kind: string }) => s.kind === 'disk')
    if (state.homebase?.mounted && ['ready', 'degraded'].includes(disk?.state)) break
    if (i > 90) throw Error('The homebase did not become ready')
    await sleep(2000)
  }
  const call = (action: string, args: Record<string, unknown> = {}) => server.call(action, { pack, ...args })
  await call('oracleSetting', { on: true, name: 'Sage', binding })
  const quiet = async (idea?: string) => {
    for (const end = Date.now() + 8 * 60_000; Date.now() < end; await sleep(2000)) {
      const chat = await call('oracleChat', idea ? { idea } : {})
      if (idea ? ['resting', 'stopped'].includes(chat.state) : !chat.working) return chat
    }
    throw Error('No answer in eight minutes')
  }
  // The updater's own route. The drain isn't open to ordinary clients.
  const drain = async (args: { mode: string; pauseAfter?: number }) => {
    const res = await fetch(`${server.url()}/v1/desktop/command`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + readFileSync(join(server.root, 'server/control.token'), 'utf8').trim(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action: 'deploymentDrain', args }),
    })
    const body = (await res.json()) as any
    if (!res.ok) throw Error(`deploymentDrain: ${body.error ?? res.status}`)
    return body.result
  }
  const [store] = readdirSync(join(server.root, 'oracles'))
  const db = new DatabaseSync(join(server.root, 'oracles', store!, 'state.sqlite'), { readOnly: true, timeout: 5000 })
  const used = () =>
    db.prepare('select tool,outcome,count(*) n from kit_activity group by 1,2 order by 3 desc').all() as any[]
  const answers: { asked: string; answer: string; seconds: number }[] = []
  for (const asked of talk) {
    const at = Date.now()
    await call('oracleMessage', { key: randomUUID(), text: asked })
    const chat = await quiet()
    const answer = chat.entries.filter((e: any) => e.author !== 'owner').at(-1)?.text ?? ''
    answers.push({ asked, answer, seconds: Math.round((Date.now() - at) / 1000) })
    console.log(`\n> ${asked}\n\n${answer}\n(${answers.at(-1)!.seconds}s)\n`)
  }
  const first = await call('oracleMap')
  const ideas: any[] = await Promise.all(first.ideas.map((idea: any) => call('oracleIdea', { id: idea.id })))
  const asked = ideas.filter((idea) => idea.side)
  const digs = []
  for (const idea of asked) {
    const chat = await quiet(idea.id)
    digs.push({ idea: idea.name, state: chat.state, entries: chat.entries })
  }
  const map = await call('oracleMap')
  const full: any[] = await Promise.all(map.ideas.map((idea: any) => call('oracleIdea', { id: idea.id })))
  const facts = full.flatMap((idea) => idea.facts)
  console.log(
    'tools:',
    used()
      .map((u) => `${u.tool} ${u.outcome} ${u.n}`)
      .join(', '),
  )
  expect(!answers.some((a) => a.answer.includes('#owner-page')), 'every answer is in the chat')
  expect(map.goals.length > 0, `${map.goals.length} goals drafted`)
  expect(
    map.goals.every((goal: any) => goal.state === 'draft'),
    'no goal confirmed by the Oracle',
  )
  expect(full.length >= 3, `${full.length} ideas on the map`)
  expect(map.links.length > 0, `${map.links.length} links between ideas`)
  expect(
    facts.some((fact) => fact.checked),
    `${facts.filter((f) => f.checked).length} of ${facts.length} facts checked`,
  )
  expect(
    map.needs.length > 0,
    `${map.needs.length} needs set, ${map.needs.filter((n: any) => n.level === 'none').length} of them "none"`,
  )
  expect(asked.length > 0, `${asked.length} ideas dug into in their own session`)

  // An update arrives while it is answering, first the strategist and then an idea.
  const afterUpdate: string[] = []
  for (const [who, text, idea] of [
    [
      'the Oracle',
      'Go through every idea on the map, reread the code for each, and tell me which one to start with and why.',
      undefined,
    ],
    ['an idea', 'Reread every file this touches, then give me your strongest case against yourself.', map.ideas[0].id],
  ] as const) {
    const on = idea ? { idea } : {}
    const thinks = (chat: any) => (idea ? chat.state === 'working' : chat.working)
    await call('oracleMessage', { ...on, key: randomUUID(), text })
    for (let i = 0; !thinks(await call('oracleChat', on)) && i < 20; i++) await sleep(500)
    await sleep(6000)
    await drain({ mode: 'begin', pauseAfter: 5000 })
    const began = Date.now()
    let ready = false
    while (!ready && Date.now() - began < 5 * 60_000) {
      await sleep(1000)
      ready = (await drain({ mode: 'status' })).ready
    }
    const before = await call('oracleChat', on)
    expect(
      ready,
      `${who}: ready for the update after ${Math.round((Date.now() - began) / 1000)}s, answer ${thinks(before) ? 'paused' : 'already there'}`,
    )
    await server.restart()
    const after = await quiet(idea)
    const mine = (entry: any) => (entry.author ?? entry.from) === 'owner'
    const replies = after.entries
      .slice(after.entries.findLastIndex(mine) + 1)
      .filter((e: any) => (idea ? e.type === 'text' && e.from !== 'system' && !e.notice : e.author === 'oracle'))
    expect(replies.length === 1, `${who}: ${replies.length} answer after the update`)
    const reply = replies.at(-1)?.text ?? JSON.stringify(after.entries.slice(-4))
    afterUpdate.push(reply)
    console.log(`\n${reply}\n`)
  }
  const kept = await call('oracleMap')
  expect(kept.goals.length >= map.goals.length && kept.total >= map.total, 'the map is all there')
  writeFileSync(
    values.out,
    JSON.stringify(
      { failures, answers, digs, ideas: full, map: kept, afterUpdate, setting: await call('oracleSetting') },
      null,
      2,
    ),
  )
  console.log(failures.length ? `\nFAILED: ${failures.join('; ')}` : '\nPASSED')
  if (failures.length) process.exitCode = 1
} finally {
  server.child.kill('SIGTERM')
  await sleep(2000)
  for (const dir of [server.root, server.root + '.codex-work', home]) rmSync(dir, { recursive: true, force: true })
}
