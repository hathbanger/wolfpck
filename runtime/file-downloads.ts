import { attachmentType, uploadLimits } from './upload-types.ts'

const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
export const attachmentDownload = new RegExp(`^/v1/files/attachment/(${uuid})/(${uuid})/(${uuid})/([a-f0-9]{64})$`, 'i')
export const memoryDownload = new RegExp(`^/v1/files/memory/(${uuid})/(${uuid})/([a-f0-9]{32})/(working|private)$`)
export const memoryType = 'text/markdown; charset=utf-8'
export const memoryName = (working: boolean) => working ? 'Working note.md' : 'Private note.md'

export function downloadPath(action: string, args: Record<string, unknown>): `/v1/files/${string}` {
  const attachment = action === 'saveAttachment'
  const parts = attachment ? ['attachment', args.pack, args.thread, args.event, args.hash]
    : ['memory', args.pack, args.id, args.version, args.working === true ? 'working' : 'private']
  if (!parts.every(part => typeof part === 'string' && /^[a-z0-9-]+$/i.test(part))) throw Error('Invalid file selection.')
  const path = `/v1/files/${parts.join('/')}` as const
  if (!(attachment ? attachmentDownload : memoryDownload).test(path)) throw Error('Invalid file selection.')
  return path
}

export async function readDownload(response: Response) {
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw Error(data?.error || 'Could not download the file.')
  }
  const enc = /^attachment; filename\*=UTF-8''([\w.%!~*()-]+)$/.exec(response.headers.get('content-disposition') ?? '')
  const name = enc && decodeURIComponent(enc[1])
  const type = response.headers.get('content-type')
  const length = response.headers.get('content-length')
  const size = Number(length)
  if (!name || !type || (attachmentType(name) !== type &&
      !(type === memoryType && (name === memoryName(true) || name === memoryName(false)))) ||
      length === null || !Number.isSafeInteger(size) || size < 0 || size > uploadLimits.each || !response.body) {
    await response.body?.cancel()
    throw Error('Invalid file download.')
  }
  const bytes = new Uint8Array(size)
  const reader = response.body.getReader()
  let offset = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (offset + value.length > size) throw Error('Invalid file download size.')
      bytes.set(value, offset)
      offset += value.length
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  if (offset !== size) throw Error('The file download was incomplete.')
  return { name, type, bytes: bytes.buffer }
}
