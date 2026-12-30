import { randomUUID } from 'node:crypto'
import { chmodSync, constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { statEntry } from './profile-import-paths.ts'

const day = 86_400_000
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const folderMode = { mode: 0o700 }
const fileMode = { mode: 0o600 }

function entry(path: string, directory: boolean, optional = false) {
  const st = statEntry(path)
  if (!st && optional) return false
  if (!st || !(directory ? st.isDirectory() : st.isFile() && st.nlink === 1)) throw Error('Unsupported backup entry')
  return true
}

function copy(from: string, to: string) {
  entry(from, false)
  copyFileSync(from, to, constants.COPYFILE_EXCL)
  chmodSync(to, fileMode.mode)
}

function assets(from: string, to: string) {
  if (!entry(from, true, true)) return
  mkdirSync(to, folderMode)
  for (const name of readdirSync(from)) {
    const source = join(from, name), target = join(to, name)
    if (statEntry(source)?.isDirectory()) assets(source, target)
    else copy(source, target)
  }
}

function database(from: string, to: string, optional = false, clearCodes = false) {
  if (!entry(from, false, optional)) return
  for (const suffix of ['-wal', '-shm', '-journal']) entry(from + suffix, false, true)
  const source = new DatabaseSync(from, { readOnly: true, timeout: 1000 })
  try { source.prepare('VACUUM INTO ?').run(to) }
  finally { source.close() }
  chmodSync(to, fileMode.mode)
  const snapshot = new DatabaseSync(to, { readOnly: !clearCodes })
  try {
    if (clearCodes) snapshot.exec('DELETE FROM pairing_codes')
    if (snapshot.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw Error('Invalid backup database')
  } finally { snapshot.close() }
}

function within(parent: string, child: string) {
  const path = relative(parent, child)
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep))
}

export function publish(root: string, destination: string, at: number, keep: number) {
  const info = statEntry(destination)
  if (!info?.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) throw Error('Unsafe destination')
  const source = realpathSync(root), target = realpathSync(destination)
  if (within(source, target) || within(target, source)) throw Error('Overlapping destination')
  const stage = mkdtempSync(join(target, '.wolfpack-backup-'))
  try {
    const data = join(stage, 'data')
    mkdirSync(data, folderMode)
    for (const group of ['packs', 'oracles', 'sealed']) {
      const from = join(root, group), to = join(data, group)
      if (!entry(from, true, true)) continue
      mkdirSync(to, folderMode)
      for (const id of readdirSync(from).filter(name => uuid.test(name))) {
        const pack = join(from, id), saved = join(to, id)
        entry(pack, true)
        mkdirSync(saved, folderMode)
        if (group !== 'sealed') {
          database(join(pack, 'state.sqlite'), join(saved, 'state.sqlite'))
          assets(join(pack, 'knowledge'), join(saved, 'knowledge'))
        } else {
          for (const ref of readdirSync(pack).filter(name => uuid.test(name))) copy(join(pack, ref), join(saved, ref))
        }
      }
    }
    database(join(root, 'preferences.sqlite'), join(data, 'preferences.sqlite'), true)
    assets(join(root, 'interviews'), join(data, 'interviews'))
    mkdirSync(join(data, 'server'), folderMode)
    database(join(root, 'server', 'server.sqlite'), join(data, 'server', 'server.sqlite'), false, true)
    for (const name of ['costs.json', 'prices.json']) {
      const from = join(root, 'server', name)
      if (entry(from, false, true)) copy(from, join(data, 'server', name))
    }
    const snapshot = `wolfpack-${new Date(at).toISOString().replaceAll(':', '-')}-${randomUUID()}`
    writeFileSync(join(stage, 'manifest.json'), JSON.stringify({ version: 1, at, snapshot }), fileMode)
    renameSync(stage, join(target, snapshot))
    prune(target, keep)
    return { at, snapshot }
  } finally { rmSync(stage, { recursive: true, force: true }) }
}

const snapshotName = /^wolfpack-\d{4}-\d{2}-\d{2}T[\d-]+\.\d{3}Z-[\da-f-]{36}$/i

function prune(target: string, keep: number) {
  const saved = readdirSync(target).filter(name => snapshotName.test(name) && statEntry(join(target, name, 'manifest.json'))?.isFile()).sort()
  for (const name of saved.slice(0, Math.max(0, saved.length - keep))) rmSync(join(target, name), { recursive: true, force: true })
}

function inWorker(root: string, destination: string, at: number, keep: number) {
  return new Promise<{ at: number; snapshot: string }>((resolve, reject) => {
    const worker = new Worker(new URL('./backup-worker.ts', import.meta.url), { workerData: { root, destination, at, keep } })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', code => reject(Error('Backup worker exited ' + code)))
  })
}

type History = { lastSuccess: { at: number; snapshot: string } | null; lastAttempt: { at: number; error: string | null } | null }

export function backups(root: string, now = Date.now) {
  const config = join(root, 'server', 'backup.json')
  const state = join(root, 'server', 'backup-status.json')
  let history: History = { lastAttempt: null, lastSuccess: null }
  let statusError: string | null = null
  try {
    if (entry(state, false, true)) {
      const prior = JSON.parse(readFileSync(state, 'utf8')) as History
      if ((prior.lastSuccess !== null && (!Number.isFinite(prior.lastSuccess?.at) || typeof prior.lastSuccess.snapshot !== 'string')) ||
          (prior.lastAttempt !== null && (!Number.isFinite(prior.lastAttempt?.at) || (prior.lastAttempt.error !== null && typeof prior.lastAttempt.error !== 'string')))) throw Error()
      history = prior
    }
  } catch { statusError = 'Could not read backup history' }

  function configEntry() {
    try { return statEntry(config) }
    catch { return null }
  }

  let running: Promise<boolean> | null = null

  function status() {
    return { enabled: configEntry() !== undefined, running: running !== null, ...history, statusError,
      ageSeconds: history.lastSuccess ? Math.max(0, Math.floor((now() - history.lastSuccess.at) / 1000)) : null }
  }

  function run(force = false): Promise<boolean> {
    if (running) return running
    const configuration = configEntry()
    if (configuration === undefined) return Promise.resolve(false)
    const at = now()
    if (!force && history.lastAttempt && at - history.lastAttempt.at < day) return Promise.resolve(false)
    running = attempt(configuration, at).finally(() => { running = null })
    return running
  }

  async function attempt(configuration: ReturnType<typeof configEntry>, at: number) {
    let error: string | null = 'Invalid backup configuration'
    try {
      if (!configuration?.isFile() || configuration.nlink !== 1) throw Error()
      const { destination, keep = 7 } = JSON.parse(readFileSync(config, 'utf8'))
      if (typeof destination !== 'string' || !isAbsolute(destination) || !Number.isInteger(keep) || keep < 1 || keep > 365) throw Error()
      error = 'Could not create backup; check destination permissions, space and source files'
      history.lastSuccess = await inWorker(root, destination, at, keep)
      error = null
    } catch { /* Do not return source paths or exception text. */ }
    history.lastAttempt = { at, error }
    const temp = state + '.' + randomUUID()
    try {
      writeFileSync(temp, JSON.stringify(history), { ...fileMode, flag: 'wx' })
      renameSync(temp, state)
      statusError = null
    } catch { statusError = 'Could not save backup history' }
    finally { try { rmSync(temp, { force: true }) } catch { /* best effort */ } }
    return !error && !statusError
  }
  return { status, run }
}
