import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { communicationSigning } from './mac-bundle.ts'

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Wolfpack releases are built on Apple Silicon macOS.')
const args = process.argv.slice(2)
const skipBuild = args.includes('--skip-build')
if (args.some(a => a !== '--skip-build')) throw Error('Usage: node scripts/release-mac.mjs [--skip-build]')

const root = process.cwd()
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const version = process.env.WOLFPACK_VERSION?.trim() || pkg.version
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const identity = process.env.WOLFPACK_MAC_SIGN_IDENTITY?.trim() || '-'
const notaryProfile = process.env.WOLFPACK_NOTARY_PROFILE?.trim()
const minimumMacOS = '13.0'
const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: minimumMacOS }
const run = (cmd, argv, opts = {}) => execFileSync(cmd, argv, { stdio: 'inherit', env, ...opts })

if (!skipBuild) {
  run('npm', ['run', 'build'])
}
const assembled = execFileSync(process.execPath, ['scripts/package-mac.mjs', '--no-install', '--release'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  .trim().split('\n').at(-1)
if (!assembled?.endsWith('Wolfpack.app') || !existsSync(assembled)) throw Error('Packaging did not produce Wolfpack.app')

const out = resolve('.build/release', version)
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const app = join(out, 'Wolfpack.app')
run('/usr/bin/ditto', [assembled, app])

const plist = join(app, 'Contents/Info.plist')
for (const [key, value] of [
  ['CFBundleName', 'Wolfpack'], ['CFBundleDisplayName', 'Wolfpack'], ['CFBundleIdentifier', 'app.wolfpck.wolfpack'],
  ['CFBundleShortVersionString', version], ['CFBundleVersion', version], ['LSMinimumSystemVersion', minimumMacOS],
]) {
  try { run('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist], { stdio: 'ignore' }) }
  catch { run('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, plist]) }
}
cpSync('desktop/Wolfpack.icns', join(app, 'Contents/Resources/electron.icns'))

const machO = (file) => {
  try { return /Mach-O/.test(execFileSync('/usr/bin/file', ['-b', file], { encoding: 'utf8' })) } catch { return false }
}
const nested = []
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name), info = lstatSync(path)
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      walk(path)
      if (/\.(app|framework)$/.test(name) && path !== app) nested.push(path)
    } else if (info.isFile() && (info.mode & 0o111 || /\.(dylib|node|so)$/.test(name)) && machO(path)) nested.push(path)
  }
}
walk(join(app, 'Contents'))
nested.sort((a, b) => b.split('/').length - a.split('/').length)
const hardened = identity !== '-'
const communication = communicationSigning(app, 'app.wolfpck.wolfpack', identity)
const signingIdentity = communication?.fingerprint ?? identity
const signArgs = (path, entitlements = 'desktop/entitlements.mac.plist') => ['--force', '--sign', signingIdentity, ...(hardened ? ['--timestamp', '--options', 'runtime', '--entitlements', entitlements] : []), path]
try {
  for (const path of nested) run('/usr/bin/codesign', signArgs(path), { stdio: 'ignore' })
  run('/usr/bin/codesign', signArgs(app, communication?.file))
} finally { communication?.cleanup() }
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])

const name = `Wolfpack-${version}-arm64`
const zip = join(out, name + '.zip')
run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip])
let notarized = false
if (hardened && notaryProfile) {
  run('/usr/bin/xcrun', ['notarytool', 'submit', zip, '--keychain-profile', notaryProfile, '--wait'])
  run('/usr/bin/xcrun', ['stapler', 'staple', app])
  rmSync(zip)
  run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip])
  notarized = true
}

const stage = mkdtempSync(join(out, 'dmg-'))
run('/usr/bin/ditto', [app, join(stage, 'Wolfpack.app')])
symlinkSync('/Applications', join(stage, 'Applications'))
const dmg = join(out, name + '.dmg')
run('/usr/bin/hdiutil', ['create', '-volname', 'Wolfpack', '-srcfolder', stage, '-ov', '-format', 'UDZO', '-fs', 'HFS+', dmg])
rmSync(stage, { recursive: true, force: true })
if (hardened) run('/usr/bin/codesign', ['--force', '--sign', signingIdentity, '--timestamp', dmg])
if (hardened && notaryProfile) {
  run('/usr/bin/xcrun', ['notarytool', 'submit', dmg, '--keychain-profile', notaryProfile, '--wait'])
  run('/usr/bin/xcrun', ['stapler', 'staple', dmg])
}

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const files = Object.fromEntries([['zip', zip], ['dmg', dmg]].map(([kind, file]) => [kind, { name: basename(file), sha256: sha(file), size: statSync(file).size }]))
writeFileSync(join(out, 'SHA256SUMS'), Object.values(files).map(f => `${f.sha256}  ${f.name}`).join('\n') + '\n')
const manifest = { version, commit, date: new Date().toISOString(), arch: 'arm64', minimumMacOS, signed: hardened ? 'developer-id' : 'ad-hoc', notarized, files }
writeFileSync(join(out, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n')
rmSync(app, { recursive: true, force: true })
chmodSync(out, 0o755)
console.log(JSON.stringify({ out, ...manifest }, null, 2))
