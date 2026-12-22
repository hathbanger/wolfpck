// Rebuild product icon families from the approved vector and supplied templates.
// Agent portrait artwork is deliberately independent of the product mark.
import { createCanvas, loadImage, Path2D } from '@napi-rs/canvas'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { productMarkPath, productMarkBounds } from '../runtime/product-mark.ts'
import { buildLanding } from '../site/build-landing.mjs'

const root = join(import.meta.dirname, '..')
const mark = new Path2D(productMarkPath)
const backgrounds = '#f8f7f3'
const ink = '#292829'
// Foreground colors sampled from the original icon variants. The separate
// background masters preserve their original lighting and ornament pixels.
const themes = {
  Default: [ink, ink],
  Ember: ['#feca9e', '#fead7c'],
  Evergreen: ['#adebcc', '#8fdebc'],
  Ghost: ['#e1e9ee', '#b6c1cb'],
  Glacier: ['#1a4d73', '#216686'],
  Gold: ['#fde9af', '#fad78c'],
  Midnight: ['#acd2fe', '#c0ddfe'],
  Oat: ['#48372c', '#594536'],
  Plum: ['#e1b2f1', '#ebc1f8'],
  Rose: ['#fedad6', '#fac2d2'],
  Signal: ['#9bf0fb', '#84e0f2'],
  Slate: ['#e6ebef', '#c4d0dc'],
  Ultraviolet: ['#dfc0fe', '#cca4fb'],
}

function drawMark(ctx, x, y, size, fill) {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(size / productMarkBounds.size, size / productMarkBounds.size)
  ctx.translate(-productMarkBounds.x, -productMarkBounds.y)
  ctx.fillStyle = fill
  ctx.fill(mark, 'evenodd')
  ctx.restore()
}

function themedIcon(size, background, colors, extentRatio = .80) {
  const canvas = createCanvas(size, size), ctx = canvas.getContext('2d')
  if (background) ctx.drawImage(background, 0, 0, size, size)
  else {
    ctx.fillStyle = backgrounds
    ctx.fillRect(0, 0, size, size)
  }
  const fill = ctx.createLinearGradient(0, size * 220 / 1024, 0, size * 820 / 1024)
  fill.addColorStop(0, colors[0])
  fill.addColorStop(1, colors[1])
  const extent = size * extentRatio
  drawMark(ctx, (size - extent) / 2, (size - extent) / 2, extent, fill)
  return canvas
}

function dockIcon(size) {
  const canvas = createCanvas(size, size), ctx = canvas.getContext('2d')
  ctx.shadowColor = '#00000038'
  ctx.shadowBlur = size * .033
  ctx.shadowOffsetY = size * .018
  ctx.fillStyle = backgrounds
  ctx.beginPath()
  ctx.roundRect(size * .085, size * .085, size * .83, size * .83, size * .18)
  ctx.fill()
  ctx.shadowColor = 'transparent'
  const extent = size * .68
  drawMark(ctx, (size - extent) / 2, (size - extent) / 2, extent, ink)
  return canvas
}

function maskableIcon(size) {
  const canvas = createCanvas(size, size), ctx = canvas.getContext('2d')
  ctx.fillStyle = backgrounds; ctx.fillRect(0, 0, size, size)
  const extent = size * .69 // Keep the entire mark inside the PWA mask-safe circle.
  drawMark(ctx, (size - extent) / 2, (size - extent) / 2, extent, ink)
  return canvas
}

function png(relative, canvas) {
  writeFileSync(join(root, relative), canvas.toBuffer('image/png'))
}

for (const [name, colors] of Object.entries(themes)) {
  const isDefault = name === 'Default'
  const prefix = 'ios/App/Assets.xcassets/AppIcon' + (isDefault ? '' : '-' + name)
  const background = await loadImage(join(root, `brand/ios-backgrounds/${name}.png`))
  // Match the original larger default icon and smaller alternate icon footprints.
  const icon = themedIcon(1024, background, colors, isDefault ? .84 : .74)
  png(`${prefix}.appiconset/${isDefault ? 'Wolfpack' : 'Icon'}.png`, icon)
  const preview = createCanvas(192, 192)
  preview.getContext('2d').drawImage(icon, 0, 0, 192, 192)
  png(`${prefix}Preview.imageset/Preview.png`, preview)
}

for (const scale of ['', '@2x']) {
  for (const directory of ['desktop/tray', 'macos/WolfpackServer/Resources']) {
    copyFileSync(join(root, `brand/wolfpackTemplate${scale}.png`), join(root, directory, `wolfpackTrayTemplate${scale}.png`))
  }
}
copyFileSync(join(root, 'brand/wolfpack-product-master.png'), join(root, 'ios/WolfpackUI/Sources/WolfpackUI/Resources/Brand.xcassets/ProductMark.imageset/ProductMark.png'))
for (const size of [192, 512]) png(`public/icons/wolfpack-${size}.png`, dockIcon(size))
png('public/icons/wolfpack-maskable-512.png', maskableIcon(512))
png('public/icons/apple-touch-icon.png', themedIcon(180, null, [ink, ink]))

const work = mkdtempSync(join(tmpdir(), 'wolfpack-product-assets-'))
try {
  if (process.platform !== 'darwin') throw Error('Run the icon generator on macOS to encode the desktop .icns.')
  const iconset = join(work, 'Wolfpack.iconset')
  mkdirSync(iconset)
  for (const logical of [16, 32, 128, 256, 512]) {
    for (const retina of [false, true]) {
      const name = `icon_${logical}x${logical}${retina ? '@2x' : ''}.png`
      writeFileSync(join(iconset, name), dockIcon(logical * (retina ? 2 : 1)).toBuffer('image/png'))
    }
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', join(root, 'desktop/Wolfpack.icns')])
  copyFileSync(join(root, 'desktop/Wolfpack.icns'), join(root, 'macos/WolfpackServer/Resources/Wolfpack.icns'))
  const publicSite = join(work, 'site')
  buildLanding(publicSite)
  for (const file of ['favicon.svg', 'apple-touch-icon.png', 'og.jpg']) {
    copyFileSync(join(publicSite, file), join(root, 'site/public', file))
  }
} finally { rmSync(work, { recursive: true, force: true }) }
