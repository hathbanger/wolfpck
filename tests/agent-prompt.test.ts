import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Engine } from '../runtime/engine.ts'
import { Pack } from '../runtime/store.ts'
import { catalog } from '../runtime/toolkit/contracts.ts'
import { createWorkshop, developmentCheckout } from '../runtime/workshop/workspace.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'

const continuing = /You are continuing an existing Wolfpack task/

function harbor(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-prompt-'))
  const p = new Pack(dir, randomUUID(), 'Harbor')
  installSkillTables(createWorkshop(dir, new Set([p]), developmentCheckout))
  t.after(() => {
    p.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const binding = { provider: 'openai', model: 'fixture' } as const
  const thread = p.agent('Gale', 'Builder', 'G', binding)
  p.agent('Cole', 'Reviewer', 'C', binding)
  const seen: string[] = []
  const engine = () =>
    new Engine(
      new Set([p]),
      async () => ({ type: 'application/json', content: '{}' }),
      async (input) => {
        input.opened?.(join(dir, 'session'), randomUUID())
        seen.push(input.instructions)
        return { text: 'done', leaf: 'leaf', id: 'fixture', file: join(dir, 'session'), usage: undefined }
      },
    )
  const run = async () => {
    const task = p.claim()!
    await engine().run(p, task, new AbortController())
    return { task, prompt: seen.pop()! }
  }
  return { p, thread, run }
}

test('a new job reads a prompt with no blank fields or missing tools, and is not told it is resuming', async (t) => {
  const { p, thread, run } = harbor(t)
  p.message(thread, 'Fix the failing dock test and tell me what broke.')
  const { prompt } = await run()
  assert.doesNotMatch(prompt, /Unspecified|{{/)
  assert.doesNotMatch(prompt, continuing)
  assert.equal(prompt.split('Shared root compute').length - 1, 1)
  const known = new Set([...Object.keys(catalog), 'tools.find', 'tools.call'])
  const named = [...prompt.matchAll(/\b[a-z]+\.[a-z][A-Za-z_]+\b/g)]
    .map((m) => m[0])
    .filter((id) => !/\.(md|ts|json)$|^after\./.test(id))
  assert.ok(named.length > 10)
  assert.deepEqual([...new Set(named.filter((id) => !known.has(id)))], [])
})

test('a job that already ran is told to pick up where it stopped', async (t) => {
  const { p, thread, run } = harbor(t)
  p.message(thread, 'Fix the failing dock test.')
  const { task } = await run()
  p.run("update tasks set state='queued' where id=?", task.id)
  assert.match((await run()).prompt, continuing)
  p.message(thread, 'Now a separate request.')
  assert.doesNotMatch((await run()).prompt, continuing)
})
