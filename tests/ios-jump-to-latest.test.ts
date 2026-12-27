import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const chat = readFileSync(new URL('../ios/WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift', import.meta.url), 'utf8')

// Source wiring only. Timing, lazy layout, and interruption still need an iPhone.
test('Jump to latest uses the native edge on iOS 18 and honors Reduce Motion', () => {
  assert.match(chat, /TranscriptEdgeScroll \{ position in[\s\S]*?\.scrollPosition\(position\)[\s\S]*?jumpToLatest \{ position\.wrappedValue\.scrollTo\(edge: \.bottom\) \}/)
  assert.match(chat, /Button\(action: jump\)[\s\S]*?accessibilityIdentifier\("chat-jump-to-latest"\)/)
  assert.match(chat, /jumpToLatest \{ reader\.scrollTo\("chat-bottom", anchor: \.bottom\) \}/)
  const jump = chat.slice(chat.indexOf('private func jumpToLatest('), chat.indexOf('private func openSearch('))
  assert.match(jump, /request\(animated: !reduceMotion && navigationActive, jumpingToLatest: true\)/)
  assert.match(jump, /withAnimation\(\.easeInOut\(duration: 0\.35\), completionCriteria: \.removed\) \{\s*scroll\(\)\s*\}/)
  assert.match(jump, /withAnimation\(nil\) \{ scroll\(\) \}/)
})

test('manual scrolling cancels the jump and resize corrections cannot cut it short', () => {
  assert.match(chat, /if isScrollingByHand \{[^}]*if followMotion\.isJumpingToLatest \{ followsLatest = false \}\s*followMotion\.cancel\(\)/)
  assert.match(chat, /simultaneousGesture\(DragGesture[\s\S]*?guard followMotion\.isJumpingToLatest,[\s\S]*?followsLatest = false\s*followMotion\.cancel\(\)/)
  assert.match(chat, /onScrollGeometryChange\(for: TranscriptLayout\.self[\s\S]*?guard !followMotion\.isJumpingToLatest else \{ return \}[\s\S]*?followBottom\(position, animated: false\)/)
  const completion = chat.match(/completionCriteria: \.removed\) \{\s*scroll\(\)\s*\} completion: \{([^}]+)\}/)?.[1]
  assert.match(completion ?? '', /followMotion\.complete\(token\)/)
  assert.doesNotMatch(completion ?? '', /scrollTo\(|followBottom\(|followsLatest\s*=/)
})
