import { mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'

if (process.platform === 'darwin') {
  mkdirSync('.build/native', { recursive: true })
  execFileSync('/usr/bin/xcrun', [
    'swiftc', '-O', '-target', (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macos' + (process.env.MACOSX_DEPLOYMENT_TARGET || '13.0'),
    'native/desktop-app.swift', '-o', '.build/native/desktop-app',
  ], { stdio: 'inherit' })
  execFileSync('/usr/bin/xcrun', [
    'clang++', '-std=c++17', '-arch', process.arch === 'arm64' ? 'arm64' : 'x86_64',
    '-mmacosx-version-min=' + (process.env.MACOSX_DEPLOYMENT_TARGET || '13.0'), '-fobjc-arc', '-fblocks', '-bundle', '-undefined', 'dynamic_lookup',
    '-I' + resolve(dirname(process.execPath), '../include/node'), '-framework', 'Foundation',
    '-framework', 'UserNotifications', '-framework', 'Intents', '-framework', 'Security',
    'native/notification-communication.mm', '-o', '.build/native/notification-communication.node',
  ], { stdio: 'inherit' })
}
