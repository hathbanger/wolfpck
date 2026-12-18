import { linkSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    return true
  }
}

export function exclusiveLock(file: string) {
  // SQLite releases this writer lock if the process dies during PID replacement.
  // Keep its inode stable so that two reclaimers cannot lock different files.
  const gate = new DatabaseSync(file + '.gate.sqlite')
  try {
    gate.exec('BEGIN IMMEDIATE')
    let owner: string | undefined
    try { owner = readFileSync(file, 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    if (owner !== undefined) {
      const pid = Number(owner)
      if (!/^\d+$/.test(owner) || !Number.isSafeInteger(pid) || pid <= 0) {
        throw Error('Cannot establish wolfpackd ownership: invalid lock file')
      }
      if (alive(pid)) throw Error(`wolfpackd is already running or importing for this root (pid ${pid})`)
      unlinkSync(file)
    }
    // Publish the complete PID atomically, including for older readers.
    const temp = mkdtempSync(join(dirname(file), '.wolfpack-lock-'))
    try {
      const pidFile = join(temp, 'pid')
      writeFileSync(pidFile, String(process.pid), { mode: 0o600 })
      linkSync(pidFile, file)
    } finally { rmSync(temp, { recursive: true, force: true }) }
  } finally { gate.close() }
  let released = false
  return () => {
    if (released) return
    released = true
    try {
      if (readFileSync(file, 'utf8') === String(process.pid)) unlinkSync(file)
    } catch {}
  }
}
