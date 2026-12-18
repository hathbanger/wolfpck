// Run only against disposable Packs. All external documentation queries are public.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Pack } from '../runtime/store.ts'
import { resolveWorkspace, saveWorkspace } from '../runtime/pack-config.ts'
import {
  invoke,
  ownerPrincipal,
  agentPrincipal,
  syncHomebase,
  toolkitCommand,
} from '../runtime/toolkit/host.ts'
import { tick } from '../runtime/toolkit/sources.ts'
import { closeAllBrowsers } from '../runtime/toolkit/browser.ts'
import {
  defaults,
  codingTools,
  type CodingId,
} from '../runtime/toolkit/coding/settings.ts'
import { retireSerena } from '../runtime/toolkit/coding/serena.ts'
import { piToolkit, accountToolkit } from '../runtime/toolkit/adapters.ts'
import type { Row, ToolId } from '../runtime/toolkit/contracts.ts'
import { _electron, expect } from '@playwright/test'

const temp = await fs.realpath(
  await fs.mkdtemp(join(tmpdir(), 'wolfpack-coding-proof-')),
)
const profile = join(temp, 'profile'),
  fixture = resolve('tests/fixtures/coding')
const packs: Pack[] = []
const html = await fs.readFile(join(fixture, 'form.html'))
const server = createServer((req, res) => {
  if (req.url !== '/slow')
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(html)
})
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
const addr = server.address()
if (!addr || typeof addr === 'string') throw Error('No local port')
const origin = 'http://127.0.0.1:' + addr.port
async function create(name: string) {
  const project = join(temp, name)
  await fs.mkdir(project)
  for (const path of ['greeting.ts', 'view.tsx', 'typescript.ts'])
    await fs.copyFile(join(fixture, path), join(project, path))
  await fs.mkdir(join(project, 'tests'))
  await fs.copyFile(
    join(fixture, 'preview.spec.ts'),
    join(project, 'tests/preview.spec.ts'),
  )
  await fs.writeFile(
    join(project, 'playwright.config.ts'),
    "import {defineConfig} from '@playwright/test'; export default defineConfig({testDir:'tests'})",
  )
  await fs.writeFile(
    join(project, 'package.json'),
    JSON.stringify({ devDependencies: { '@playwright/test': '1.65.1' } }),
  )
  await fs.writeFile(
    join(project, 'package-lock.json'),
    JSON.stringify({
      packages: {
        'node_modules/zod': { version: '4.6.7' },
        'node_modules/@playwright/test': { version: '1.65.1' },
      },
    }),
  )
  const id = randomUUID(),
    base = join(profile, 'packs')
  let p = new Pack(base, id, name)
  saveWorkspace(p, name, resolveWorkspace({ homebase: project }, base).settings)
  const thread = p.agent('Scout', 'Check code', 'S', {
      provider: 'ollama',
      model: 'qwen2.5:14b',
    }),
    member = p.one('select owner from threads where id=?', thread).owner
  for (const tool of Object.keys(codingTools))
    await toolkitCommand(p, 'toolkitCodingSave', {
      tool,
      options: defaults,
      enabled: true,
    })
  await toolkitCommand(p, 'toolkitSettings', {
    settings: { origin, interactions: true, budget: 120, retention: 2 },
  })
  await syncHomebase(p)
  await tick(p)
  p.db.close()
  p = new Pack(base, id)
  packs.push(p)
  assert(
    (await toolkitCommand(p, 'toolkitCodingSettings', {})).tools.every(
      (v: Row) => v.enabled,
    ),
  )
  const c = ownerPrincipal(p, member)
  const call = (t: ToolId, a: Row, signal?: AbortSignal) =>
    invoke(p, c, t, a, signal)
  const ok = async (t: ToolId, a: Row) => {
    const r = await call(t, a)
    assert(
      ['ok', 'waiting_for_authorization', 'partial'].includes(r.outcome),
      t + ' ' + r.summary,
    )
    return r.data as Row
  }
  return { p, project, c, member, thread, call, ok }
}
try {
  const a = await create('North'),
    b = await create('South')
  const options = await toolkitCommand(a.p, 'toolkitCodingSettings', {})
  const check = (id: CodingId) =>
    toolkitCommand(a.p, 'toolkitCodingCheck', { tool: id }).then((s: Row) =>
      s.tools.find((t: Row) => t.id === id),
    )
  for (const id of Object.keys(codingTools) as CodingId[]) {
    const t = await check(id)
    assert.equal(t.state, 'ready', id + ' ' + t.detail)
    console.log('READY', t.name, t.detected)
  }
  await toolkitCommand(a.p, 'toolkitCodingSave', {
    tool: 'coding.ast_grep',
    options: { ...defaults, executable: '/usr/bin/true' },
    enabled: true,
  })
  assert.equal((await check('coding.ast_grep')).state, 'setup required')
  await toolkitCommand(a.p, 'toolkitCodingSave', {
    tool: 'coding.ast_grep',
    options: defaults,
    enabled: true,
  })
  const sg = join(temp, 'sg')
  await fs.symlink('/usr/bin/true', sg)
  await toolkitCommand(a.p, 'toolkitCodingSave', {
    tool: 'coding.ast_grep',
    options: { ...defaults, executable: sg },
    enabled: true,
  })
  assert.equal((await check('coding.ast_grep')).state, 'setup required')
  const real = await checkForInstalledAst()
  async function checkForInstalledAst() {
    await toolkitCommand(a.p, 'toolkitCodingSave', {
      tool: 'coding.ast_grep',
      options: defaults,
      enabled: true,
    })
    return (await check('coding.ast_grep')).location
  }
  await toolkitCommand(a.p, 'toolkitCodingSave', {
    tool: 'coding.ast_grep',
    options: { ...defaults, executable: real },
    enabled: true,
  })
  assert.equal((await check('coding.ast_grep')).location, real)
  const nested = {
    language: 'typescript',
    path: 'tests/preview.spec.ts',
    pattern: 'test($$$ARGS)',
  }
  for (const include of [false, true]) {
    await toolkitCommand(a.p, 'toolkitCodingSave', {
      tool: 'coding.ast_grep',
      options: {
        ...defaults,
        executable: real,
        excluded: include ? ['tests', '!tests/preview.spec.ts'] : ['tests'],
      },
      enabled: true,
    })
    const scoped = await a.call('coding.ast_grep', nested)
    if (include) assert.ok((scoped.data as Row)?.total > 0, scoped.summary)
    else assert.equal(scoped.outcome, 'denied')
  }
  const search = { language: 'tsx', pattern: 'greeting($NAME)' }
  const matches = await a.ok('coding.ast_grep', search)
  assert.equal(matches.matches[0].captures.NAME, "'Wolfpack'")
  assert.equal(
    (await a.ok('coding.ast_grep', { ...search, pattern: 'unrelated($X)' }))
      .total,
    0,
  )
  const invalid = await a.call('coding.ast_grep', {
    ...search,
    pattern: 'const $A = $B; const $C = $D',
  })
  assert.equal(invalid.outcome, 'failed')
  assert.match(invalid.summary, /pattern/)
  for (const forged of [
    { ...search, pack: b.p.id },
    { ...search, path: '../South' },
    { ...search, worktreeId: 'foreign' },
  ])
    assert.notEqual((await a.call('coding.ast_grep', forged)).outcome, 'ok')
  const before = await fs.readFile(join(a.project, 'view.tsx'), 'utf8')
  const edit = await a.ok('coding.ast_grep', {
    ...search,
    path: 'view.tsx',
    rewrite: 'greeting("Reviewed")',
  })
  assert.equal(await fs.readFile(join(a.project, 'view.tsx'), 'utf8'), before)
  const decide = (v: Row) =>
    toolkitCommand(a.p, 'toolkitCodingDecide', {
      member: a.member,
      id: v.preview,
      fingerprint: v.fingerprint,
      allow: true,
    })
  await fs.appendFile(
    join(a.project, 'view.tsx'),
    '\n// concurrent user work\n',
  )
  await assert.rejects(decide(edit), /changed/)
  const revoked = await a.ok('coding.ast_grep', {
    ...search,
    path: 'view.tsx',
    rewrite: 'greeting("Revoked")',
  })
  for (const enabled of [false, true])
    await toolkitCommand(a.p, 'toolkitAccess', {
      member: a.member,
      resource: 'coding.ast_grep',
      enabled,
    })
  await assert.rejects(decide(revoked), /permissions changed/)
  assert.equal(
    a.p.one('select state from kit_coding_edits where id=?', revoked.preview)
      .state,
    'stale',
  )
  assert.doesNotMatch(
    await fs.readFile(join(a.project, 'view.tsx'), 'utf8'),
    /Revoked/,
  )
  const revised = await a.ok('coding.ast_grep', {
    ...search,
    path: 'view.tsx',
    rewrite: 'greeting("Reviewed")',
  })
  await toolkitCommand(a.p, 'toolkitCodingSave', {
    tool: 'coding.semgrep',
    options: defaults,
    enabled: true,
  })
  assert.equal((await decide(revised)).state, 'applied')
  assert.equal((await decide(revised)).state, 'applied')
  assert.match(
    await fs.readFile(join(a.project, 'view.tsx'), 'utf8'),
    /Reviewed[\s\S]+concurrent user work/,
  )
  await fs.writeFile(
    join(b.project, 'greeting.ts'),
    'export function southOnly() { return 42 }',
  )
  const [north, south] = await Promise.all([
    a.ok('coding.serena', {
      action: 'find',
      path: 'greeting.ts',
      symbol: 'greeting',
    }),
    b.ok('coding.serena', {
      action: 'find',
      path: 'greeting.ts',
      symbol: 'southOnly',
    }),
  ])
  assert.match(JSON.stringify(north.symbols), /name_path.*greeting/)
  assert.match(JSON.stringify(south.symbols), /southOnly/)
  const refs = await a.ok('coding.serena', {
    action: 'references',
    path: 'greeting.ts',
    symbol: 'greeting',
  })
  assert.match(JSON.stringify(refs.symbols), /view.tsx/)
  const transformed = await a.ok('coding.serena', {
    action: 'preview',
    path: 'greeting.ts',
    symbol: 'greeting',
    replacement:
      'export function greeting(name: string) { return "Greetings " + name }',
  })
  assert.match(transformed.diff, /Greetings/)
  await fs.appendFile(join(a.project, 'greeting.ts'), '\n// Maintainer note\n')
  await assert.rejects(decide(transformed), /changed/)
  const refreshed = await a.ok('coding.serena', {
    action: 'preview',
    path: 'greeting.ts',
    symbol: 'greeting',
    replacement:
      'export function greeting(name: string) { return "Greetings " + name }',
  })
  await decide(refreshed)
  assert.match(
    await fs.readFile(join(a.project, 'greeting.ts'), 'utf8'),
    /Maintainer note/,
  )
  assert.match(
    JSON.stringify(
      (
        await a.ok('coding.serena', {
          action: 'find',
          path: 'greeting.ts',
          symbol: 'greeting',
        })
      ).symbols,
    ),
    /Greetings/,
  )
  await tick(a.p)
  const findings = await a.ok('coding.semgrep', {})
  assert.equal(findings.total, 1)
  assert.equal(findings.findings[0].rule, 'wolfpack-debugger')
  assert.equal(findings.partial, false, JSON.stringify(findings))
  assert.equal((await a.ok('coding.semgrep', { path: 'greeting.ts' })).total, 0)
  const good = await fs.readFile(join(a.project, 'typescript.ts'), 'utf8')
  await fs.writeFile(
    join(a.project, 'typescript.ts'),
    good + '\nfunction broken( { ; ; ;',
  )
  const partial = await a.ok('coding.semgrep', { path: 'typescript.ts' })
  assert.equal(partial.partial, true, JSON.stringify(partial))
  await fs.writeFile(join(a.project, 'typescript.ts'), good)
  const query = { library: 'zod', question: 'How do I parse a string with Zod' }
  const documentation = await a.ok('coding.context7', query)
  assert.equal(documentation.requested, '4.6.7')
  assert(documentation.sources.length)
  assert.equal(documentation.cached, false)
  assert.equal((await a.ok('coding.context7', query)).cached, true)
  console.log(
    'DOCS',
    documentation.library,
    documentation.versionState,
    documentation.sources[0],
  )
  assert.equal(
    (
      await a.call('coding.context7', {
        ...query,
        question: 'Bearer ghp_0123456789example',
      })
    ).outcome,
    'denied',
  )
  const maintained = await a.ok('browser.verify', {
    spec: 'tests/preview.spec.ts',
  })
  assert.equal(maintained.verification.passed, true)
  console.log('PASS maintained spec', maintained.verification.revision)
  const save = (value: string) => ({
    path: '/',
    steps: [
      { action: 'fill', label: 'Name', value },
      { action: 'click', label: 'Save' },
    ],
  })
  const [left, right] = await Promise.all([
    a.ok('browser.verify', save('North pack')),
    b.ok('browser.verify', save('South pack')),
  ])
  assert.match(left.outline, /North pack/)
  assert.match(right.outline, /South pack/)
  const action = { path: '/slow', steps: [{ action: 'click', label: 'Save' }] }
  const cancelAction = new AbortController()
  const attempt = invoke(
    a.p,
    a.c,
    'browser.verify',
    action,
    cancelAction.signal,
    'fixture-action',
  )
  setTimeout(() => cancelAction.abort(), 110)
  assert.equal((await attempt).outcome, 'unknown')
  assert.equal(
    (
      await invoke(
        a.p,
        a.c,
        'browser.verify',
        action,
        undefined,
        'fixture-action',
      )
    ).outcome,
    'conflict',
  )
  await a.ok('browser.verify', { path: '/', screenshot: false })
  assert.equal((await a.call('browser.verify', action)).outcome, 'conflict')
  const controller = new AbortController(),
    slow = a.call('browser.verify', { path: '/slow' }, controller.signal)
  setTimeout(() => controller.abort(), 150)
  assert.equal((await slow).outcome, 'cancelled')
  const persisted = await b.call('browser.verify', { path: '/', close: true })
  assert.match((persisted.data as Row).outline, /South pack/)
  assert.equal(
    (
      await toolkitCommand(b.p, 'toolkitEvidence', {
        member: b.member,
        id: persisted.artifacts[1],
      })
    ).kind,
    'image/png',
  )
  await assert.rejects(
    toolkitCommand(a.p, 'toolkitEvidence', {
      member: a.member,
      id: persisted.artifacts[0],
    }),
  )
  const original = join(a.project, 'greeting.ts')
  await fs.rename(original, original + '.bak')
  await fs.symlink(join(b.project, 'greeting.ts'), original)
  assert.notEqual(
    (
      await a.call('coding.ast_grep', {
        language: 'typescript',
        pattern: '$X',
        path: 'greeting.ts',
      })
    ).outcome,
    'ok',
  )
  await fs.unlink(original)
  await fs.rename(original + '.bak', original)
  await toolkitCommand(b.p, 'toolkitAccess', {
    member: b.member,
    resource: 'browser.verify',
    enabled: false,
  })
  await assert.rejects(
    toolkitCommand(b.p, 'toolkitEvidence', {
      member: b.member,
      id: persisted.artifacts[1],
    }),
  )
  await toolkitCommand(b.p, 'toolkitAccess', {
    member: b.member,
    resource: 'browser.verify',
    enabled: true,
  })
  await assert.rejects(
    toolkitCommand(b.p, 'toolkitEvidence', {
      member: b.member,
      id: persisted.artifacts[1],
    }),
  )
  await toolkitCommand(b.p, 'toolkitCodingSave', {
    tool: 'browser.verify',
    enabled: true,
    options: { ...defaults, concurrency: 1 },
  })
  const holding = new AbortController(),
    waiting = new AbortController()
  const held = b.call('browser.verify', { path: '/slow' }, holding.signal)
  const enqueued = b.call('browser.verify', { path: '/' }, waiting.signal)
  assert(
    b.p.rows(
      "select 1 from kit_activity where outcome='queued' and tool='browser.verify'",
    ).length,
  )
  waiting.abort()
  assert.equal((await enqueued).outcome, 'cancelled')
  holding.abort()
  assert.equal((await held).outcome, 'cancelled')
  const interrupted = await b.ok('coding.ast_grep', {
    ...search,
    path: 'view.tsx',
    rewrite: 'greeting("Recovered")',
  })
  b.p.run(
    "update kit_coding_edits set state='applying' where id=?",
    interrupted.preview,
  )
  b.p.run(
    "insert into kit_receipts values(?,?,?,?,?,'browser.verify','running')",
    b.member,
    b.c.session,
    b.c.root,
    'interrupted-browser',
    'fixture',
  )
  b.p.db.close()
  const restarted = new Pack(join(profile, 'packs'), b.p.id)
  try {
    assert.equal(
      restarted.one(
        'select state from kit_coding_edits where id=?',
        interrupted.preview,
      ).state,
      'unknown',
    )
    assert.equal(
      restarted.one(
        'select result from kit_receipts where token=?',
        'interrupted-browser',
      ).result,
      'unknown',
    )
    const decision = {
      member: b.member,
      id: interrupted.preview,
      fingerprint: interrupted.fingerprint,
      allow: true,
    }
    await assert.rejects(
      toolkitCommand(restarted, 'toolkitCodingDecide', decision),
      /uncertain outcome/,
    )
    assert.doesNotMatch(
      await fs.readFile(join(b.project, 'view.tsx'), 'utf8'),
      /Recovered/,
    )
    await fs.writeFile(
      join(b.project, 'view.tsx'),
      restarted.one(
        'select body from kit_coding_edits where id=?',
        interrupted.preview,
      ).body,
    )
    assert.equal(
      (await toolkitCommand(restarted, 'toolkitCodingDecide', decision)).state,
      'applied',
    )
  } finally {
    restarted.db.close()
  }
  const taskId = a.p.message(a.thread, 'Find the function.'),
    task = a.p.claim()!,
    run = randomUUID()
  assert.equal(task.id, taskId)
  a.p.run(
    'insert into segments values(?,?,?,?,?,?,NULL,?)',
    run,
    a.thread,
    task.id,
    '{}',
    run,
    null,
    JSON.stringify({ workspace: { homebase: a.project } }),
  )
  const principal = agentPrincipal(a.p, task, run),
    signal = AbortSignal.timeout(20000)
  const pi = piToolkit(a.p, principal, signal).find(
    (t) => t.name === 'pack_coding_ast_grep',
  )!
  const r = await pi.execute(
    'fixture',
    search,
    signal,
    undefined,
    {} as Parameters<typeof pi.execute>[4],
  )
  assert.match(JSON.stringify(r.content), /Reviewed/)
  const bridge = accountToolkit(a.p, principal, signal)
  assert(bridge.tools.find((t) => t.id === 'coding.semgrep'))
  const native = await bridge.call('coding.semgrep', { path: 'typescript.ts' })
  assert.equal((native.data as Row).total, 1)
  const laterRun = randomUUID()
  const older = invoke(a.p, principal, 'browser.verify', {
    path: '/slow',
    screenshot: false,
  })
  a.p.run(
    'insert into segments values(?,?,?,?,?,?,NULL,?)',
    laterRun,
    a.thread,
    task.id,
    '{}',
    laterRun,
    null,
    JSON.stringify({ workspace: { homebase: a.project } }),
  )
  const nextPrincipal = agentPrincipal(a.p, task, laterRun)
  const captured = await invoke(a.p, nextPrincipal, 'browser.verify', {
    path: '/',
    close: true,
  })
  assert.equal((await older).outcome, 'cancelled')
  assert.equal(
    (await invoke(a.p, principal, 'browser.verify', { path: '/' })).outcome,
    'stale',
  )
  assert.equal(captured.outcome, 'ok', captured.summary)
  const proposed = await invoke(a.p, nextPrincipal, 'coding.ast_grep', {
    ...search,
    path: 'view.tsx',
    rewrite: 'greeting("From desktop")',
  })
  assert.equal(proposed.outcome, 'waiting_for_authorization', proposed.summary)
  const grantsBefore = (
    await toolkitCommand(a.p, 'toolkitCodingSettings', {})
  ).tools.map((t: Row) => [t.id, t.enabled, t.options])
  a.p.run("update tasks set state='completed' where id=?", task.id)
  a.p.applySwitch(
    a.p.one('select * from threads where id=?', a.thread),
    JSON.stringify({ provider: 'codex-local', model: 'qwen2.5:14b' }),
  )
  assert.deepEqual(
    (await toolkitCommand(a.p, 'toolkitCodingSettings', {})).tools.map(
      (t: Row) => [t.id, t.enabled, t.options],
    ),
    grantsBefore,
  )
  if (process.argv.includes('--desktop')) {
    const id = a.p.id,
      member = a.member
    a.p.db.close()
    const app = await _electron.launch({
      ...(process.env.WOLFPACK_APP
        ? {
            executablePath: join(
              process.env.WOLFPACK_APP,
              'Contents/MacOS/Electron',
            ),
            args: [],
          }
        : { args: [resolve('.')] }),
      env: {
        HOME: process.env.HOME!,
        PATH: process.env.PATH!,
        WOLFPACK_PROFILE: profile,
        WOLFPACK_NODE: process.execPath,
        WOLFPACK_TEST_WINDOW: 'hidden',
      },
    })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(15000)
      await page.evaluate((id) => localStorage.setItem('pack', id), id)
      await page.reload()
      await page
        .getByRole('button', { name: 'Chat with Scout', exact: true })
        .waitFor()
      await page.getByRole('button', { name: 'Pack menu', exact: true }).click()
      await page.getByRole('button', { name: 'Edit Pack', exact: true }).click()
      await expect(
        page.getByRole('heading', { name: 'Coding tools' }),
      ).toBeVisible()
      const setting = page.locator('details.coding-setting').filter({
        has: page.locator('summary strong', { hasText: 'ast-grep' }),
      })
      await setting.locator('summary').first().click()
      await setting.getByRole('button', { name: 'Check connection' }).click()
      await expect(setting.getByRole('status')).toHaveText(
        'Connection verified.',
      )
      await setting.getByText('Setup instructions', { exact: true }).click()
      await expect(setting.locator('.coding-setup code')).toContainText(
        '@ast-grep/cli@0.51.3',
      )
      const list = await page.evaluate(
        async (pack) =>
          window.wolfpack.command('toolkitCodingSettings', { pack }),
        id,
      )
      assert(list.tools.every((s: Row) => s.enabled))
      const desktopTest = await page.evaluate(
        async ({ pack, member }) =>
          window.wolfpack.command('toolkitTest', {
            pack,
            member,
            tool: 'browser.verify',
            input: { spec: 'tests/preview.spec.ts' },
          }),
        { pack: id, member },
      )
      assert.equal(desktopTest.outcome, 'ok', desktopTest.summary)
      assert(
        desktopTest.data.verification.passed &&
          desktopTest.data.verification.specHash.length === 64,
      )
      await page
        .getByRole('button', { name: 'Chat with Scout', exact: true })
        .click()
      const scan = page
        .locator('.coding-result')
        .filter({ hasText: 'findings across' })
        .last()
      await scan.locator('summary').click()
      await expect(scan).toContainText('wolfpack-debugger')
      const browser = page
        .locator('.coding-result')
        .filter({ hasText: 'Preview HTTP 200' })
        .last()
      await browser.locator('summary').click()
      await browser.getByRole('button', { name: 'View screenshot' }).click()
      await expect(
        browser.getByRole('img', { name: 'Captured preview' }),
      ).toBeVisible()
      const card = page
        .locator('.coding-result')
        .filter({
          has: page.locator('summary', { hasText: 'Review proposed edit' }),
        })
        .last()
      await card.locator('summary').click()
      await expect(card.locator('pre')).toContainText('From desktop')
      await card.getByRole('button', { name: 'Apply this patch' }).click()
      await expect(card).toContainText('Review status · applied')
      assert.match(
        await fs.readFile(join(a.project, 'view.tsx'), 'utf8'),
        /From desktop/,
      )
      const dummy = 'ctx7sk-fixture-' + randomUUID()
      const ref = await page.evaluate(
        async ({ pack, thread, value }) => {
          const request = await window.wolfpack.command('form', {
            pack,
            thread,
            kind: 'secret',
            scope: 'toolkit.context7',
          })
          const saved = await window.wolfpack.storeSecret(pack, request, value)
          return saved.ref
        },
        { pack: id, thread: a.thread, value: dummy },
      )
      await page
        .getByRole('button', { name: 'Approve exact action' })
        .last()
        .click()
      const saved = await page.evaluate(
        async ({ pack, ref, options }) =>
          window.wolfpack.command('toolkitCodingSave', {
            pack,
            tool: 'coding.context7',
            options: { ...options, credential: ref },
            enabled: true,
          }),
        { pack: id, ref, options: defaults },
      )
      assert(
        saved.tools.some(
          (t: Row) =>
            t.id === 'coding.context7' && t.options.credential === ref,
        ),
      )
      assert(!JSON.stringify(saved).includes(dummy))
      await page
        .getByRole('button', { name: 'Workspace tools', exact: true })
        .click()
      await page
        .getByRole('navigation', { name: 'Workspace navigation' })
        .getByRole('button', { name: 'Toolkit', exact: true })
        .click()
      const coding = page.locator('details.kit-capability').filter({
        has: page.locator('summary strong', { hasText: 'Coding tools' }),
      })
      await coding.locator('summary').first().click()
      await coding
        .locator('.kit-row')
        .filter({ hasText: 'Find a code pattern' })
        .getByRole('button', { name: 'Test' })
        .click()
      await page.getByLabel('Language', { exact: true }).selectOption('tsx')
      await page
        .getByLabel('Code pattern', { exact: true })
        .fill('greeting($NAME)')
      await page
        .getByRole('button', { name: 'Run as Scout', exact: true })
        .click()
      const output = page.locator('.kit-panel[role="status"]')
      await expect(output).toContainText('1 structural matches')
      await output.locator('summary').click()
      await expect(output).toContainText('From desktop')
      await coding
        .getByRole('button', { name: 'Configure coding tools' })
        .click()
      await expect(
        page.getByRole('heading', { name: 'Coding tools', exact: true }),
      ).toBeInViewport()
      const files = await fs.readdir(join(profile, 'packs', id), {
        recursive: true,
        withFileTypes: true,
      })
      for (const file of files.filter((f) => f.isFile())) {
        const bytes = await fs.readFile(join(file.parentPath, file.name))
        assert(
          !bytes.includes(Buffer.from(dummy)),
          'Credential persisted as plaintext in ' + file.name,
        )
      }
      console.log(
        'PASS desktop settings, repair instructions, findings, screenshot, exact patch approval and protected Vault reference',
        member,
      )
    } finally {
      await app.close()
    }
  }
  console.log(
    'PASS isolated Packs, SDK routes, live tools, stale edits, attributed docs, scan coverage, cancellation and browser persistence',
  )
} finally {
  for (const p of packs) {
    await retireSerena(p.id)
    if (p.db.isOpen) p.db.close()
  }
  await closeAllBrowsers()
  server.closeAllConnections()
  server.close()
  await fs.rm(temp, { recursive: true, force: true })
}
