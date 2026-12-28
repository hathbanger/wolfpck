import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Pack } from '../runtime/store.ts'
import { installReviews } from '../runtime/workshop/reviews.ts'
import { installSkillTables } from '../runtime/workshop/skills.ts'
import { workshopEngineer } from '../runtime/workshop/watch-engineering.ts'
import { createWorkshop, workshopIdentity } from '../runtime/workshop/workspace.ts'
import { installPermissionCases } from '../runtime/workshop/permissions-cases.ts'
import { scriptedOllama } from '../scripts/fixtures/scripted-ollama.ts'
import { exited, launch, serverEnv } from './fixtures/wolfpackd.ts'

const binding = { provider: 'ollama', model: 'fixture' } as const
type Fix = { title: string; state: string; result: string }

// Presses the real button on a real server and follows the job to its end. Only the model is scripted.
test(
  'Fix it reaches the right agent, runs, and brings a finished result back to the page',
  { timeout: 120_000 },
  async (t) => {
    const model = await scriptedOllama(({ text }, json) => {
      const reply = /They skip the tests/.test(text)
        ? 'Not done: I need access to the test runner first.'
        : 'Done: The refusal now names the next step, and all three cases pass.'
      return json ? JSON.stringify({ action: 'work' }) : reply
    })
    t.after(() => model.close())
    const root = mkdtempSync(join(tmpdir(), 'wolfpack-fix-it-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const base = join(root, 'packs')
    mkdirSync(base, { recursive: true })
    const projects = mkdtempSync(join(tmpdir(), 'wolfpack-fix-it-projects-'))
    t.after(() => rmSync(projects, { recursive: true, force: true }))
    const env = { ...serverEnv, WOLFPACK_OLLAMA_URL: model.url, WOLFPACK_OWNER_PROJECTS: projects }
    const before = process.env.WOLFPACK_OWNER_PROJECTS
    process.env.WOLFPACK_OWNER_PROJECTS = projects
    t.after(() => {
      if (before === undefined) delete process.env.WOLFPACK_OWNER_PROJECTS
      else process.env.WOLFPACK_OWNER_PROJECTS = before
    })
    const shop = new Pack(base, randomUUID(), 'Storefront')
    const thread = shop.agent('Rivet', 'Builder', 'R', binding)
    const w = createWorkshop(base, new Set([shop]))
    installSkillTables(w)
    installReviews(w)
    const gauge = workshopEngineer(w)
    w.agent('Latch', 'Permissions', 'L', binding)
    w.run('update agents set binding=?', JSON.stringify(binding))
    w.run('update threads set binding=?', JSON.stringify(binding))
    installPermissionCases(w)
    for (let n = 0; n < 3; n++) {
      const task = w.message(workshopIdentity(w)!.thread, 'Permission case')
      w.run("update tasks set state='completed' where id=?", task)
      w.run(
        `insert into workshop_permission_cases(id,source_pack,source_task,source_thread,source_member,source_root,authority,mode,original,request,task,created,target_resource)
      values(?,?,?,?,?,'root','requester','repair','x',?,?,?,'team.consult')`,
        randomUUID(),
        shop.id,
        'source-' + n,
        thread,
        shop.one('select owner from threads where id=?', thread).owner,
        'Inspect private handoff refusal before send for a Flint task.',
        task,
        Date.now(),
      )
    }
    const pack = w.id
    for (const p of [shop, w]) p.db.close()
    const server = launch(root, env)
    t.after(async () => {
      server.child.kill('SIGTERM')
      await exited(server.child)
    })
    const { port } = await server.listening
    const token = readFileSync(join(root, 'server/control.token'), 'utf8').trim()
    const command = async (action: string, args: Record<string, unknown>) => {
      const res = await fetch(`http://127.0.0.1:${port}/v1/command`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ action, args: { pack, ...args } }),
      })
      const body = await res.json()
      assert.ok(res.ok, `${action}: ${body.error}`)
      return body.result
    }
    const press = (act: Record<string, unknown>) =>
      command('workshopAct', { key: randomUUID(), connectedOwner: true, act })
    const finished = async (title: RegExp) => {
      const until = Date.now() + 45_000
      let fix: Fix | undefined
      while (Date.now() < until) {
        fix = ((await command('workshopHome', {})).fixes as Fix[]).find((row) => title.test(row.title))
        if (fix && fix.state !== 'working') return fix
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      throw Error(`Fix it never finished. Last seen: ${JSON.stringify(fix)}\n${server.output().slice(-2000)}`)
    }

    const [slip] = (await command('workshopHome', {})).slips
    assert.match(slip.headline, /team\.consult/)
    await press({ do: 'slip', id: slip.id })
    const fixed = await finished(/team\.consult/)
    assert.deepEqual(
      [fixed.state, fixed.result],
      ['done', 'The refusal now names the next step, and all three cases pass.'],
    )
    const job = model.requests.find(({ text }) => /Inspect private handoff refusal before send/.test(text))
    assert.ok(job, 'the engineer got the evidence')
    assert.ok(job.tools.includes('pack_team_consult'), 'a quoted note did not take away the engineer’s teammates')
    const said = await command('conversationState', { thread: gauge.thread })
    assert.doesNotMatch(JSON.stringify(said), /drafted a question/)

    await press({ do: 'fix', text: 'They skip the tests' })
    const stopped = await finished(/skip the tests/)
    assert.deepEqual([stopped.state, stopped.result], ['stuck', 'I need access to the test runner first.'])
  },
)
