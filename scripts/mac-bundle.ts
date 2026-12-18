import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const root = resolve(import.meta.dirname, '..')
// In Node the electron package exports the path to its executable.
const electron: string = createRequire(import.meta.url)('electron')

export function signWolfpack(bundle: string, identity = '-', development = false) {
  const name = development ? 'Wolfpack Dev' : 'Wolfpack'
  const identifier = development ? 'local.wolfpack.desktop.dev' : 'local.wolfpack.desktop'
  copyFileSync(join(root, 'desktop/Wolfpack.icns'), join(bundle, 'Contents/Resources/electron.icns'))
  for (const [key, value] of [
    ['CFBundleName', name],
    ['CFBundleDisplayName', name],
    ['CFBundleIdentifier', identifier],
  ]) {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Set :' + key + ' ' + value, join(bundle, 'Contents/Info.plist')])
  }
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', identity, bundle], { stdio: 'inherit' })
}

export function developmentElectron() {
  if (process.platform !== 'darwin') return electron
  const source = resolve(dirname(electron), '../..')
  const version = readFileSync(join(dirname(source), 'version'), 'utf8').trim()
  const identity = process.env.WOLFPACK_MAC_SIGN_IDENTITY?.trim()
  const cacheVersion = identity ? `${version}-${createHash('sha256').update(identity).digest('hex').slice(0, 12)}` : version
  const cache = join(root, '.build', 'desktop-host', cacheVersion)
  const bundle = join(cache, 'Wolfpack Dev.app')
  const binary = join(bundle, 'Contents/MacOS/Electron')
  if (!existsSync(binary)) {
    mkdirSync(cache, { recursive: true })
    const stage = mkdtempSync(join(cache, 'staging-'))
    try {
      const copy = join(stage, 'Wolfpack Dev.app')
      cpSync(source, copy, { recursive: true, verbatimSymlinks: true })
      signWolfpack(copy, identity, true)
      try { renameSync(copy, bundle) }
      catch (error) { if (!existsSync(binary)) throw error }
    } finally { rmSync(stage, { recursive: true, force: true }) }
  }
  return binary
}
