import { randomUUID } from 'node:crypto'
import type { RepositoryProvider } from '../../runtime/toolkit/github-repository.ts'
import { agentPrincipal, invoke } from '../../runtime/toolkit/host.ts'
import type { Row } from '../../runtime/toolkit/contracts.ts'
import { Pack } from '../../runtime/store.ts'
import { createWorkshop, developmentCheckout } from '../../runtime/workshop/workspace.ts'
import { installReviews } from '../../runtime/workshop/reviews.ts'
import { installSkillTables } from '../../runtime/workshop/skills.ts'
import { setAutonomy } from '../../runtime/workshop/autonomy.ts'
import {
  dispatchMemoryReviews,
  finishMemoryReview,
  memoryReviewForTask,
} from '../../runtime/workshop/memory-reviews.ts'

export const navigation =
  'When someone taps an iOS notification, show the loading screen before opening the notified message, without flashing the previous view.'
export const topic = 'ios-notification-navigation'
export function feedbackFixture(dir: string) {
  const p = new Pack(dir, randomUUID(), 'Mobile')
  const thread = p.agent('Dibs', 'test', 'D', { provider: 'ollama', model: 'fixture' })
  const member = p.one('select owner from threads where id=?', thread).owner
  const packs = new Set([p])
  const w = createWorkshop(dir, packs, developmentCheckout)
  installSkillTables(w)
  installReviews(w)
  setAutonomy(w, p, true)
  let now = Date.now() + 360000
  function review(topic: string, text: string, kind?: string, check?: string) {
    p.message(thread, text)
    const task = p.claim()!
    const source = p.one("select id from events where task=? and author='owner'", task.id).id
    p.event(thread, task.id, member, 'text', { text: 'Noted.' })
    p.finish(task, 'completed')
    dispatchMemoryReviews(w, packs, (now += 60000))
    const run = w.claim()!
    finishMemoryReview(
      w,
      run,
      memoryReviewForTask(w, run.id)!,
      JSON.stringify([{ source, quote: text, topic, guidance: text, kind, check }]),
    )
    return { source, task: run.id }
  }
  // Use real tool receipts. Shift only the disposable clock to exercise the exact due boundary.
  let runId = 100
  async function observe(
    target: string,
    at: number,
    options: { wrongRead?: boolean; commit?: string; workflow?: number; started?: number; conclusion?: string } = {},
  ) {
    p.run("update pack_workspace set homebase='/usr/share', location='local' where id=1")
    p.message(thread, 'Run the notification regression check on this device.')
    const task = p.claim()!
    const run = randomUUID()
    p.run('insert into segments(id,thread,task,manifest) values(?,?,?,?)', run, thread, task.id, '{}')
    const who = agentPrincipal(p, task, run)
    const fixture = {
      resolveRemotes: async () => [{ name: 'origin', github: 'synthetic/repo' }],
      connect: async () => async (endpoint: string) => {
        if (!endpoint.startsWith('actions/runs?')) throw Error('Unexpected request: ' + endpoint)
        return {
          total_count: 1,
          workflow_runs: [
            {
              id: ++runId,
              workflow_id: options.workflow ?? 17,
              head_sha: options.commit ?? 'a'.repeat(40),
              created_at: new Date(options.started ?? at).toISOString(),
              status: 'completed',
              conclusion: options.conclusion ?? 'success',
              name: 'Mobile checks',
              head_branch: 'main',
              event: 'push',
              run_attempt: 1,
            },
          ],
        }
      },
    } as unknown as RepositoryProvider
    const read = options.wrongRead
      ? await invoke(p, who, 'pack.query', { sql: 'select 1 as fixture_result' })
      : await invoke(p, who, 'github.repository', { action: 'runs' }, undefined, undefined, false, undefined, fixture)
    if (read.outcome !== 'ok') throw Error(read.summary)
    const result = await invoke(p, who, 'work.proof', {
      status: 'confirmed',
      target,
      observation: 'Checked the fixture destination.',
      evidence: [read.id],
    })
    if (result.outcome !== 'ok') throw Error(result.summary)
    const id = String((result.data as Row).proof)
    p.run('update kit_activity set at=?,finished=? where id=?', at, at, read.id)
    p.run('update live_messages set updated=? where id=?', at, id)
    p.finish(task, 'completed')
    return id
  }
  return {
    observe,
    p,
    w,
    member,
    thread,
    review,
    close() {
      for (const pack of packs) pack.db.close()
    },
  }
}
