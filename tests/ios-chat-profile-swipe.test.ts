import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file: string) => readFileSync(new URL(`../ios/${file}`, import.meta.url), 'utf8')
const chat = read('WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift')
const pan = read('WolfpackUI/Sources/WolfpackUI/LegacyChatPan.swift')
const swipe = read('WolfpackUI/Sources/WolfpackUI/ChatSwipe.swift')
const root = read('WolfpackApp/Sources/WolfpackRootView.swift')
const home = read('WolfpackApp/Sources/PackHomeView.swift')
const team = read('WolfpackApp/Sources/PackTeamView.swift')

// Guards source wiring; native touch arbitration and animation require an iPhone or Simulator.
test('the compact profile swipe and direct quote start in separate regions', () => {
  assert.match(chat, /LegacyChatPan\(enabled: sizeClass == \.compact && openWolfProfile != nil[\s\S]*?start: \.trailing, movesRight: false\) \{ distance, _ in\s*guard distance >= ChatSwipe\.edgeCommitDistance else \{ return \}\s*restoreComposerFocus = false\s*composerFocused = false\s*openWolfProfile\?\(\)/)
  assert.match(pan, /case \.trailing: ChatSwipe\.startsAtRight\(x, width: width\)/)
  assert.match(pan, /default:\s*startView = window/)
  assert.match(pan, /gestureRecognizerShouldBegin[\s\S]*?return ChatSwipe\.isHorizontal/)
  assert.match(swipe, /x > width - edgeWidth && x <= width/)
  assert.match(swipe, /x >= edgeWidth && x <= width - edgeWidth/)
  assert.match(swipe, /x >= width \/ 2 && startsInInterior\(x, width: width\)/)
})

test('the shortcut offers the existing profile only for the current native Wolf DM', () => {
  assert.match(root, /openWolfProfile: chatProfileAction\(pack: pack, timeline: timeline, isGroup: group != nil\)/)
  const route = root.slice(root.indexOf('private func chatProfileAction'), root.indexOf('private struct HistoryTarget'))
  assert.match(route, /guard session\.device\.role != "viewer", !showingChatPreview, !isGroup, !wolf\.isOutsideAgent,/)
  assert.match(route, /let thread = timeline\.thread, thread\.peer == nil, thread\.surface == nil,/)
  assert.match(route, /personalThreads\(in: timeline\.snapshot\)\[wolf\.id\]\?\.id == thread\.id/)
  assert.match(route, /selectedPack\?\.id == pack\.id, let snapshot, let member, member\.id == wolf\.id/)
  assert.match(route, /snapshot\.agents\.contains\(where: \{ \$0\.id == wolf\.id \}\) else \{ return \}\s*openPackHome\(pack, page: \.team, profile: wolf\.id\)/)
})

test('the right drawer starts on the selected Wolf and keeps the accessible Team route', () => {
  assert.match(root, /edge: packHomeFromChatProfile && layoutDirection == \.rightToLeft \? \.leading : \.trailing/)
  assert.match(root, /teamProfile = profile\s*packHomeFromChatProfile = profile != nil\s*homePage = page\s*homePack = pack/)
  assert.match(root, /page: \$homePage, teamProfile: \$teamProfile/)
  assert.match(root, /openPackTeam: showingChatPreview \? nil : \{ openPackHome\(pack, page: \.team\) \}/)
  assert.match(root, /editAgentProfile: session\.device\.role == "viewer" \? nil :/)
  assert.match(home, /selection: \$teamProfile/)
  assert.match(team, /let profile = profiles\[selection\], let member = members\.first\(where: \{ \$0\.id == selection \}\)/)
  assert.match(team, /TeamProfileView\(pack: pack, client: client, profile: profile, member: member,/)
  assert.match(team, /navigate\(member\.id\)/)
  assert.ok(team.includes('accessibilityLabel("Open \\(member.name)’s profile")'))
})
