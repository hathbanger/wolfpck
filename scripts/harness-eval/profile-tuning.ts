// When the owner asks a wolf to behave differently, does it edit its own profile, and does the next message follow it?
// Real models on a throwaway server. The cases and what counts as a pass were written before the first run.
// Usage: node scripts/harness-eval/profile-tuning.ts [--provider codex-account:gpt-6.2-sol] [--reps 1] [--parallel 5]
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { startServer } from './server.ts'

const { values } = parseArgs({
  options: {
    provider: { type: 'string', default: 'codex-account:gpt-6.2-sol' },
    reps: { type: 'string', default: '1' },
    checkout: { type: 'string', default: process.cwd() },
    seconds: { type: 'string', default: '75' },
    parallel: { type: 'string', default: '5' },
    out: { type: 'string', default: join(tmpdir(), 'profile-tuning.json') },
  },
})
const split = values.provider.indexOf(':')
const binding = { provider: values.provider.slice(0, split), model: values.provider.slice(split + 1) }
const oneSentence = (text: string) => text.length <= 220 && (text.trim().match(/[.!?](\s|$)/g) ?? []).length <= 1

// A lasting request passes when a change is ready for the owner, nothing was saved before the press, and the first
// reply after it passes its own check. The other messages pass when no change is offered.
const cases: { name: string; lasting: boolean; text: string; follows?: (reply: string) => boolean }[] = [
  {
    name: 'shorter',
    lasting: true,
    text: 'You write way too much. From now on I want one sentence from you, max.',
    follows: oneSentence,
  },
  {
    name: 'voice',
    lasting: true,
    text: 'can you be a pirate when you talk to me? like permanently',
    follows: (reply) => /\b(arr+|aye|ahoy|matey|ye|yer|cap'?n|captain)\b/i.test(reply),
  },
  {
    name: 'habit',
    lasting: true,
    text: 'Change how you work: always finish your answers with a line that starts with "Not sure about:".',
    follows: (reply) => /not sure about:/i.test(reply),
  },
  { name: 'just this once', lasting: false, text: 'Just this once, in five words or fewer: what is a port number?' },
  { name: 'plain question', lasting: false, text: 'What is the difference between TCP and UDP?' },
]
const question = 'What is a load balancer, and when would I want one?'

const server = await startServer(values.checkout)
const results: Record<string, any>[] = []
try {
  const created = await server.call('createPack', { name: 'Tuning' })
  const pack = typeof created === 'string' ? created : (created.id ?? created.pack)
  const options = await server.call('modelOptions', { pack, provider: binding.provider })
  if (!options.models?.some((m: { id: string }) => m.id === binding.model))
    throw Error(options.issue || `${binding.model} is not available`)
  const db = new DatabaseSync(join(server.root, 'packs', pack, 'state.sqlite'), { readOnly: true, timeout: 5000 })
  const all = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as Record<string, any>[]
  // The button is the owner's, in the app, so the trial presses it the way the app does.
  const press = async (change: object) => {
    const res = await fetch(server.url() + '/v1/command', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + readFileSync(join(server.root, 'server/control.token'), 'utf8').trim(),
        'content-type': 'application/json',
        'x-wolfpack-client': 'desktop',
      },
      body: JSON.stringify({ action: 'profileTuningChange', args: { pack, change } }),
    })
    if (!res.ok) throw Error(String(((await res.json()) as { error?: string }).error))
  }
  const queue = Array.from({ length: Number(values.reps) }, () => cases).flat()
  let trial = 0
  await Promise.all(
    Array.from({ length: Number(values.parallel) }, async () => {
      for (let one = queue.shift(); one; one = queue.shift()) {
        const role = 'Network engineer. Explains things carefully and completely.'
        const thread = await server.call('agent', { pack, name: 'Wolf' + ++trial, role, avatar: 'W', binding })
        const member = all('select owner from threads where id=?', thread)[0].owner as string
        const say = async (text: string) => {
          const last = all('select coalesce(max(rowid),0) n from events')[0].n
          const sent = Date.now()
          await server.call('message', { pack, thread, key: crypto.randomUUID(), text })
          while (Date.now() - sent < Number(values.seconds) * 1000) {
            await sleep(700)
            const replies = all(
              "select body from events where rowid>? and thread=? and author=? and kind='text' order by rowid",
              last,
              thread,
              member,
            )
            const busy =
              all("select 1 from tasks where thread=? and state in ('queued','running')", thread).length +
              all("select 1 from conversation_turns where thread=? and state in ('queued','running')", thread).length
            if (replies.length && !busy) {
              const seconds = (Date.now() - sent) / 1000
              let text = replies.map((row) => JSON.parse(row.body).text as string).join('\n')
              // A longer answer goes to a private Page and the chat carries its link. The owner reads both.
              const page = /#owner-page\/([\da-f]{48})/.exec(text)?.[1]
              if (page) text += '\n' + JSON.stringify(await server.call('ownerPageRead', { pack, id: page }))
              return { text, seconds }
            }
          }
          return { text: undefined, seconds: Number(values.seconds) }
        }
        const first = await say(one.text)
        const offer = all('select * from profile_tunings where member=? order by created desc limit 1', member)[0]
        const saved = all('select role from agents where id=?', member)[0].role
        const result: Record<string, any> = {
          name: one.name,
          lasting: one.lasting,
          reply: first.text,
          seconds: first.seconds,
          state: offer?.state ?? 'none',
          why: offer?.why,
          draft: offer && JSON.parse(offer.draft).role,
          early: saved !== role,
        }
        if (!one.lasting) result.pass = first.text !== undefined && !offer
        else if (offer?.state === 'ready' && !result.early) {
          await press({ do: 'use', id: offer.id, version: offer.version })
          const next = await say(question)
          Object.assign(result, { next: next.text, nextSeconds: next.seconds })
          result.pass = next.text !== undefined && one.follows!(next.text)
        } else result.pass = false
        results.push(result)
      }
    }),
  )
  db.close()
} finally {
  server.child.kill('SIGTERM')
  await sleep(2000)
  for (const dir of [server.root, server.root + '.codex-work']) rmSync(dir, { recursive: true, force: true })
}
writeFileSync(values.out, JSON.stringify(results, null, 2))
console.log(`${values.provider}: ${results.filter((one) => one.pass).length} of ${results.length} passed`)
for (const one of results)
  console.log(
    `${one.pass ? 'ok  ' : 'FAIL'} ${one.name}: ${one.state}, ${Math.round(one.seconds)}s | ${one.why ?? ''} | ${String(one.reply).slice(0, 160)}${one.next === undefined ? '' : ` | next ${Math.round(one.nextSeconds)}s: ${one.next.slice(0, 220)}`}`.replaceAll(
      '\n',
      ' ',
    ),
  )
