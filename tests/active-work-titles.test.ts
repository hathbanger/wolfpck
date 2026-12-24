import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commandCenterHome } from '../runtime/command-center-home.ts'
import { CommandCenterWork } from '../runtime/command-center-work.ts'
import { Pack } from '../runtime/store.ts'

const binding = { provider: 'ollama' as const, model: 'fixture' }

test('Active work titles name the pull request and survive a newer update', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-titles-'))
  const team = new Pack(dir, randomUUID(), 'Delivery')
  t.after(() => {
    team.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const thread = team.agent('Builder', 'Desktop engineer', 'B', binding)
  const owner = team.one('select owner from threads where id=?', thread).owner
  const task = team.message(
    thread,
    '<@U0CRN92GG2K> can we bring https://github.com/acme/widgets/pull/42 over the line?',
  )
  team.run("update tasks set state='running',started=1 where id=?", task)
  const prompts: string[] = []
  let now = 0
  const summaries = new CommandCenterWork(
    async (_pack, prompt) => {
      prompts.push(prompt)
      return { summaries: [{ source: 1, summary: 'Ship widgets PR #42' }] }
    },
    () => now,
  )
  const read = async () => summaries.read([team], (await commandCenterHome([team], false)).work, true)
  const first = await read()
  assert.equal(first.work[0].title, 'can we bring widgets PR #42 over the line?')
  await first.refresh
  assert.match(prompts[0], /widgets PR #42/)
  assert.doesNotMatch(prompts[0], /U0CRN92GG2K/)
  team.event(thread, task, owner, 'text', { text: 'Checks are running.' })
  now += 60_000
  const next = await read()
  assert.equal(next.work[0].summary, 'Ship widgets PR #42')
  await next.refresh
  assert.equal(prompts.length, 2)
})
