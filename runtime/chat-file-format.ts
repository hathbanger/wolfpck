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
