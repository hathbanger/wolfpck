import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const app = new URL('../ios/WolfpackApp/Sources/', import.meta.url)
const home = readFileSync(new URL('MobileHomeView.swift', app), 'utf8')
const activity = readFileSync(new URL('CommandCenterHomeView.swift', app), 'utf8')
const root = readFileSync(new URL('WolfpackRootView.swift', app), 'utf8')

const selection = home.slice(home.indexOf('private func selectChat'), home.indexOf('private func watchOpening'))
const indicator = home.slice(home.indexOf('struct ChatOpeningIndicator'), home.indexOf('extension View'))

// Source wiring only. Timing, scroll geometry and accessibility need the native app.
test('Chats scopes feedback to the selected row without a list insert or modal cover', () => {
  assert.doesNotMatch(home, /openingLabel|mobile-opening-chat|recentOpeningCard|\.isModal/)
  assert.match(home, /let row = ChatOpeningRow\.recent\(chat\.id\)[\s\S]*?selectChat\(row, name: chat\.title, target: chat\.target\)/)
  assert.match(home, /selectChat\(\.chief, name: "Chief", target: directory\.chief\)/)
  assert.match(home, /ChatOpeningRow\.alpha\(pack\.id, pack\.alpha\?\.thread\)/)
  assert.match(home, /ChatOpeningRow\.searchContact\(pack\.id, contact\.id\)/)
  assert.match(home, /ChatOpeningRow\.searchGroup\(pack\.id, group\.id\)/)
  assert.match(home, /guard chatOpening\?\.row == row else \{ return nil \}/)
  assert.match(home, /selectChat\(\.pickerContact\(project\.id, contact\.id\), name: contact\.name, target: project\.target\(for: contact\)\)/)
  assert.match(home, /selectChat\(\.pickerGroup\(project\.id, group\.id\), name: group\.name, target: project\.target\(for: group\)\)/)
  assert.match(home, /let result = try await client\.mobileNavigation\(admin: admin\)[\s\S]*?guard !Task\.isCancelled, opening == nil else \{ return \}\s*navigation = result/)
})

