// Run a disposable, installed Babysitting app with a signed-in Dexter. No chat message starts the review.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import {
  createWorkshop,
  workshopIdentity,
} from '../runtime/workshop/workspace.ts'
import { appsCommand } from '../runtime/apps/runtime.ts'

const dir = mkdtempSync(join(tmpdir(), 'dexter-watch-monitor-')),
  base = join(dir, 'packs')
const p = new Pack(base, randomUUID(), 'Proof team'),
  thread = p.agent('Tracker', 'Watch PRs', 'T', {
    provider: 'ollama',
    model: 'fixture',
  })
const member = p.one('select owner from threads where id=?', thread).owner
const preview = await appsCommand(p, 'appsInstall', {
  thread,
  template: 'babysitting',
})
await appsCommand(p, 'appsManage', {
  thread,
  action: 'activate',
  app: 'babysitting',
  version: preview.version,
})
const watch = randomUUID(),
  now = Date.now()
p.run(
  "insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at,error) values(?,?,?,'fixture/example',1,'https://github.com/fixture/example/pull/1','[]',?,'watching',?,?,'Timed out fetching GitHub')",
  watch,
  member,
  thread,
  JSON.stringify({
    head: 'fixture',
    state: 'OPEN',
    kind: 'pull_request',
    ci: 'PENDING',
    baseBranch: 'main',
    totalComments: 0,
  }),
  now - 60000,
  now + 3600000,
)
p.run('insert into watch_care(watch) values(?)', watch)
p.run(
  'insert into watch_details(watch,attempt,errors) values(?,?,3)',
  watch,
  now,
)
const w = createWorkshop(base, new Set([p]), resolve('.')),
  identity = workshopIdentity(w)!,
  context = { pack: w.id, thread: identity.thread }
p.db.close()
w.db.close()
const app = await _electron.launch({
  args: [resolve('.')],
  env: {
    ...process.env,
    WOLFPACK_PROFILE: dir,
    WOLFPACK_NODE: process.execPath,
    WOLFPACK_TEST_WINDOW: 'hidden',
  },
})
const sourceDb = new DatabaseSync(join(base, p.id, 'state.sqlite')),
  workshopDb = new DatabaseSync(join(base, w.id, 'state.sqlite'))
try {
  const page = await app.firstWindow()
  const cmd = (name: string, args: Record<string, unknown>) =>
    page.evaluate(([name, args]) => window.wolfpack.command(name, args), [
      name,
      args,
    ] as const)
  // Stay in a regular Pack until the background review finishes.
  await expect
    .poll(
      async () => {
        const state = await cmd('workshopState', context)
        return state.reviews.find((r: any) => r.snapshot.incident)?.status
      },
      { timeout: 180000, intervals: [1000] },
    )
    .toMatch(/^(no-change|published)$/)
  console.log(
    'Dexter completed an operational review while the owner was in another Pack.',
  )
  assert.equal(
    workshopDb.prepare('select count(*) n from dexter_sources').get()!.n,
    0,
  )
  await page.getByRole('button', { name: 'Workshop', exact: true }).click()
  await page.getByRole('region', { name: 'Workshop', exact: true }).getByRole('button', { name: 'Improvements', exact: true }).click()
  await page.getByRole('button', { name: 'Activity', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Repeated poll failures' }),
  ).toBeVisible()
  const toggle = page.getByRole('checkbox', {
    name: 'Monitor Babysitting in Proof team',
    exact: true,
  })
  await expect(toggle).toBeChecked()
  sourceDb.prepare('update watch_details set errors=0 where watch=?').run(watch)
  sourceDb
    .prepare('update github_watches set error=null,checked=? where id=?')
    .run(Date.now(), watch)
  workshopDb
    .prepare('update dexter_babysitting_sources set next_scan=0 where pack=?')
    .run(p.id)
  await page.getByRole('button', { name: 'Inbox', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Babysitting recovered in Proof team' }),
  ).toBeVisible({ timeout: 20000 })
  assert.equal(
    workshopDb.prepare('select count(*) n from dexter_watch_recoveries').get()!
      .n,
    1,
  )
  await toggle.uncheck()
  await expect
    .poll(
      async () =>
        !(await cmd('workshopState', context)).sources.find(
          (s: any) => s.id === p.id,
        ).monitor,
    )
    .toBe(true)
  console.log(
    'Activity displayed the finding. A newer successful watch check delivered one recovery to Dexter’s chat and Inbox. The pause control worked.',
  )
} finally {
  sourceDb.close()
  workshopDb.close()
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
