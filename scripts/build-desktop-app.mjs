import { mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

if (process.platform === 'darwin') {
  mkdirSync('.build/native', { recursive: true })
  execFileSync('/usr/bin/xcrun', [
    'swiftc', '-O', '-target', (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macos' + (process.env.MACOSX_DEPLOYMENT_TARGET || '13.0'),
    'native/desktop-app.swift', '-o', '.build/native/desktop-app',
  ], { stdio: 'inherit' })
}
