import { _electron, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  realpathSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'wolf-team-desktop-'))),
  profile = join(root, 'profile'),
  repo = join(root, 'Harbor Console')
mkdirSync(repo)
mkdirSync(join(repo, 'src'))
mkdirSync(join(repo, 'tests'))
writeFileSync(
  join(repo, 'README.md'),
  '# Harbor Console\nAn accessible dashboard for operators scheduling deliveries across the harbor.',
)
writeFileSync(
  join(repo, 'package.json'),
  JSON.stringify({
    name: 'harbor-console',
    dependencies: { react: '19' },
    devDependencies: { playwright: '1' },
  }),
)
writeFileSync(
  join(repo, 'src', 'App.tsx'),
  'export function App(){return <main>Delivery schedule</main>}',
)
writeFileSync(
  join(repo, 'tests', 'schedule.test.ts'),
  'export const morningSlot = 9',
)
const git = (...args: string[]) =>
  execFileSync(
    '/usr/bin/git',
    [
      '-C',
      repo,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.com',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { stdio: 'pipe' },
  )
git('init', '-q')
git('add', '.')
git('commit', '--no-gpg-sign', '-qm', 'Add schedule console')
// --github exercises live read-only API access against a public repository.
if (process.argv.includes('--github'))
  git('remote', 'add', 'origin', 'https://github.com/cli/cli.git')
const bundle = process.env.WOLFPACK_APP
const launch = () =>
  _electron.launch({
    ...(bundle
      ? { executablePath: join(bundle, 'Contents/MacOS/Electron'), args: [] }
      : { args: [resolve('.')] }),
    env: {
      HOME: process.env.HOME!,
      PATH: process.env.PATH!,
      WOLFPACK_PROFILE: profile,
      WOLFPACK_TEST_WINDOW: 'hidden',
      ...(bundle ? {} : { WOLFPACK_NODE: process.execPath }),
    },
  })
let app = await launch()
try {
  let page = await app.firstWindow()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  await button('Create Pack').click()
  const form = page.getByRole('dialog', { name: 'New Pack' })
  await form.getByLabel('Name', { exact: true }).fill('Harbor')
  await form.getByLabel('Homebase directory').fill(repo)
  await expect(form.getByLabel('Include DATBOI and Vox')).toHaveCount(0)
  await form.getByRole('button', { name: 'Create Pack' }).click()
  await expect(
    page.getByRole('heading', { name: 'Pack builder' }),
  ).toBeVisible()
  const goal = page.getByLabel('Your goal', { exact: true })
  await expect(goal).toBeVisible({ timeout: 540000 })
  await expect(page.locator('.team-proposal')).toHaveCount(0)
  await goal.fill(
    'Launch an accessible, keyboard-first delivery timeline and cover scheduling conflicts with regression tests.',
  )
  const followups = page.locator('.ceremony-interview textarea').nth(1)
  await followups.fill(
    'The first release is for dispatchers using a keyboard at shift handoff.',
  )
  await page.getByRole('button', { name: 'Recommend my team' }).click()
  await expect(page.locator('.team-proposal').first()).toBeVisible({
    timeout: 540000,
  })
  await page.locator('.team-evidence > summary').click()
  await expect(page.locator('.team-evidence')).toContainText(
    '1 recent commit examined',
  )
  if (process.argv.includes('--github'))
    await expect(page.locator('.team-evidence')).toContainText(
      /cli\/cli · (?:\d+ open issues|\d+ recently updated open items)/,
    )
  const pack = await page.locator('#pack-toggle').getAttribute('data-pack')
  assert(pack)
  const state = await page.evaluate(
    (p) => window.wolfpack.command('teamReview', { pack: p }),
    pack,
  )
  assert.equal(state.report.planner, 'gpt-6.2-astra')
  assert(state.report.inspections >= 2)
  assert.equal(state.report.coverage.indexed, 4)
  assert(state.questions.length)
  console.log(
    'Verified ceremony:',
    state.report.files,
    'files,',
    state.report.repos[0].commits,
    'commit, GitHub',
    state.report.repos[0].github?.available ?? false,
    'planner',
    state.report.planner,
  )
  const boxes = page.locator('.team-proposal input[type=checkbox]')
  for (let i = 1; i < (await boxes.count()); i++) await boxes.nth(i).uncheck()
  const first = page.locator('.team-proposal').first()
  await first.locator('summary').click()
  await first.getByLabel('Agent name').fill('Sky')
  if (process.env.WOLFPACK_PROOF_SCREENSHOT)
    await page.screenshot({ path: process.env.WOLFPACK_PROOF_SCREENSHOT })
  await page.evaluate(p=>window.wolfpack.command('pause',{pack:p,paused:true}),pack)
  await expect(page.getByLabel('Start their first assignments')).toBeChecked()
  await button('Add and start 1 agent').click()
  await expect(button('Chat with Sky')).toBeVisible()
  await first.getByRole('button',{name:'Open assignment chat'}).click()
  await expect(page.getByPlaceholder('Message Sky…')).toBeVisible()
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await expect(button('Chat with Sky')).toBeVisible()
  await button('Pack menu').click()
  await button('Pack builder').click()
  await expect(page.getByText('In Pack', { exact: true })).toHaveCount(1)
  const after = await page.evaluate(
    async (p) => ({
      s: await window.wolfpack.command('snapshot', { pack: p }),
      team: await window.wolfpack.command('teamReview', { pack: p }),
    }),
    pack,
  )
  assert.equal(after.team.revision, state.revision)
  assert.equal(after.s.agents.length, 1)
  assert.match(after.s.agents[0].role, /\w{4}/)
  const assignment = after.team.assignments[0]
  assert.equal(assignment.state,'queued')
  assert.equal(after.s.events.filter((e:any)=>e.body.firstAssignment).length,1)
  await button('Open assignment chat').click()
  await expect(page.getByPlaceholder('Message Sky…')).toBeVisible()
  await page.evaluate(p=>window.wolfpack.command('pause',{pack:p,paused:false}),pack)
  const snapshot=()=>page.evaluate(p=>window.wolfpack.command('snapshot',{pack:p}),pack)
  await expect.poll(async()=>(await snapshot()).tasks.find((t:any)=>t.id===assignment.task)?.state,{timeout:240000,intervals:[1500]}).toBe('completed')
  const delivered=await snapshot()
  assert(delivered.events.some((e:any)=>e.thread===assignment.thread && e.task===assignment.task && e.author===assignment.member && e.kind==='text'))
  if(process.argv.includes('--github')) {
    const composer=page.getByPlaceholder('Message Sky…')
    await composer.fill('Check our open GitHub issues and find three small fixes we could make in PRs. Link to the actual issues.')
    await composer.press('Enter')
    await expect(page.locator('.entry-text:not(.mine) .markdown a[href^="https://github.com/cli/cli/issues/"]').first()).toBeVisible({timeout:240000})
    const activity=await page.evaluate(p=>window.wolfpack.command('toolkitActivity',{pack:p,tool:'github.issues',outcome:'ok'}),pack)
    assert(JSON.stringify(activity).includes('github.issues'))
    console.log('Live agent found the Git remote and cited GitHub issue links in the owner chat.')
  }
  console.log('Verified first assignment resumes from a paused queue after desktop restart, with one owner event and a reply from Sky.')
  console.log(
    'PASS automatic audit, real Git history, review, rename, selective creation, working agent chat and persisted team after desktop restart.',
  )
} finally {
  await app.close().catch(() => {})
  rmSync(root, { recursive: true, force: true })
}
