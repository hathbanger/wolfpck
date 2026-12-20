import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const home = readFileSync(new URL('../ios/WolfpackApp/Sources/MobileHomeView.swift', import.meta.url), 'utf8')
const chat = readFileSync(new URL('../ios/WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift', import.meta.url), 'utf8')
const nav = readFileSync(new URL('../ios/WolfpackApp/Sources/PushMenuWorkspace.swift', import.meta.url), 'utf8')
const root = readFileSync(new URL('../ios/WolfpackApp/Sources/WolfpackRootView.swift', import.meta.url), 'utf8')

// These are source-wiring checks. Keyboard animation and actual hit testing need an iPhone.
test('Chats and Activity use a compact accessible full-width bar with a continuous bottom surface', () => {
  const bar = home.slice(home.indexOf('private var tabBar:'), home.indexOf('private func reload('))
  assert.match(home, /if canManage \{ tabBar \}/)
  assert.match(bar, /HStack\(spacing: 0\) \{\s*tabButton\(\.chats,[^\n]+\n\s+tabButton\(\.activity,/)
  assert.match(home, /@ScaledMetric\(relativeTo: \.caption2\) private var tabIconSize/)
  assert.match(bar, /\.background\(palette.surface, ignoresSafeAreaEdges: \[\]\)/)
  assert.match(bar, /\.frame\(maxWidth: \.infinity, minHeight: 46\)[\s\S]*?\.contentShape\(Rectangle\(\)\)/)
  assert.match(bar, /\.accessibilityAddTraits\(selected \? \.isSelected : \[\]\)/)
  assert.match(root, /menuBottomSurface: canCreatePack \? palette.surface : nil/)
  assert.match(nav, /let visibleMenuWidth = home \? width : max\(0, min\(width, reveal\)\)/)
  assert.match(nav, /\.clipped\(\)\s*\.background\(alignment: \.bottomLeading\) \{[\s\S]*?Color.clear.frame\(width: visibleMenuWidth, height: 1\)[\s\S]*?menuBottomSurface.ignoresSafeArea\(\.container, edges: \.bottom\)/)
})

test('cached chat previews reserve composer spacing without showing a status strip', () => {
  const workspace = root.slice(root.indexOf('private var chatWorkspace:'), root.indexOf('private func chatProfileAction('))
  assert.doesNotMatch(workspace, /Showing recent messages/)
  assert.match(workspace, /let previewNeedsMessages = snapshot\.raw\["history"\]\?\.string == "list"/)
  assert.match(workspace, /showingChatPreview \?\s*\(previewNeedsMessages \? "Loading messages…" : \(showsRecovery \? "Reconnecting…" : nil\)\)/)
  assert.match(workspace, /preservesCachedPreviewGap: showingChatPreview && !previewNeedsMessages/)
  assert.match(chat, /@ScaledMetric\(relativeTo: \.footnote\) private var cachedPreviewGap: CGFloat = 36/)
  assert.match(chat, /if let notice \{\s*connectionNotice\(notice, palette: palette\)\s*\} else if preservesCachedPreviewGap \{\s*Color\.clear\.frame\(height: max\(36, cachedPreviewGap\)\)[\s\S]*?\.allowsHitTesting\(false\)\s*\.accessibilityHidden\(true\)\s*\}/)
})

test('earlier history is still an action in the transcript only when the thread has an older cursor', () => {
  assert.match(root, /earlier: showingChatPreview \? nil : earlierMessages\(/)
  const earlier = root.slice(root.indexOf('private func earlierMessages('), root.indexOf('private func historyTarget('))
  assert.match(earlier, /guard let thread, current\.olderCursors\[thread\] != nil else \{ return nil \}/)
  assert.match(earlier, /await model\.client\.olderMessages\(pack: pack, thread: thread\)[\s\S]*?snapshot = value/)
  assert.match(chat, /if let earlier \{\s*earlierButton\(earlier, anchor:/)
})

test('the chat stack leaves bottom avoidance to SwiftUI on iPhone without shrinking Send', () => {
  const dock = chat.slice(chat.indexOf('private func composerDock('), chat.indexOf('private func composerContext('))
  const composer = chat.slice(chat.indexOf('private func composer('), chat.indexOf('private func pickPhotos('))
  assert.match(chat, /else \{\s+(?:attachmentStaging\(palette\)\s+)?composerDock\(palette\)\s+\}\s+\}(?:\s+\/\/[^\n]*)?(?:\s+\.animation\([^\n]*\n[^\n]*\))?\s+\.frame\(maxWidth: \.infinity, maxHeight: \.infinity\)\s+\}/)
  assert.match(dock, /\.padding\(\.bottom, UIDevice\.current\.userInterfaceIdiom == \.phone \? 0 : 7\)/)
  assert.doesNotMatch(dock, /ignoresSafeArea|safeAreaInset/)
  assert.match(composer, /axis: \.vertical\)[\s\S]*?\.lineLimit\(typeSize\.isAccessibilitySize \? 1\.\.\.2 : 1\.\.\.5\)[\s\S]*?\.focused\(\$composerFocused\)/)
  assert.match(composer, /\.frame\(width: 44, height: 44\)\s+\.contentShape\(Rectangle\(\)\)\s+\}\s+\.buttonStyle\(\.plain\)\s+\.disabled\(!enabled\)\s+\.accessibilityLabel\("Send message"\)/)
})
