// Assemble a locally signed development .app from the locked runtime dependencies.
import {
  mkdirSync,
  cpSync,
  mkdtempSync,
  copyFileSync,
  chmodSync,
  rmSync,
  readdirSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import electron from 'electron'
import { signWolfpack } from './mac-bundle.ts'
import { packagedSourcePaths, requireMatchingRenderer } from './build-identity.ts'
if (process.platform !== 'darwin' || process.arch !== 'arm64')
  throw Error('This development package targets Apple Silicon macOS')
const args = process.argv.slice(2)
if (args.some(arg => arg !== '--no-install' && arg !== '--release')) throw Error('Usage: node scripts/package-mac.mjs [--no-install] [--release]')
const release = args.includes('--release')
const rendererOnly = ['@fontsource-variable/instrument-sans', '@radix-ui/react-slot', 'class-variance-authority', 'd3-force', 'lucide-react', 'tailwind-merge']
const root = process.cwd()
requireMatchingRenderer(root)
const out = resolve('.build')
mkdirSync(out, { recursive: true })
for (const old of readdirSync(out)) if (/^mac-/.test(old)) rmSync(join(out, old), { recursive: true, force: true })
const dest = join(mkdtempSync(join(out, 'mac-')), 'Wolfpack.app')
cpSync(resolve(dirname(electron), '../..'), dest, {
  recursive: true,
  verbatimSymlinks: true,
})
const resources = join(dest, 'Contents', 'Resources'),
  app = join(resources, 'app')
mkdirSync(app, { recursive: true })
for (const path of [...packagedSourcePaths, 'dist']) {
  const to = join(app, path)
  mkdirSync(dirname(to), { recursive: true })
  cpSync(resolve(path), to, { recursive: true })
}
// Validate the manifest that was actually copied before stamping the runtime.
const identity = requireMatchingRenderer(root, join(app, 'dist'))
writeFileSync(join(app, 'build-info.json'), JSON.stringify(identity) + '\n')
const guard = join(app, '.build/native/codex-guard')
mkdirSync(dirname(guard), { recursive: true })
copyFileSync('.build/native/codex-guard', guard)
copyFileSync('.build/native/coding-edit',join(dirname(guard),'coding-edit'))
copyFileSync('.build/native/desktop-app', join(dirname(guard), 'desktop-app'))
copyFileSync('.build/native/notification-communication.node', join(dirname(guard), 'notification-communication.node'))
const vaultHelper = 'Wolfpack Secrets.app'
cpSync(join('.build/native', vaultHelper), join(dest, 'Contents/Helpers', vaultHelper), { recursive: true })
const peerBinary = existsSync('private/extensions') && readdirSync('private/extensions').map((id) => `private/extensions/${id}/peer/target/debug/wolfpack-peer`).find((path) => existsSync(path))
if (!release && peerBinary) {
  const binary = join(app, peerBinary)
  mkdirSync(dirname(binary), { recursive: true })
  copyFileSync(peerBinary, binary)
  execFileSync('strip', ['-S', binary])
}
copyFileSync(process.execPath, join(resources, 'wolfpack-node'))
chmodSync(join(resources, 'wolfpack-node'), 0o755)
execFileSync(
  'npm',
  ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
  { cwd: app, stdio: 'inherit' },
)
const cli = join(resources, 'bin', 'wolfpack')
mkdirSync(dirname(cli), { recursive: true })
copyFileSync('scripts/wolfpack-cli.sh', cli)
chmodSync(cli, 0o755)
if (release) {
  for (const name of rendererOnly) rmSync(join(app, 'node_modules', name), { recursive: true, force: true })
  console.log(dest)
  process.exit(0)
}
signWolfpack(dest, process.env.WOLFPACK_MAC_SIGN_IDENTITY?.trim() || undefined)

if (args.includes('--no-install')) {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', dest], { stdio: 'inherit' })
  console.log(dest)
  process.exit(0)
}

const installed = '/Applications/Wolfpack.app'
const stage = mkdtempSync(join(dirname(installed), '.wolfpack-install-'))
try {
  const staged = join(stage, 'Wolfpack.app')
  execFileSync('/usr/bin/ditto', [dest, staged], { stdio: 'inherit' })
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', staged], { stdio: 'inherit' })

  // Publish on the same volume so a failed install leaves the current bundle available.
  execFileSync('/usr/bin/swift', ['-e', `
    import Darwin

    let source = CommandLine.arguments[1]
    let destination = CommandLine.arguments[2]
    if renamex_np(source, destination, UInt32(RENAME_EXCL)) != 0 {
      guard errno == EEXIST,
            renamex_np(source, destination, UInt32(RENAME_SWAP)) == 0 else {
        perror("Install Wolfpack")
        exit(EXIT_FAILURE)
      }
    }
  `, staged, installed], { stdio: 'inherit' })
  console.log(`Installed ${installed}`)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
console.log(dest)
