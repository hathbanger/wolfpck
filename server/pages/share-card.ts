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

type PreviewPage=Pick<PageBody,'title'|'summary'|'preview'|'plan'|'poll'|'release'|'confidential'> & {access?:{mode:string}}
export function sealed(page:PreviewPage) {
  // Existing signed-in Pages have never opted in to public previews.
  return page.confidential ?? (!!page.plan || !!page.release || page.access?.mode==='signed-in')
}

export function pagePreview(page: PreviewPage) {
  if (sealed(page)) return {title:'Private page',description:'Shared by invitation.',sealed:true}
  const copy = page.preview
  return {
    title:previewText(copy?.title ?? page.title,64),
    description:previewText(copy?.description ?? page.summary,120),
  }
}

export const pageCardPath = (token:string,secret=false)=>'/p/'+token+(secret?'/card-v7-sealed.jpg':'/card-v6.jpg')

export function pageTags(page:PreviewPage & {token:string;published:number},url:string) {
  const copy=pagePreview(page)
  return `<title>${escapeHtml(copy.title)} · Wolfpack</title>`+shareMetadata({surface:'pages',...copy,
    base:url,canonical:url,...(!copy.sealed && {published:new Date(page.published).toISOString()}),
    imagePath:pageCardPath(page.token,copy.sealed),imageAlt:copy.sealed?'Private Wolfpack page, shared by invitation':copy.title+' — '+copy.description})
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
    const middle=width/2
    ctx.fillStyle='#121315'
    ctx.fillRect(0,0,width,height)
    const glow=ctx.createRadialGradient(middle,250,0,middle,250,620)
    glow.addColorStop(0,'#25262a')
    glow.addColorStop(1,'rgba(18,19,21,0)')
    ctx.fillStyle=glow
    ctx.fillRect(0,0,width,height)
    const mark=createCanvas(256,256), ink=mark.getContext('2d')
    ink.drawImage(icon,0,0,256,256)
    ink.globalCompositeOperation='source-in'
    ink.fillStyle='#e9e2d3'
    ink.fillRect(0,0,256,256)
    ctx.drawImage(mark,middle-62,136,124,124)
    ctx.textAlign='center'
    ctx.fillStyle='#f3eee3'
    ctx.font=`500 68px "${font}", sans-serif`
    ctx.fillText('Private page',middle,364)
    ctx.fillStyle='#4a4a4d'
    ctx.fillRect(middle-28,404,56,2)
    ctx.fillStyle='#a19d94'
    ctx.font=`400 30px "${font}", sans-serif`
    ctx.fillText('Shared by invitation',middle,462)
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
