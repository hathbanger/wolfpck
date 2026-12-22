import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const serverHelperBundleId = 'com.wolfpack.server'

export const serverHelperInfo = (version: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${serverHelperBundleId}</string>
  <key>CFBundleName</key><string>Wolfpack Server</string>
  <key>CFBundleDisplayName</key><string>Wolfpack Server</string>
  <key>CFBundleExecutable</key><string>wolfpack-server</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSAppleEventsUsageDescription</key><string>Wolfpack agents script apps on this Mac when you ask them to.</string>
  <key>NSDesktopFolderUsageDescription</key><string>Wolfpack agents run commands that read or write your Desktop when you ask them to.</string>
  <key>NSDocumentsFolderUsageDescription</key><string>Wolfpack agents run commands that read or write your Documents when you ask them to.</string>
  <key>NSDownloadsFolderUsageDescription</key><string>Wolfpack agents run commands that read or write your Downloads when you ask them to.</string>
</dict></plist>
`

type Options = {
  home?: string
  source?: string
  identity?: string
  signer?: (app: string) => string | undefined
  version?: string
  run?: (file: string, args: string[]) => void
}

export function serverHelperApp(home = homedir()) {
  return join(home, 'Library', 'Application Support', 'Wolfpack', 'Wolfpack Server.app')
}

export function signedBy(app: string) {
  if (!existsSync(app)) return undefined
  return spawnSync('/usr/bin/codesign', ['-dvv', app], { encoding: 'utf8' }).stderr?.match(/^Authority=(.+)$/m)?.[1]
}

// Builds Wolfpack Server.app outside the checkout so macOS keeps its permissions across Wolfpack updates.
// It is rebuilt only when the Swift source, Info.plist or signing identity changes.
export function installServerHelper({
  home = homedir(),
  source = join(import.meta.dirname, '..', 'native', 'wolfpack-server.swift'),
  signer = signedBy,
  identity = process.env.WOLFPACK_MAC_SIGN_IDENTITY?.trim() || signer(serverHelperApp(home)) || '-',
  version = '1',
  run = (file, args) => { execFileSync(file, args, { stdio: ['ignore', 'ignore', 'inherit'] }) },
}: Options = {}) {
  const app = serverHelperApp(home)
  const executable = join(app, 'Contents', 'MacOS', 'wolfpack-server')
  const info = serverHelperInfo(version)
  const digest = createHash('sha256').update(readFileSync(source)).update(info).update(identity).digest('hex')
  const stamp = join(dirname(app), '.wolfpack-server.sha256')
  if (existsSync(executable) && existsSync(stamp) && readFileSync(stamp, 'utf8') === digest) return { app, executable, built: false }
  mkdirSync(dirname(app), { recursive: true, mode: 0o700 })
  const staging = mkdtempSync(join(dirname(app), '.wolfpack-server-'))
  try {
    const staged = join(staging, 'Wolfpack Server.app')
    mkdirSync(join(staged, 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(join(staged, 'Contents', 'Info.plist'), info)
    run('/usr/bin/xcrun', ['swiftc', '-O', source, '-o', join(staged, 'Contents', 'MacOS', 'wolfpack-server')])
    run('/usr/bin/codesign', ['--force', '--sign', identity, '--identifier', serverHelperBundleId, staged])
    rmSync(app, { recursive: true, force: true })
    renameSync(staged, app)
    writeFileSync(stamp, digest, { mode: 0o600 })
    return { app, executable, built: true }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
