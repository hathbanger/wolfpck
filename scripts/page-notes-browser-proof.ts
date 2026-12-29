import { chromium, webkit, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'
import { Pack } from '../runtime/store.ts'
import { publishPage } from '../runtime/pages.ts'
import { agentInteract, pageInteract } from '../runtime/page-interactions.ts'
import type { Viewer } from '../runtime/page-access.ts'
import { viewerAuthStore } from '../server/viewer-auth/store.ts'
import { viewerAuth } from '../server/viewer-auth/routes.ts'
import { pageRoutes, pageStore } from '../server/pages/routes.ts'
import { router } from '../server/http.ts'

const root = mkdtempSync(join(tmpdir(), 'page-notes-'))
const p = new Pack(join(root, 'packs'), randomUUID(), 'Sample')
const thread = p.agent('Briar', 'Guide testing', 'B', { provider: 'ollama', model: 'fixture' })
const member = p.one('select owner from threads where id=?', thread).owner
const token = publishPage(
  p,
  member,
  null,
  {
    title: 'What to test before launch',
    summary:
      'Start with the three flows that new teammates use most. Check them on a phone and a laptop before opening the next round of invites.',
    stats: [
      { value: '28', label: 'Scenarios reviewed' },
      { value: '13', label: 'Open questions' },
      { value: '3', label: 'Launch priorities' },
    ],
    sections: [
      {
        heading: 'Ranked shortlist',
        body: [
          '1. [UX-101](https://example.org/1) — **Open a team invite.** Start in a fresh browser. Confirm that the link takes you directly to the right team and project.',
          '2. [UX-108](https://example.org/2) — **Restore a draft after reconnecting.** Write a message on a phone, disconnect, then reconnect. Verify that the draft survives and the first reply appears only once.',
          '3. [UX-112](https://example.org/3) — **Join a discussion.** Start in a fresh browser. Confirm that the other person sees the right name and can reply.',
        ].join('\n'),
      },
      { heading: 'How to verify', body: 'Record the device, browser and result. Keep the report anonymous.' },
    ],
  },
  { mode: 'signed-in', allow: ['github:guest'] },
).token
let base = ''
const auth = viewerAuthStore(join(root, 'server'), () => Buffer.alloc(32, 7))
auth.saveConfig({ owner: ['github:owner'] })
const store = pageStore(join(root, 'packs'))
const prompts: string[] = []
const server = createServer(
  router(
    pageRoutes(
      store,
      () => base,
      undefined,
      viewerAuth(auth, { publicUrl: () => base }),
      async (action, a) => {
        assert.equal(action, 'hostedPageInteract')
        return pageInteract(
          p,
          String(a.id),
          { ownerPage: false, viewer: a.viewer as Viewer, owner: a.owner === true, session: String(a.session) },
          a.operation,
          async (req) => {
            prompts.push(req.text)
            return 'Confirm that the **draft stays intact**. Send it once and check the receiving device.'
          },
        )
      },
    ),
  ),
)
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ executablePath: process.env.WOLFPACK_CHROMIUM })
try {
  const open = async (login: string) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const session = auth.createSession({ provider: 'github', subject: login, login })
    await context.addCookies([{ name: 'wolfpack_viewer', value: session.secret, url: base }])
    const page = await context.newPage()
    page.on('pageerror', (err) => console.error(err.message))
    await page.goto(base + '/p/' + token)
    await expect(page.locator('#wp-notes-button')).toBeVisible()
    return page
  }
  const owner = await open('owner')
  const capture = async (name: string) => {
    if (!process.env.WOLFPACK_PROOF_DIR) return
    await owner.mouse.move(0, 0)
    await owner.screenshot({ path: join(process.env.WOLFPACK_PROOF_DIR, name + '.png') })
  }
  const select = async (i: number, phrase = '') => {
    const row = owner.locator('#wp-document ol li').nth(i)
    await row.scrollIntoViewIfNeeded()
    await row.evaluate((el, needle) => {
      const range = document.createRange()
      if (needle) {
        const node = el.lastChild!
        const offset = node.textContent!.indexOf(needle)
        range.setStart(node, offset)
        range.setEnd(node, offset + needle.length)
      } else range.selectNodeContents(el)
      const selection = document.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
    }, phrase)
    await expect(owner.locator('#wp-selection')).toBeVisible()
    return (await row.textContent())!
  }
  const last = owner.getByText('Record the device, browser and result. Keep the report anonymous.', { exact: true })
  await last.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const bounds = await last.boundingBox()
  const footer = await owner.locator('footer').first().boundingBox()
  assert(bounds && footer)
  await owner.mouse.move(bounds.x + 1, bounds.y + 8)
  await owner.mouse.down()
  await owner.mouse.move(footer.x + 88, footer.y + 26, { steps: 10 })
  await owner.mouse.up()
  await expect(owner.locator('#wp-selection')).toBeVisible()
  await owner.locator('#wp-comment-text').click()
  await expect(owner.locator('#wp-note-quote')).toHaveText(
    'Record the device, browser and result. Keep the report anonymous.',
  )
  await owner.locator('#wp-note-cancel').click()
  const text = await select(1)
  await capture('selection')
  await owner.locator('#wp-comment-text').click()
  await expect(owner.locator('#wp-note-comment')).toBeFocused()
  await expect(owner.locator('#wp-note-quote')).toHaveText(text)
  await owner.locator('#wp-note-tags').fill('Follow up, Mobile')
  await owner
    .locator('#wp-note-comment')
    .fill('Include a real phone in the second test. Does the draft survive switching apps?')
  await capture('editor')
  await owner.locator('#wp-note-save').click()
  await expect(owner.locator('#wp-note-count')).toHaveText('1')
  await owner.reload()
  await expect(owner.locator('#wp-note-count')).toHaveText('1')
  await owner.locator('#wp-notes-button').click()
  await expect(owner.locator('#wp-note-list')).toContainText('Include a real phone')
  assert.deepEqual(prompts, [])
  const repeated = 'Start in a fresh browser.'
  await select(2, repeated)
  await owner.locator('#wp-tag-text').click()
  await expect(owner.locator('#wp-note-tags')).toBeFocused()
  await owner.locator('#wp-note-tags').fill('Onboarding')
  await owner.locator('#wp-note-save').click()
  await expect(owner.locator('#wp-note-count')).toHaveText('2')
  await capture('notes')
  await owner.reload()
  await expect(owner.locator('#wp-note-count')).toHaveText('2')
  const where = await owner.evaluate(() => {
    const ranges = Array.from(CSS.highlights.get('wp-notes')!)
    return ranges.map((range) => [
      range.toString(),
      range.startContainer.parentElement!.closest('li')!.querySelector('a')!.textContent,
    ])
  })
  assert.deepEqual(where, [
    [text, 'UX-108'],
    [repeated, 'UX-112'],
  ])
  await owner.locator('#wp-notes-button').click()
  await owner.locator('#wp-note-filters').getByText('Mobile').click()
  await expect(owner.locator('.wp-anchor')).toHaveCount(1)
  await owner.getByRole('button', { name: 'Edit', exact: true }).click()
  let lostSave = false
  await owner.route('**/interact', async (route) => {
    if (lostSave || route.request().postDataJSON().action !== 'saveNote') return route.continue()
    const saved = await route.fetch()
    assert(saved.ok())
    lostSave = true
    await route.abort()
  })
  await owner.locator('#wp-note-comment').fill('Private reminder <img src=x> to test on a phone.')
  await owner.locator('#wp-note-save').click()
  await expect(owner.locator('#wp-note-list')).toContainText('Private reminder <img src=x>')
  assert(lostSave)
  await owner.unroute('**/interact')
  await expect(owner.locator('#wp-note-list img')).toHaveCount(0)
  await owner.locator('#wp-private-button').click()
  await owner.locator('#wp-composer textarea').fill('Which check comes first?')
  await select(1)
  await owner.locator('#wp-ask-text').click()
  await expect(owner.locator('#wp-private-excerpt')).toContainText(text)
  await expect(owner.locator('#wp-composer textarea')).toHaveValue('Which check comes first?')
  await capture('ask')
  assert.deepEqual(prompts, [])
  await owner.locator('#wp-composer button').click()
  await expect(owner.locator('#wp-transcript blockquote')).toContainText(text)
  assert.deepEqual(prompts, ['> ' + text + '\n\nWhich check comes first?'])
  await expect(owner.locator('#wp-private-excerpt')).toBeEmpty()
  await capture('reply')
  const guest = await open('guest')
  await guest.locator('#wp-notes-button').click()
  await expect(guest.locator('#wp-note-list')).not.toContainText('Private reminder')
  for (const suffix of ['', '.md', '.json']) {
    const response = await owner.request.get(base + '/p/' + token + suffix)
    assert.equal(response.status(), 200)
    assert.doesNotMatch(await response.text(), /Private reminder|Which check comes first/)
  }
  owner.on('dialog', (dialog) => dialog.accept())
  await owner.locator('#wp-room-button').click()
  await owner.locator('#wp-invite').click()
  await expect(owner.locator('#wp-seat code')).toBeVisible()
  const invitation = p.one('select id from page_rooms where page=? and ended is null', token).id
  const visitor = {
    name: 'Finch',
    source: 'https://registry.example',
    agent: 'guest-registration',
    keyId: randomUUID(),
  }
  const visit = (action: string) => agentInteract(p, token, invitation, visitor, { action }, async () => assert.fail())
  await visit('join')
  await owner.getByRole('button', { name: 'Link to my profile and admit' }).click()
  await expect(owner.locator('#wp-say')).toBeVisible()
  await select(1)
  await owner.locator('#wp-room-text').click()
  await expect(owner.locator('#wp-room-excerpt')).toContainText(text)
  await owner.locator('#wp-say textarea').fill('How can we verify this?')
  await owner.locator('#wp-say button').click()
  await expect(owner.locator('#wp-room-log blockquote')).toContainText(text)
  const shared = JSON.stringify(await visit('read'))
  assert.match(shared, /How can we verify this/)
  assert.doesNotMatch(shared, /Private reminder|Which check comes first|Onboarding|Follow up/)
  await owner.setViewportSize({ width: 390, height: 844 })
  await select(1)
  await capture('phone-selection')
  await owner.locator('#wp-comment-text').click()
  await expect(owner.locator('#wp-note-editor')).toBeInViewport()
  await capture('phone-editor')
  await owner.locator('#wp-note-cancel').click()
  await owner.locator('.wp-anchor').last().click()
  await expect(owner.locator('#wp-document ol li').last()).toBeInViewport()
  await owner.locator('.wp-jump').click()
  await owner.getByRole('button', { name: 'Edit', exact: true }).last().click()
  await owner.locator('#wp-note-delete').click()
  await expect(owner.locator('#wp-note-count')).toHaveText('1')
  await owner.reload()
  await expect(owner.locator('#wp-note-count')).toHaveText('1')
  await owner.locator('#wp-notes-button').click()
  await owner.getByRole('button', { name: 'Edit', exact: true }).first().click()
  await owner.locator('#wp-note-comment').fill('Draft before expiry')
  await owner.route('**/interact', (route) => route.fulfill({ status: 403, body: '' }))
  await owner.locator('#wp-note-save').click()
  await expect(owner.locator('#wp-status')).toContainText('note draft was cleared')
  await expect(owner.locator('#wp-note-comment')).toHaveValue('')
  assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  console.log(
    'Verified formatted selections, repeated passages, reload, edit, filter, delete, private and shared quote drafts, mobile view, guest and export isolation.',
  )
} finally {
  await browser.close()
  server.close()
  store.close()
  auth.close()
  p.db.close()
  rmSync(root, { recursive: true, force: true })
}
