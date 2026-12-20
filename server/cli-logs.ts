import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { supervisorStdout } from './launch-agent.ts'

// Never display original lines or arbitrary fields from daemon stdout.
const events = new Set(['listening', 'runtime.failed', 'broker.failed', 'error', 'start', 'ready', 'command.failed', 'auth.failed', 'runtime.child.exit', 'handoff.start', 'handoff.retire', 'handoff.released', 'handoff.done', 'handoff.failed', 'supervisor.worker_exit'])
const commandStatuses = new Set([400, 403, 413, 415, 500])

export async function* supervisorLogs(root: string) {
  const path = supervisorStdout(root)
  if (await realpath(dirname(path)) !== join(await realpath(root), 'server')) throw Error('Invalid supervisor log directory')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!(await file.stat()).isFile()) throw Error('Invalid supervisor log file')
    const lines = createInterface({ input: file.createReadStream({ autoClose: false }), crlfDelay: Infinity })
    for await (const line of lines) {
      let record
      try { record = JSON.parse(line) } catch { continue }
      if (!events.has(record?.event) || typeof record.at !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(record.at)) continue
      const { event, at, status, code } = record
      const entry = { at: at as string, event: event as string }
      if (event === 'command.failed' && commandStatuses.has(status)) yield { ...entry, status }
      else if (event === 'auth.failed' && (status === 401 || status === 403)) yield { ...entry, status }
      else if (event === 'runtime.child.exit' && (code === null || (Number.isInteger(code) && code >= 0 && code <= 255))) yield { ...entry, code }
      else yield entry
    }
  } finally { await file.close() }
}
