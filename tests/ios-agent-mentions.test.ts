import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { tempDir } from './fixtures/pack.ts'

// The isolated PR runner deliberately disallows compiler execution. macOS CI supplies Xcode.
test(
  'iPhone tags follow edits, keep the picked member, and survive the outbox and cached transcript',
  { skip: process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true' },
  (t) => {
    const dir = tempDir(t, 'wolfpack-mentions-test-')
    const kit = fileURLToPath(new URL('../ios/WolfpackKit/Sources/WolfpackKit/', import.meta.url))
    const fixture = fileURLToPath(new URL('./fixtures/ios-agent-mentions/main.swift', import.meta.url))
    const executable = join(dir, 'agent-mentions-tests')
    const sources = [
      'AgentMentions.swift',
      'Models.swift',
      'PackSnapshot.generated.swift',
      'JSONValue.swift',
      'ForegroundMessages.swift',
      'OperatorLane.swift',
    ]
    execFileSync('swiftc', [
      '-module-cache-path',
      join(dir, 'cache'),
      '-o',
      executable,
      ...sources.map((name) => join(kit, name)),
      fixture,
    ])
    execFileSync(executable)
  },
)
