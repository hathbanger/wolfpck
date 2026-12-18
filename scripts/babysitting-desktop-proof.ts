// The optional live case uses a read-only GitHub lookup and stores its watch in this disposable Pack.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, mkdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { _electron, expect } from '@playwright/test'
import { Pack, limits } from '../runtime/store.ts'
import { agentApps } from '../runtime/apps/runtime.ts'
import { manageWatches } from '../runtime/github-watches.ts'
import { finishBehaviorDecision } from '../runtime/apps/watch-care.ts'
import { ownerPrincipal, syncHomebase } from '../runtime/toolkit/host.ts'
import { templates } from '../runtime/apps/templates.ts'
import { palettes, paletteTokens } from '../ui/appearance.ts'

const profile = mkdtempSync(join(tmpdir(), 'babysitting-'))
const packId = randomUUID()
const pack = new Pack(join(profile, 'packs'), packId, 'Watch workshop')
const thread = pack.agent('Triage', 'Watch GitHub feedback', 'T', {
  provider: 'ollama',
  model: 'test',
})
const actor = ownerPrincipal(
  pack,
  pack.one('select owner from threads where id=?', thread).owner,
)
const signal = new AbortController().signal
const author = (args: Record<string, string>) =>
  agentApps(pack, actor, 'apps.author', args, signal)
