import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Pack } from '../../runtime/store.ts'

export function buildPackTemplate(dir: string) {
  const id = randomUUID(),
    path = join(dir, 'template.sqlite'),
    pack = new Pack(dir, id, 'Template')
  pack.db.exec('delete from pack')
  pack.db.prepare('vacuum into ?').run(path)
  pack.db.close()
  rmSync(join(dir, id), { recursive: true, force: true })
  const db = new DatabaseSync(path)
  db.exec('pragma journal_mode=wal; pragma wal_checkpoint(truncate)')
  db.close()
  return path
}
