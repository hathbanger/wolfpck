import { _electron } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const profile = mkdtempSync(join(tmpdir(), 'wolfpack-portraits-'))
const bundle = process.env.WOLFPACK_APP
const app = await _electron.launch({
  args: bundle ? [] : [resolve('.')],
  ...(bundle
    ? { executablePath: join(bundle, 'Contents/MacOS/Electron') }
    : {}),
  env: {
    HOME: process.env.HOME!,
    PATH: process.env.PATH!,
    WOLFPACK_TEST_WINDOW: 'hidden',
    WOLFPACK_PROFILE: profile,
    ...(bundle ? {} : { WOLFPACK_NODE: process.execPath }),
  },
})
try {
  const page = await app.firstWindow()
  // Visibility drives the real idle scheduler. Keep this test window off the owner's desktop.
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.showInactive()
  })
  page.setDefaultTimeout(15000)
  await page.emulateMedia({
    reducedMotion: 'no-preference',
    colorScheme: 'light',
  })
  await page.getByRole('heading', { name: 'Start your first Pack' }).waitFor()
  mkdirSync('.proof', { recursive: true })
  await page.screenshot({ path: '.proof/wolves-welcome.png', scale: 'css' })
  await page.getByRole('button', { name: 'Create Pack', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill('Studio')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Create Pack' })
    .click()
  await page.getByRole('heading', { name: 'Chat with DATBOI' }).waitFor()
  const activePack = await page.locator('#pack-toggle').getAttribute('data-pack').then(id=>id!)
  await page.evaluate(
    (pack) =>
      window.wolfpack.command('agent', {
        pack,
        name: 'Echo',
        avatar: 'E',
        role: 'Editor',
        binding: { provider: 'ollama', model: 'llama3.2:3b' },
      }),
    activePack,
  )
  await page.evaluate(
    (pack) =>
      window.wolfpack.command('agent', {
        pack,
        name: 'Ember',
        avatar: 'E',
        role: 'Designer',
        binding: { provider: 'ollama', model: 'local' },
      }),
    activePack,
  )
  await page.getByRole('button', { name: 'Chat with Ember' }).waitFor()
  await page.getByRole('button', { name: 'Chat with Echo' }).waitFor()
  const portraits = await page
    .locator('.rail .wolf-still')
    .evaluateAll(async (images) =>
      Promise.all(
        images.map(async (node) => {
          const image = node as HTMLImageElement
          await image.decode()
          const sample = document.createElement('canvas')
          sample.width = sample.height = 32
          const ctx = sample.getContext('2d')!
          ctx.drawImage(image, 0, 0, 32, 32)
          const { data } = ctx.getImageData(0, 0, 32, 32)
          const coat = 4 * (16 * 32 + 16)
          const eyes = [0, 0]
          let silhouetteMismatch = 0
          for (let y = 0; y < 32; y++) {
            for (let x = 0; x < 32; x++) {
              const i = 4 * (y * 32 + x)
              const mirror = 4 * (y * 32 + 31 - x)
              if (data[i + 3] > 127 !== data[mirror + 3] > 127)
                silhouetteMismatch++
              if (x < 7 || x > 24 || y < 10 || y > 18 || data[i + 3] < 245)
                continue
              const contrast = Math.hypot(
                data[i] - data[coat],
                data[i + 1] - data[coat + 1],
                data[i + 2] - data[coat + 2],
              )
              if (contrast > 110) eyes[x < 16 ? 0 : 1]++
            }
          }
          return { src: image.currentSrc, silhouetteMismatch, eyes }
        }),
      ),
    )
  assert.equal(new Set(portraits.map((p) => p.src)).size, 4)
  for (const p of portraits) {
    assert(p.silhouetteMismatch < 20, 'The resting wolf must face the viewer.')
    assert(
      p.eyes.every((n) => n >= 2),
      'Both eyes must be visible at sidebar size.',
    )
  }
  // Check actual pixels over time, including the silhouette on non-blink gestures.
  const movement = await page.evaluate(async () => {
    const moved = new Set<string>()
    let previous = '',
      previousPixels: Uint8ClampedArray | undefined
    let maxActive = 0
    let changedOutline = false
    const started = performance.now()
    while (
      (moved.size < 4 || !changedOutline) &&
      performance.now() - started < 32000
    ) {
      const live = document.querySelectorAll<HTMLCanvasElement>('.face canvas')
      maxActive = Math.max(maxActive, live.length)
      const c = live[0],
        face = c?.closest<HTMLElement>('.face')
      if (face && c) {
        const pixels = c
          .getContext('2d')!
          .getImageData(0, 0, c.width, c.height).data
        const owner = face.dataset.wolf!
        if (owner === previous && previousPixels?.length === pixels.length) {
          const last = previousPixels
          if (pixels.some((v, i) => v !== last[i])) moved.add(owner)
          if (
            face.dataset.motion !== 'blink' &&
            pixels.some((v, i) => i % 4 === 3 && Math.abs(v - last[i]) > 12)
          )
            changedOutline = true
        }
        previousPixels = pixels
        previous = owner
      } else previous = ''
      await new Promise((done) => setTimeout(done, 45))
    }
    return { count: moved.size, maxActive, changedOutline }
  })
  assert.deepEqual(movement, { count: 4, maxActive: 1, changedOutline: true })
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
  await page.locator('.face[data-motion]').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Chat with Vox' }).hover()
  await page.waitForTimeout(1800)
  assert.equal(await page.locator('.face canvas').count(), 0)
  await page.mouse.move(0, 0)
  await page.screenshot({ path: '.proof/wolves-chat-dark.png', scale: 'css' })
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.screenshot({ path: '.proof/wolves-chat.png', scale: 'css' })
  const data = await page.evaluate(
    (pack) => window.wolfpack.command('snapshot', { pack }),
    activePack,
  )
  assert.equal(data.tasks.length, 0)
  assert.equal(data.outbox.length, 0)
  console.log(
    'PASS four forward-facing wolves each showed two eyes at 32px and moved one at a time. Reduced motion stopped idle and hover gestures. No agent work or messages were created.',
  )
} finally {
  await app.close()
  rmSync(profile, { recursive: true, force: true })
}
