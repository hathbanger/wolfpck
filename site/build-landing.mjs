import { cpSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCanvas, GlobalFonts, Path2D } from '@napi-rs/canvas'
import { publicBrand } from '../runtime/public-brand.ts'
import { productMarkPath, productMarkBounds, productMarkPathElement } from '../runtime/product-mark.ts'
import { animatedProductMark } from './product-motion.mjs'

const site = new URL('./', import.meta.url)
const require = createRequire(import.meta.url)
const canvasColor = '#f8fcff'
const ink = '#1a2536'
const quiet = '#3b4f68'
const coat = publicBrand.mark
const fontFile = require.resolve('@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2')
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
const mark = `${svg}${productMarkPathElement(coat)}</svg>`
const animatedMark = animatedProductMark(svg, coat)

function drawMark(ctx, x, y, size) {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(size / productMarkBounds.size, size / productMarkBounds.size)
  ctx.translate(-productMarkBounds.x, -productMarkBounds.y)
  ctx.fillStyle = coat
  ctx.fill(new Path2D(productMarkPath), 'evenodd')
  ctx.restore()
}

function buildBrandImages(output) {
  writeFileSync(join(output, 'favicon.svg'), mark)
  writeFileSync(join(output, 'wolf.svg'), animatedMark)
  const touch = createCanvas(180, 180)
  const icon = touch.getContext('2d')
  icon.fillStyle = canvasColor
  icon.fillRect(0, 0, 180, 180)
  drawMark(icon, 22, 22, 136)
  writeFileSync(join(output, 'apple-touch-icon.png'), touch.toBuffer('image/png'))

  GlobalFonts.registerFromPath(fontFile, 'Wolfpack Brand')
  const social = createCanvas(1200, 630)
  const ctx = social.getContext('2d')
  ctx.fillStyle = canvasColor
  ctx.fillRect(0, 0, 1200, 630)
  drawMark(ctx, 507, 78, 186)
  ctx.textAlign = 'center'
  ctx.fillStyle = ink
  ctx.font = '700 96px "Wolfpack Brand", sans-serif'
  ctx.fillText('Wolfpack', 600, 378)
  ctx.fillStyle = quiet
  ctx.font = '400 34px "Wolfpack Brand", sans-serif'
  ctx.fillText('Your agent team, built around your work.', 600, 442)
  writeFileSync(join(output, 'og.png'), social.toBuffer('image/png'))
  writeFileSync(join(output, 'og.jpg'), social.toBuffer('image/jpeg', 92))
}

export function buildLanding(output) {
  const template = readFileSync(new URL('landing.html', site), 'utf8')
  // Keep the existing Cloudflare analytics property with the brand homepage.
  const legacy = readFileSync(new URL('public/index.html', site), 'utf8')
  const beacon = legacy.match(/<script defer src="https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js"[^>]+><\/script>/)?.[0]
  if (!beacon) throw new Error('Missing landing analytics beacon')
  mkdirSync(output, { recursive: true })
  cpSync(new URL('public/', site), output, { recursive: true, filter: source => source !== fileURLToPath(new URL('public/index.html', site)) })
  const hero = animatedMark.replace(svg, svg.replace('>', ' class="landing-mark" width="176" height="176" aria-hidden="true" focusable="false" data-wolf>'))
  if (!template.includes('<!-- wolfpack-hero -->')) throw new Error('Missing wolf hero slot')
  writeFileSync(join(output, 'index.html'), template.replace('<!-- wolfpack-hero -->', hero).replace('</body>', `  ${beacon}\n  </body>`))
  copyFileSync(fontFile, join(output, 'instrument-sans.woff2'))
  buildBrandImages(output)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const output = fileURLToPath(new URL('dist/', site))
  rmSync(output, { recursive: true, force: true })
  buildLanding(output)
}
