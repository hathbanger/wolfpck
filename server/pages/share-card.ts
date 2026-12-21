import { join } from 'node:path'
import type { SKRSContext2D } from '@napi-rs/canvas'
import type { PageBody } from '../../runtime/page-schema.ts'
import { escapeHtml,previewText,shareMetadata } from '../share-metadata.ts'
import { publicBrand } from '../../runtime/public-brand.ts'

const width = 1200, height = 630, column = 540
const assets = join(import.meta.dirname,'..','share-assets')
const font = 'Wolfpack Preview'
const renders = new Map<string,Promise<Buffer>>()

export const defaultPagePreview = {
  title:'Published Page', description:'Reports, charts, and findings from Wolfpack agents.',
}

type PreviewPage=Pick<PageBody,'title'|'summary'|'preview'|'plan'|'poll'|'confidential'> & {access?:{mode:string}}
export function sealed(page:PreviewPage) {
  // Existing signed-in Pages have never opted in to public previews.
  return page.confidential ?? (!!page.plan || page.access?.mode==='signed-in')
}

export function pagePreview(page: PreviewPage) {
  if (sealed(page)) return {title:'CONFIDENTIAL · Wolfpack',description:'Sealed for the intended reader. Contents withheld from link previews.',sealed:true}
  const copy = page.preview
  return {
    title:previewText(copy?.title ?? page.title,64),
    description:previewText(copy?.description ?? page.summary,120),
  }
}

export const pageCardPath = (token:string,secret=false)=>'/p/'+token+(secret?'/card-v6-sealed.jpg':'/card-v6.jpg')

export function pageTags(page:PreviewPage & {token:string;published:number},url:string) {
  const copy=pagePreview(page)
  return `<title>${escapeHtml(copy.title)} · Wolfpack</title>`+shareMetadata({surface:'pages',...copy,
    base:url,canonical:url,...(!copy.sealed && {published:new Date(page.published).toISOString()}),
    imagePath:pageCardPath(page.token,copy.sealed),imageAlt:copy.sealed?'Confidential Wolfpack document with a red seal':copy.title+' — '+copy.description})
}

async function loadArtwork() {
  const {createCanvas,GlobalFonts,loadImage} = await import('@napi-rs/canvas')
  const fontPath = join(assets,'instrument-sans-v1.woff2')
  GlobalFonts.registerFromPath(fontPath,font)
  const [background,icon] = await Promise.all([
    loadImage(join(assets,'wolfpack-pages-art-v5.jpg')),
    loadImage(join(assets,'wolfpack-mark-v5.png')),
  ])
  return {createCanvas,background,icon}
}

let artwork: ReturnType<typeof loadArtwork> | undefined

function wrap(ctx: SKRSContext2D, text: string) {
  const lines: string[] = []
  for (const word of text.split(' ')) {
    const last = lines.at(-1)
    if (last && ctx.measureText(last+' '+word).width <= column) lines[lines.length-1] = last+' '+word
    else lines.push(word)
  }
  return lines
}

function drawCopy(ctx: SKRSContext2D, value: string, y: number, size: number, smallest: number, lineLimit: number, weight: number) {
  ctx.font = `${weight} ${size}px "${font}", sans-serif`
  let lines = wrap(ctx,value)
  while (lines.length > lineLimit && size > smallest) {
    size -= 2
    ctx.font = `${weight} ${size}px "${font}", sans-serif`
    lines = wrap(ctx,value)
  }
  if (lines.length > lineLimit) {
    const last = Array.from(lines.slice(lineLimit-1).join(' '))
    while (last.length && ctx.measureText(last.join('').trimEnd()+'…').width > column) last.pop()
    lines = [...lines.slice(0,lineLimit-1),last.join('').trimEnd()+'…']
  }
  const step = size*1.09
  for (const [i,line] of lines.entries()) ctx.fillText(line,78,y+i*step,column)
  return y+lines.length*step
}

export async function renderPageCard(copy: typeof defaultPagePreview) {
  artwork ??= loadArtwork().catch(error => { artwork = undefined; throw error })
  const {createCanvas,background,icon} = await artwork
  const canvas = createCanvas(width,height), ctx = canvas.getContext('2d')
  if ('sealed' in copy && copy.sealed) {
    const shade=ctx.createLinearGradient(0,0,width,height)
    shade.addColorStop(0,'#1c2028')
    shade.addColorStop(1,'#08090e')
    ctx.fillStyle=shade
    ctx.fillRect(0,0,width,height)
    ctx.strokeStyle='#4b4c54'
    ctx.lineWidth=2
    ctx.strokeRect(32,32,width-64,height-64)
    ctx.fillStyle='#efe8d8'
    ctx.fillRect(80,76,53,53)
    ctx.drawImage(icon,85,81,43,43)
    ctx.font=`650 32px "${font}", sans-serif`
    ctx.fillText('Wolfpack',147,115)
    ctx.fillStyle='#a8a9b0'
    ctx.font='23px monospace'
    ctx.fillText('LIMITED DISTRIBUTION',826,112)
    ctx.save()
    ctx.translate(598,283)
    ctx.rotate(-0.055)
    ctx.strokeStyle=ctx.fillStyle='#ff594f'
    ctx.lineWidth=6
    ctx.strokeRect(-507,-96,1014,192)
    ctx.lineWidth=2
    ctx.strokeRect(-495,-84,990,168)
    ctx.textAlign='center'
    ctx.textBaseline='middle'
    ctx.font=`750 126px "${font}", sans-serif`
    ctx.fillText('CONFIDENTIAL',0,-2,936)
    ctx.restore()
    ctx.fillStyle='#494b54'
    for (const [x,y,w] of [[82,456,424],[522,456,187],[82,492,232],[329,492,307]]) ctx.fillRect(x,y,w,23)
    ctx.fillStyle='#efe8d8'
    ctx.font=`550 27px "${font}", sans-serif`
    ctx.fillText('For the intended reader',809,506,305)
    return canvas.encode('jpeg',{quality:92})
  }
  ctx.drawImage(background,0,0,width,height)
  ctx.drawImage(icon,72,97,64,64)
  ctx.fillStyle = publicBrand.ink
  ctx.textBaseline = 'top'
  ctx.font = `650 38px "${font}", sans-serif`
  ctx.fillText('Wolfpack',148,108)
  const end = drawCopy(ctx,copy.title,199,66,42,3,700)
  ctx.fillStyle = publicBrand.quiet
  drawCopy(ctx,copy.description,end+22,32,24,4,400)
  return canvas.encode('jpeg',{quality:90})
}

export function pageCard(copy: typeof defaultPagePreview) {
  const key = JSON.stringify(copy)
  const existing = renders.get(key)
  if (existing) return existing
  const drawing = renderPageCard(copy).catch(error => { renders.delete(key); throw error })
  if (renders.size >= 24) renders.delete(renders.keys().next().value!)
  renders.set(key,drawing)
  return drawing
}
