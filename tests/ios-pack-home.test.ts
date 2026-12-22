import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (file: string) => readFileSync(new URL('../ios/' + file, import.meta.url), 'utf8')

// Source wiring only. Device accessibility and taps still need an iOS run.
test('the chat options open Pack Home without replacing the draft-backed chat', () => {
  const chat = read('WolfpackUI/Sources/WolfpackUI/WolfpackChat.swift')
  const root = read('WolfpackApp/Sources/WolfpackRootView.swift')
  assert.match(chat, /if let openPackHome = actions\.openPackHome \{[\s\S]*?Button\("Pack details", systemImage: "square.stack.3d.up"\)[\s\S]*?openPackHome\(\)/)
  assert.match(root, /PackHome\.iconURL\(icon: pack\.icon, server: model\.client\.config\.api\)/)
  assert.match(root, /openPackHome: showingChatPreview \? nil : \{ openPackHome\(pack\) \}/)
  assert.match(root, /openPackTeam: showingChatPreview \? nil : \{ openPackHome\(pack, page: \.team\) \}/)
  assert.match(root, /page: PackHomeView\.Page = \.overview,\s*returnToHome: Bool = false, profile: String\? = nil\) \{\s*teamProfile = profile\s*packHomeFromChatProfile = profile != nil\s*homePage = page\s*homePack = pack/)
  assert.match(root, /get: \{ homePack != nil && !showsChatDirectory \}[\s\S]*?maxWidth: \.infinity[\s\S]*?selectedPack\?\.id == pack\.id[\s\S]*?PackHomeView\(pack: pack, client: model.client, snapshot: snapshot/)
  assert.match(root, /switchPack: \{ homeTab = \.chats; openGlobalMenu\(\) \}/)
  assert.match(root, /openLibrarian: \{ openLibrary\(\.librarian\) \}/)
  assert.match(root, /draft: draftBinding\(pack: pack\.id, thread: timeline\.thread\?\.id\)/)
  assert.match(root, /homePack = nil\s+snapshot = initialSnapshot/)
})

test('Pack Home opens a pinned Librarian and moves operational pages under Pack Settings', () => {
  const home = read('WolfpackApp/Sources/PackHomeView.swift')
  const root = read('WolfpackApp/Sources/WolfpackRootView.swift')
  const library = read('WolfpackApp/Sources/PackLibraryView.swift')
  assert.match(home, /PackHeaderIcon\(url: PackHome\.iconURL\(icon: pack\.icon, server: client\.config\.api\)\)/)
  assert.match(home, /header\s+switch page \{\s*case \.overview: overview\s*case \.settings: settings/)
  assert.match(home, /iconButton\("Pack Settings", symbol: "gearshape"\) \{ page = \.settings \}/)
  assert.match(home, /destinations: \[Self\] = \[\.work, \.inbox, \.team, \.babysitting, \.issues, \.network, \.routines, \.runbooks, \.councils\]/)
  assert.match(home, /case \.work:[\s\S]*?PackWorkView\(items: PackWorkItem\.grouped\(snapshot: snapshot, members: members\)/)
  assert.match(home, /private var settings:[\s\S]*?settingRow\("External conversations"[\s\S]*?private var overview:[\s\S]*?chatRow\(title: "Librarian"[\s\S]*?ForEach\(wolves\)/)
  assert.match(root, /PackLibraryView\(pack: pack,[^\n]*initialSection: librarySection/)
  assert.match(library, /selectedSection \?\? initialSection/)
})

test('Pack Home reads the selected Pack’s personal threads and scopes the Pack network to its own page', () => {
  const home = read('WolfpackApp/Sources/PackHomeView.swift')
  const network = read('WolfpackApp/Sources/PackNetworkView.swift')
  assert.match(home, /let threads = personalThreads\(in: snapshot\)[\s\S]*?RecentChatMessage\.latest\(in: snapshot, threads: activeThreads, ownerOnly: true\)/)
  assert.match(home, /snapshot == nil \? "Couldn’t load Pack Home" : "Reconnecting"/)
  assert.match(home, /wolves\.isEmpty[\s\S]*?"No recent chats"/)
  assert.match(home, /case \.network:\s*PackNetworkView\(pack: pack\.id/)
  assert.match(network, /guard scenePhase == \.active else \{ return \}\s*await watch\(\)/)
  assert.match(network, /client\.packNetwork\(pack: pack\)/)
  assert.match(network, /moving && scenePhase == \.active && !reduceMotion/)
})

test('the global index has branded Chief access and a named initial loading state in each tab', () => {
  const home = read('WolfpackApp/Sources/MobileHomeView.swift')
  const activity = read('WolfpackApp/Sources/CommandCenterHomeView.swift')
  assert.match(home, /WolfpackFace\(color: "coral"\)[\s\S]*?Text\(navigation != nil && directory\.chief == nil \? "Set up Chief" : "Chief"\)/)
  assert.match(home, /WolfpackLoadingLine\("Loading Packs", palette: palette\)/)
  assert.match(activity, /else if error == nil \{\s*WolfpackLoadingLine\("Loading work", palette: palette\)/)
  assert.match(activity, /deckBanner\(data\.deck\)[\s\S]*?WorkShelf\(title: "In progress"[\s\S]*?finishedSection\(data\)[\s\S]*?WorkShelf\(title: "Recent routines"/)
  assert.match(activity, /\.refreshable \{\s*await reload\(refreshReports: true\)/)
})
