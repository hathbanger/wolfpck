// Exercise the production renderer with synthetic Pack data and real window resizing.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, expect, type Locator } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { provisionPackResident } from '../runtime/pack-resident.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'

const root = mkdtempSync(join(tmpdir(), 'wolfpack-layout-'))
const profile = join(root, 'profile'),
  packs = join(profile, 'packs')
const project = join(root, 'workspace')
mkdirSync(project)
const p = new Pack(packs, randomUUID(), 'Field Studio')
const config = resolveWorkspace({ homebase: project }, packs).settings
saveWorkspace(p, 'Field Studio', config)
const role =
  'Coordinate the rollout of changes to client and service interfaces. Verify that older clients still work during staged deployments and share findings with maintainers. '.repeat(
    4,
  )
for (const name of ['Scout', 'River', 'Robin', 'Finch']) {
  const thread = p.agent(name, role, name[0], {
    provider: 'ollama',
    model: 'qwen2.5:14b',
  })
  const task = p.message(
    thread,
    'Review the rollout for ' + 'dispatch/'.repeat(40),
  )
  p.run("update tasks set state='completed' where id=?", task)
}
const report = {
  team: [
    {
      id: 'reporting',
      name: 'Harbor',
      title: 'Field reporting',
      role,
      firstTask: 'Review field notes',
      specialties: 'Field reports',
      ownership: 'Release notes',
      evidence: ['research/'.repeat(40)],
    },
  ],
  repos: [],
  stack: [],
  deployments: [],
  coverage: {
    indexed: 1,
    edges: 0,
    paths: 1,
    bytes: 100,
    skipped: 0,
    graphFiles: [],
  },
}
p.run(
  "insert into team_audit(id,revision,homebase,state,phase,report,at) values(1,?,?,'ready','ready',?,?)",
  randomUUID(),
  config.homebase,
  JSON.stringify(report),
  Date.now(),
)
const agents = p.rows(
  'select a.*,t.id thread from agents a join threads t on a.id=t.owner order by a.rowid',
)
const [scout, river] = agents
p.event(scout.thread, p.one('select id from tasks where thread=?',scout.thread).id, scout.id, 'text', {
  text: '| Assessment | Specialist | Confirmed finding | Exact evidence ID |\n|---|---|---|---|\n| Field readiness | River | Crew training ongoing | Field-0479 |'
})
const group = randomUUID(),
  pair = randomUUID()
