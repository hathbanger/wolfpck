import { attachmentDownload, memoryDownload, memoryName, memoryType } from '../runtime/file-downloads.ts'
import { attachmentType, uploadLimits } from '../runtime/upload-types.ts'
import type { SecuredRoute } from './api.ts'
import { HttpError, type Res } from './http.ts'

function sendFile(res: Res, name: string, type: string, content: Buffer) {
  if (content.length > uploadLimits.each) throw new HttpError(413, 'The file exceeds the download size limit.')
  const encoded = encodeURIComponent(name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16))
  res.writeHead(200, {
    'content-type': type,
    'content-length': content.length,
    'content-disposition': `attachment; filename*=UTF-8''${encoded}`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  })
  res.end(content)
}

type Read = (action: string, args: Record<string, unknown>) => Promise<unknown>

export function fileDownloadRoutes(command: Read): SecuredRoute[] {
  async function read<T>(action: string, args: Record<string, unknown>) {
    try { return await command(action, args) as T }
    catch { throw new HttpError(404, 'File not found in this Pack.') }
  }
  return [
    ['GET', attachmentDownload, async (_req, res, [pack, thread, event, hash]) => {
      const file = await read<{ name: string; bytes: string }>('readAttachment', { pack, thread, event, hash })
      let type: string
      try { type = attachmentType(file.name) }
      catch { throw new HttpError(404, 'File not found in this Pack.') }
      sendFile(res, file.name, type, Buffer.from(file.bytes, 'base64'))
    }],
    ['GET', memoryDownload, async (_req, res, [pack, id, version, kind]) => {
      const working = kind === 'working'
      const note = await read<{ text: string; stale?: boolean }>('readMemory', { pack, id, version, working })
      if (note.stale) throw new HttpError(409, 'A source changed. Review and save the current working note before exporting.')
      sendFile(res, memoryName(working), memoryType, Buffer.from(note.text, 'utf8'))
    }],
  ]
}
