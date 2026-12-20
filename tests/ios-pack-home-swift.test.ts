import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// The isolated PR runner deliberately disallows compiler execution. macOS CI supplies Xcode.
test('Swift Pack Home groups recent visible evidence, keeps its sources, and isolates private and other-Pack events', {
  skip: process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true',
}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-home-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ios = fileURLToPath(new URL('../ios/', import.meta.url))
  const src = join(ios, 'WolfpackKit/Sources/WolfpackKit')
  const fixture = fileURLToPath(new URL('./fixtures/ios-pack-home/main.swift', import.meta.url))
  const executable = join(dir, 'pack-home-tests')
  execFileSync('swiftc', ['-module-cache-path', join(dir, 'cache'), '-o', executable,
    ...['Models.swift', 'JSONValue.swift', 'ForegroundMessages.swift', 'OperatorLane.swift', 'PackHome.swift'].map((name) => join(src, name)), fixture])
  execFileSync(executable)
  const views = ['WolfpackApp/Sources/PackHomeView.swift', 'WolfpackApp/Sources/WolfpackRootView.swift',
    'WolfpackUI/Sources/WolfpackUI/PackHeaderIcon.swift', 'WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift',
    'WolfpackUI/Sources/WolfpackUI/WolfpackPackPicker.swift']
  execFileSync('swiftc', ['-frontend', '-parse', ...views.map((view) => join(ios, view))])
})
