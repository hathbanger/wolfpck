import { chmodSync, constants, copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { exclusiveLock } from './lock.ts'
import { statEntry } from './profile-import-paths.ts'
import { migrateLegacySecrets, type Protector } from '../runtime/key-custody.ts'

const { marker, format } = createRequire(import.meta.url)('../profile-fence/support.cjs')
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function directory(path: string, optional = false) {
  const entry = statEntry(path)
  if (!entry && optional) return false
  if (!entry?.isDirectory()) throw Error(`Expected a real directory: ${path}`)
  return true
}

function copy(source: string, destination: string, optional = false) {
  const entry = statEntry(source)
  if (!entry && optional) return
  if (!entry?.isFile() || entry.nlink !== 1) throw Error(`Unsupported profile file: ${source}`)
  copyFileSync(source, destination, constants.COPYFILE_EXCL)
  chmodSync(destination, 0o600)
}

function stageDatabase(source: string, destination: string) {
  if (statEntry(source + '-journal')) throw Error(`Unsupported rollback journal: ${source}`)
  copy(source, destination)
  copy(source + '-wal', destination + '-wal', true)
  // Do not copy SHM. SQLite reconstructs its WAL index in staging, never in source.
  const db = new DatabaseSync(destination)
  try {
    const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    if (checkpoint?.busy !== 0 || db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
      throw Error(`Could not verify staged database: ${source}`)
    }
    db.exec('PRAGMA journal_mode=DELETE')
  } finally { db.close() }
}

function copyKnowledge(source: string, destination: string) {
  if (!directory(source, true)) return
  mkdirSync(destination, { mode: 0o700 })
  for (const entry of readdirSync(source)) copy(join(source, entry), join(destination, entry))
}

function assertDesktopDaemonStopped(profile: string) {
  const server = join(profile, 'server')
  if (!directory(server, true)) return
  for (const name of ['wolfpackd.lock', 'server.json']) {
    if (statEntry(join(server, name))) throw Error('Cannot establish source ownership: the desktop daemon has not released this profile')
  }
}

export type SecretCounts = { moved: number; kept: number; failed: string[] }
// The desktop's platform storage for secrets sealed by older desktop versions under <profile>/secure.
export type LegacySecrets = { key: () => Buffer; protector: Protector }

// Sealed secrets use the login Keychain master key, which the profile and the server root share on this Mac.
function refs(from: string) {
  if (!directory(from, true)) return []
  return readdirSync(from).filter(id => uuid.test(id) && directory(join(from, id), true))
    .flatMap(pack => readdirSync(join(from, pack)).filter(id => uuid.test(id)).map(ref => pack + '/' + ref))
}

// Each secret counts once: moved this run, already on the server, or failed.
function importSecrets(profile: string, root: string, legacy?: LegacySecrets): SecretCounts {
  const counts: SecretCounts = { moved: 0, kept: 0, failed: [] }
  const to = join(root, 'sealed'), seen = new Set<string>()
  for (const id of refs(join(profile, 'sealed'))) {
    seen.add(id)
    if (statEntry(join(to, id))) {
      counts.kept++
      continue
    }
    try {
      mkdirSync(join(to, id.split('/')[0]), { recursive: true, mode: 0o700 })
      copy(join(profile, 'sealed', id), join(to, id))
      counts.moved++
    } catch {
      counts.failed.push(id)
    }
  }
  const older = refs(join(profile, 'secure')).filter(id => !seen.has(id))
  if (!legacy) {
    counts.failed.push(...older.filter(id => !statEntry(join(to, id))))
    counts.kept += older.filter(id => statEntry(join(to, id))).length
    return counts
  }
  counts.kept += older.filter(id => statEntry(join(to, id))).length
  const moved = migrateLegacySecrets(join(profile, 'secure'), to, legacy.key, legacy.protector)
  counts.moved += moved.moved
  counts.failed.push(...moved.skipped)
  return counts
}

// Called only by the Electron process while it owns the source singleton.
export function importProfile(profile: string, root: string, legacy?: LegacySecrets) {
  const support = join(profile, marker)
  const record = statEntry(support)
  if (!record?.isFile() || record.size !== Buffer.byteLength(format) || readFileSync(support, 'utf8') !== format) {
    throw Error('Unsupported desktop profile. Open it with a lock-aware Wolfpack desktop, then quit normally.')
  }
  assertDesktopDaemonStopped(profile)
  if (!statEntry(join(profile, 'preferences.sqlite'))?.isFile()) {
    throw Error('Unsupported desktop profile: preferences database is missing')
  }
  const sourcePacks = join(profile, 'packs')
  const packIds = directory(sourcePacks, true) ? readdirSync(sourcePacks).filter(id => uuid.test(id)) : []
  if (statEntry(join(root, marker))) throw Error('The destination must be a server root, not another desktop profile')
  const destinationServer = join(root, 'server')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  directory(root)
  if (!directory(destinationServer, true)) mkdirSync(destinationServer, { mode: 0o700, recursive: true })
  const release = exclusiveLock(join(destinationServer, 'wolfpackd.lock'))
  try {
    const destinationPacks = join(root, 'packs')
    directory(destinationPacks, true)
    const preferences = join(root, 'preferences.sqlite')
    const needPreferences = ['', '-wal', '-shm', '-journal'].every(suffix => !statEntry(preferences + suffix))
    const missing = packIds.filter(id => !statEntry(join(destinationPacks, id)))
    if (!needPreferences && missing.length === 0) return { packs: 0, preferences: false, secrets: importSecrets(profile, root, legacy) }
    const stage = mkdtempSync(join(root, '.profile-import-'))
    try {
      for (const id of missing) {
        const source = join(sourcePacks, id), target = join(stage, id)
        directory(source)
        mkdirSync(target, { mode: 0o700 })
        stageDatabase(join(source, 'state.sqlite'), join(target, 'state.sqlite'))
        copyKnowledge(join(source, 'knowledge'), join(target, 'knowledge'))
      }
      const stagedPreferences = join(stage, 'preferences.sqlite')
      if (needPreferences) stageDatabase(join(profile, 'preferences.sqlite'), stagedPreferences)
      assertDesktopDaemonStopped(profile)
      if (missing.length) mkdirSync(destinationPacks, { recursive: true, mode: 0o700 })
      let packs = 0
      for (const id of missing) {
        const target = join(destinationPacks, id)
        if (statEntry(target)) continue
        // Shared daemon/import ownership serializes the no-replace check and rename.
        renameSync(join(stage, id), target)
        packs++
      }
      if (needPreferences) linkSync(stagedPreferences, preferences)
      return { packs, preferences: needPreferences, secrets: importSecrets(profile, root, legacy) }
    } finally { rmSync(stage, { recursive: true, force: true }) }
  } finally { release() }
}
