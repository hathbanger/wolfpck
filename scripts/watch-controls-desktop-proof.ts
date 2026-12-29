// Drives every pull request control in Routines in the built desktop, in a disposable Pack.
// WATCH_PROOF_ITEM=owner/repo#123 also adds that open PR by link with a read-only GitHub lookup.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { syncHomebase } from '../runtime/toolkit/host.ts'

const live = process.env.WATCH_PROOF_ITEM
const profile = mkdtempSync(join(tmpdir(), 'watch-controls-'))
const checkout = realpathSync(mkdtempSync(join(tmpdir(), 'watch-project-')))
const packId = randomUUID()
const pack = new Pack(join(profile, 'packs'), packId, 'Watch controls')
const thread = pack.agent('Tally', 'Looks after pull requests', 'T', { provider: 'ollama', model: 'fixture' })
pack.agent('Scout', 'Follows issues', 'S', { provider: 'ollama', model: 'fixture' })
const member = pack.one('select owner from threads where id=?', thread).owner
pack.run('update pack set paused=1')
pack.run("update kit_preferences set search_mode='manual'")
const later = Date.now() + 6 * 3600_000
const add = (number: number, title: string, snapshot: object, care = false) => {
  const id = randomUUID(),
    issue = 'kind' in snapshot
  pack.run(
    `insert into github_watches(id,member,thread,repository,number,url,resources,snapshot,status,checked,next_at)
      values(?,?,?,'example/demo',?,?,'[]',?,'watching',?,?)`,
    id,
    member,
    thread,
    number,
    `https://github.com/example/demo/${issue ? 'issues' : 'pull'}/${number}`,
    JSON.stringify({
      kind: 'pull_request',
      state: 'OPEN',
      title,
      head: 'a10dc31'.padEnd(40, '0'),
      baseBranch: 'main',
      labels: [],
      assignees: [],
      linked: [],
      failed: [],
      comments: 2,
      reviews: 1,
      review: 'REVIEW_REQUIRED',
      mergeable: 'MERGEABLE',
      ci: 'SUCCESS',
      draft: false,
      ...snapshot,
    }),
    Date.now(),
    later,
  )
  if (care) pack.run('insert into watch_care(watch) values(?)', id)
  return id
}
const head = 'a10dc31'.padEnd(40, '0')
const cared = add(
  21,
  'Align the release notes with the new install flow',
  {
    reviewers: { Sentinel: { open: null, links: [] } },
    requiredChecks: {
      base: 'main',
      head,
      complete: true,
      checkedAt: 0,
      checks: [{ name: 'Lint', state: 'SUCCESS' }],
      workflows: [],
      workflowApprovals: {
        complete: true,
        runs: [
          { name: 'Screens', url: 'https://github.com/example/demo/actions/runs/102', approval: true },
          {
            name: 'Review: Sentinel',
            url: 'https://github.com/example/demo/actions/runs/103',
            approval: true,
            sentinelReview: true,
          },
        ],
      },
    },
  },
  true,
)
const followed = add(32, 'Retry interrupted uploads', { ci: 'FAILURE', failed: ['Integration tests'] })
const issue = add(48, 'Document the invite flow', { kind: 'issue', ci: '', review: '' })
if (live) {
  execFileSync('git', ['init', '-q', checkout])
  execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', `https://github.com/${live.split('#')[0]}.git`])
  pack.run('update pack_workspace set homebase=?', checkout)
  await syncHomebase(pack)
}
pack.db.close()

const output = resolve('.proof/watch-controls')
mkdirSync(output, { recursive: true })
const electron = await _electron.launch({
  args: [resolve('.')],
  env: {
    HOME: process.env.HOME!,
    PATH: process.env.PATH!,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_TEST_WINDOW: 'hidden',
    WOLFPACK_NODE: process.execPath,
  },
})
const db = new DatabaseSync(join(profile, 'packs', packId, 'state.sqlite'))
db.exec('pragma busy_timeout=5000')
const read = (sql: string, ...args: string[]) => db.prepare(sql).get(...args) as Record<string, any> | undefined
const eventually = (value: () => unknown, expected: unknown) =>
  expect.poll(value, { timeout: 15_000 }).toEqual(expected)
