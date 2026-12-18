import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { _electron, expect } from '@playwright/test'
import { Pack } from '../runtime/store.ts'
import { Engine } from '../runtime/engine.ts'
import { providerRequest } from '../runtime/providers.ts'
import { accountModels } from '../runtime/codex-account.ts'
import { invoke, ownerPrincipal } from '../runtime/toolkit/host.ts'
import { saveWorkspace, resolveWorkspace } from '../runtime/pack-config.ts'
import { defaults } from '../runtime/toolkit/coding/settings.ts'
import { toolkitCommand } from '../runtime/toolkit/host.ts'
import { mount, queue, tick } from '../runtime/toolkit/sources.ts'

const root = mkdtempSync(join(tmpdir(), 'wolfpack-toolkit-proof-')),
  profile = join(root, 'profile'),
  workspace = join(root, 'sources')
mkdirSync(workspace)
writeFileSync(
  join(workspace, 'temperature.md'),
  'Insulated parcels lined with frozen gel maintain a low temperature for perishable shipments.',
)
writeFileSync(
  join(workspace, 'music.md'),
  'A string quartet tunes its violins before the evening concert.',
)
const p = new Pack(join(profile, 'packs'), randomUUID(), 'Fieldwork')
const marker = 'Juniper-' + randomUUID().slice(0, 8)
const aliceThread = p.agent('Alice', 'Research', 'A', {
    provider: 'ollama',
    model: 'qwen2.5:14b',
  }),
  alice = p.one('select owner from threads where id=?', aliceThread).owner
