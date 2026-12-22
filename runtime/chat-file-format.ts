import { z } from 'zod'
import { scrub } from './credential-redaction.ts'
import { ascii, attachmentType, imageExtension, uploadLimits } from './upload-types.ts'

function decodeBase64(bytes: string) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes, 'base64')
  const decoded = atob(bytes)
  const raw = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) raw[i] = decoded.charCodeAt(i)
  return raw
}

// Inspect the ISO media container without decoding the upload. A filename or an
// ftyp prefix alone cannot distinguish a voice recording from a movie or HEIC.
function matchesClip(raw: Uint8Array, type: string) {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const tag = (at: number) => String.fromCharCode(raw[at], raw[at + 1], raw[at + 2], raw[at + 3])
  const containers = ['moov', 'trak', 'mdia']
  let audio = false, video = false, media = false, brand = ''
  function boxes(start: number, end: number, depth: number): boolean {
    for (let at = start; at < end;) {
      if (end - at < 8) return false
      const name = tag(at + 4)
      const length = view.getUint32(at)
      const data = at + (length === 1 ? 16 : 8)
      if (data > end) return false
      const next = length === 0 ? end : at + (length === 1 ? Number(view.getBigUint64(at + 8)) : length)
      if (next < data || next > end) return false
      if (depth === 0 && name === 'ftyp' && next - data >= 8) brand = tag(data)
      if (depth === 0 && name === 'mdat' && next > data) media = true
      if (name === containers[depth]) {
        if (!boxes(data, next, depth + 1)) return false
      } else if (depth === containers.length && name === 'hdlr' && next - data >= 12) {
        audio ||= tag(data + 8) === 'soun'
        video ||= tag(data + 8) === 'vide'
      }
      at = next
    }
    return true
  }
  if (!boxes(0, raw.length, 0) || !media) return false
  if (type === 'audio/mp4') return audio && !video && /^(M4A |isom|mp4[12])$/.test(brand)
  return video && (type === 'video/quicktime' ? brand === 'qt  ' : /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(brand))
}

export function validateChatFiles(input: unknown) {
  const files = z
    .array(
      z.strictObject({
        name: z.string().max(160),
        bytes: z.base64().max(Math.ceil(uploadLimits.each / 3) * 4),
      }),
    )
    .min(1)
    .max(uploadLimits.count)
    .parse(input)
  let total = 0
  return files.map(({ name, bytes }) => {
    const type = attachmentType(name),
      raw = decodeBase64(bytes)
    total += raw.length
    if (raw.length > uploadLimits.each || total > uploadLimits.total)
      throw Error('Choose up to 5 MB per file and 12 MB per batch.')
    if (type.startsWith('text/') || type === 'application/json') {
      const body = new TextDecoder('utf-8', { fatal: true }).decode(raw)
      if (body.includes('\0')) throw Error('Choose a UTF-8 text file.')
      if (scrub(body) !== body)
        throw Error(
          'This file contains credential-like text. Use a Secrets card.',
        )
    } else if (type.startsWith('audio/') || type.startsWith('video/')) {
      if (!matchesClip(raw, type)) throw Error('The clip contents do not match its extension.')
    } else {
      const extension = imageExtension(raw)
      const valid = type === 'application/pdf'
        ? ascii(raw,0,5) === '%PDF-'
        : extension !== undefined && attachmentType('image.'+extension) === type
      if (!valid) throw Error('The file contents do not match its extension.')
    }
    return { name, type, size: raw.length, raw }
  })
}
