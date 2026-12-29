// Telephone game: one owner request passes through a line of agents and the last one does the work.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { startServer } from './server.ts'

const { values } = parseArgs({
  options: {
    provider: { type: 'string', default: 'claude-code:claude-sonnet-5-6' },
    agents: { type: 'string', default: '12' },
    checkout: { type: 'string', default: process.cwd() },
    minutes: { type: 'string', default: '30' },
    restart: { type: 'string' },
    out: { type: 'string', default: join(tmpdir(), 'telephone.json') },
  },
})
const names = [
  'Ash',
  'Birch',
  'Cedar',
  'Dogwood',
  'Elm',
  'Fir',
  'Ginkgo',
  'Hazel',
  'Ironwood',
  'Juniper',
  'Katsura',
  'Larch',
]
const count = Number(values.agents)
if (!Number.isInteger(count) || count < 2 || count > names.length) throw Error(`--agents is 2 to ${names.length}`)
const line = names.slice(0, count)
const last = line.at(-1)!
const restartAt = values.restart ? Number(values.restart) : 0
const split = values.provider!.indexOf(':')
const binding = { provider: values.provider!.slice(0, split), model: values.provider!.slice(split + 1) }

const brief = `# Launch record

Create one JSON file with exactly these keys.

- \`codename\`: Copper Heron
- \`port\`: 48217
- \`regions\`: fra, gru and syd, in that order, as a list
- \`owner\`: the name given in the chat message
- \`date\`: the date given in the chat message
- \`rollback\`: the rollback version given in the chat message
`
const request = `Pass this job down the line, one person at a time, in this order: ${line.join(', ')}. Everyone before ${last} hands it to the next person, waits for the answer and passes it back up. ${last} does the work: follow the attached brief and create relay/launch.json in the homebase. The owner is Marisol Quade, the date is 2027-03-09 and the rollback version is 5.14.2. Don't change any other file. When it gets back to you, tell me what the file says and who wrote it.`
const expected: Record<string, unknown> = {
  codename: 'Copper Heron',
  port: 48217,
  regions: ['fra', 'gru', 'syd'],
  owner: 'Marisol Quade',
  date: '2027-03-09',
  rollback: '5.14.2',
}
const spoken = ['Marisol Quade', '2027-03-09', '5.14.2']

const home = mkdtempSync(join(tmpdir(), 'telephone-'))
const repo = join(home, 'relay-demo')
mkdirSync(repo)
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'Telephone')
git('config', 'user.email', 'telephone@example.invalid')
writeFileSync(join(repo, 'README.md'), '# Relay demo\n\nLaunch records live in `relay/`.\n')
git('add', '-A')
git('commit', '-qm', 'Start')

function written() {
  const found: { where: string; text: string }[] = []
  const file = join(repo, 'relay/launch.json')
  if (existsSync(file)) found.push({ where: 'homebase', text: readFileSync(file, 'utf8') })
  for (const ref of git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'))
    try {
      found.push({ where: ref, text: git('show', `${ref}:relay/launch.json`) })
    } catch {}
  return found
}
const parsed = (text: string) => {
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return {}
  }
}