const mode = process.argv[2] ?? 'desktop'
let closed = false
try {
  const source = await mount(p, workspace)
  if (mode === 'semantic') {
    await tick(p)
    const before = await invoke(
      p,
      ownerPrincipal(p, alice),
      'knowledge.search',
      { source, query: 'Refrigerating groceries' },
    )
    assert.deepEqual((before.data as { hits: unknown[] }).hits, [])
    await p.semantic.configure('nomic-embed-text:latest')
    queue(p, source)
    await tick(p)
    const r = await invoke(p, ownerPrincipal(p, alice), 'knowledge.search', {
      source,
      query: 'Refrigerating groceries',
    })
    assert.equal(r.outcome, 'ok', r.summary)
    const data = r.data as { mode: string; hits: { path: string }[] }
    assert.equal(data.mode, 'hybrid')
    assert.equal(data.hits[0].path, 'temperature.md')
    console.log(
      'PASS real Ollama embedding retrieval',
      p.semantic.status().digest,
      data.hits[0].path,
    )
  } else if (mode === 'pi' || mode === 'codex' || mode === 'codex-local') {
    let thread = aliceThread
    if (mode !== 'pi') {
      process.env.WOLFPACK_CODEX_ACCOUNT_HOME ??=
        process.env.CODEX_HOME || join(homedir(), '.codex')
      const model =
        mode === 'codex' ? (await accountModels())[0].id : 'qwen2.5:14b'
      thread = p.agent('Charlie', 'Planner', 'C', {
        provider: mode === 'codex' ? 'codex-account' : 'codex-local',
        model,
      })
    }
    const coding=process.argv.includes('--coding')
    if(coding){
      saveWorkspace(p,'Fieldwork',resolveWorkspace({homebase:workspace},join(profile,'packs')).settings)
      writeFileSync(join(workspace,'route.ts'),'const dispatchRoute = "'+marker+'"\n')
      queue(p,source);await tick(p)
      await toolkitCommand(p,'toolkitCodingSave',{tool:'coding.ast_grep',enabled:true,options:defaults})
    }
    const saved = await invoke(p, ownerPrincipal(p, alice), 'memory.write', {
      visibility: 'shared',
      title: 'Dispatch decision',
      body: coding?'Route is in the project source.':'Use route ' + marker,
      kind: 'decision',
    })
    assert.equal(saved.outcome, 'ok')
    const engine = new Engine(new Set([p]), async (op, a) => {
      assert.equal(op, 'provider')
      return providerRequest(a.binding, a.body, '')
    })
    let previousNative: string | undefined
    if (mode === 'codex-local') {
      p.message(thread, 'Say ready in plain text. Use no tools.')
      const first = p.claim()!
      await engine.run(p, first, new AbortController())
      assert.equal(
        p.one('select state from tasks where id=?', first.id).state,
        'completed',
      )
      previousNative = p.one(
        'select native from segments where task=?',
        first.id,
      ).native
    }
    p.message(
      thread,
      coding?'Use the Pack coding.ast_grep tool with language typescript, path route.ts and pattern const dispatchRoute = $VALUE. Return the exact string assigned to dispatchRoute from the matched source.': 'Use the Pack memory.search operation to look up the shared decision titled "Dispatch decision". Search shared visibility. Read the stored route and give me its exact identifier. The route only exists in the toolkit.',
    )
    const task = p.claim()!
    await engine.run(p, task, new AbortController())
    const audit = p.rows(
      "select id,actor,tool,outcome from kit_activity where actor='agent'",
    )
    const events = p.rows(
      "select kind,json_extract(body,'$.text') text from events where task=? order by rowid",
      task.id,
    )
    assert(
      audit.some((a) => a.tool === (coding?'coding.ast_grep':'memory.search') && a.outcome === 'ok'),
      JSON.stringify({ audit, events }),
    )
    assert(
      events.some((e) => e.kind === 'text' && e.text?.includes(marker)),
      JSON.stringify(events),
    )
    console.log(
      'PASS real ' +
        mode +
        ' retrieved undisclosed marker, authenticated calls',
      audit,
    )
    if (previousNative)
      assert.equal(
        p.one('select native from segments where task=?', task.id).native,
        previousNative,
        'The conversation should retain its native checkpoint when tool use resumes',
      )
  } else {
    p.agent('Bob', 'Engineering', 'B', {
      provider: 'ollama',
      model: 'qwen3:8b',
    })
    writeFileSync(
      join(workspace, 'route.ts'),
      'export const route = 3\nexport const value = route\n',
    )
    await tick(p)
    p.db.close()
    closed = true
    const bundle = process.env.WOLFPACK_APP
    const launch = () =>
      _electron.launch({
        ...(bundle
          ? {
              executablePath: join(bundle, 'Contents/MacOS/Electron'),
              args: [],
            }
          : { args: [resolve('.')] }),
        env: {
          HOME: process.env.HOME!,
          PATH: process.env.PATH!,
          WOLFPACK_PROFILE: profile,
          WOLFPACK_TEST_WINDOW: process.argv.includes('--visible') ? '' : 'hidden',
          ...(bundle ? {} : { WOLFPACK_NODE: process.execPath }),
        },
      })
    let app = await launch()
    try {
      async function open() {
        const page = await app.firstWindow()
        page.setDefaultTimeout(20000)
        await page.getByRole('button', { name: 'Chat with Bob' }).waitFor()
        await page.getByRole('button', { name: 'Workspace tools' }).click()
        await page.getByRole('button', { name: 'Toolkit', exact: true }).click()
        await page.getByRole('tab', { name: 'Memory', exact: true }).click()
        return page
      }
      let page = await open()
      await page.getByRole('button', { name: 'New memory' }).click()
      await page
        .getByLabel('Visibility', { exact: true })
        .selectOption('shared')
      await page.getByLabel('Title', { exact: true }).fill('Route')
      await page.getByLabel('What should the next run know?').fill(marker)
      await page
        .getByRole('button', { name: 'Save memory', exact: true })
        .click()
      await expect(
        page.getByRole('status').filter({ hasText: 'Memory saved' }),
      ).toBeVisible()
      await app.close()
      app = await launch()
      page = await open()
      await page.getByRole('button', { name: 'New memory' }).click()
      await page
        .getByLabel('What should the next run know?')
        .fill('Alice private draft')
      await page.getByLabel('Agent scope').selectOption({ label: 'Bob' })
      await expect(
        page.getByLabel('What should the next run know?'),
      ).toHaveCount(0)
      await page
        .getByRole('button', { name: 'Browse memories', exact: true })
        .click()
      await expect(page.getByText(marker, { exact: true })).toBeVisible()
      if (process.argv.includes('--graph')) {
        await page.getByRole('button',{name:'Chat with Bob',exact:true}).click()
        await page.keyboard.press('Meta+k')
        await page.getByPlaceholder('Find an agent, message or command…').fill('Memory')
        await page.keyboard.press('Enter')
        await expect(page.getByRole('tab',{name:'Memory',exact:true})).toHaveAttribute('aria-selected','true')
        await expect(page.getByLabel('Agent scope').locator('option:checked')).toHaveText('Bob')
        const body = 'Handoff record. '.repeat(55) + 'Carry the final revision into the next run.'
        await page.getByRole('button',{name:'New memory'}).click()
        await page.getByLabel('Visibility',{exact:true}).selectOption('shared')
        await page.getByLabel('Title',{exact:true}).fill('Dispatch handoff')
        await page.getByLabel('What should the next run know?').fill(body)
        await page.getByRole('button',{name:'Save memory',exact:true}).click()
        await expect(page.getByRole('status')).toContainText('Memory saved')
        await page.getByRole('button',{name:'Browse memories',exact:true}).click()
        await page.locator('article').filter({hasText:'Dispatch handoff'}).getByRole('button',{name:'Edit memory'}).click()
        await expect(page.getByLabel('Updated text')).toHaveValue(body)
        await page.getByLabel('Updated text').fill(body+' Updated.')
        await page.getByRole('button',{name:'Save change',exact:true}).click()
        await page.getByRole('tab',{name:'Graph',exact:true}).click()
        const graph=page.getByRole('region',{name:'Pack knowledge graph'})
        await graph.getByRole('button',{name:'Shared memory Dispatch handoff',exact:true}).click()
        await expect(graph.getByRole('heading',{name:'Dispatch handoff'})).toBeVisible()
        await expect(graph).toContainText('version 2')
        await expect(graph).toContainText('Bob')
        const dir = join(profile,'packs',p.id,'knowledge')
        // Simulate an external editor saving a linked pair of shared Markdown notes
        // while the member keeps looking at the same open graph.
        writeFileSync(join(dir,'Departure.md'),'# Departure\n[Manifest](Manifest.md)')
        writeFileSync(join(dir,'Manifest.md'),'# Manifest\nDispatcher rotation')
        const departure=graph.getByRole('button',{name:'Note Departure.md',exact:true})
        await expect(departure).toBeVisible({timeout:30000})
        await departure.click()
        await expect(graph.getByRole('button',{name:'links to → Manifest.md'})).toBeVisible()
        await graph.getByRole('button',{name:'Zoom in',exact:true}).click()
        await graph.getByRole('button',{name:'Fit graph',exact:true}).click()
        if(process.env.WOLFPACK_PROOF_DIR) await page.screenshot({path:join(process.env.WOLFPACK_PROOF_DIR,'live-knowledge-graph.png')})
        await graph.getByRole('textbox',{name:'Find graph nodes'}).fill('No matching document title')
        await expect(departure).toHaveCount(0)
        await graph.getByRole('textbox',{name:'Find graph nodes'}).fill('')
        await departure.click()
        await graph.getByRole('button',{name:'Open shared note'}).click()
        await expect(page.getByText('Dispatcher rotation')).toHaveCount(0)
        await expect(page.getByRole('heading',{name:'Departure',exact:true}).first()).toBeVisible()
        await page.keyboard.press('Meta+k')
        await page.getByPlaceholder('Find an agent, message or command…').fill('Knowledge graph')
        await page.keyboard.press('Enter')
        await graph.getByRole('button',{name:'Shared memory Dispatch handoff',exact:true}).click()
        await graph.getByRole('button',{name:'Open memory'}).click()
        await expect(page.getByText(body+' Updated.',{exact:true})).toBeVisible()
        console.log('PASS Cmd-K Memory kept Bob, full-length memory survived revision, and the open graph picked up linked notes from disk.')
      }
      await page.getByRole('tab', { name: 'Activity' }).click()
      await expect(
        page
          .locator('.kit-panel summary')
          .filter({ hasText: 'Browse memory' })
          .first(),
      ).toBeVisible()
      await page.getByRole('tab', { name: 'Sources' }).click()
      await expect(
        page.getByRole('heading', { name: 'sources', exact: true }),
      ).toBeVisible()
      await page.getByRole('tab', { name: 'Tools', exact: true }).click()
      await page.locator('summary').filter({hasText:'Code navigation'}).click()
      await page
        .locator('.kit-row')
        .filter({ hasText: 'Inspect code' })
        .getByRole('button', { name: 'Test' })
        .click()
      await page.getByLabel('Source', { exact: true }).selectOption(source)
      await page.getByLabel('File', { exact: true }).fill('route.ts')
      await page.getByLabel('Line', { exact: true }).fill('2')
      await page.getByLabel('Column', { exact: true }).fill('23')
      await page.getByRole('button', { name: 'Run as Bob' }).click()
      const definition = page
        .getByRole('status')
        .getByRole('button', { name: 'route.ts · 1', exact: true })
      await definition.click()
      await expect(page.getByRole('status')).toContainText(
        'export const route = 3',
      )
      const rail = page.getByRole('button', { name: 'Chat with Bob' })
      await rail.click()
      await rail.click()
      await expect(
        page.getByRole('heading', { name: 'Pack Toolkit' }),
      ).toBeVisible()
      await expect(
        page.getByText('Typed host tools', { exact: true }),
      ).toBeVisible()
      console.log(
        'PASS Electron Toolkit write, Pack restart, second membership read, activity, compiler definition, source evidence and inherited tools',
      )
    } catch (e) {
      console.error(
        (await (await app.firstWindow()).locator('body').innerText()).slice(
          -4500,
        ),
      )
      throw e
    } finally {
      await app.close()
    }
  }
} finally {
  if (!closed) p.db.close()
  rmSync(root, { recursive: true, force: true })
}