test('Recent chats use the matching Pack badge while preserving a single labeled chat button', () => {
  const row = home.slice(home.indexOf('private func recentRow'), home.indexOf('private var searchResults'))
  assert.match(row, /let pack = directory\.packs\.first \{ \$0\.id == chat\.pack \}/)
  assert.match(row, /recentAvatar\(chat, pack: pack\)/)
  assert.match(row, /\.overlay\(alignment: \.bottomTrailing\) \{\s*PackHeaderIcon\(url: PackHome\.iconURL\(icon: pack\?\.icon,/)
  assert.match(row, /Circle\(\)\.strokeBorder\(palette\.packAccent\(pack\?\.colorTheme\), lineWidth: 2\)/)
  assert.equal(row.match(/colorTheme/g)?.length, 1, 'Only the badge border uses the Pack color')
  assert.doesNotMatch(row, /Text\(chat\.packName\)/)
  assert.match(row, /let spokenLabel = \[chat\.title, chat\.packName, timestamp, preview\]/)
  assert.match(row, /\.accessibilityLabel\(Text\(spokenLabel\)\)/)
  assert.match(row, /let timestamp = chat\.date\.map[\s\S]*?recentHeading\(chat\.title, timestamp: timestamp\)\s*if let preview/)
  assert.match(row, /ViewThatFits\(in: \.horizontal\)/)
  assert.match(row, /selectChat\(row, name: chat\.title, target: chat\.target\)/)
})

test('fast opens keep the idle symbol; slow opens show a spinner in the same slot and announce the action', () => {
  assert.match(home, /var phase = ChatOpeningPhase\.waiting/)
  assert.match(home, /Task\.sleep\(for: \.milliseconds\(250\)\)[\s\S]*?attempt\.id == id, opening != nil[\s\S]*?chatOpening\?\.phase = \.loading/)
  assert.match(indicator, /case nil, \.waiting, \.loading: "chevron\.right"/)
  assert.match(indicator, /case \.failed: "arrow\.clockwise\.circle"/)
  assert.match(indicator, /if phase == \.loading \{\s*ProgressView\(\)/)
  assert.match(indicator, /Image\(systemName: symbol\)[\s\S]*?\.frame\(width: 22, height: 22\)/)
  assert.doesNotMatch(indicator, /stop\.circle/)
  assert.match(home, /\.accessibilityHint\(phase\?\.hint/)
  assert.match(home, /UIAccessibility\.post\(notification: \.announcement, argument: "Opening /)
  assert.match(home, /"Cancel opening this chat"/)
  assert.match(home, /"Retry opening this chat"/)
  assert.doesNotMatch(selection.slice(0, selection.indexOf('try await openChat(resolved)')), /searchFocused = false|picker = nil/)
})

test('cancel invalidates the task; failure and timeout retry the captured Pack and thread', () => {
  assert.match(selection, /guard canNavigate\(\), visible, tab == row\.tab else \{ return \}/)
  assert.match(selection, /case \.loading:\s*cancelOpening\(\)[\s\S]*?return\s*case \.failed: destination = current\.target/)
  assert.match(selection, /cancelOpening\(\)\s*let attempt = ChatOpening\(row: row, name: name, target: destination\)/)
  assert.match(selection, /if let target = attempt\.target \{ resolved = target \}[\s\S]*?guard !Task\.isCancelled, chatOpening\?\.id == attempt\.id else \{ return \}\s*guard canNavigate\(\), visible, tab == row\.tab else \{ throw CancellationError\(\) \}\s*chatOpening\?\.target = resolved\s*\/\/[^\n]+\n\s*try await openChat\(resolved\)/)
  assert.match(selection, /catch \{\s*guard !Task\.isCancelled else \{ return \}\s*failOpening\(attempt\.id\)/)
  const watchdog = home.slice(home.indexOf('private func watchOpening'), home.indexOf('private func failOpening'))
  assert.doesNotMatch(watchdog, /failOpening\(|7_750/)
  assert.match(selection, /catch \{\s*guard !Task\.isCancelled else \{ return \}\s*failOpening\(attempt\.id\)/)
  assert.match(home, /private func failOpening[\s\S]*?attempt\.id == id[\s\S]*?opening\?\.cancel\(\)[\s\S]*?chatOpening\?\.phase = \.failed/)
  assert.match(home, /private func cancelOpening\(\) \{\s*opening\?\.cancel\(\)\s*opening = nil\s*chatOpening = nil/)
  const route = root.slice(root.indexOf('private func openCenterChat'), root.indexOf('private func openNotification('))
  assert.match(route, /snapshot\(pack: target\.pack\)[\s\S]*?guard !Task\.isCancelled, packSwitchAttempt == attempt[\s\S]*?\$0\.id == target\.thread[\s\S]*?openChat\(member: thread\.owner, thread: thread\.id/)
})

// The window pan owns the interaction while moving; a stale SwiftUI Button action
// must not navigate to the row under the dragging finger.
test('menu selection cannot race a navigation swipe or commit a late snapshot', () => {
  assert.match(root, /canNavigate: \{ showsHome && !pushMenuInMotion \}/)
  assert.match(home, /private func recentRow[\s\S]*?return Button \{\s*selectChat\(row, name: chat.title, target: chat.target\)/)
  assert.match(home, /private func selectChat[^\n]*\n\s*guard canNavigate\(\), visible, tab == row\.tab else \{ return \}/)
  const selection = root.slice(root.indexOf('private func openCenterChat'), root.indexOf('private func openNotification('))
  assert.equal(selection.match(/if animateMenuSelection && \(!showsHome \|\| pushMenuInMotion\) \{ throw CancellationError\(\) \}/g)?.length, 2)
})

// A pan supersedes a pending row selection even if it later cancels back to Chats.
test('a navigation gesture invalidates a delayed menu selection and accepted endpoints survive inactivity', () => {
  const navigation = readFileSync(new URL('../ios/WolfpackApp/Sources/PushMenuWorkspace.swift', import.meta.url), 'utf8')
  assert.match(root, /setMenuOpen: setPushMenuOpen, gestureBegan: cancelPackSwitch/)
  assert.match(root, /private func cancelPackSwitch\(\) \{[\s\S]*?packSwitchAttempt \+= 1/)
  const selection = root.slice(root.indexOf('private func openCenterChat'), root.indexOf('private func openNotification('))
  assert.equal(selection.match(/if animateMenuSelection, packSwitchAttempt != attempt \|\| homeTab != openingTab \{ throw CancellationError\(\) \}/g)?.length, 2)
  assert.match(navigation, /motion\.begin\(translation: value, width: width\)\s*inMotion = true\s*gestureBegan\(\)/)
  assert.match(navigation, /motion\.settle\(open: open[\s\S]*?reduceMotion: reduceMotion \|\| !allowsDrag\) \{ commit\(endpoint\) \}/)
  assert.match(navigation, /\.onChange\(of: allowsDrag\) \{ _, allowed in[\s\S]*?if let endpoint = motion\.tick\(at: CACurrentMediaTime\(\), reduceMotion: true\) \{\s*commit\(endpoint\)\s*\} else \{\s*synchronize\(\)/)
})

test('Activity reuses Chats row selection and does not change feed layout to show an open', () => {
  assert.match(home, /CommandCenterHomeView\([\s\S]*?selectChat: selectChat, openingPhase: openingPhase\(for:\)/)
  assert.match(home, /case \.activityWork, \.activityOutcome, \.activityDeck: \.activity/)
  assert.match(home, /\.onChange\(of: tab\) \{ cancelOpening\(\) \}/)
  assert.doesNotMatch(activity, /Opening conversation|beginOpening|Task<Void, Never>|\.disabled\(opening/)
  assert.match(activity, /row: \.activityWork\(row\.scopedID\)/)
  assert.match(activity, /row: \.activityOutcome\(row\.id\)/)
  assert.match(activity, /let phase = openingPhase\(row\)\s*return Button \{ selectChat\(row, title, target\)/)
  assert.match(activity, /ChatOpeningIndicator\(phase: phase, palette: palette\)[\s\S]*?\.chatOpeningAccessibility\(phase\)/)
  assert.match(activity, /selectChat\(\.activityDeck, "deck conversation", target\)/)
  assert.match(activity, /selectChat\(\.activityDeck, "deck conversation", nil\)/)
  assert.match(activity, /guard !Task\.isCancelled, !isOpeningChat\(\) else \{ return \}\s*data = loaded/)
  assert.match(activity, /Link\(destination: row\.url\)/)
})

test('Recent uses the same plaintext excerpt for display and VoiceOver', () => {
  assert.match(home, /let preview = chat\.plainPreview\.map[\s\S]*?let spokenLabel = \[chat\.title, chat\.packName, timestamp, preview\]/)
  assert.match(home, /if let preview \{\s*Text\(preview\)/)
})


test('known chat rows use available history before requesting a fresh Pack and validate preview before sending', () => {
  const route = root.slice(root.indexOf('private func openCenterChat'), root.indexOf('private func openNotification('))
  assert.match(route, /let previewAllowed = animateMenuSelection && target\.event == nil/)
  assert.match(route, /selectedPack\?\.id == target\.pack, let current = snapshot,\s*resumableThread\(target\.thread, in: current\) != nil[\s\S]*?result = \.snapshot\(current\)/)
  assert.match(route, /loadSnapshot\(pack: target\.pack, in: startupScope\),\s*resumableThread\(target\.thread, in: cached\) != nil[\s\S]*?result = \.snapshot\(cached\)\s*preview = true/)
  assert.match(route, /chatList\(pack: target\.pack, timeout: 15\)[\s\S]*?result = \.snapshot\(list\)\s*preview = true/)
  assert.match(route, /selectPack\(target\.pack, initialSnapshot: value, initialPreview: preview\)/)
  assert.match(root, /showingChatPreview = initialPreview\s*if let initialSnapshot, !initialPreview/)
  assert.match(root, /private var connectionReadyForSends: Bool \{\s*!showingChatPreview/)
  assert.match(root, /if !alreadyLoaded \{ try await refresh\(id, force: showingChatPreview\) \}/)
})


test('cold Chats index restores the device-scoped directory before the live refresh', () => {
  const cache = readFileSync(new URL('ChatStartupCache.swift', app), 'utf8')
  assert.match(home, /if navigation == nil, let saved = await startupCache\.loadNavigation\(startupScope\)[\s\S]*?navigation = saved[\s\S]*?restoreCachedPacks[\s\S]*?await reload\(\)/)
  assert.match(root, /restoreCachedPacks: \{ cached in\s*guard !loadedPacks else \{ return \}/)
  assert.match(home, /await startupCache\.saveNavigation\(result, in: startupScope\)/)
  assert.match(cache, /record\.role == scope\.role/)
  assert.match(cache, /remove\(scope\.navigationFile\)/)
  assert.match(cache, /\.completeFileProtection/)
})
