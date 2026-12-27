import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const source = fileURLToPath(new URL('../ios/WolfpackUI/Sources/WolfpackUI/TranscriptFollowMotion.swift', import.meta.url))
const chat = readFileSync(new URL('../ios/WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift', import.meta.url), 'utf8')

test('incoming layout updates serialize and interrupted animation completions cannot move the reader', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-transcript-follow-'))
  try {
    const fixture = join(dir, 'main.swift')
    const binary = join(dir, 'follow')
    writeFileSync(fixture, `import Foundation
var motion = TranscriptFollowMotion()
precondition(motion.request(animated: true) == .animated(1))
precondition(motion.isAnimating)
for _ in 0..<20 { precondition(motion.request(animated: true) == .none) }
precondition(motion.complete(1) == .animated(2))
precondition(motion.complete(1) == .none)
precondition(motion.isAnimating)
precondition(motion.complete(2) == .none)
precondition(!motion.isAnimating)
precondition(motion.request(animated: true) == .animated(3))
precondition(motion.request(animated: true) == .none)
motion.cancel()
precondition(motion.request(animated: true) == .animated(4))
precondition(motion.complete(3) == .none)
precondition(motion.isAnimating)
precondition(motion.request(animated: false) == .immediate)
precondition(!motion.isAnimating)
precondition(motion.complete(4) == .none)
precondition(motion.request(animated: false) == .immediate)
let flips = (0..<40).filter { motion.accepts(contentHeight: $0 % 2 == 0 ? 796 : 952, viewportHeight: 624, at: Date(timeIntervalSince1970: Double($0) / 100)) }
precondition(flips == [0, 1, 2, 3])
for step in 0..<30 { precondition(motion.accepts(contentHeight: 700, viewportHeight: 500 - Double(step), at: Date(timeIntervalSince1970: 9))) }
`)
    const compile = spawnSync('xcrun', ['swiftc', source, fixture, '-o', binary], { encoding: 'utf8' })
    assert.equal(compile.status, 0, compile.stderr)
    const execute = spawnSync(binary, [], { encoding: 'utf8' })
    assert.equal(execute.status, 0, execute.stderr)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the transcript follows with one geometry callback and tracking wins over automatic motion', () => {
  assert.match(chat, /isScrollingByHand = phase == \.tracking \|\| moving[\s\S]*?followMotion\.cancel\(\)/)
  assert.match(chat, /onScrollGeometryChange\(for: TranscriptLayout\.self[\s\S]*?guard followsLatest && !isScrollingByHand[\s\S]*?if resized \|\| needsInitialTranscriptScroll \{\s*followBottom\(position, animated: false\)/)
  assert.match(chat, /if entry\.id == firstUnread && \(!followsLatest \|\| \(destination != nil && jumpApplied != destination\)\)/)
  assert.match(chat, /followMotion\.request\(animated: animated && !reduceMotion && navigationActive\)/)
  assert.match(chat, /followMotion\.complete\(token\)[\s\S]*?guard followsLatest && !isScrollingByHand/)
})
