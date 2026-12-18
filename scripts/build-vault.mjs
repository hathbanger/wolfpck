import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
const app = '.build/native/Wolfpack Secrets.app'
mkdirSync(app + '/Contents/MacOS', { recursive: true })
copyFileSync('native/vault/Info.plist', app + '/Contents/Info.plist')
const target = (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macos13.0'
execFileSync('xcrun', ['swiftc', '-O', '-target', target, 'native/vault/Store.swift', 'native/vault/Window.swift', 'native/vault/main.swift',
  '-o', app + '/Contents/MacOS/WolfpackSecrets'], { stdio: 'inherit' })
execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'inherit' })
