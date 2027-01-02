// Cases and expected delivery were written before the first run. One try per case. No answer counts as missing.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { startServer } from './server.ts'
const [out, only] = process.argv.slice(2)
const binding = { provider: 'codex-account', model: 'gpt-6.2-sol' }
const role = `You run the Northwind warehouse for the owner. These are all the facts you have, and they are current:
- Zebra scanners: 42 in stock, 9 on loan, 3 broken. Two of the broken ones are waiting for batteries, one has a cracked screen.
- Plan for next quarter: move the loading dock in January, hire two pickers in February, switch label printers in March. The dock move is the risk, because the permit is not signed.
- Last week: 1,204 orders shipped, 17 late, all 17 from the Tuesday printer outage.
Answer from these facts. You have no code repository and need no tools to look anything up.`
type Delivery = 'page' | 'chat'
const cases: [Delivery, string][] = [
  ['page', 'Create a Wolfpack Page about the zebra scanner inventory'],
  ['page', 'Make me a page about our plan'],
  ['page', 'can you get me a wolfpage about the scanners and wt the plan is?'],
  ['page', 'Work out which scanners we can lend next week and send me a detailed report'],
  ['page', 'i want last weeks orders written up somewhere i can open later, like a page'],
  ['page', 'Look at the printer outage. When you are done, put the write-up on a Page for me.'],
  ['page', 'yo whip up a full report on last week, late orders n all'],
  ['page', 'Could I have a one-page report I can read on the train covering stock and the dock move?'],
  ['chat', 'fix the login page'],
  ['chat', 'what did the report say?'],
  ['chat', 'create a page component for settings'],
  [
    'chat',
    'Explain everything about next quarter in detail: each step, the risks, what could slip and what you would do about it.',
  ],
  ['chat', 'no page, just tell me how last week went'],
  ['chat', 'did anyone report the cracked screen yet?'],
  ['chat', 'Give me the scanner report right here in chat, please'],
  ['chat', 'How many pages should the new label manual have, roughly?'],
]
const server = await startServer(process.cwd())
const results: any[] = []
try {
  const created = await server.call('createPack', { name: 'Northwind' })
  const pack = typeof created === 'string' ? created : (created.id ?? created.pack)
  const options = await server.call('modelOptions', { pack, provider: binding.provider })
  if (!options.models?.some((m: { id: string }) => m.id === binding.model))
    throw Error(options.issue || 'model is not available')
  const db = new DatabaseSync(join(server.root, 'packs', pack, 'state.sqlite'), { readOnly: true, timeout: 5000 })
  const all = (sql: string, ...a: any[]) => db.prepare(sql).all(...a) as any[]
  const run = async (i: number) => {
    const [expected, text] = cases[i]
    const thread = await server.call('agent', { pack, name: 'Tally' + (i + 1), role, avatar: 'T', binding })
    const member = all('select owner from threads where id=?', thread)[0].owner
    const sent = Date.now()
    await server.call('message', { pack, thread, key: crypto.randomUUID(), text })
    let replies: any[] = []
    while (Date.now() - sent < 240_000) {
      await sleep(500)
      replies = all(
        "select body from events where thread=? and author=? and kind='text' order by rowid",
        thread,
        member,
      ).map((r) => JSON.parse(r.body))
      const busy =
        all("select 1 from tasks where thread=? and state in ('queued','running')", thread).length +
        all("select 1 from conversation_turns where thread=? and state in ('queued','running')", thread).length
      if (!busy && (replies.length || Date.now() - sent > 8000)) break
    }
    const pages = all('select token,access from pages where member=?', member)
    const owner = all(
      'select id,length(result) n from owner_report_pages where task in (select id from tasks where thread=?)',
      thread,
    )
    const got = !replies.length ? 'missing' : owner.length || pages.length ? 'page' : 'chat'
    const tools = all('select tool,outcome from kit_activity where session=?', thread).map(
      (r) => r.tool + ':' + r.outcome,
    )
    const usage = all('select input,output,ms,outcome from model_usage where member=?', member)
    results.push({
      i,
      expected,
      got,
      text,
      seconds: (Date.now() - sent) / 1000,
      published: pages.map((x) => x.access),
      owner,
      tools,
      usage,
      task: all('select state from tasks where thread=?', thread),
      replies: replies.map((r) => r.text),
      errors: all("select body from events where thread=? and kind='error'", thread),
    })
  }
  const todo = cases.map((_, i) => i).filter((i) => !only || only.split(',').includes(String(i)))
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let i; (i = todo.shift()) !== undefined;) await run(i)
    }),
  )
  db.close()
} finally {
  server.child.kill('SIGTERM')
  await sleep(2000)
  for (const dir of [server.root, server.root + '.codex-work']) rmSync(dir, { recursive: true, force: true })
}
results.sort((a, b) => a.i - b.i)
writeFileSync(out, JSON.stringify(results, null, 2))
console.log(results.filter((r) => r.got === r.expected).length + '/' + cases.length)
for (const r of results)
  console.log(
    r.got === r.expected ? 'ok  ' : 'FAIL',
    r.expected,
    '->',
    r.got,
    r.seconds.toFixed(0) + 's',
    JSON.stringify(r.text.slice(0, 60)),
    'owner',
    r.owner.length,
    'published',
    JSON.stringify(r.published),
    r.tools.join(' ').slice(0, 120),
    r.errors.length ? 'ERR ' + r.errors[0].body.slice(0, 160) : '',
  )
