// Drives the sandboxed Electron renderer with a fresh profile. All chats are synthetic.
import { _electron as electron } from '@playwright/test'
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  lstatSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { scriptedOllama } from './fixtures/scripted-ollama.ts'
const profile = mkdtempSync(join(tmpdir(), 'wolfpack-ui-')),
  canary = 'wp-test-' + randomBytes(24).toString('hex')
// Real local model only when asked for; otherwise fixed replies keep the proof fast and repeatable.
const liveModel = process.env.WOLFPACK_PROOF_OLLAMA_MODEL
const scripted = liveModel ? undefined : await scriptedOllama()
const env = {
  ...(scripted && { WOLFPACK_OLLAMA_URL: scripted.url }),
  PATH: [resolve('node_modules/.bin'), process.env.PATH!].join(delimiter),
  HOME: process.env.HOME!,
  WOLFPACK_TEST_WINDOW: 'hidden',
  WOLFPACK_PROFILE: profile,
  ...(process.env.WOLFPACK_APP ? {} : { WOLFPACK_NODE: process.execPath }),
}
const launch = () =>
  electron.launch(
    process.env.WOLFPACK_APP
      ? {
          executablePath: join(
            process.env.WOLFPACK_APP,
            'Contents/MacOS/Electron',
          ),
          args: [],
          env,
        }
      : { args: [resolve('.')], env },
  )
