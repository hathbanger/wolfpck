import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path: string) => readFileSync(new URL('../ios/' + path, import.meta.url), 'utf8')
const root = read('WolfpackApp/Sources/WolfpackRootView.swift')
const model = read('App/AppModel.swift')
const chat = read('WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift')

// Wiring guard only. Swift behavior is covered by WolfpackKitTests; taps and scrolling need an iOS run.
test('foreground snapshot updates surface a sender banner that routes the exact event to the transcript', () => {
  assert.match(root, /if case \.snapshot\(let value\) = result \{\s+snapshot = value[\s\S]*?if scenePhase == \.active \{[\s\S]*?foregroundMessages\.receive\(value, viewing: activeMember\)/)
  assert.match(root, /case \.changed\(let pack, let revision\)[^\n]*:\s+refreshes\.invalidate\(revision: revision\)/)
  assert.match(root, /AsyncStream\.makeStream\(bufferingPolicy: \.bufferingNewest\(1\)\)/)
  assert.match(root, /for await _ in refreshes\.updates \{[\s\S]*?refreshes\.needsSnapshot\(after: snapshot\?\.rev\) \{ try await refresh\(id\) \}/)
  assert.match(root, /if homePack == nil, setup == nil, workspaceEditor == nil, agentNote == nil,\s+!showsChatDirectory, !showsSettings, !showsLibrary, !showsSavedMessages, model\.agentMessageBanners, scenePhase == \.active, let alert = messageAlerts\.first \{\s+messageBanner\(alert\)/)
  assert.match(root, /guard !showsHome, !showsLibrary, homePack == nil else \{ return nil \}/)
  assert.match(root, /let newAlerts = foregroundMessages\.receive\(value, viewing: activeMember\)\s+if model\.agentMessageBanners \{[\s\S]*?for alert in newAlerts \{\s+if let index = messageAlerts\.firstIndex\(where: \{ \$0\.member == alert\.member \}\) \{\s+messageAlerts\[index\] = alert\s+\} else \{\s+messageAlerts\.append\(alert\)/)
  assert.match(model, /agentMessageBannersKey = "wolfpack\.agentMessageBanners"/)
  assert.match(model, /var agentMessageBanners = UserDefaults\.standard\.object\(forKey: AppModel\.agentMessageBannersKey\) as\? Bool \?\? true/)
  assert.ok(root.includes('New message from \\(alert.sender)'))
  assert.match(root, /openChat\(member: alert\.member, entry: alert\.id\)/)
  assert.match(root, /catchUp: Bool = false, showsConsultationReplies: Bool = false/)
  assert.match(root, /if let entry \{\s+chatLocation = \.init\(entry: entry, showsConsultationReplies: showsConsultationReplies\)\s+\} else if catchUp/)
  assert.match(root, /location: chatLocation,/)
  assert.match(chat, /let target = searchLocation \?\? location/)
  assert.match(chat, /task\(id: destination\)[\s\S]*?let anchor: UnitPoint[\s\S]*?\.designDecision[\s\S]*?anchor = \.top[\s\S]*?else \{\s*anchor = \.center[\s\S]*?reader\.scrollTo\(destination\.entry, anchor: anchor\)/)
})

test('foreground banner scopes swipe and close to local alert dismissal', () => {
  const banner = root.match(/private func messageBanner[\s\S]*?(?=\n    private func dismissAlert)/)?.[0]
  assert.ok(banner)
  assert.match(root, /messageBanner\(alert\)\s+\.id\(alert\.id\)\s+\.padding/)
  assert.match(banner, /Button \{ dismissAlert\(alert\.id\) \} label:/)
  assert.match(banner, /\.accessibilityLabel\("Dismiss message alert"\)/)
  assert.match(banner, /\.modifier\(BannerDismissGesture \{ dismissAlert\(alert\.id\) \}\)/)
  const gesture = read('WolfpackApp/Sources/BannerDismissGesture.swift')
  assert.match(gesture, /\.contentShape\(RoundedRectangle\(cornerRadius: 12\)\)/)
  assert.match(gesture, /\.onEnded \{ value in\s+guard isUpward\(value\.translation\), value\.translation\.height <= -28 else \{ return \}[\s\S]*?dismiss\(\)/)
  assert.match(gesture, /-movement\.height > abs\(movement\.width\) \* 1\.5/)
  assert.match(root, /private func dismissAlert\(_ id: String\) \{\s+messageAlerts\.removeAll \{ \$0\.id == id \}\s+\}/)
})