p.run(
  'insert into threads(id,owner,binding) values(?,?,?)',
  group,
  scout.id,
  scout.binding,
)
p.run(
  'insert into groups values(?,?)',
  group,
  JSON.stringify([scout.id, river.id]),
)
p.run(
  'insert into threads(id,owner,peer,binding) values(?,?,?,?)',
  pair,
  river.id,
  scout.id,
  river.binding,
)
p.event(scout.thread, null, scout.id, 'contact', { pair, to: river.id })
p.event(pair, null, river.id, 'text', {
  text: 'The schedule and field review are ready.',
})
p.db.close()
const empty = new Pack(packs, randomUUID(), 'Empty studio')
saveWorkspace(empty, 'Empty studio', config)
// A reopened Pack can have no agents after its owner removes the resident.
empty.removeMember(provisionPackResident(empty)!.member)
empty.db.close()
const unconfigured = new Pack(packs, randomUUID(), 'No homebase')
unconfigured.removeMember(provisionPackResident(unconfigured)!.member)
unconfigured.db.close()
const bundle = process.env.WOLFPACK_APP
const app = await _electron.launch({
  ...(bundle
    ? { executablePath: join(bundle, 'Contents/MacOS/Electron'), args: [] }
    : { args: [resolve('.')] }),
  env: {
    HOME: process.env.HOME!,
    PATH: process.env.PATH!,
    WOLFPACK_PROFILE: profile,
    WOLFPACK_TEST_WINDOW: 'hidden',
    WOLFPACK_NODE: process.execPath,
  },
})
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(4500)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  const drawer = page.locator('#workspace-tools')
  const checks: string[] = []
  const issues: string[] = []
  const window = await app.browserWindow(page)
  async function switchPack(id: string) {
    const toggle = page.locator('#pack-toggle')
    await expect(toggle).toHaveAttribute('data-pack', /^[\da-f-]{36}$/)
    if (
      !(await drawer.isVisible()) ||
      (await drawer.getAttribute('aria-label')) !== 'Pack management'
    )
      await button('Pack menu').click()
    await drawer.getByRole('button',{name:/^Switch Pack/}).click()
    await drawer.locator('[data-pack-choice="'+id+'"]').click()
    await expect(toggle).toHaveAttribute('data-pack', id)
    await drawer.getByRole('button',{name:'Chats',exact:true}).click()
    if(await drawer.isVisible())await button('Close workspace drawer').click()
  }
  async function dest(label: string, workspace = false) {
    const toggle = workspace ? 'Workspace tools' : 'Pack menu'
    if (
      !(await drawer.isVisible()) ||
      (await drawer.getAttribute('aria-label')) !==
        (workspace ? 'Workspace navigation' : 'Pack management')
    )
      await button(toggle).click()
    await drawer
      .getByRole('button', { name: new RegExp('^' + label + '(?:$| )') })
      .first()
      .click()
    if (await drawer.isVisible()) await button('Close workspace drawer').click()
  }
  async function bounds(label: string, loc: Locator, checkScroll = true) {
    await loc.first().waitFor({ state: 'visible' })
    // The outer panel must fit even when an inner code block, palette or tab strip scrolls.
    const problem = await loc.first().evaluate((el, checkScroll) => {
      const r = el.getBoundingClientRect()
      const left = el.closest('main, #workspace-tools, #right-sidebar')
        ? document.querySelector('.rail')!.getBoundingClientRect().right
        : 0
      return r.left < left - 1 ||
        r.right > innerWidth + 1 ||
        (checkScroll && el.scrollWidth > el.clientWidth + 2)
        ? {
            left: Math.round(r.left),
            right: Math.round(r.right),
            width: el.clientWidth,
            scroll: el.scrollWidth,
            viewport: innerWidth,
            rail: left,
          }
        : null
    }, checkScroll)
    if (problem) {
      issues.push(label + ' ' + JSON.stringify(problem))
      console.log(issues.at(-1))
    }
  }
  async function screen(label: string, content: string) {
    await bounds(label, page.locator(content))
    await bounds(label + ' main', page.locator('main'))
    const panel = page.locator('.panel')
    if (await panel.count()) await bounds(label + ' panel', panel)
    checks.push(label)
  }
  for (const [width, height] of [
    [850, 1040],
    [1240, 820],
    [770, 530],
    [420, 440],
  ]) {
    await window.evaluate(
      (win, [w, h]) => {
        win.setContentSize(w, h)
      },
      [width, height],
    )
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
    await page.emulateMedia({
      reducedMotion: 'reduce',
      colorScheme: width === 850 ? 'dark' : 'light',
    })
    await switchPack(empty.id)
    await screen('First agent', '.first-agent')
    const builder = button('Open Pack builder')
    const add = button('Add agent')
    await expect(builder).toBeVisible()
    await expect(add).toBeVisible()
    const first = (await builder.boundingBox())!
    const second = (await add.boundingBox())!
    const heading = (await page
      .getByRole('heading', { name: 'Add your first agent' })
      .boundingBox())!
    assert(
      first.y - heading.y - heading.height >= 16,
      'Leave room below the empty-state heading',
    )
    assert(
      Math.max(second.x - first.x - first.width, second.y - first.y - first.height) >= 7.5,
      'Separate empty-state actions even when they wrap',
    )
    if (process.env.WOLFPACK_PROOF_DIR)
      await page.screenshot({
        path: join(process.env.WOLFPACK_PROOF_DIR, 'first-agent-' + width + '.png'),
      })
    if (width === 420) {
      await builder.click()
      await expect(page.locator('.team-review')).toBeVisible()
      await dest('Toolkit', true)
      await expect(page.getByRole('heading', { name: 'Pack toolkit' })).toBeVisible()
      await expect(page.getByRole('combobox', { name: 'Agent scope' })).toHaveCount(0)
      await switchPack(unconfigured.id)
      await expect(page.locator('.first-agent button')).toHaveCount(1)
      await add.click()
      await expect(page.getByRole('form', { name: 'Add agent' })).toBeVisible()
      await page.getByRole('form',{name:'Add agent'}).getByRole('button',{name:'Cancel'}).click()
    }
    await switchPack(p.id)
    const scoutButton = button('Chat with Scout')
    const library = button('Project library')
    async function checkTooltip(trigger: Locator, label: string) {
      const geometry = await trigger.evaluate((el) => {
        const tip = getComputedStyle(el, '::after')
        const row = el.getBoundingClientRect()
        const divider = el.closest('.rail')!.getBoundingClientRect().right
        const x = row.left + row.width / 2
        const y = row.top + row.height / 2
        return {
          content: tip.content,
          gap: parseFloat(tip.left) - divider,
          center: parseFloat(tip.top),
          width: parseFloat(tip.width),
          height: parseFloat(tip.height),
          viewportWidth: innerWidth,
          viewportHeight: innerHeight,
          left: parseFloat(tip.left),
          hit: el.contains(document.elementFromPoint(x, y)),
          targetCenter: Math.max(16, Math.min(y, innerHeight - 16)),
        }
      })
      const { gap, center, width, height, left, viewportWidth, viewportHeight, targetCenter } = geometry
      const context = `${label} tooltip at ${viewportWidth}×${viewportHeight}: ${JSON.stringify(geometry)}`
      assert.equal(geometry.content, JSON.stringify(label), context)
      assert(Math.abs(gap - 8) <= 1 && Math.abs(center - targetCenter) <= 1, context)
      assert(width > 0 && left + width <= viewportWidth - 7, context)
      assert(height > 0 && center - height / 2 >= 0 && center + height / 2 <= viewportHeight, context)
      assert(geometry.hit, context)
    }
    for (const packsExpanded of [false, true]) {
      if (packsExpanded) await button('Expand Packs rail').click()
      await scoutButton.hover()
      await checkTooltip(scoutButton, 'Scout')
      await scoutButton.click()
      await expect(scoutButton).toHaveAttribute('aria-current', 'true')
      await library.hover()
      await checkTooltip(library, 'Project library')
      await library.click()
      await expect(library).toHaveAttribute('aria-current', 'page')
    }
    await button('Collapse Packs rail').click()
    await page.keyboard.press('Tab')
    await library.focus()
    await checkTooltip(library, 'Project library')
    await button('Wide sidebar').click()
    await expect(scoutButton.getByText('Scout', { exact: true })).toBeVisible()
    await expect(library.getByText('Project library', { exact: true })).toBeVisible()
    assert.equal(await library.evaluate(el => getComputedStyle(el, '::after').content), 'none')
    await button('Expand Packs rail').click()
    const packsResize = page.getByRole('separator', { name: 'Resize Packs rail' })
    const chatResize = page.getByRole('separator', { name: 'Resize chat sidebar' })
    const paneWidth = async (id: string) => Math.round((await page.locator('#' + id).boundingBox())!.width)
    async function dragDivider(divider: Locator, delta: number) {
      const box = (await divider.boundingBox())!
      assert(box.y >= 47, 'Resize handle must start below the traffic lights')
      const x = box.x + box.width / 2
      const y = box.y + 20
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + delta, y, { steps: 4 })
      await page.mouse.up()
    }
    await chatResize.press('End')
    const beforeChat = await paneWidth('chat-sidebar')
    await packsResize.press('Home')
    await dragDivider(packsResize, 80)
    const chosenPacks = await paneWidth('packs-rail')
    assert(chosenPacks > Number(await packsResize.getAttribute('aria-valuemin')))
    assert.equal(await paneWidth('chat-sidebar'), beforeChat)
    await dragDivider(chatResize, -80)
    const chosenChat = await paneWidth('chat-sidebar')
    assert(chosenChat < beforeChat)
    assert.equal(await paneWidth('packs-rail'), chosenPacks)
    await button('Collapse Packs rail').click()
    await expect(packsResize).toHaveCount(0)
    assert.equal(await paneWidth('packs-rail'), 58)
    await button('Wide sidebar').click()
    await expect(chatResize).toHaveCount(0)
    await button('Expand Packs rail').click()
    assert.equal(await paneWidth('packs-rail'), chosenPacks)
    await button('Wide sidebar').click()
    assert.equal(await paneWidth('chat-sidebar'), chosenChat)
    await packsResize.press('End')
    await chatResize.press('End')
    assert((await page.locator('main').boundingBox())!.width >= 180)
    await packsResize.press('Home')
    await chatResize.press('Home')
    assert.equal(await paneWidth('packs-rail'), Number(await packsResize.getAttribute('aria-valuemin')))
    assert.equal(await paneWidth('chat-sidebar'), Number(await chatResize.getAttribute('aria-valuemin')))
    for (const selector of ['#packs-rail', '#chat-sidebar']) {
      assert.equal(await page.locator(selector).evaluate(el => getComputedStyle(el, '::before').top), '47px')
    }
    await button('Collapse Packs rail').click()
    await button('Wide sidebar').click()
    await button('Pack menu').click()
    await expect(page.getByRole('region', {name: 'Pack dashboard'})).toBeVisible()
    await button('Close workspace drawer').click()
    await screen('Dashboard', '.pack-home')
    if (width === 1240 && process.env.WOLFPACK_PROOF_DIR)
      await page.screenshot({path: join(process.env.WOLFPACK_PROOF_DIR, 'pack-dashboard.png')})
    await dest('Network', true)
    await expect(page.getByRole('heading', {name: 'Local peers'})).toBeVisible()
    await screen('Network', '.pack-home')
    await button('Settings').click()
    for (const section of ['General', 'Agents', 'Assistants', 'About']) {
      await tab(section).click()
      await screen(section, '.settings-section')
      if (section === 'Assistants') {
        await button('Register executable').click()
        await bounds(
          'Registry dialog',
          page.getByRole('dialog', { name: 'Register executable' }),
        )
        await page.keyboard.press('Escape')
      }
      if (section === 'Agents') {
        await bounds('Agent row', button('Edit Scout'))
        await bounds(
          'Agents heading',
          page.getByRole('heading', { name: 'Active agents', exact: false }),
        )
        await bounds('Add agent action', button('Add agent'))
        if (width > 980) {
          await button('Workspace tools').click()
          const gap = await page
            .locator('main')
            .evaluate(
              (el) =>
                el.getBoundingClientRect().left -
                document
                  .querySelector('#workspace-tools')!
                  .getBoundingClientRect().right,
            )
          assert(
            Math.abs(gap) < 1,
            'Docked drawer and content should sit side by side.',
          )
          await bounds('Agent row with docked tools', button('Edit Scout'))
          await button('Close workspace drawer').click()
        }
        if (process.env.WOLFPACK_PROOF_DIR && width === 850)
          await page.screenshot({
            path: join(process.env.WOLFPACK_PROOF_DIR, 'settings-agents.png'),
          })
      }
    }
    await dest('Pack settings')
    await button('Edit Pack').click()
    await screen('Edit Pack', '.pack-management')
    await dest('Dashboard')
    await expect(page.getByRole('region',{name:'Pack dashboard'})).toBeVisible({timeout:12000})
    await button('Pack builder').click()
    await page.locator('.team-proposal summary').click()
    await screen('Pack builder', '.team-review')
    await bounds('Recommendation', page.locator('.team-proposal'))
    await bounds('Candidate name', page.getByLabel('Agent name'))
    for (const item of ['Tasks', 'Knowledge', 'Secrets', 'Toolkit']) {
      await dest(item, true)
      await screen(item, '.panel')
      if (item === 'Knowledge') {
        if (await button('New note').isEnabled())
          await button('New note').click()
        await bounds('Note editor', page.locator('.kb-document'))
      }
      if (item === 'Toolkit')
        for (const section of [
          'Tools',
          'Graph',
          'Sources',
          'Memory',
          'Activity',
          'Settings',
        ]) {
          await tab(section).click()
          await screen('Toolkit ' + section, '.kit')
          if (section === 'Graph')
            await bounds('Graph canvas', page.locator('.graph-stage'))
          if (section === 'Sources') {
            const refresh = page.getByRole('button', { name: 'Reindex', exact: true }).first()
            await expect(refresh).toBeVisible()
            assert(await refresh.evaluate(el => {
              const icon = el.querySelector('svg')!.getBoundingClientRect()
              const text = document.createRange()
              text.selectNodeContents(el.lastChild!)
              const label = text.getBoundingClientRect()
              return icon.right + 3 <= label.left && icon.bottom >= label.top && icon.top <= label.bottom
            }), 'Keep the reindex icon and label on one line')
            if (width === 420) {
              const gap = await page.locator('.panel').evaluate(panel => {
                panel.scrollTop = panel.scrollHeight
                return panel.querySelector('.kit-tabs')!.getBoundingClientRect().top - panel.getBoundingClientRect().top
              })
              assert(Math.abs(gap) < 1, 'Anchor sticky tabs flush to the scrolling panel')
            }
          }
        }
    }
    await button('Chat with Scout').click()
    await screen('Chat', '.transcript')
    await bounds('Composer', page.locator('.composer'))
    if (width === 420) {
      const table=page.getByRole('table')
      await bounds('Scrollable findings table',table,false)
      const readable=await table.evaluate(el=>{
        el.scrollLeft=el.scrollWidth
        return el.scrollLeft>0 && [...el.querySelectorAll('th')].every(th=>th.clientHeight<35)
      })
      assert(readable,'Header words stay together and the table can scroll inside the chat.')
    }
    await page.getByTitle('Open teammate conversation').click()
    await screen('Teammate chat', '.transcript')
    await bounds('Return to chat', button('Close chat'))
    await button('Close chat').click()
    await button('Open group').click()
    await screen('Group chat', '.transcript')
    await button('Chat with Scout').click()
    for (const [label, title] of [
      ['Secrets', 'Request credential'],
      ['Ask a teammate', 'Ask a teammate'],
      ['Propose note', 'Propose note'],
    ]) {
      await button('Chat actions').click()
      await button(label).click()
      await bounds(
        title,
        page.getByRole('dialog', { name: title, exact: true }),
      )
      await page.keyboard.press('Escape')
    }
    await page.locator('.engine-picker').click()
    await bounds('Models', page.locator('.model-picker'))
    await page.keyboard.press('Escape')
    await button('Agent details for Scout').click()
    await bounds('Agent details', page.locator('.details-scroll'))
    await tab('Edit').click()
    await bounds(
      'Expertise field',
      page.getByLabel('Ask me about', { exact: true }),
    )
    await bounds('Chat with drawer', page.locator('.titlebar'))
    await bounds('Composer with drawer', page.locator('.composer'))
    const box = await page.locator('.composer').boundingBox()
    assert(
      box &&
        box.y >= 0 &&
        box.y + box.height <= (await page.evaluate(() => innerHeight)) + 1,
      'Composer should be reachable at '+width+'×'+height+'; bounds '+JSON.stringify(box),
    )
    await page.keyboard.press('Escape')
    await dest('Agents')
    await button('Add agent').click()
    await screen('Add agent', '.agent-page')
    await page.getByRole('form', {name: 'Add agent'}).getByRole('button', {name: 'Cancel'}).click()
    await button('Pack menu').click()
    await bounds('Pack drawer', drawer)
    await drawer.getByRole('button', { name: 'New Pack', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'New Pack', exact: true })
    await bounds('New Pack', dialog)
    const action = dialog.locator('button').last()
    await action.scrollIntoViewIfNeeded()
    const actionBox = await action.boundingBox()
    assert(actionBox && actionBox.y >= 0 &&
      actionBox.y + actionBox.height <= (await page.evaluate(() => innerHeight)) + 1,
      'New Pack action must be reachable')
    await page.keyboard.press('Escape')
    if (await drawer.isVisible()) await button('Close workspace drawer').click()
    await dest('Pack settings')
    await button('Edit Pack icon').click()
    await bounds(
      'Icon picker',
      page.getByRole('dialog', { name: 'Choose a Pack icon' }),
    )
    await page.keyboard.press('Escape')
    await dest('Chats')
    await button('Create').click()
    await button('Create group').click()
    await bounds(
      'Create group',
      page.getByRole('dialog', { name: 'Create group' }),
    )
    await page.keyboard.press('Escape')
    await button('Open command palette').click()
    await bounds('Command palette', page.getByRole('dialog'))
    await page.keyboard.press('Escape')
    console.log(
      width +
        'x' +
        height +
        ' visited; ' +
        issues.length +
        ' cumulative layout issues.',
    )
  }
  assert.deepEqual(issues, [])
  console.log(
    'PASS ' +
      new Set(checks).size +
      ' destinations plus drawers, form actions and dialogs.',
  )
} finally {
  await app.close()
  rmSync(root, { recursive: true, force: true })
}
