import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/pack.ts'

// The isolated PR runner does not execute compilers. macOS CI supplies Xcode.
test(
  'a notification reveal waits for a nonempty intersection with the transcript viewport',
  {
    skip: process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true',
  },
  (t) => {
    const dir = tempDir(t, 'wolfpack-notification-viewport-')
    const ios = fileURLToPath(new URL('../ios/', import.meta.url))
    const source = join(ios, 'WolfpackUI/Sources/WolfpackUI/NotificationMessageViewport.swift')
    const fixture = join(dir, 'main.swift')
    const binary = join(dir, 'viewport-tests')
    writeFileSync(
      fixture,
      `import CoreGraphics
import Foundation
let request = UUID()
let row = CGRect(x: 0, y: 0, width: 300, height: 160)
let visible = CGRect(x: 0, y: -400, width: 300, height: 500)
let offscreen = CGRect(x: 0, y: -500, width: 300, height: 500)
precondition(NotificationMessageViewport.visibleRequest(request, row: row, viewport: nil) == nil)
precondition(NotificationMessageViewport.visibleRequest(request, row: .zero, viewport: visible) == nil)
precondition(NotificationMessageViewport.visibleRequest(request, row: row, viewport: offscreen) == nil)
precondition(NotificationMessageViewport.visibleRequest(nil, row: row, viewport: visible) == nil)
precondition(NotificationMessageViewport.visibleRequest(request, row: row, viewport: visible) == request)
`,
    )
    execFileSync('swiftc', ['-module-cache-path', join(dir, 'cache'), '-o', binary, source, fixture])
    execFileSync(binary)
    const views = ['WolfpackApp/Sources/WolfpackRootView.swift', 'WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift']
    execFileSync('swiftc', ['-frontend', '-parse', ...views.map((view) => join(ios, view))])
  },
)
