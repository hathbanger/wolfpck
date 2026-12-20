import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'

const root = resolve(import.meta.dirname, '..')
// In Node the electron package exports the path to its executable.
const electron: string = createRequire(import.meta.url)('electron')

export function communicationSigning(bundle: string, identifier: string, identity: string) {
  const plist = join(bundle, 'Contents/Info.plist')
  const buddy = (command: string, file = plist) => execFileSync('/usr/libexec/PlistBuddy', ['-c', command, file], { stdio: 'pipe' })
  let activities = ''
  try { activities = buddy('Print :NSUserActivityTypes').toString() }
  catch { buddy('Add :NSUserActivityTypes array') }
  if (!activities.includes('INSendMessageIntent')) buddy('Add :NSUserActivityTypes:0 string INSendMessageIntent')
  const profile = process.env.WOLFPACK_MAC_PROVISION_PROFILE?.trim()
  if (!profile) return undefined
  if (identity === '-') throw Error('A communication provisioning profile requires an Apple signing identity.')
  const decoded = execFileSync('/usr/bin/security', ['cms', '-D', '-i', profile])
  const expires = execFileSync('/usr/bin/plutil', ['-extract', 'ExpirationDate', 'raw', '-o', '-', '-'], {
    input: decoded, encoding: 'utf8',
  }).trim()
  if (!Number.isFinite(Date.parse(expires)) || Date.parse(expires) <= Date.now()) throw Error('The Mac communication provisioning profile has expired.')
  const platform = JSON.parse(execFileSync('/usr/bin/plutil', ['-extract', 'Platform', 'json', '-o', '-', '-'], {
    input: decoded, encoding: 'utf8',
  }))
  if (!Array.isArray(platform) || !platform.includes('OSX')) throw Error('Use a macOS communication provisioning profile.')
  const entitlements = JSON.parse(execFileSync('/usr/bin/plutil', ['-extract', 'Entitlements', 'json', '-o', '-', '-'], {
    input: decoded, encoding: 'utf8',
  }))
  const team = entitlements['com.apple.developer.team-identifier']
  const application = entitlements['com.apple.application-identifier']
  if (typeof team !== 'string' || application !== team + '.' + identifier ||
      entitlements['com.apple.developer.usernotifications.communication'] !== true)
    throw Error('Use a Mac provisioning profile matching ' + identifier + ' with Communication Notifications enabled.')
  const identities = [...execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' })
    .matchAll(/^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"([^"]+)"/gm)]
  const selected = identities.filter(([, fingerprint, name]) =>
    fingerprint.toLowerCase() === identity.toLowerCase() || name === identity)
  const matches = selected.length ? selected : identities.filter(([, , name]) => name.includes(identity))
  if (matches.length !== 1) throw Error('Choose an unambiguous Apple signing identity authorized by the Mac communication profile.')
  const certificates = execFileSync('/usr/bin/plutil', ['-extract', 'DeveloperCertificates', 'xml1', '-o', '-', '-'], {
    input: decoded, encoding: 'utf8',
  })
  const authorized = [...certificates.matchAll(/<data>([\s\S]*?)<\/data>/g)].some(([, encoded]) => {
    const bytes = Buffer.from(encoded.replace(/\s/g, ''), 'base64')
    return createHash('sha1').update(bytes).digest('hex') === matches[0][1].toLowerCase() &&
      new X509Certificate(bytes).subject.split('\n').includes('OU=' + team)
  })
  if (!authorized) throw Error('The selected signing certificate and team must be authorized by the Mac communication profile.')
  const temporary = mkdtempSync(join(tmpdir(), 'wolfpack-signing-'))
  const file = join(temporary, 'entitlements.plist')
  try {
    copyFileSync(join(root, 'desktop/entitlements.mac.plist'), file)
    buddy('Add :com.apple.application-identifier string ' + application, file)
    buddy('Add :com.apple.developer.team-identifier string ' + team, file)
    buddy('Add :com.apple.developer.usernotifications.communication bool true', file)
    if (entitlements['com.apple.security.get-task-allow'] === true) buddy('Add :com.apple.security.get-task-allow bool true', file)
    copyFileSync(profile, join(bundle, 'Contents/embedded.provisionprofile'))
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true })
    throw error
  }
  return { file, fingerprint: matches[0][1], cleanup: () => rmSync(temporary, { recursive: true, force: true }) }
}

export function signWolfpack(bundle: string, identity = '-', development = false) {
  const name = development ? 'Wolfpack Dev' : 'Wolfpack'
  const identifier = development
    ? 'local.wolfpack.desktop.dev'
    : process.env.WOLFPACK_MAC_PROVISION_PROFILE?.trim() ? 'app.wolfpck.wolfpack' : 'local.wolfpack.desktop'
  copyFileSync(join(root, 'desktop/Wolfpack.icns'), join(bundle, 'Contents/Resources/electron.icns'))
  for (const [key, value] of [
    ['CFBundleName', name],
    ['CFBundleDisplayName', name],
    ['CFBundleIdentifier', identifier],
  ]) {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Set :' + key + ' ' + value, join(bundle, 'Contents/Info.plist')])
  }
  const communication = communicationSigning(bundle, identifier, identity)
  const signingIdentity = communication?.fingerprint ?? identity
  try {
    const addon = join(bundle, 'Contents/Resources/app/.build/native/notification-communication.node')
    if (existsSync(addon)) execFileSync('/usr/bin/codesign', ['--force', '--sign', signingIdentity, addon], { stdio: 'inherit' })
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', signingIdentity, bundle], { stdio: 'inherit' })
    if (communication) execFileSync('/usr/bin/codesign', ['--force', '--sign', signingIdentity, '--entitlements', communication.file, bundle], { stdio: 'inherit' })
  } finally { communication?.cleanup() }
}

// Signed app bundles include the icon. Reusing an Electron version alone
// leaves an old Finder/Dock icon on machines that have already launched it.
export function developmentHostCacheVersion(version: string, icon: Buffer, identity = '', profile?: Buffer) {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([identity, createHash('sha256').update(icon).digest('hex'), profile ? createHash('sha256').update(profile).digest('hex') : '']))
    .digest('hex').slice(0, 12)
  return `${version}-${fingerprint}`
}

export function developmentElectron() {
  if (process.platform !== 'darwin') return electron
  const source = resolve(dirname(electron), '../..')
  const version = readFileSync(join(dirname(source), 'version'), 'utf8').trim()
  const identity = process.env.WOLFPACK_MAC_SIGN_IDENTITY?.trim()
  const profile = process.env.WOLFPACK_MAC_PROVISION_PROFILE?.trim()
  const cacheVersion = developmentHostCacheVersion(version, readFileSync(join(root, 'desktop/Wolfpack.icns')), identity, profile ? readFileSync(profile) : undefined)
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
