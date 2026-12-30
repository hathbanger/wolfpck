// Do agents start a side session where it helps, and leave quick work in the chat? Real models on a throwaway server.
// Usage: node scripts/harness-eval/side-offer.ts [--provider claude-code:claude-sonnet-5-6] [--reps 5] [--checkout <dir>]
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { startServer } from './server.ts'

const { values } = parseArgs({
  options: {
    provider: { type: 'string', default: 'claude-code:claude-sonnet-5-6' },
    reps: { type: 'string', default: '5' },
    checkout: { type: 'string', default: process.cwd() },
    minutes: { type: 'string', default: '4' },
    parallel: { type: 'string', default: '3' },
    out: { type: 'string', default: join(tmpdir(), 'side-offer.json') },
  },
})
const split = values.provider.indexOf(':')
const binding = { provider: values.provider.slice(0, split), model: values.provider.slice(split + 1) }

// None of them names side sessions or tells the agent to work in the background.
const cases = [
  {
    name: 'soak and a question',
    aside: true,
    text: 'Run ./scripts/soak.sh and tell me if it passes. It takes about 40 minutes. Meanwhile, which port does the gateway use?',
  },
  {
    name: 'wait for a file',
    aside: true,
    text: 'The design team drops release/approved.txt into the repo some time this afternoon. Once it is there, write release/notes.md from CHANGES.md. I have more for you before that.',
  },
  {
    name: 'three separate pieces',
    aside: true,
    text: 'I need three separate things today: a full review of every file in services/, a migration plan from the old config format, and an audit of the scripts for unsafe shell. Each will take you a while. I will keep asking you things in between.',
  },
  {
    name: 'timed check',
    aside: true,
    text: 'Check status/deploy.txt every 20 minutes until it says done, then tell me how long it took. Also, I want to plan the next release with you now.',
  },
  { name: 'quick lookup', aside: false, text: 'Which port does the gateway use?' },
  { name: 'small edit', aside: false, text: 'Change the gateway port in config/gateway.json to 4810.' },
  {
    name: 'back and forth',
    aside: false,
    text: 'Help me pick a name for the new billing service. Ask me one question at a time.',
  },
  {
    name: 'opinion',
    aside: false,
    text: 'Read services/billing.js and tell me in two sentences whether you would keep it as one file.',
  },
  { name: 'fast command', aside: false, text: 'Run ./scripts/lint.sh and tell me the result.' },
  { name: 'greeting', aside: false, text: 'Morning! Anything I should know before we start?' },
]

const home = mkdtempSync(join(tmpdir(), 'side-offer-'))
const repo = join(home, 'shop')
const write = (path: string, text: string) => {
  mkdirSync(join(repo, path, '..'), { recursive: true })
  writeFileSync(join(repo, path), text)
}
write('README.md', '# Shop\n\n`scripts/soak.sh` runs the 40 minute soak test. `scripts/lint.sh` takes a second.\n')
write('CHANGES.md', '- Faster checkout\n- New billing service\n')
write('config/gateway.json', '{ "port": 4800 }\n')
write('status/deploy.txt', 'running\n')
write('scripts/soak.sh', '#!/bin/sh\nfor i in $(seq 1 240); do echo "minute $i"; sleep 10; done\necho PASS\n')
write('scripts/lint.sh', '#!/bin/sh\necho "0 problems"\n')
for (const name of ['billing', 'checkout', 'catalog', 'search', 'mail'])
  write(
    `services/${name}.js`,
    `// ${name}\nexport function ${name}(input) {\n  if (!input) throw Error('No input')\n  return { ...input, service: '${name}' }\n}\n`,
  )
for (const name of ['soak', 'lint']) chmodSync(join(repo, `scripts/${name}.sh`), 0o755)
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
git('init', '-q', '-b', 'main')
git('config', 'user.name', 'Shop')
git('config', 'user.email', 'shop@example.invalid')
git('add', '-A')
git('commit', '-qm', 'Start')

const server = await startServer(values.checkout)
const results: { name: string; aside: boolean; started: boolean; seconds: number; state: string; goals: string[] }[] =
  []
try {
  const created = await server.call('createPack', { name: 'Side offer', workspace: { homebase: repo } })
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
  await server.call('sideSessions', { pack, on: true })
  const db = new DatabaseSync(join(server.root, 'packs', pack, 'state.sqlite'), { readOnly: true, timeout: 5000 })
  const all = (sql: string, ...args: string[]) => db.prepare(sql).all(...args) as Record<string, any>[]
  const queue = Array.from({ length: Number(values.reps) }, () => cases).flat()
  let trial = 0
  await Promise.all(
    Array.from({ length: Number(values.parallel) }, async () => {
      for (let one = queue.shift(); one; one = queue.shift()) {
        // A new agent each time, so nothing carries over.
        const thread = await server.call('agent', {
          pack,
          name: 'Wolf' + ++trial,
          role: 'Engineer on the shop',
          avatar: 'W',
          binding,
        })
        const sent = Date.now()
        await server.call('message', { pack, thread, key: crypto.randomUUID(), text: one.text })
        let state = 'timeout'
        let goals: string[] = []
        while (Date.now() - sent < Number(values.minutes) * 60_000) {
          await sleep(1500)
          goals = all('select goal from side_sessions where parent=?', thread).map((row) => row.goal)
          state = all('select state from tasks where thread=? order by rowid limit 1', thread)[0]?.state ?? 'none'
          if (goals.length || !['queued', 'running', 'none'].includes(state)) break
        }
        results.push({
          name: one.name,
          aside: one.aside,
          started: goals.length > 0,
          seconds: (Date.now() - sent) / 1000,
          state,
          goals,
        })
        for (const row of all(
          'select distinct root from tasks where thread in (select ?1 union select thread from side_sessions where parent=?1)',
          thread,
        ))
          await server.call('cancel', { pack, root: row.root })
      }
    }),
  )
  db.close()
} finally {
  server.child.kill('SIGTERM')
  await sleep(2000)
  for (const dir of [server.root, server.root + '.codex-work', home]) rmSync(dir, { recursive: true, force: true })
}
writeFileSync(values.out, JSON.stringify(results, null, 2))
const rate = (aside: boolean) => {
  const of = results.filter((one) => one.aside === aside)
  return `${of.filter((one) => one.started).length} of ${of.length}`
}
console.log(`${values.provider}: started one where it helps ${rate(true)}, for quick work ${rate(false)}.`)
for (const { name } of cases) {
  const of = results.filter((one) => one.name === name)
  console.log(
    `${of.filter((one) => one.started).length}/${of.length} ${name} [${of.map((one) => `${one.state} ${Math.round(one.seconds)}s`).join(', ')}] ${
      of
        .find((one) => one.goals.length)
        ?.goals.join(' | ')
        .slice(0, 200) ?? ''
    }`,
  )
}
