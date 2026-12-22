import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { readInstalled } from './extensions/installed.ts'
import { join } from 'node:path'
import { z } from 'zod'

// Optional local provider snapshots. Only typed aggregates may reach a cost view.
const count = z.number().int().nonnegative()
const dollars = z.number().nonnegative().finite()
const snapshot = z.strictObject({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  updated: count,
  rows: z
    .array(
      z.strictObject({
        scope: z.enum(['organization', 'trial']),
        providerUsd: dollars.nullable(),
        checked: count.nullable(),
        machines: count,
        seconds: count,
        estimateUsd: dollars,
        pending: count,
      }),
    )
    .min(1)
    .max(2),
})
export type CloudUsage = z.infer<typeof snapshot>
const boundSnapshot = z.strictObject({ pack: z.uuid(), binding: z.string().length(64), data: snapshot })

export function cloudBinding(root: string, pack: string) {
  const hash = createHash('sha256')
  for (const name of ['flymeter', 'flyworker']) {
    const path = join(root, 'server', name + '.json')
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size > 8192 || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600) return
    const raw = readFileSync(path, 'utf8')
    if (JSON.parse(raw).pack !== pack) return
    hash.update(raw).update('\n')
  }
  return hash.digest('hex')
}
export function readCloudUsage(root: string, now = Date.now()): CloudUsage | undefined {
  try {
    const path = join(root, 'server', 'cloud-usage.json')
    if (statSync(path).size > 4096) return
    const { pack, binding, data } = boundSnapshot.parse(JSON.parse(readFileSync(path, 'utf8')))
    if (!readInstalled(root).flymeter?.enabled || cloudBinding(root, pack) !== binding) return
    const db = new DatabaseSync(join(root, 'packs', pack, 'state.sqlite'), { readOnly: true, timeout: 100 })
    try {
      if (!db.prepare("select 1 from pack_extensions where id='flymeter' and enabled=1").get()) return
    } finally {
      db.close()
    }
    if (
      data.updated > now + 60000 ||
      data.month !== new Date(now).toISOString().slice(0, 7) ||
      new Set(data.rows.map((row) => row.scope)).size !== data.rows.length
    )
      return
    return data
  } catch {
    return
  }
}
