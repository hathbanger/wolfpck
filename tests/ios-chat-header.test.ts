import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const source = new URL('../ios/WolfpackUI/Sources/WolfpackUI/', import.meta.url)
const chatURL = new URL('WolfpackChat.swift', source)
const layoutURL = new URL('CompactChatHeaderLayout.swift', source)

test('compact chat keeps one picker and the existing edge controls', () => {
  const chat = readFileSync(chatURL, 'utf8')
  const header = chat.slice(chat.indexOf('private func header('), chat.indexOf('private func memberPill('))
  assert.match(header, /if sizeClass == \.compact \{\s+CompactChatHeaderLayout\(forceStacked: typeSize\.isAccessibilitySize\) \{\s+\/\/[^\n]*\n\s+HStack\(spacing: 0\) \{ packPickerButton\(\) \}\s+agentPicker\(palette\)\s+HStack\(spacing: 0\) \{ headerActions\(palette\) \}/)
  assert.match(header, /memberPill\(palette, showModel: false, picker: true\)\s+\.frame\(minWidth: 44, minHeight: 44\)\s+\.contentShape\(Rectangle\(\)\)/)
  assert.match(chat, /let wrapsName = sizeClass == \.compact \|\| typeSize\.isAccessibilitySize[\s\S]*?\.lineLimit\(wrapsName \? nil : 1\)/)
})

test('compact chat reserves vertical clearance even when the picker outgrows the minimum header height', () => {
  const chat = readFileSync(chatURL, 'utf8')
  const header = chat.slice(chat.indexOf('private func header('), chat.indexOf('private func packPickerButton('))
  assert.match(header, /\.padding\(\.vertical, sizeClass == \.compact \? 6 : 0\)\s+\.frame\(minHeight: sizeClass == \.compact \? 50 : 58\)\s+\.overlay\(alignment: \.bottom\)/)
})

// The isolated PR runner deliberately disallows compiler execution; macOS CI can typecheck the layout.
test('Swift compact header geometry fits titles between the controls or gives them a second row', {
  skip: process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true',
}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wolfpack-chat-header-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const executable = join(dir, 'chat-header-tests')
  const fixture = fileURLToPath(new URL('./fixtures/ios-chat-header/main.swift', import.meta.url))
  execFileSync('swiftc', ['-module-cache-path', join(dir, 'cache'), '-o', executable, fileURLToPath(layoutURL), fixture])
  execFileSync(executable)
  execFileSync('swiftc', ['-frontend', '-parse', fileURLToPath(chatURL)])
})
