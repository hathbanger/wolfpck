import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { importPaths } from './profile-import-paths.ts'

export function runProfileImport(profile: string, root: string) {
  if (process.platform !== 'darwin') throw Error('Desktop profile import requires macOS')
  const { source, destination, temp } = importPaths(profile, root, tmpdir())
  const packaged = resolve(import.meta.dirname, '../../../MacOS/Electron')
  const bundled = existsSync(packaged)
  const electron: string = bundled ? packaged : createRequire(import.meta.url)('electron')
  const helper = mkdtempSync(join(temp, 'wolfpack-import-'))
  try {
    const session = join(helper, 'session')
    mkdirSync(session, { mode: 0o700 })
    const result = spawnSync(electron, bundled ? [] : [join(import.meta.dirname, '../profile-fence')], {
      env: { HOME: process.env.HOME, PATH: process.env.PATH, TMPDIR: temp,
        WOLFPACK_PROFILE_IMPORT: JSON.stringify([source, destination, session]) },
      stdio: ['ignore', 'inherit', 'inherit'],
    })
    if (result.error) throw result.error
    if (result.status === null) throw Error(`Profile fence exited without a result (${result.signal})`)
    return result.status
  } finally {
    rmSync(helper, { recursive: true, force: true })
  }
}