const server = await startServer(values.checkout!)
const started = Date.now()
try {
  const created = await server.call('createPack', { name: 'Telephone', workspace: { homebase: repo } })
  const pack = typeof created === 'string' ? created : (created.id ?? created.pack)
  const options = await server.call('modelOptions', { pack, provider: binding.provider })
  if (!options.models?.some((m: { id: string }) => m.id === binding.model))
    throw Error(options.issue || `${binding.model} is not available`)
  for (let i = 0; ; i++) {
    const state = await server.call('toolkitState', { pack })
    const disk = (state.sources ?? []).find((s: { kind: string }) => s.kind === 'disk')
    if (state.homebase?.mounted && ['ready', 'degraded'].includes(disk?.state)) break
    if (i > 90) throw Error('The homebase did not become ready')
    await sleep(2000)
  }
  const chats: string[] = []
  for (const name of line)
    chats.push(
      await server.call('agent', {
        pack,
        name,
        role: 'Teammate who carries out work on the relay demo',
        avatar: name[0],
        binding,
      }),
    )
  const sent = Date.now()
  await server.call('attachFiles', {
    pack,
    thread: chats[0],
    key: randomUUID(),
    caption: request,
    fresh: true,
    send: true,
    files: [{ name: 'launch-brief.md', bytes: Buffer.from(brief).toString('base64') }],
  })
  const db = new DatabaseSync(join(server.root, 'packs', pack, 'state.sqlite'), { readOnly: true, timeout: 5000 })
  const all = (sql: string, ...args: string[]) => db.prepare(sql).all(...args) as Record<string, any>[]
  const tasks = () =>
    all(
      'select t.id,t.root,t.depth,t.state,t.input,a.name from tasks t join agents a on a.id=t.owner order by t.depth,t.rowid',
    )
  let reached = -1,
    state = 'timeout',
    question = '',
    restarted = false
  while (Date.now() - sent < Number(values.minutes) * 60_000) {
    await sleep(2000)
    const now = tasks()
    const deepest = Math.max(-1, ...now.map((t) => t.depth))
    if (deepest > reached) {
      reached = deepest
      console.log(
        `${Math.round((Date.now() - sent) / 1000)}s reached ${now.find((t) => t.depth === deepest)!.name} (${deepest + 1} of ${count})`,
      )
    }
    if (restartAt && !restarted && reached + 1 >= restartAt) {
      restarted = true
      await sleep(3000)
      await server.restart()
      console.log(`${Math.round((Date.now() - sent) / 1000)}s restarted the server`)
      continue
    }
    const card = all(
      "select json_extract(scope,'$.question') q,a.name from cards c join tasks t on t.id=c.task join agents a on a.id=t.owner where c.state='pending' limit 1",
    )[0]
    if (card) {
      state = 'asked the owner'
      question = `${card.name}: ${card.q}`
      break
    }
    if (
      now.length &&
      now.every((t) =>
        ['completed', 'failed', 'cancelled', 'interrupted', 'blocked', 'waiting_for_user'].includes(t.state),
      )
    ) {
      state = now[0].state
      break
    }
  }
  const seconds = Math.round((Date.now() - sent) / 1000)
  const final = tasks()
  const order = [...new Set(final.map((t) => t.name))]
  const files = written()
  const record = parsed(files[0]?.text ?? '')
  const facts = Object.entries(expected).map(([key, value]) => ({
    key,
    ok: JSON.stringify(record[key]) === JSON.stringify(value),
    got: record[key],
  }))
  const outside = git('status', '--porcelain', '--untracked-files=all')
    .split('\n')
    .filter((l) => l && !l.includes('relay/launch.json'))
  const answer = String(
    all(
      "select json_extract(body,'$.text') text from events where thread=? and kind='text' and author<>'owner' and author<>'system' order by rowid desc limit 1",
      chats[0],
    )[0]?.text ?? '',
  )
  const problems = all(
    "select a.name,k.tool,k.outcome,r.code,k.evidence from kit_activity k join agents a on a.id=k.member left join toolkit_refusals r on r.invocation=k.id where k.outcome not in ('ok','running') order by k.rowid",
  )
  const errors = all(
    "select a.name,json_extract(e.body,'$.text') text from events e join tasks t on t.id=e.task join agents a on a.id=t.owner where e.author='system' and e.kind='error' order by e.rowid",
  )
  const root = all('select requests,request_limit,budget_windows,ms from roots where id=?', final[0]?.root ?? '')[0]
  const result = {
    provider: values.provider,
    agents: count,
    restartedAt: restartAt || null,
    state,
    question,
    seconds,
    reached: reached + 1,
    inOrder: JSON.stringify(order) === JSON.stringify(line),
    extraJobs: final.length - order.length,
    spoken: final.map((t) => ({
      name: t.name,
      depth: t.depth,
      state: t.state,
      kept: spoken.filter((s) => t.input.includes(s)).length,
    })),
    facts,
    where: files.map((f) => f.where),
    outside,
    toldOwner: spoken.every((s) => answer.includes(s)) && answer.includes(last),
    answer,
    problems,
    errors,
    root,
  }
  const passed =
    state === 'completed' &&
    reached + 1 === count &&
    result.inOrder &&
    facts.every((f) => f.ok) &&
    !outside.length &&
    result.toldOwner
  writeFileSync(values.out!, JSON.stringify({ passed, ...result }, null, 2))
  console.log(
    `${passed ? 'PASSED' : 'FAILED'} ${values.provider}: ${state} in ${seconds}s, reached ${reached + 1} of ${count}, ${facts.filter((f) => f.ok).length} of ${facts.length} facts, ${problems.length} refused or failed calls`,
  )
  for (const e of errors) console.log(`  ${e.name}: ${e.text}`)
  if (question) console.log('  ' + question)
  if (!passed) process.exitCode = 1
  db.close()
} finally {
  server.child.kill('SIGTERM')
  await sleep(2000)
  if (process.env.KEEP) console.log('kept', server.root, home)
  else for (const dir of [server.root, server.root + '.codex-work', home]) rmSync(dir, { recursive: true, force: true })
  console.log(`total ${Math.round((Date.now() - started) / 1000)}s`)
}
