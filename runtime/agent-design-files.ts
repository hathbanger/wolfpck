import { z } from 'zod'
import { designFileType, designTextLimit, uploadLimits } from './upload-types.ts'
import { scrub } from './toolkit/contracts.ts'
import type { ChatImage } from './chat-uploads.ts'

export const designFilesInput = z.array(z.strictObject({
  name: z.string().max(160),
  bytes: z.base64().max(Math.ceil(uploadLimits.each / 3) * 4),
})).max(uploadLimits.count).default([])

export function designReferences(input: z.output<typeof designFilesInput>) {
  let bytes = 0
  let textBytes = 0
  const images: ChatImage[] = []
  const references = input.map(({ name, bytes: encoded }) => {
    const type = designFileType(name)
    if (scrub(name) !== name) throw Error('Remove credential-like text from the reference filename.')
    const raw = Buffer.from(encoded, 'base64')
    bytes += raw.length
    if (raw.length > uploadLimits.each || bytes > uploadLimits.total)
      throw Error('Choose up to 5 MB per file and 12 MB per batch.')
    if (type.startsWith('image/')) {
      const valid = type === 'image/png' ? raw.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        : type === 'image/jpeg' ? raw.subarray(0, 3).toString('hex') === 'ffd8ff'
        : raw.toString('ascii', 0, 4) === 'RIFF' && raw.toString('ascii', 8, 12) === 'WEBP'
      if (!valid) throw Error('The file contents do not match its extension: ' + name)
      images.push({ type: 'image', mimeType: type, data: encoded })
      return { name, image: images.length }
    }
    textBytes += raw.length
    if (textBytes > designTextLimit) throw Error('Keep text references at or below 24 KiB total.')
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
    } catch {
      throw Error('Choose a UTF-8 text file: ' + name)
    }
    if (text.includes('\0')) throw Error('Choose a UTF-8 text file: ' + name)
    if (scrub(text) !== text) throw Error('This reference contains credential-like text. Remove it before sending.')
    return { name, text }
  })
  return { images, references }
}