pack.run('update pack set paused=1')
pack.run("update kit_preferences set search_mode='manual'")
for (let index = 0; index < 30; index++) {
  pack.event(thread, null, index % 2 ? actor.member : 'owner', 'text', {
    text: `Fixture conversation message ${index + 1}`,
  })
}
const checkout = realpathSync(mkdtempSync(join(tmpdir(), 'watch-project-')))
if (process.env.WATCH_PROOF_REPOSITORY) {
  execFileSync('git', ['init', '-q', checkout])
  execFileSync('git', [
    '-C',
    checkout,
    'remote',
    'add',
    'origin',
    'https://github.com/' + process.env.WATCH_PROOF_REPOSITORY + '.git',
  ])
  pack.run('update pack_workspace set homebase=?', checkout)
  await syncHomebase(pack)
}
const invalid = await author({
  action: 'draft',
  app: 'image-gallery',
  template: 'image-gallery',
})
await author({
  action: 'edit',
  draft: invalid.draft,
  file: 'View.tsx',
  content:
    'function View(){return <div style={{width:550}}>Too wide for the drawer</div>}',
})
const { draft } = await author({
  action: 'draft',
  app: 'babysitting',
  template: 'babysitting',
})
const { version } = await author({ action: 'build', draft })
await author({ action: 'activate', app: 'babysitting', version })
for (const f of templates.babysitting.fixtures) {
  const url =
    'https://github.com/example/demo/' +
    (f.kind === 'issue' ? 'issues/' : 'pull/') +
    f.number
  await manageWatches(
    pack,
    actor,
    { action: 'start', target: url, care: true },
    async () => ({
      configuredRepository: 'example/demo',
      issues: [
        {
          ...f,
          url,
          labels: [],
          tracking: {
            head: '1234567',
            comments: 0,
            reviews: 0,
            assignees: [],
            linked: [],
            failed: [],
            mergeable: 'MERGEABLE',
            ...f,
            ...(f.number===21 && {draft:true,reviewers:{Sentinel:{open:null,links:[]},Sentry:{open:null,links:[]}},requiredChecks:{base:f.baseBranch,head:f.head,complete:true,checkedAt:0,
              checks:[{name:'Lint',state:'NEUTRAL'}],workflows:[],
              workflowApprovals:{complete:true,runs:[{name:'Screens',url:'https://github.com/example/demo/actions/runs/102',approval:true},
                {name:'Review: Sentinel',url:'https://github.com/example/demo/actions/runs/103',approval:true,sentinelReview:true},
                {name:'Review: Sentinel',url:'https://github.com/example/demo/actions/runs/104',approval:true}]}}}),
            ...(f.number===32 && 'requiredChecks' in f && typeof f.requiredChecks==='object' && {requiredChecks:{...f.requiredChecks,
              workflowApprovals:{complete:true,runs:[{name:'OpenAPI contract',url:'https://github.com/example/demo/actions/runs/101',approval:true}]}}}),
          },
        },
      ],
    }),
    actor.guard,
  )
  if (f.feedback && typeof f.feedback === 'object' && 'detail' in f.feedback) {
    const detail = String(f.feedback.detail)
    const w = pack.one(
      'select id from github_watches where number=?',
      Number(f.number),
    )
    const event = pack.run(
      'insert into watch_events(watch,stamp,detail,at) values(?,?,?,?)',
      w.id,
      'new-review',
      detail,
      Date.now(),
    )
    pack.run(
      'insert into watch_feedback(watch,event,detail,url) values(?,?,?,?)',
      w.id,
      event.lastInsertRowid,
      detail,
      url + '#pullrequestreview-123',
    )
  }
}
const decisionTask = pack.one('select c.task from watch_care c join github_watches w on w.id=c.watch where w.number=32').task
pack.run("update watch_care set disposition='needs_decision',note=? where task=?", 'How should an interrupted upload resume?', decisionTask)
finishBehaviorDecision(pack,pack.one('select * from tasks where id=?',decisionTask))
pack.run('update roots set requests=request_limit,ms=? where id=(select root from tasks where id=?)',limits.computeMs,decisionTask)
pack.db.close()
const output = resolve('.proof/agent-apps')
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
try {
  const page = await electron.firstWindow(),
    win = await electron.browserWindow(page)
  const panel = page.getByRole('complementary', { name: 'Babysitting panel' })
  const view = panel.frameLocator('iframe')
  await expect(
    view.getByRole('region', { name: 'Watch summary' }),
  ).toContainText('3 active watches', { timeout: 20000 })
  await page.emulateMedia({ colorScheme: 'light' })
  const rows = view.locator('.bs-pick')
  const inspector=view.getByRole('region',{name:'Selected watch'})
  const rail=view.getByRole('complementary',{name:'Watch list'})
  const automatic=rows.first()
  await expect(automatic).toHaveAttribute('aria-pressed','true')
  for (const id of ['linen', 'mint', 'plum'] as const) {
    const palette = palettes.find(value => value[0] === id)
    assert.ok(palette?.[3])
    const [canvas, , surface, ink, , line, , tint, accent] = palette[3]
    await page.emulateMedia({ colorScheme: palette[2] })
    await page.evaluate(({ tokens, colors }) => {
      tokens.forEach((token, index) => document.documentElement.style.setProperty('--' + token, colors[index]))
    }, { tokens: paletteTokens, colors: palette[3] })
    await expect.poll(() => view.locator('.bs').evaluate(element => {
      const style = getComputedStyle(element)
      return ['--bg', '--card', '--fg', '--line', '--tint', '--accent'].map(token => style.getPropertyValue(token).trim())
    })).toEqual([canvas, surface, ink, line, tint, accent])
    await expect(automatic).toHaveAttribute('aria-pressed','true')
    if (id === 'linen') await panel.screenshot({path:join(output,'babysitting-linen.png')})
  }
  await page.evaluate(tokens => tokens.forEach(token => document.documentElement.style.removeProperty('--' + token)), paletteTokens)
  await page.emulateMedia({ colorScheme: 'light' })
  const initiallySelected=new DatabaseSync(join(profile,'packs',packId,'state.sqlite'),{readOnly:true})
  try {
    const interval = panel.getByRole('combobox',{name:'Babysitting polling interval for this Pack'})
    await expect(interval).toBeHidden()
    await panel.getByText('Polling', {exact:true}).click()
    await expect(interval).toHaveValue('1')
    await interval.selectOption('2')
    await expect.poll(() => initiallySelected.prepare('select minutes from babysitting_polling').get()?.minutes).toBe(2)
    await expect.poll(() => initiallySelected.prepare('select count(*) as n from watch_details join watch_care using(watch) where minutes!=2').get()?.n).toBe(0)
    await expect(interval).toHaveValue('2')
    await expect.poll(()=>!!initiallySelected.prepare("select 1 from app_selections where app='babysitting' and thread=?").get(thread)).toBe(true)
  } finally { initiallySelected.close() }
  const firstRow=rows.filter({hasText:'Align the release notes'})
  await firstRow.click()
  await expect(inspector.getByRole('heading',{level:1})).toContainText('Align the release notes')
  await expect(view.getByRole('region',{name:'Watch summary'})).toContainText('#21 · checked')
  await expect(firstRow).toHaveAttribute('aria-pressed','true')
  await expect(firstRow.locator('small')).toHaveText('Approval needed')
  await expect(inspector).toContainText('Pack paused')
  await expect(inspector.getByRole('region',{name:'Required checks'})).toBeHidden()
  await inspector.getByText('CI checks',{exact:true}).click()
  await expect(inspector.getByRole('region',{name:'Required checks'})).toContainText('1/1 CI checks met')
  const workflowList=panel.getByRole('button',{name:'Optional workflow runs (2)'})
  await workflowList.click()
  const optionalRuns=page.getByRole('dialog',{name:'Optional workflow runs'})
  await expect(optionalRuns.getByRole('button',{name:/Optional workflow approval · Screens · #102/})).toBeVisible()
  await optionalRuns.getByRole('button',{name:'Close'}).click()
  await expect(optionalRuns).toHaveCount(0)
  const approvalDialog=page.getByRole('dialog',{name:'Sentinel workflow approval'})
  // Chromium can drop a click into the app frame just after a modal closes; this click only opens a dialog.
  await expect(async()=>{
    await inspector.getByRole('button',{name:'Review run',exact:true}).click()
    await expect(approvalDialog).toBeVisible({timeout:1000})
  }).toPass({timeout:10000})
  await expect(approvalDialog).toContainText('Run #103 reviews PR #21')
  await expect(approvalDialog.getByRole('button',{name:'Approve this run'})).toBeVisible()
  await approvalDialog.getByRole('button',{name:'Close',exact:true}).click()
  await expect(approvalDialog).toHaveCount(0)
  const quickAgent = page.getByRole('button', { name: 'Quick message to Triage' })
  await expect(quickAgent).toBeVisible()
  await expect.poll(async () => {
    const button = await quickAgent.boundingBox()
    const drawer = await panel.boundingBox()
    return !!button && !!drawer && button.x + button.width <= drawer.x
  }).toBe(true)
  const mergeSwitch=panel.getByRole('switch',{name:'Merge when ready for PR #21'})
  await expect(mergeSwitch).not.toBeChecked()

  const footer = panel.getByRole('region', { name: 'Merge policy' })
  const launcher = page.getByRole('button', { name: 'Babysitting', exact: true })
  async function checkPaneBottoms(height: number, panelOpen: boolean) {
    await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(height)
    const rail = (await page.locator('.rail').boundingBox())!
    const composer = (await page.locator('.composer').boundingBox())!
    assert(Math.abs(rail.y + rail.height - height) <= 1, 'Rail must reach the window bottom')
    assert(Math.abs(composer.y + composer.height + 14 - height) <= 1, 'Composer must keep its bottom inset')
    if (panelOpen) {
      await expect(footer).toBeVisible()
      const sidebar = (await panel.boundingBox())!
      assert(Math.abs(sidebar.y + sidebar.height - height) <= 1, 'Babysitting must reach the window bottom')
      await expect.poll(async () => {
        const box = (await footer.boundingBox())!
        return Math.abs(box.y + box.height - height)
      }).toBeLessThanOrEqual(1)
    }
  }
  await win.evaluate(w => w.setContentSize(1240, 760))
  await checkPaneBottoms(760, true)
  await win.evaluate(w => w.setContentSize(1240, 1040))
  await checkPaneBottoms(1040, true)
  await panel.getByRole('button', { name: 'Collapse app' }).click()
  await expect(panel).toHaveCount(0)
  await checkPaneBottoms(1040, false)
  await launcher.click()
  await firstRow.click()
  await checkPaneBottoms(1040, true)
  await win.evaluate(w => w.setContentSize(1240, 760))
  await checkPaneBottoms(760, true)
  const transcript = page.locator('.transcript')
  const detailScroll = () => view.locator('html').evaluate(() => document.scrollingElement!.scrollTop)
  const originalDetailTop = await detailScroll()
  const previousChatTop = await transcript.evaluate(el => {
    el.scrollTop = el.scrollHeight
    const bottom = el.scrollTop
    el.scrollTop = 0
    return bottom
  })
  assert(previousChatTop > 0, 'Fixture conversation must scroll')
  assert.equal(await detailScroll(), originalDetailTop, 'Scrolling chat must not move PR details')
  await inspector.getByText('Activity & history', { exact: true }).click()
  await inspector.getByText('Review & comments', { exact: true }).click()
  const chatTop = await transcript.evaluate(el => el.scrollTop)
  const detailBottom = await view.locator('html').evaluate(() => {
    const scroller = document.scrollingElement!
    scroller.scrollTop = scroller.scrollHeight
    return scroller.scrollTop
  })
  assert(detailBottom > 0, 'Expanded PR details must scroll')
  assert.equal(await transcript.evaluate(el => el.scrollTop), chatTop, 'Scrolling PR details must not move chat')
  await checkPaneBottoms(760, true)
  // Reopening resets the inspector disclosures; start the following checks from that state.
  await panel.getByRole('button', { name: 'Collapse app' }).click()
  await launcher.click()
  await firstRow.click()
  await inspector.getByText('CI checks', { exact: true }).click()
  await expect(panel.getByRole('status').filter({hasText:'Automatic merge is off. Turning it on marks this draft ready for review.'})).toBeVisible()
  await expect(panel.locator('.watch-reviewers')).toBeHidden()
  await panel.getByText('Reviewer evidence',{exact:true}).click()
  await expect(panel.locator('.watch-reviewers')).toContainText('Sentinel')
  await expect(panel.locator('.watch-reviewers')).toContainText('Sentry')
  await mergeSwitch.click()
  await expect(mergeSwitch).toBeChecked()
  await expect(panel.getByRole('button',{name:'Review Sentinel run',exact:true})).toHaveCount(1)
  await expect(panel.locator('.watch-workflow-link')).toHaveCount(1)
  await expect(panel.locator('.watch-reviewers')).toContainText('Awaiting approval')
  await expect(panel.getByRole('region',{name:'Merge policy'})).toContainText('#21 → staging')
  await mergeSwitch.click()
  await expect(mergeSwitch).not.toBeChecked()
  await expect(inspector.getByRole('region',{name:'Watch activity'})).toBeHidden()
  await inspector.getByText('Activity & history',{exact:true}).click()
  await expect(inspector.getByRole('region',{name:'Watch activity'})).toBeVisible()
  await expect(inspector.getByRole('region',{name:'Review and comments'})).toBeHidden()
  await inspector.getByText('Review & comments',{exact:true}).click()
  await expect(inspector.getByRole('region',{name:'Review and comments'})).toBeVisible()
  await expect(firstRow.locator('..').getByRole('region',{name:'Selected watch'})).toBeVisible()
  await expect(firstRow.locator('..')).toContainText('Required for staging: 1/1 met')
  await expect(firstRow.locator('..')).toContainText('Overall CI: pending')
  await expect(view.getByRole('button',{name:/Resolve threads|Investigate CI|Fix failing checks/})).toHaveCount(0)
  const verify = new DatabaseSync(join(profile,'packs',packId,'state.sqlite'),{readOnly:true})
  try {
    assert.equal(verify.prepare('select count(*) n from watch_care_jobs').get()?.n,2)
    assert.match(String(verify.prepare('select input from tasks join watch_care_jobs j on j.task=tasks.id limit 1').get()?.input),/github.issue_update resolve_thread/)
  } finally { verify.close() }
  await expect(inspector).toContainText('Open threads2')
  await firstRow.press('Home')
  await expect(rows.filter({hasText:'uploads'})).toBeFocused()
  await expect(inspector.getByRole('heading',{level:1})).toContainText('uploads')
  await expect(view.getByRole('region',{name:'Watch summary'})).toContainText('#32 · checked')
  await expect(panel.getByRole('button',{name:/Review workflow approval · OpenAPI contract/})).toBeVisible()
  const required = inspector.getByRole('region',{name:'Required checks'})
  await expect(required).toBeHidden()
  await inspector.getByText('CI checks',{exact:true}).click()
  await expect(required).toContainText('Required for main')
  await expect(required).toContainText('0/1 CI checks met')
  await expect(required).toContainText('Integration tests')
  await expect(required).toContainText('Retry after disconnect')
  await expect(required).not.toContainText('Typecheck')
  const checkList=inspector.locator('.bs-checks')
  await expect(checkList).toContainText('Integration tests')
  await expect(checkList).not.toContainText('Typecheck')
  await inspector.getByRole('combobox',{name:'Filter checks'}).selectOption('passed')
  await expect(checkList).toContainText('Typecheck')
  await inspector.getByRole('combobox',{name:'Filter checks'}).selectOption('all')
  await expect(checkList.locator('li')).toHaveCount(3)
  await panel.screenshot({ path: join(output, 'babysitting-light.png') })
  await view.getByRole('searchbox').fill('uploads')
  await expect(rows).toHaveCount(1)
  await expect(rows.locator('small')).toHaveText('Decision needed')
  await expect(rail.getByRole('heading',{name:/Needs your decision/})).toBeVisible()
  await expect(rail.getByRole('heading',{name:/Needs attention/})).toHaveCount(0)
  const answerDecision=inspector.getByRole('button',{name:'Answer decision',exact:true})
  await answerDecision.click()
  const dialog=page.getByRole('dialog',{name:'Babysitting decision'})
  await expect(dialog.getByRole('heading')).toContainText('PR #32')
  await dialog.getByRole('button',{name:'Close',exact:true}).click()
  await expect(dialog).toHaveCount(0)
  await answerDecision.click()
  await dialog.getByRole('textbox').fill('Resume from the last confirmed offset.')
  await dialog.getByRole('button',{name:'Resume babysitting'}).click()
  await expect(dialog).toHaveCount(0)
  await expect(answerDecision).toHaveCount(0)
  const afterAnswer = new DatabaseSync(join(profile,'packs',packId,'state.sqlite'),{readOnly:true})
  try {
    const saved=afterAnswer.prepare('select t.state,t.input,c.disposition from tasks t join watch_care c on c.task=t.id where t.id=?').get(decisionTask)
    assert.equal(saved?.state,'queued')
    const capacity=afterAnswer.prepare('select request_limit*budget_windows-requests callsLeft, ?*budget_windows-ms timeLeft from roots join tasks on roots.id=tasks.root where tasks.id=?').get(limits.computeMs,decisionTask)
    assert.equal(capacity?.callsLeft,limits.requests)
    assert.equal(capacity?.timeLeft,limits.computeMs)
    assert.match(String(saved?.input),/Resume from the last confirmed offset/)
    assert.equal(saved?.disposition,null)
    assert.equal(afterAnswer.prepare("select count(*) n from cards where task=? and state='submitted'").get(decisionTask)?.n,1)
    assert.equal(afterAnswer.prepare('select count(*) n from watch_merge').get()?.n,0)
  } finally { afterAnswer.close() }
  await view
    .getByRole('button', { name: /^Stop babysitting #/ })
    .click()
  await expect(
    view.getByRole('region', { name: 'Watch summary' }),
  ).toContainText('2 active watches')
  await view.getByRole('searchbox').fill('')
  await view
    .getByRole('button', { name: /Finished/ })
    .first()
    .click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('Fix the empty inbox')
  await view.getByRole('button', { name: 'Watching', exact: true }).click()
  await view.getByRole('searchbox').fill('missing-record')
  await expect(view.getByText('No matching watches.')).toBeVisible()
  await view.getByRole('searchbox').fill('')
  const input = panel.getByRole('textbox', {
    name: 'GitHub issue or pull request to watch',
  })
  await input.fill('wrong link')
  await input.press('Enter')
  await expect(panel.getByRole('alert')).toContainText('GitHub')
  await expect(input).toHaveValue('wrong link')
  if (process.env.WATCH_PROOF_ITEM) {
    await input.fill(process.env.WATCH_PROOF_ITEM)
    await input.press('Enter')
    await expect(panel.getByRole('status')).toContainText('Added to Babysitting.', {
      timeout: 35000,
    })
    await expect(
      view.getByRole('region', { name: 'Watch summary' }),
    ).toContainText('3 active watches')
    await input.fill(process.env.WATCH_PROOF_ITEM)
    await input.press('Enter')
    await expect(input).toHaveValue('', { timeout: 35000 })
    await expect(
      view.getByRole('region', { name: 'Watch summary' }),
    ).toContainText('3 active watches')
    await view.getByRole('searchbox').fill(process.env.WATCH_PROOF_ITEM)
    await expect(rows).toHaveCount(1)
    await rows.click()
    await view.getByRole('button', { name: /Details/ }).first().click()
    await expect(page.locator('.item-detail-body h2')).toBeVisible({
      timeout: 35000,
    })
    await page.locator('.item-drawer button').first().press('Escape')
    await expect(panel).toBeVisible()
    await view.getByRole('searchbox').fill(process.env.WATCH_PROOF_ITEM)
    await expect(inspector.getByRole('heading',{level:1})).toBeVisible()
    await view
      .getByRole('button', { name: /^Stop babysitting #/ })
      .click()
    await expect(
      view.getByRole('region', { name: 'Watch summary' }),
    ).toContainText('2 active watches')
    await view.getByRole('searchbox').fill('')
  } else await input.fill('')
  await page.emulateMedia({ colorScheme: 'dark' })
  await win.evaluate((w) => w.setContentSize(550, 720))
  const resize=panel.getByRole('separator',{name:'Resize right sidebar'})
  await resize.focus()
  await resize.press('Home')
  await expect(rail).toBeHidden()
  await expect(view.getByRole('combobox',{name:'Selected watch'})).toHaveCount(0)
  const pager = view.getByRole('navigation', { name: 'Watch navigation' })
  const previous = pager.getByRole('button', { name: 'Previous watch' })
  const next = pager.getByRole('button', { name: 'Next watch' })
  await expect(pager).toContainText('PR #21')
  await expect(pager).toContainText('1 of 2')
  await expect(previous).toBeDisabled()
  await next.click()
  await expect(pager).toContainText('Issue #48')
  await expect(pager).toContainText('2 of 2')
  await expect(next).toBeDisabled()
  await expect(inspector.getByRole('heading', { level: 1 })).toHaveText('Document the invite flow')
  await expect(panel.getByRole('region', { name: 'Merge policy' })).toBeHidden()

  const emptyAreaColor = () => panel.locator('.agent-app-host').evaluate(host => {
    const bounds = host.getBoundingClientRect()
    const frame = host.querySelector('iframe')!.getBoundingClientRect()
    const bottom = bounds.bottom - 12
    if (frame.bottom >= bottom || document.elementFromPoint(bounds.x + bounds.width / 2, bottom) !== host) return null
    return getComputedStyle(host).backgroundColor
  })
  const surface = await panel.locator('iframe').evaluate(el => getComputedStyle(el).backgroundColor)
  await expect.poll(emptyAreaColor).toBe(surface)
  const linen = palettes.find(value => value[0] === 'linen')!
  await page.emulateMedia({ colorScheme: 'light' })
  await page.evaluate(({ tokens, colors }) => {
    document.documentElement.setAttribute('data-custom-palette', '')
    tokens.forEach((token, i) => document.documentElement.style.setProperty('--' + token, colors[i]))
  }, { tokens: paletteTokens, colors: linen[3] })
  await expect.poll(emptyAreaColor).toBe('rgb(236, 222, 198)')
  await panel.screenshot({ path: join(output, 'babysitting-narrow-linen.png') })
  await page.evaluate(tokens => {
    document.documentElement.removeAttribute('data-custom-palette')
    tokens.forEach(token => document.documentElement.style.removeProperty('--' + token))
  }, paletteTokens)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(emptyAreaColor).toBe(surface)
  await previous.click()
  await expect(inspector.getByRole('heading',{level:1})).toContainText('Align the release notes')
  await expect(panel.getByRole('switch', { name: 'Merge when ready for PR #21' })).toBeVisible()
  await expect(view.locator('html')).toHaveAttribute('data-theme', 'dark')
  assert(
    await view
      .locator('html')
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  )
  await panel.screenshot({ path: join(output, 'babysitting-dark.png') })
  await assert.rejects(
    page.evaluate(
      ({ pack, thread }) =>
        window.wolfpack.command('appsInstall', {
          pack,
          thread,
          template: 'image-gallery',
        }),
      { pack: packId, thread },
    ),
    /overflows at 320px/,
  )
  await expect(launcher).toBeVisible()
  const launcherGap = async () => {
    const pin = (await launcher.boundingBox())!
    const input = (await page.locator('.composer').boundingBox())!
    return input.y - (pin.y + pin.height)
  }
  const initialGap = await launcherGap()
  await inspector.getByRole('button', { name: 'Discuss', exact: true }).click()
  const contextChip = page.getByRole('button', { name: 'Remove selected item from message' })
  await expect(contextChip).toBeVisible()
  await expect.poll(async () => Math.abs(await launcherGap() - initialGap)).toBeLessThan(1)
  console.log(
    'PASS · answer and resume the same babysitting task, preserve merge consent, distinguish optional runs, 1:2 watch list and inspector, keyboard navigation, check filters, collapsed evidence, narrow watch picker, automatic work, one-click removal, closed items, search, invalid input, narrow dark and light views' +
      (process.env.WATCH_PROOF_ITEM
        ? ', live add, duplicate add, item details and remove.'
        : '.'),
  )
} catch (error) {
  const debug = new DatabaseSync(join(profile,'packs',packId,'state.sqlite'), {readOnly:true})
  try {
    console.error('Watch state',debug.prepare('select number,status from github_watches').all())
    console.error('Watch actions',debug.prepare("select json_extract(operation,'$.action') action, result from app_requests order by at desc limit 4").all())
  } finally { debug.close() }
  const page = electron.windows()[0]
  if (page) {
    console.error(
      await page
        .frameLocator('iframe')
        .locator('body')
        .innerText()
        .catch(() => ''),
      await page
        .locator('.agent-app-host')
        .innerText()
        .catch(() => ''),
    )
  }
  throw error
} finally {
  await electron.close()
  rmSync(profile, { recursive: true, force: true })
  rmSync(checkout, { recursive: true, force: true })
}
