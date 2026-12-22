import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { uptime } from 'node:os'
import { dirname } from 'node:path'
import type { Pack } from '../store.ts'
import type { Row } from './contracts.ts'

type FolderStat = { ino: bigint; birthtimeNs: bigint; birthtimeMs: bigint }

export const birthOf = (stat: FolderStat) => (stat.birthtimeNs > 0n ? String(stat.birthtimeNs) : null)
const bootedAt = () => Date.now() - uptime() * 1000

// The operating system numbers volumes when it mounts them, so a device number
// can change on every restart. The inode and creation time belong to the folder.
// A source approved before creation times were recorded is the same folder only
// if it existed at its last verified index and the computer has restarted since.
export function sameFolder(source: Row, stat: FolderStat, booted = bootedAt()) {
  if (Number(stat.ino) !== source.inode || !birthOf(stat)) return false
  if (source.birth) return source.birth === birthOf(stat)
  return !!source.indexed && Number(stat.birthtimeMs) <= source.indexed && source.indexed < booted
}

// The owner chose the homebase path in Pack settings. A folder there whose
// history holds the last indexed commit is the same project, such as a fresh clone.
function sameProject(p: Pack, source: Row) {
  const commit = String(source.commit_hash ?? '')
  if (source.owner || !/^[0-9a-f]{40,64}$/.test(commit)) return false
  const homebase = p.rows(
    `select 1 from kit_homebase_index h join pack_workspace w on w.id=1 and w.homebase=h.path
      where h.id=1 and h.excluded=0 and h.source=? and h.path=?`,
    source.id,
    source.location,
  )
  if (!homebase.length) return false
  try {
    execFileSync(
      'git',
      ['-C', source.location, '-c', 'core.fsmonitor=false', 'merge-base', '--is-ancestor', commit, 'HEAD'],
      {
        timeout: 4000,
        stdio: 'ignore',
        env: {
          ...process.env,
          GIT_CEILING_DIRECTORIES: dirname(source.location),
          GIT_NO_LAZY_FETCH: '1',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
        },
      },
    )
    return true
  } catch {
    return false
  }
}

export function refreshMounts(p: Pack, booted = bootedAt()) {
  let reconnected = 0
  for (const source of p.rows("select * from kit_sources where kind='disk'")) {
    let stat
    try {
      if (realpathSync(source.location) !== source.location) continue
      stat = statSync(source.location, { bigint: true })
    } catch {
      continue
    }
    const device = Number(stat.dev)
    const inode = Number(stat.ino)
    const birth = birthOf(stat)
    if (device === source.device && inode === source.inode) {
      if (!source.birth && birth) p.run('update kit_sources set birth=? where id=? and birth is null', birth, source.id)
      continue
    }
    const same = sameFolder(source, stat, booted)
    if (!same && !(stat.isDirectory() && sameProject(p, source))) continue
    p.tx(() => {
      if (p.rows("select 1 from kit_jobs where source=? and state='running'", source.id).length) return
      const updated = p.run(
        `update kit_sources set device=?,inode=?,birth=?,state='queued',issue=null where id=? and device=? and inode=?`,
        device,
        inode,
        birth,
        source.id,
        source.device,
        source.inode,
      )
      if (!updated.changes) return
      if (!p.rows("select 1 from kit_jobs where source=? and state='queued'", source.id).length)
        p.run(
          "insert into kit_jobs(id,source,state,created) values(?,?,'queued',?)",
          randomUUID(),
          source.id,
          Date.now(),
        )
      p.run(
        'update kit_source_failures set device=?,inode=? where source=? and path=? and device=? and inode=?',
        device,
        inode,
        source.id,
        source.location,
        source.device,
        source.inode,
      )
      const receipt = JSON.stringify({
        source: source.id,
        path: source.location,
        previousDevice: source.device,
        previousInode: source.inode,
        device,
        inode,
        ...(!same && { commit: source.commit_hash }),
      })
      p.run(
        'insert into kit_receipts values(?,?,?,?,?,?,?)',
        'system',
        'toolkit',
        source.id,
        randomUUID(),
        createHash('sha256').update(receipt).digest('hex'),
        same ? 'toolkit.source.remount' : 'toolkit.source.replace',
        receipt,
      )
      reconnected++
    })
  }
  return reconnected
}