let app = await launch()
try {
  let page = await app.firstWindow()
  page.setDefaultTimeout(25000)
  await page.getByRole('button', { name: 'Create Pack', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill('Studio test')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create Pack' })
    .click()
  await page.getByRole('heading', { name: 'Chat with DATBOI' }).waitFor()
  await bind('ollama', liveModel ?? 'fixture')
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await page
    .getByRole('button', { name: 'Secrets', exact: true })
    .last()
    .click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Save', exact: true })
    .click()
  await page.getByLabel('Credential', { exact: true }).fill(canary)
  await page.getByRole('button', { name: 'Save securely' }).click()
  await page.getByRole('button', { name: 'Approve exact action' }).click()
  await page
    .getByText('Approved operation completed', { exact: true })
    .waitFor()
  console.log(
    'PASS trusted inline canary save and separately approved challenge',
  )
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await page.getByRole('button', { name: 'Propose note', exact: true }).click()
  await page.getByLabel('Title', { exact: true }).fill('Design brief')
  await page
    .getByLabel('Markdown', { exact: true })
    .fill('Approved studio direction.')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Save', exact: true })
    .click()
  await page.getByRole('button', { name: 'Approve exact action' }).click()
  const pack = await page.locator('#pack-toggle').getAttribute('data-pack').then(id=>id!)
  assert.equal(
    readFileSync(
      join(profile, 'packs', pack, 'knowledge', 'Design brief.md'),
      'utf8',
    ),
    'Approved studio direction.',
  )
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await page.getByRole('button', { name: 'Review variants' }).click()
  await page.getByAltText('After hours').waitFor()
  const thumbnail = page.getByRole('button', { name: 'Enlarge After hours' })
  await thumbnail.press('Enter')
  await page
    .getByRole('dialog', { name: 'Design preview' })
    .getByAltText('After hours')
    .waitFor()
  await page.keyboard.press('Escape')
  await page
    .getByRole('dialog', { name: 'Design preview' })
    .waitFor({ state: 'hidden' })
  assert(
    await thumbnail.evaluate((el) => el === document.activeElement),
    'Closing preview must return keyboard focus to the thumbnail',
  )
  // Kill only this proof profile’s supervised runtime while it is waiting for input.
  const pid = app.process().pid!
  const children = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], {
    encoding: 'utf8',
  }).split('\n')
  const runtime = children
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/))
    .find(
      (m) =>
        m &&
        Number(m[2]) === pid &&
        m[3].includes('/server/main.ts') &&
        m[3].includes(profile),
    )
  assert(runtime, 'Expected own supervised runtime')
  if (process.env.WOLFPACK_APP) {
    const executable = join(
      process.env.WOLFPACK_APP,
      'Contents/Resources/wolfpack-node',
    )
    const actual = execFileSync(
      '/bin/ps',
      ['-ww', '-p', runtime[1], '-o', 'comm='],
      { encoding: 'utf8' },
    ).trim()
    assert.equal(
      actual,
      executable,
      'Packaged session must run the bundled Node executable',
    )
    console.log('PASS independent bundled Node executable')
  }
  process.kill(Number(runtime[1]), 'SIGKILL')
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(Number(runtime[1]), 0)
    } catch {
      break
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  await page.waitForFunction(
    async () => {
      try {
        return (await (window as any).wolfpack.command('packs')).length === 1
      } catch {
        return false
      }
    },
    {},
    { timeout: 20000 },
  )
  console.log(
    'PASS supervised runtime recovered after SIGKILL during a pending decision',
  )
  await page.getByRole('radio', { name: 'B', exact: true }).check()
  await page.getByRole('button', { name: 'Submit decision' }).click()
  await page.getByLabel('Selected · B').waitFor()
  console.log('PASS exact note approval and artifact decision')
  const result = async () =>
    page.evaluate(
      async (p) => (window as any).wolfpack.command('snapshot', { pack: p }),
      pack,
    )
  async function until(check: (s: any) => boolean, seconds = 120) {
    const end = Date.now() + seconds * 1000
    while (Date.now() < end) {
      const s = await result()
      if (check(s)) return s
      const err = s.events.findLast((e: any) => e.kind === 'error')
      if (err) throw Error('Desktop run: ' + err.body.text)
      await new Promise((r) => setTimeout(r, 500))
    }
    throw Error('Desktop integration timed out')
  }
  await until(
    (s) =>
      s.tasks.find((t: any) => t.input.startsWith('Continue after'))?.state ===
      'completed',
  )
  const msg = page.getByRole('textbox', { name: 'Message', exact: true })
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await page.getByLabel('Start a new task').check()
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await msg.fill(
    'Suggest one short headline for a studio open house. Answer in plain text.',
  )
  await msg.press('Enter')
  await until((s) =>
    s.tasks.some(
      (t: any) => t.input.startsWith('Suggest one') && t.state === 'completed',
    ),
  )
  await msg.fill('chat with Vox on it')
  await msg.press('Enter')
  await page
    .getByRole('button', {
      name: /Contacting Vox about it|Asked Vox|Heard back from Vox/,
    })
    .click()
  await page
    .getByRole('heading', { name: 'DATBOI & Vox', exact: true })
    .waitFor()
  const s = await until(
    (s) =>
      s.outbox.length >= 4 &&
      s.outbox.every((r: any) => r.state === 'persisted') &&
      s.events.some(
        (e: any) =>
          e.author === s.agents.find((a: any) => a.name === 'Vox').id &&
          e.kind === 'text',
      ),
  )
  console.log(
    'PASS real consultation',
    s.outbox.map((x: any) => x.state),
    s.roots.map((r: any) => r.requests),
  )
  assert.equal(await page.locator('.contribution').count(), 0)
  await until((s) =>
    s.consultations.some(
      (c: any) =>
        c.answer &&
        s.events.some(
          (e: any) =>
            e.task === c.continuation &&
            e.kind === 'text' &&
            e.author === s.agents.find((a: any) => a.name === 'DATBOI').id,
        ),
    ),
  )
  console.log('PASS DATBOI replied to the owner after receiving Vox’s answer')
  if (process.env.WOLFPACK_PAIR_PREVIEW)
    await page.screenshot({
      path: process.env.WOLFPACK_PAIR_PREVIEW,
      scale: 'css',
    })
  await page.getByRole('button', { name: 'Close chat' }).click()
  // Exercise real session-scoped adapter switches on the original root.
  async function bind(provider: string, model: string, action = 'Use model') {
    await page.locator('header').getByRole('button', { name: / · / }).click()
    const names: Record<string, string> = {
      openrouter: 'OpenRouter',
      'codex-local': 'Codex',
      ollama: 'Ollama',
    }
    const picker = page.getByRole('dialog', { name: 'Choose a model' })
    await picker
      .getByRole('button', { name: names[provider], exact: true })
      .click()
    await picker.getByRole('searchbox', { name: 'Search models' }).fill(model)
    await picker.getByRole('radio', { name: model, exact: true }).check()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: action, exact: true })
      .click()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
  }
  if (process.env.WOLFPACK_PROOF_CLOUD === '1') {
    const key = process.env.OPENROUTER_API_KEY
    if (!key) throw Error('Set OPENROUTER_API_KEY for the opt-in cloud gate')
    await bind('openrouter', 'openai/gpt-4.1-mini', 'Connect OpenRouter')
    await page.getByLabel('Credential', { exact: true }).fill(key)
    await page.getByRole('button', { name: 'Save securely' }).click()
    await page.getByRole('button', { name: 'Approve exact action' }).click()
    await until((s) =>
      s.grants.some((g: any) => g.scope === 'openrouter' && g.enabled === 1),
    )
    const resumed = page.getByRole('dialog', { name: 'Choose a model' })
    await resumed
      .getByRole('radio', { name: 'openai/gpt-4.1-mini', exact: true })
      .waitFor()
    assert(
      await resumed
        .getByRole('radio', { name: 'openai/gpt-4.1-mini', exact: true })
        .isChecked(),
    )
    await resumed.getByRole('button', { name: 'Use model' }).click()
    await resumed.waitFor({ state: 'hidden' })
    console.log(
      'PASS model selection restored after trusted credential setup; switch explicitly confirmed',
    )
    await msg.fill(
      'In plain text, restate the subject of the headline in five words.',
    )
    await msg.press('Enter')
    await until((s) =>
      s.tasks.some(
        (t: any) =>
          t.input.startsWith('In plain text, restate') &&
          t.state === 'completed',
      ),
    )
    console.log(
      'PASS real cloud switch through granted Secure Vault credential',
    )
  }
  async function waitForNativeReply(text: string) {
    const completed = await until((snapshot) => {
      const sent = snapshot.events.findLast((event: any) =>
        event.author === 'owner' && event.kind === 'text' && event.body.text === text,
      )
      const reply = sent && snapshot.conversationTurns.find((turn: any) => turn.id === sent.id)
      return reply?.state === 'completed' && snapshot.events.some((event: any) =>
        event.author === reply.member && event.thread === reply.thread &&
        event.kind === 'text' && event.body.conversationTurn === reply.id && event.body.text.trim(),
      )
    })
    const sent = completed.events.findLast((event: any) =>
      event.author === 'owner' && event.kind === 'text' && event.body.text === text,
    )
    const turn = completed.conversationTurns.find((turn: any) => turn.id === sent.id)
    assert(turn.diagnostics.attempts.some((attempt: any) =>
      attempt.provider === 'codex-local' && attempt.model === 'llama3.2:3b' && attempt.outcome === 'answered',
    ))
    return completed
  }
  await bind('codex-local', 'llama3.2:3b')
  const summary = 'Briefly summarize the open house task in plain text.'
  await msg.fill(summary)
  await msg.press('Enter')
  const after = await waitForNativeReply(summary)
  assert.equal(after.roots.length, s.roots.length)
  assert.equal(after.tasks.length, s.tasks.length)
  const headlineRoot = s.tasks.find((task: any) => task.input.startsWith('Suggest one')).root
  assert.deepEqual(
    after.roots.find((root: any) => root.id === headlineRoot),
    s.roots.find((root: any) => root.id === headlineRoot),
  )
  console.log('PASS native Codex summary is delivered in the same chat and preserves the tracked root')
  await page.getByRole('button', { name: /Settings/ }).click()
  await page.getByRole('tab', {name: 'Assistants'}).click()
  const codex = page.locator('.assistant-item').filter({
    has: page.getByText('codex-cli 0.177.4', { exact: true }),
  })
  await codex.getByText('Executable details', { exact: true }).click()
  await codex.getByRole('button', { name: 'Open or resume native checkpoint' }).click()
  await until((s) => s.events.some((e: any) => e.kind === 'native'))
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  await page.getByLabel('Selected · B').waitFor()
  const restored = await result()
  assert(restored.consultations.some((c: any) => c.answer && c.continuation))
  const beforeRequests = restored.roots.reduce(
    (n: number, r: any) => n + r.requests,
    0,
  )
  const retry = await page.evaluate(
    async ({ pack, id }: { pack: string; id: string }) => {
      try {
        await (window as any).wolfpack.command('choice', {
          pack,
          id,
          version: 1,
          answer: 'B',
          custom: false,
        })
        return true
      } catch {
        return false
      }
    },
    { pack, id: restored.cards.find((c: any) => c.kind === 'choice').id },
  )
  assert.equal(retry, false)
  assert.equal(
    (await result()).roots.reduce((n: number, r: any) => n + r.requests, 0),
    beforeRequests,
  )
  assert.equal(restored.tasks.length, after.tasks.length)
  assert.equal(restored.outbox.length, s.outbox.length)
  console.log('PASS restart, native checkpoint and persisted decision')
  const resumedComposer = page.getByRole('textbox', {
    name: 'Message',
    exact: true,
  })
  await resumedComposer.fill('Show them again')
  await resumedComposer.press('Enter')
  await page.getByRole('button', { name: 'Enlarge After hours' }).waitFor()
  assert.deepEqual((await result()).cards, restored.cards)
  assert.equal((await result()).tasks.length, restored.tasks.length)
  const followUp = 'Give one more short word for our headline.'
  await resumedComposer.fill(followUp)
  await resumedComposer.press('Enter')
  const followed = await waitForNativeReply(followUp)
  assert.equal(followed.roots.length, restored.roots.length)
  assert.equal(followed.tasks.length, restored.tasks.length)
  console.log(
    'PASS same gallery reopened without a wake and native chat continued after restart',
  )
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.getByRole('button', { name: 'Create group', exact: true }).click()
  const datboiMember = page.getByRole('dialog').getByLabel('DATBOI')
  await datboiMember.press('Space')
  assert(await datboiMember.isChecked())
  const voxMember = page.getByRole('dialog').getByLabel('Vox')
  await voxMember.press('Space')
  assert(await voxMember.isChecked())
  await page.getByRole('dialog').getByRole('button', { name: /^Create group/ }).press('Enter')
  await page
    .getByRole('heading', { name: 'Group conversation', exact: true })
    .waitFor()
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await page.getByLabel('Start a new task').check()
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await resumedComposer.fill(
    '@Vox suggest one open house title. Answer in plain text. Use no tools.',
  )
  await resumedComposer.press('Enter')
  const groupState = await until(
    (s) =>
      s.outbox.length > restored.outbox.length &&
      s.outbox.every((o: any) => o.state === 'persisted') &&
      s.tasks.some(
        (t: any) =>
          t.input.startsWith('@Vox suggest') && t.state === 'completed',
      ),
  )
  const groupTask = groupState.tasks.find((t: any) =>
    t.input.startsWith('@Vox suggest'),
  )
  assert.equal(
    groupTask.owner,
    groupState.agents.find((a: any) => a.name === 'Vox').id,
  )
  assert.equal(
    groupState.tasks.filter((t: any) => t.root === groupTask.root).length,
    1,
  )
  console.log(
    'PASS addressed group turn and signed ambient delivery with one scheduled task',
  )
  function scan(dir: string) {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry),
        st = lstatSync(path)
      if (st.isDirectory()) scan(path)
      else if (st.isFile() && st.size < 100000000) {
        const bytes = readFileSync(path)
        for (const value of [
          canary,
          process.env.WOLFPACK_PROOF_CLOUD === '1'
            ? process.env.OPENROUTER_API_KEY
            : undefined,
        ])
          if (value)
            assert.equal(
              bytes.includes(Buffer.from(value)),
              false,
              'Credential present in ' + entry,
            )
      }
    }
  }
  await app.close()
  if (scripted) {
    const served = new Set(scripted.requests.map((r) => r.model))
    assert(served.has('fixture') && served.has('llama3.2:3b'), 'Ollama requests bypassed the scripted model')
  }
  scan(profile)
  console.log(
    'PASS canary absent from all persisted profile files, including WAL and native transcripts',
  )
} catch (e) {
  const page = await app.firstWindow().catch(() => undefined)
  if (page)
    console.error(
      'Visible alerts:',
      await page
        .getByRole('alert')
        .allTextContents()
        .catch(() => []),
    )
  console.error('Proof failed in isolated profile', profile)
  throw e
} finally {
  await app.close().catch(() => {})
  await scripted?.close()
  if (!process.env.WOLFPACK_KEEP_PROOF && existsSync(profile))
    rmSync(profile, { force: true, recursive: true })
}
