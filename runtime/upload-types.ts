export const attachmentTypes: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  yaml: 'text/plain',
  yml: 'text/plain',
  ts: 'text/plain',
  tsx: 'text/plain',
  js: 'text/plain',
  jsx: 'text/plain',
  css: 'text/plain',
  py: 'text/plain',
  rs: 'text/plain',
  go: 'text/plain',
}
export function ascii(bytes: Uint8Array, from: number, to: number) {
  return Array.from(bytes.subarray(from,to), byte => String.fromCharCode(byte & 0x7f)).join('')
}

export function imageExtension(bytes: Uint8Array) {
  const startsWith = (signature: number[]) =>
    bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte)
  if (startsWith([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])) return 'png'
  if (startsWith([0xff,0xd8,0xff])) return 'jpg'
  if (/^GIF8[79]a/.test(ascii(bytes,0,6))) return 'gif'
  if (ascii(bytes,0,4)==='RIFF' && ascii(bytes,8,12)==='WEBP') return 'webp'
}

export const uploadLimits = {
  count: 8,
  each: 5 * 1024 * 1024,
  total: 12 * 1024 * 1024,
}
export const designTextLimit = 24 * 1024

export function designFileType(name: string) {
  const type = attachmentType(name)
  if (type === 'application/pdf' || type === 'image/gif' || type.startsWith('audio/') || type.startsWith('video/'))
    throw Error('Choose PNG, JPEG, WebP, or UTF-8 text references for the builder.')
  return type
}

export function attachmentType(name: string) {
  if (
    name.startsWith('.') ||
    /(?:^|[._-])(?:credentials?|secrets?|tokens?|private-key|auth)(?:[._-]|$)/i.test(
      name,
    )
  )
    throw Error('Use a Secrets card for credential files.')
  if (
    !name ||
    name.length > 160 ||
    /[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)
  )
    throw Error('Choose a file with a plain filename.')
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  const type =
    name.includes('.') &&
    Object.hasOwn(attachmentTypes, extension) &&
    attachmentTypes[extension]
  if (!type)
    throw Error(
      'Choose images, M4A, MP4, MOV, PDFs, text, Markdown, data or source-code files.',
    )
  return type
}
