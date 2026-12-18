// Run after npm run build. The only edited renderer belongs to a disposable fixture checkout.
import { _electron, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Pack } from '../runtime/store.ts'
import { saveWorkspace, resolveWorkspace } from '../runtime/pack-config.ts'
import { syncHomebase } from '../runtime/toolkit/host.ts'
import { readDesktopBuild } from '../runtime/toolkit/desktop-proof.ts'

const base = await realpath(await mkdtemp(join(tmpdir(), 'wp-native-proof-')))
const profile = join(base, 'profile'),
  packs = join(profile, 'packs'),
  root = join(base, 'checkout')
await mkdir(root)
await writeFile(
  join(root, 'package.json'),
  JSON.stringify({ name: 'wolfpack-desktop' }),
)
await cp('dist', join(root, 'dist'), { recursive: true })
const id = randomUUID(),
  p = new Pack(packs, id, 'Engineering')
saveWorkspace(
  p,
  'Engineering',
  resolveWorkspace({ homebase: root }, packs).settings,
)
const binding = { provider: 'ollama', model: 'fixture' } as const
p.agent('Rivet', 'Desktop engineering', 'R', binding)
const scribeChat = p.agent('UI Scribe', 'Issue intake', 'S', binding)
p.run('update pack set paused=1')
const member = p.one("select id from agents where name='Rivet'").id
const scribe = p.one("select id from agents where name='UI Scribe'").id
p.event(scribeChat, null, scribe, 'text', { text: 'To finish locally, I need a writable homebase checkout.', replyBlocked: true, replyOptions: ['I’ve mounted a current checkout; resume #517.', 'I’ve enabled local package dependencies; retry the check.'] })
await syncHomebase(p)
p.db.close()
const app = await _electron.launch({
  args: [resolve('.')],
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
  const call = (op: string, args: Record<string, unknown>) =>
    page.evaluate(([op, args]) => window.wolfpack.command(op, args), [
      op,
      { pack: id, ...args },
    ] as const)
  const verify = (input: Record<string, unknown>, agent = member) =>
    call('toolkitTest', { member: agent, tool: 'desktop.verify', input })
  assert.equal((await verify({}, scribe)).outcome, 'denied')
  await call('toolkitAccess', {
    member,
    resource: 'desktop.verify',
    enabled: true,
  })
  if (process.argv.includes('--project-library')) {
    const library=await verify({scene:'project-library'})
    console.log('Project library', library.outcome, library.data?.build, library.data?.checks, library.data?.note ?? library.summary)
    assert.equal(library.outcome,'ok')
  }
  const flow = {
    buttons: ['Create', 'Add agent'],
    heading: 'Design your agent',
  }
  const add = await verify({ flow })
  assert.equal(
    add.outcome,
    'ok',
    add.summary + JSON.stringify(add.data?.checks),
  )
  assert.equal(add.data.measurements.buttonsClicked, 2)
  assert.equal(
    (
      await verify({
        baseline: add.id,
        flow: { buttons: ['Chat with Rivet'], heading: 'Chat with Rivet' },
      })
    ).outcome,
    'conflict',
  )
  const sent = await verify({ scene: 'sent-attachments' })
  assert.equal(sent.outcome, 'ok', sent.summary + JSON.stringify(sent.data?.checks))
  assert.deepEqual(sent.data.checks, {
    inlineImage: true, fitsMessage: true, captionVisible: true, fileAvailable: true,
  })
  const first = await verify({})
  console.log('Baseline', first.outcome, first.summary, first.data)
  assert.equal(first.outcome, 'ok', first.summary)
  // Restrict the fixture edit to the sidebar wolf, as in the owner's issue.
  const { css } = await readDesktopBuild(root)
  const larger = Math.min(
    first.data.measurements.buttonWidth,
    first.data.measurements.wolfWidth + 4,
  )
  assert(larger > first.data.measurements.wolfWidth)
  await appendFile(
    join(root, 'dist/assets', css),
    '\n.rail .rail-den-list .rail-agent > .face{--size:' + larger + 'px !important;}\n',
  )
  const after = await verify({ baseline: first.id })
  console.log('Comparison', after.outcome, after.summary, after.data)
  assert.equal(after.outcome, 'ok', after.summary)
  assert.equal(after.data.before.build, first.data.build)
  assert.notEqual(after.data.build, first.data.build)
  assert.equal(after.data.measurements.wolfWidth, larger)
  assert.equal(
    after.data.before.measurements.wolfWidth,
    first.data.measurements.wolfWidth,
  )
  assert.equal(after.artifacts.length, 3)
  const screenshots = []
  for (const ref of [after.data.before.screenshot, after.data.screenshot]) {
    const result = await call('toolkitEvidence', { member, id: ref })
    assert.equal(result.kind, 'image/png')
    const png = Buffer.from(result.content, 'base64')
    assert.equal(png.readUInt32BE(16), 1000)
    assert.equal(png.readUInt32BE(20), 720)
    screenshots.push(png)
  }
  assert(!screenshots[0].equals(screenshots[1]))
  const evidence = resolve('.proof', 'desktop-verification', after.id)
  await mkdir(evidence, { recursive: true })
  await writeFile(join(evidence, 'before.png'), screenshots[0])
  await writeFile(join(evidence, 'after.png'), screenshots[1])
  await writeFile(
    join(evidence, 'comparison.json'),
    JSON.stringify(after.data, null, 2),
  )
  console.log('Proof files', evidence)
  await page.getByRole('button', { name: 'Chat with UI Scribe' }).click()
  await expect(
    page.getByRole('heading', { name: 'UI Scribe', exact: true }),
  ).toBeVisible()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Open toolkit').click()
  await expect(page.getByRole('heading', { name: 'Pack toolkit' })).toBeVisible()
  await button('Chat with UI Scribe').click()
  await button('Edit homebase').click()
  await expect(page.getByRole('article', { name: 'Edit Pack' })).toBeVisible()
  await button('Chat with UI Scribe').click()
  await button('Continue with current tools').click()
  await expect(page.getByText('Continue the unfinished assignment using the tools available now. Verify the result.', { exact: true })).toHaveCount(1)
  // Use the ordinary composer and file reader, including the persisted message after reload.
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 80
    const brush = canvas.getContext('2d')!
    brush.fillStyle = '#386ac9'
    brush.fillRect(0, 0, 160, 80)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.getByLabel('Choose chat attachments').setInputFiles([
    { name: 'pattern.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Fixture note.') },
  ])
  await expect(page.getByRole('list', { name: 'Draft attachments' })).toContainText('pattern.png')
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('A caption from the composer.')
  await button('Send').click()
  const bubble = page.locator('article').filter({
    has: page.getByText('A caption from the composer.', { exact: true }),
  }).filter({ has: page.getByRole('button', { name: /notes[.]txt/ }) })
  const checkSent = async () => {
    await expect(bubble.getByRole('img', { name: 'pattern.png' })).toBeVisible()
    await expect(bubble.getByRole('button', { name: /notes[.]txt/ })).toBeVisible()
  }
  await checkSent()
  await page.reload()
  await button('Chat with UI Scribe').click()
  await checkSent()
  await bubble.getByRole('button', { name: /notes[.]txt/ }).click()
  await expect(page.getByRole('dialog', { name: 'Attachment preview' })).toContainText('Fixture note.')
  await call('toolkitAccess', {
    member,
    resource: 'desktop.verify',
    enabled: false,
  })
  await assert.rejects(
    call('toolkitEvidence', { member, id: after.data.screenshot }),
  )
  console.log(
    'PASS matched native captures, sent previews and captions across reload, text file opening, blocker recovery controls, and grant revocation.',
  )
} finally {
  await app.close()
  await rm(base, { recursive: true, force: true })
}
