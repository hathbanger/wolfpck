import { cpSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCanvas, GlobalFonts, Path2D } from '@napi-rs/canvas'
import { publicBrand } from '../runtime/public-brand.ts'
import { warlordPath, warlordPaths, warlordTransform, warlordPathElement } from '../runtime/warlord-mark.ts'

const site = new URL('./', import.meta.url)
const require = createRequire(import.meta.url)
const canvasColor = '#f8fcff'
const ink = '#1a2536'
const quiet = '#3b4f68'
const coat = publicBrand.mark
const fontFile = require.resolve('@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2')
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
const mark = `${svg}${warlordPathElement(coat)}</svg>`
const shape = (path, fill) => `<path fill="${fill}" d="${path}" transform="${warlordTransform}"/>`
// The mask animates the actual cutouts. Its resting state is the supplied even-odd mark.
const cutouts = `<mask id="wolf-cutouts" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><rect width="64" height="64" fill="white"/><g class="wolf-eyes">${shape(warlordPaths[1], 'black')}${shape(warlordPaths[2], 'black')}</g>${shape(warlordPaths[3], 'black')}</mask>`

// Keep the exact same paths in the hero. All motion is internal to the SVG
// so the asset still works in an ordinary image element, without JavaScript.
const animatedMark = `${svg}<style>
@media (prefers-reduced-motion: no-preference) {
  .wolf-head {
    transform-origin: 32px 32px;
    animation: wolf-attention 12s ease-in-out infinite;
  }
  .wolf-eyes {
    transform-origin: 32px 32px;
    animation: wolf-blink 12s ease-in-out infinite;
  }
  @keyframes wolf-attention {
    0%, 12%, 42%, 62%, 100% { transform: none; }
    26% { transform: translateY(-.45px) rotate(-1.4deg); }
    77% { transform: rotate(1.1deg); }
  }
  @keyframes wolf-blink {
    0%, 18%, 20.4%, 71%, 73.4%, 100% { transform: scaleY(1); }
    19.2%, 72.2% { transform: scaleY(.07); }
  }

  /* The homepage scheduler selects exactly one expression at a time. */
  .wolf-random .wolf-head, .wolf-random .wolf-eyes { animation: none; }
  .wolf-random[data-expression="blink"] .wolf-eyes { animation: wolf-single-blink 390ms ease-in-out; }
  .wolf-random[data-expression="attention"] .wolf-head { animation: wolf-listen 1800ms ease-in-out; }
  .wolf-random[data-expression="double-blink"] .wolf-eyes { animation: wolf-double-blink 780ms ease-in-out; }
  .wolf-random[data-expression="curious"] .wolf-head { animation: wolf-curious 2100ms ease-in-out; }
  .wolf-random[data-expression="curious"] .wolf-eyes { animation: wolf-curious-eyes 2100ms ease-in-out; }
  .wolf-random[data-expression="squint"] .wolf-head { animation: wolf-squint-head 1600ms ease-in-out; }
  .wolf-random[data-expression="squint"] .wolf-eyes { animation: wolf-squint 1600ms ease-in-out; }
  .wolf-random[data-expression="alert"] .wolf-head { animation: wolf-alert 1400ms ease-in-out; }
  .wolf-random[data-expression="alert"] .wolf-eyes { animation: wolf-alert-eyes 1400ms ease-in-out; }

  @keyframes wolf-single-blink {
    0%, 100% { transform: scaleY(1); }
    42% { transform: scaleY(.07); }
  }
  @keyframes wolf-listen {
    0%, 100% { transform: none; }
    38%, 67% { transform: translateY(-.45px) rotate(-1.6deg); }
  }
  @keyframes wolf-double-blink {
    0%, 48%, 100% { transform: scaleY(1); }
    20%, 72% { transform: scaleY(.07); }
  }
  @keyframes wolf-curious {
    0%, 100% { transform: none; }
    28%, 68% { transform: rotate(4deg); }
  }
  @keyframes wolf-curious-eyes {
    0%, 100% { transform: none; }
    28%, 68% { transform: scaleY(1.22); }
  }
  @keyframes wolf-squint-head {
    0%, 100% { transform: none; }
    32%, 66% { transform: translateY(.35px) scale(1.015); }
  }
  @keyframes wolf-squint {
    0%, 100% { transform: none; }
    32%, 66% { transform: scaleY(.46); }
  }
  @keyframes wolf-alert {
    0%, 100% { transform: none; }
    22% { transform: translateY(-1.15px) scale(1.015); }
    58% { transform: translateY(-.35px); }
  }
  @keyframes wolf-alert-eyes {
    0%, 100% { transform: none; }
    22%, 58% { transform: scaleY(1.25); }
  }
}
</style><defs>${cutouts}</defs><g class="wolf-head"><g mask="url(#wolf-cutouts)">${shape(warlordPaths[0], coat)}</g></g></svg>`

function drawMark(ctx, x, y, size) {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(size / 554, size / 554)
  ctx.translate(-600, -96)
  ctx.fillStyle = coat
  ctx.fill(new Path2D(warlordPath), 'evenodd')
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
