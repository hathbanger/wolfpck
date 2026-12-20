import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { publicBrand, wolfpackBrandMark } from '../runtime/public-brand.ts'

const project = join(import.meta.dirname, '..')
const assets = join(project, 'server', 'share-assets')
const font = 'Wolfpack Preview'
GlobalFonts.registerFromPath(join(assets,'instrument-sans-v1.woff2'),font)
const wolf = await loadImage(Buffer.from(wolfpackBrandMark))
const width = 1200, height = 630
const markCanvas = createCanvas(192,192)
markCanvas.getContext('2d').drawImage(wolf,0,0,192,192)
const markBytes = await markCanvas.encode('png')
for (const version of [3, 4, 5]) writeFileSync(join(assets,`wolfpack-mark-v${version}.png`),markBytes)

function artwork() {
  const canvas = createCanvas(width,height), ctx = canvas.getContext('2d')
  ctx.fillStyle = publicBrand.canvas
  ctx.fillRect(0,0,width,height)
  ctx.drawImage(wolf,760,140,350,350)
  return {canvas,ctx}
}

const {canvas:blank} = artwork()
const artBytes = await blank.encode('jpeg',{quality:94})
for (const version of [2, 3, 4, 5]) writeFileSync(join(assets,`wolfpack-pages-art-v${version}.jpg`),artBytes)

for (const [file,title,description] of [
  ['wolfpack-pages','Pages','Reports, charts and findings from Wolfpack agents.'],
  ['wolfpack-council','Council Watch','Follow your Council’s work as it happens.'],
  ['wolfpack-interview','Seat interview','Build a Council delegate that knows your process.'],
] as const) {
  const {canvas,ctx} = artwork()
  ctx.drawImage(wolf,74,96,60,60)
  ctx.textBaseline = 'top'
  ctx.fillStyle = publicBrand.ink
  ctx.font = `650 38px "${font}", sans-serif`
  ctx.fillText('Wolfpack',148,108)
  ctx.font = `700 68px "${font}", sans-serif`
  ctx.fillText(title,78,221,600)
  ctx.fillStyle = publicBrand.quiet
  ctx.font = `400 32px "${font}", sans-serif`
  const words = description.split(' ')
  let line = '', y = 321
  for (const word of words) {
    const next = line ? line + ' ' + word : word
    if (line && ctx.measureText(next).width > 570) {
      ctx.fillText(line,78,y)
      y += 42
      line = word
    } else {
      line = next
    }
  }
  ctx.fillText(line,78,y)
  const bytes = await canvas.encode('jpeg',{quality:92})
  for (const version of [1, 2, 3, 4, 5]) writeFileSync(join(assets,`${file}-v${version}.jpg`),bytes)
}

const readmeMark = wolfpackBrandMark.replace('viewBox="0 0 64 64"', 'viewBox="-8 -8 80 80"').replace('<path', `<rect x="-8" y="-8" width="80" height="80" rx="8" fill="${publicBrand.canvas}"/><path`)
writeFileSync(join(project,'docs','readme','wolfpack-brand.svg'),readmeMark+'\n')