try {
  const page = await electron.firstWindow()
  await page
    .getByRole('button', { name: /Watch controls/ })
    .first()
    .click()
  await page.getByRole('button', { name: 'Workspace tools', exact: true }).click()
  await page.getByRole('button', { name: /^Routines/ }).click()
  const routines = page.getByRole('article', { name: 'Pack routines' })
  const row = (name: RegExp) => routines.getByRole('button', { name }).first()
  const shoot = async (name: string) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: join(output, `${name}-${colorScheme}.png`) })
    }
  }
  const notice = (text: string | RegExp) =>
    expect(routines.getByRole('status').filter({ hasText: text })).toBeVisible({ timeout: 45_000 })

  await row(/^#32/).click()
  await routines.getByRole('button', { name: 'Fix problems too', exact: true }).click()
  await notice('Tally now looks after this pull request.')
  assert.ok(read('select 1 from watch_care where watch=?', followed))
  await expect(routines.getByRole('button', { name: 'Fix problems too', exact: true })).toHaveCount(0)

  await routines.getByRole('button', { name: 'Pause', exact: true }).click()
  await notice('Watch paused.')
  await expect(row(/^#32/)).toContainText('Paused')
  assert.equal(read('select status from github_watches where id=?', followed)!.status, 'paused')
  await shoot('paused')
  await routines.getByRole('button', { name: 'Resume', exact: true }).click()
  await notice('Watch resumed.')
  assert.equal(read('select status from github_watches where id=?', followed)!.status, 'watching')

  await row(/^#48/).click()
  await routines.getByRole('button', { name: 'Pause', exact: true }).click()
  await notice('Watch paused.')
  assert.equal(read('select status from github_watches where id=?', issue)!.status, 'paused')

  await routines.getByLabel('Check pull requests agents look after').selectOption('5')
  await notice('Check interval saved.')
  assert.equal(read('select minutes from babysitting_polling')!.minutes, 5)

  await row(/^#21/).click()
  await routines.getByRole('button', { name: 'Review Sentinel run', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Sentinel run approval' })
  await expect(dialog).toContainText('Run #103 reviews PR #21 at a10dc31 for main.')
  await shoot('approve-run')
  await dialog.getByRole('button', { name: 'Approve this run', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(routines.getByRole('alert')).toBeVisible()
  assert.equal(read("select 1 from watch_events where stamp like 'sentinel-approval:%'"), undefined)

  if (live) {
    await routines.getByRole('button', { name: 'New routine', exact: true }).click()
    await routines.getByLabel('Routine type').selectOption('watch')
    await routines.getByRole('combobox', { name: /^Agent/ }).selectOption({ label: 'Scout' })
    await routines.getByLabel('Pull request', { exact: true }).fill(live)
    await shoot('add')
    await routines.getByRole('button', { name: 'Add to Scout', exact: true }).click()
    await notice('Pull request added. Scout looks after it.')
    assert.deepEqual(
      {
        ...read(
          `select a.name,c.watch is not null care from github_watches w join agents a on a.id=w.member
      left join watch_care c on c.watch=w.id where w.number=?`,
          live.split('#')[1],
        ),
      },
      { name: 'Scout', care: 1 },
    )
    db.exec(`update github_watches set status='paused' where number=${Number(live.split('#')[1])}`)
  }

  // Turning merge on asks for a check at once, and these fixture pull requests do not exist on GitHub.
  db.exec(`create trigger hold_checks after update of next_at on github_watches when new.next_at<${later}
    begin update github_watches set next_at=${later} where id=new.id; end`)
  db.exec(`update github_watches set next_at=${later}`)
  db.exec('update pack set paused=0')
  await page.waitForTimeout(12_000)
  if ((await row(/^#21/).getAttribute('aria-expanded')) !== 'true') await row(/^#21/).click()
  const merge = routines.getByRole('switch', { name: 'Merge when ready for PR #21' })
  await expect(merge).not.toBeChecked()
  await merge.click()
  await notice('Automatic merge is on.')
  await expect(merge).toBeChecked()
  assert.equal(read('select base from watch_merge where watch=?', cared)!.base, 'main')
  await shoot('merge-on')
  await merge.click()
  await notice('Automatic merge is off.')
  await eventually(() => read('select 1 from watch_merge where watch=?', cared), undefined)
  await routines.getByRole('button', { name: 'Stop watching', exact: true }).click()
  await notice(/Watch stopped/)
  assert.equal(read('select status from github_watches where id=?', cared)!.status, 'stopped')
  console.log(
    'PASS · start care, pause and resume a PR and an issue, change the interval, review a Sentinel run, ' +
      (live ? 'add a PR by link, ' : '') +
      'turn merge on and off, stop.\nScreenshots in ' +
      output,
  )
} finally {
  db.close()
  await electron.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(checkout, { recursive: true, force: true })
}
