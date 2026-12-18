import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SKRSContext2D } from '@napi-rs/canvas'
import type { PageBody } from '../../runtime/page-schema.ts'
import { previewText } from '../share-metadata.ts'

const width = 1200, height = 630, column = 540
const assets = join(import.meta.dirname,'..','share-assets')
const font = 'Wolfpack Preview'
const renders = new Map<string,Promise<Buffer>>()

export const defaultPagePreview = {
  title:'Published Page', description:'Reports, charts, and findings from Wolfpack agents.',
}

export function pagePreview(page: Pick<PageBody,'title' | 'summary' | 'preview'>) {
  const copy = page.preview
  return {
    title:previewText(copy?.title ?? page.title,64),
    description:previewText(copy?.description ?? page.summary,120),
  }
}

export const pageCardPath = (token: string) => '/p/'+token+'/card-v2.jpg'

async function loadArtwork() {
  const {createCanvas,GlobalFonts,loadImage} = await import('@napi-rs/canvas')
  const fontPath = fileURLToPath(import.meta.resolve('@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2'))
  GlobalFonts.registerFromPath(fontPath,font)
  const project = join(import.meta.dirname,'..','..')
  const sourceIcon = join(project,'public','icons','wolfpack-192.png')
  const [background,icon] = await Promise.all([
    loadImage(join(assets,'wolfpack-pages-art-v2.jpg')),
    loadImage(existsSync(sourceIcon) ? sourceIcon : join(project,'dist','icons','wolfpack-192.png')),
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
  ctx.drawImage(background,0,0,width,height)
  ctx.drawImage(icon,72,102,73,73)
  ctx.fillStyle = '#f7f8ff'
  ctx.textBaseline = 'top'
  ctx.font = `650 38px "${font}", sans-serif`
  ctx.fillText('Wolfpack',154,119)
  const end = drawCopy(ctx,copy.title,215,72,50,2,700)
  ctx.fillStyle = '#c6d3f0'
  drawCopy(ctx,copy.description,end+22,32,28,3,400)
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
