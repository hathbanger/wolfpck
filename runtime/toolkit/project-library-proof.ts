// A maintained end-to-end journey. Launch only the installed app, in its own
// profile, and identify its renderer before attributing results to a build.
import { _electron, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pack } from '../store.ts'
import { frontierModel } from '../team-tailor.ts'
import { saveWorkspace, resolveWorkspace } from '../pack-config.ts'
import { mount, queue, tick } from './sources.ts'
import { readDesktopBuild } from './desktop-proof.ts'
import { KitError } from './contracts.ts'

export async function verifyProjectLibrary(
  digest: string,
  signal: AbortSignal,
) {
  const executablePath = process.env.WOLFPACK_DESKTOP_EXECUTABLE,
    appRoot = process.env.WOLFPACK_DESKTOP_APP
  if (!appRoot || !executablePath)
    throw new KitError(
      'setup_required',
      'Reopen Wolfpack to load its native project library driver.',
    )
  const verifyBuild = async () => {
    if ((await readDesktopBuild(appRoot)).digest !== digest)
      throw new KitError(
        'stale',
        'The installed renderer differs from the requested build. Launch Wolfpack from that build to run the project library journey.',
      )
    signal.throwIfAborted()
  }
  await verifyBuild()
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), 'wolfpack-library-qa-')),
  )
  const homebase = join(dir, 'homebase'),
    profile = join(dir, 'profile'),
    packs = join(profile, 'packs'),
    pack = randomUUID()
  const selected = 'Cobalt-' + randomUUID().slice(0, 8),
    other = 'Amber-' + randomUUID().slice(0, 8)
  const file = (folder: string) => join(homebase, 'docs', folder, 'runbook.md')
  const content = (code: string) => '# Staging runbook\n\n- The staging release code is **' + code + '**.'
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  const close = () => {
    void app?.close().catch(() => {})
  }
  signal.addEventListener('abort', close, { once: true })
  try {
    for (const [folder, code] of [
      ['alpha', other],
      ['beta', selected],
    ]) {
      await mkdir(join(homebase, 'docs', folder), { recursive: true })
      await writeFile(file(folder), content(code))
    }
    await writeFile(
      join(homebase, 'README.md'),
      '# Release desk\n\nTwo teams maintain their runbooks in docs.',
    )
    const p = new Pack(packs, pack, 'Release desk')
    let thread: string
    try {
      saveWorkspace(
        p,
        'Release desk',
        resolveWorkspace({ homebase }, packs).settings,
      )
      const source = await mount(p, homebase)
      queue(p, source)
      await tick(p)
      thread = p.agent(
        'Scout',
        'Answer questions from the document the owner selected. Return the requested code.',
        'S',
        { provider: 'codex-account', model: frontierModel },
      )
    } finally {
      p.db.close()
    }
    signal.throwIfAborted()
    app = await _electron.launch({
      executablePath,
      args: [appRoot],
      timeout: 18000,
      env: {
        PATH: process.env.PATH!,
        HOME: dir,
        WOLFPACK_PROFILE: profile,
        WOLFPACK_NODE: process.execPath,
        CODEX_HOME:
          process.env.WOLFPACK_CODEX_ACCOUNT_HOME ||
          process.env.CODEX_HOME ||
          join(dir, '.codex'),
        WOLFPACK_TEST_WINDOW: 'hidden',
      },
    })
    signal.throwIfAborted()
    const page = await app.firstWindow()
    page.setDefaultTimeout(7000)
    await page.setViewportSize({ width: 1000, height: 720 })
    await page.evaluate((id) => localStorage.setItem('pack', id), pack)
    await page.reload()
    const btn = (name: string) =>
      page.getByRole('button', { name, exact: true })
    await btn('Chat with Scout').waitFor()
    await btn('Project library').click()
    await btn('Open docs/alpha/runbook.md').waitFor()
    await btn('Open docs/beta/runbook.md').click()
    const body = page.locator('.document-markdown')
    await expect(body.getByRole('heading', {name:'Staging runbook'})).toBeVisible()
    await expect(body.locator('li strong')).toHaveText(selected)
    await page
      .locator('.reader-actions')
      .getByRole('combobox')
      .selectOption({ label: 'Scout' })
    await btn('Ask about this document').click()
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    const draft = await composer.inputValue()
    const selectedContext =
      draft.includes('docs/beta/runbook.md') &&
      draft.includes(selected) &&
      !draft.includes(other)
    await composer.fill(
      draft + 'What is the staging release code? Answer with the code only.',
    )
    await composer.press('Enter')
    const citation = btn('Open docs/beta/runbook.md')
    await citation.waitFor()
    // Wait for an actual agent text event; the owner's quoted excerpt also contains the answer.
    const getResult = () =>
      page.evaluate(
        async ({ pack, thread }) => {
          const data = await window.wolfpack.command('snapshot', { pack })
          const messages = data.events.filter(
            (e: { thread: string }) => e.thread === thread,
          )
          const answer = messages.find(
            (e: { author: string; kind: string }) =>
              e.author !== 'owner' &&
              e.author !== 'system' &&
              e.kind === 'text',
          )
          const failed = messages.findLast(
            (e: { kind: string }) => e.kind === 'error' || e.kind === 'outcome',
          )
          return {
            answer: answer?.body.text as string | undefined,
            failure: failed?.body.text as string | undefined,
          }
        },
        { pack, thread },
      )
    let result = await getResult()
    const deadline = Date.now() + 85000
    while (!result.answer && !result.failure && Date.now() < deadline) {
      signal.throwIfAborted()
      await new Promise((resolve) => setTimeout(resolve, 600))
      result = await getResult()
    }
    const { answer } = result
    await citation.click()
    await expect(page.locator('.reader-toolbar')).toContainText('docs/beta/runbook.md')
    await expect(body.locator('li strong')).toHaveText(selected)
    await writeFile(file('beta'), content(selected + '-updated'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(body.locator('li strong')).toHaveText(selected + '-updated')
    await verifyBuild()
    const png = await page.screenshot()
    return {
      png: png.toString('base64'),
      viewport: { width: 1000, height: 720, zoom: 1 },
      measurements: {},
      electron: await app.evaluate(() => process.versions.electron),
      checks: {
        browse: true,
        selectedContext,
        agentReturnedSelectedAnswer:
          !!answer && answer.includes(selected) && !answer.includes(other),
        citationDestination: true,
        liveRefresh: true,
      },
      ...(!answer && {
        note:
          result.failure ||
          'The provider did not return an answer within the verification window.',
      }),
    }
  } finally {
    signal.removeEventListener('abort', close)
    await app?.close().catch(() => {})
    await rm(dir, { recursive: true, force: true })
  }
}
