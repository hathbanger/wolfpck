import SwiftUI
import UIKit
import WolfpackKit
import WolfpackUI

/// The iPhone's conversation index. Work is one distinct destination, and
/// opening any conversation always leaves the index rather than stacking it.
enum MobileHomeTab: String { case chats = "Chats", work = "Activity" }

enum MobileChatsPage: Hashable { case recent, packs }

struct MobileHomeView: View {
    let client: WolfpackClient
    let palette: WolfpackPalette
    let workOutbox: AssignmentOutbox
    let admin: Bool
    let canManage: Bool
    let visible: Bool
    let canNavigate: () -> Bool
    let cachedPacks: [WolfpackKit.Pack]
    let startupCache: ChatStartupCache
    let startupScope: ChatStartupCache.Scope
    let restoreCachedPacks: ([WolfpackKit.Pack]) -> Void
    let resumeCachedChat: (() -> Void)?
    let backToConversation: (() -> Void)?
    let unread: (String, String) -> Int
    let pins: [String: Set<String>]
    let setPin: (CommandCenterHome.RecentChat, Bool) -> Void
    let openChat: (CommandCenterHome.Target) async throws -> Void
    let openPack: (String) -> Void
    let updatePacks: ([WolfpackKit.Pack]) -> Void
    let createPack: () -> Void
    let settings: () -> Void
    let signedOut: () async -> Void
    @Binding var peoplePending: Int?

    @Binding var tab: MobileHomeTab
    @State private var navigation: MobileNavigation?
    @State private var activity: MobileChatActivity?
    @State private var error: String?
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    @State private var picker: ContactPicker?
    @State private var opening: Task<Void, Never>?
    @State private var chatOpening: ChatOpening?
    @State private var page: MobileChatsPage? = .recent
    @State private var live: CommandCenterHome?
    @State private var liveChecked: Date?
    @State private var liveFailed = false
    @State private var choosingAlpha = false
    @Environment(\.scenePhase) private var scene
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize
    @ScaledMetric(relativeTo: .caption2) private var tabIconSize: CGFloat = 19

    private struct ChatOpening {
        let id = UUID()
        let row: ChatOpeningRow
        let name: String
        var target: CommandCenterHome.Target?
        var phase = ChatOpeningPhase.waiting
    }

    private func openingPhase(for row: ChatOpeningRow) -> ChatOpeningPhase? {
        guard chatOpening?.row == row else { return nil }
        return chatOpening?.phase
    }

    private struct ContactPicker: Identifiable {
        let project: MobileNavigation.Project?
        let assign: Bool
        var id: String { (project?.id ?? "all") + (assign ? "/alpha" : "/chats") }
    }

    private var directory: MobileNavigation { navigation ?? .init(legacyPacks: cachedPacks) }
    private var browsingPacks: Bool { page == .packs }
    private var search: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var showsChatActivity: Bool { scene == .active && tab == .chats && visible }

    var body: some View {
        VStack(spacing: 0) {
            header
            if tab == .chats {
                chats
            } else {
                CommandCenterHomeView(client: client, palette: palette, admin: admin, outbox: workOutbox,
                                      visitKey: "work.visit." + startupScope.file.lastPathComponent + "." + startupScope.role, projects: directory.packs,
                                      selectChat: selectChat, openingPhase: openingPhase(for:),
                                      isOpeningChat: { opening != nil }, prepareDeck: {
                                          guard canNavigate(), visible, tab == .work else { return false }
                                          cancelOpening()
                                          return true
                                      }, signedOut: signedOut, visible: visible, peoplePending: $peoplePending)
            }
            if canManage { tabBar }
        }
        .background(palette.canvas.ignoresSafeArea())
        .foregroundStyle(palette.ink)
        .task(id: chatOpening?.id) {
            if let id = chatOpening?.id { await watchOpening(id) }
        }
        .task(id: scene == .active && visible ? tab : nil) {
            guard scene == .active, visible else { return }
            if navigation == nil, let saved = await startupCache.loadNavigation(startupScope),
               !Task.isCancelled, navigation == nil {
                navigation = saved
                restoreCachedPacks(saved.packs.map {
                    .init(id: $0.id, name: $0.name, icon: $0.icon, paused: $0.paused == true ? 1 : 0, colorTheme: $0.colorTheme)
                })
            }
            if tab == .work {
                // A quick tab switch can cancel the first Chats directory request.
                if navigation == nil, !Task.isCancelled { await reload() }
                return
            }
            while !Task.isCancelled {
                await reload()
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
            }
        }
        .task(id: showsChatActivity) {
            guard !Task.isCancelled else { return }
            activity = nil
            guard showsChatActivity else { return }
            await followChatActivity()
        }
        .task(id: liveWatch) {
            guard let liveWatch, liveWatch == .packs || live == nil else { return }
            repeat {
                await reloadLive()
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
            } while liveWatch == .packs && !Task.isCancelled
        }
        .onChange(of: page) { cancelOpening() }
        .sensoryFeedback(.selection, trigger: page)
        .onChange(of: visible) { _, isVisible in
            if !isVisible {
                searchFocused = false
                cancelOpening()
                picker = nil
            }
        }
        .onChange(of: tab) { cancelOpening() }
        .onChange(of: query) { cancelOpening() }
        .onDisappear { cancelOpening() }
        .sheet(item: $picker, onDismiss: cancelOpening) { chosen in
            MobileContactPicker(projects: chosen.project.map { [$0] } ?? directory.packs,
                                scoped: chosen.project != nil, assign: chosen.assign, palette: palette,
                                busy: choosingAlpha, close: { cancelOpening(); picker = nil },
                                openingPhase: openingPhase(for:), cancelOpening: cancelOpening,
                                createPack: chosen.project == nil && canManage ? {
                                    cancelOpening()
                                    picker = nil
                                    createPack()
                                } : nil,
                                openProject: { project in
                                    cancelOpening()
                                    picker = nil
                                    openPack(project.id)
                                },
                                select: { project, contact in
                if chosen.assign {
                    Task { await assignAlpha(contact, in: project) }
                } else {
                    selectChat(.pickerContact(project.id, contact.id), name: contact.name, target: project.target(for: contact))
                }
            }, selectGroup: { project, group in
                selectChat(.pickerGroup(project.id, group.id), name: group.name, target: project.target(for: group))
            })
            .presentationBackground(palette.canvas)
            .presentationDragIndicator(.visible)
            .interactiveDismissDisabled(choosingAlpha)
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            if let backToConversation {
                Button {
                    guard canNavigate() else { return }
                    cancelOpening()
                    backToConversation()
                } label: {
                    Image(systemName: "chevron.backward")
                        .font(.system(size: 17, weight: .semibold))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .foregroundStyle(palette.accent)
                .accessibilityLabel("Back to conversation")
                .accessibilityIdentifier("mobile-close-navigation")
            }
            Text(tab.rawValue)
                .font(WolfpackType.font(32, relativeTo: .largeTitle, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            if tab == .chats {
                Button {
                    guard canNavigate() else { return }
                    cancelOpening()
                    searchFocused = false
                    picker = .init(project: nil, assign: false)
                } label: {
                    Image(systemName: "square.and.pencil")
                        .font(.system(size: 21, weight: .medium))
                        .frame(width: 44, height: 44)
                }
                .foregroundStyle(palette.accent)
                .accessibilityLabel("New chat")
                .accessibilityIdentifier("mobile-all-chats")
            }
            Button {
                guard canNavigate() else { return }
                cancelOpening()
                settings()
            } label: {
                Image(systemName: "gearshape").font(.system(size: 21, weight: .medium))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Settings")
            .accessibilityIdentifier("command-center-settings")
        }
        .buttonStyle(.plain)
        .padding(.leading, 20)
        .padding(.trailing, 10)
        .padding(.vertical, 8)
        .background(palette.canvas)
    }

    /// Loaded once ahead of the first swipe, then kept fresh only while Packs is on screen.
    private var liveWatch: MobileChatsPage? {
        scene == .active && visible && tab == .chats ? page ?? .recent : nil
    }

    private var chats: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 14) {
                searchField
                if let error {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(error).font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                        Spacer(minLength: 4)
                        Button("Retry") { Task { await reload() } }
                            .foregroundStyle(palette.accent)
                    }
                }
                if search.isEmpty {
                    if let resumeCachedChat, navigation == nil || error != nil {
                        Button {
                            cancelOpening()
                            resumeCachedChat()
                        } label: {
                            Label("Resume saved conversation", systemImage: "bubble.left")
                                .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(palette.accent)
                    }
                    Picker("Chat list", selection: Binding { page ?? .recent } set: { show($0) }) {
                        Text("Recent").tag(MobileChatsPage.recent)
                        Text("Packs").tag(MobileChatsPage.packs)
                    }
                    .pickerStyle(.segmented)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 10)
            .frame(maxWidth: 620)
            if search.isEmpty {
                pages
            } else {
                column { searchResults }
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier("mobile-chats-home")
    }

    private func show(_ next: MobileChatsPage) {
        withAnimation(reduceMotion ? nil : .snappy) { page = next }
    }

    /// A horizontal swipe only ever moves between these two lists. Opening a chat takes a tap.
    private var pages: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 0) {
                column { recentPage }
                    .refreshable { await reload() }
                    .containerRelativeFrame(.horizontal)
                    .accessibilityHidden(browsingPacks)
                    .id(MobileChatsPage.recent)
                column { packsPage }
                    .refreshable {
                        await reload()
                        await reloadLive()
                    }
                    .containerRelativeFrame(.horizontal)
                    .accessibilityHidden(!browsingPacks)
                    .id(MobileChatsPage.packs)
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: $page)
        .scrollIndicators(.hidden)
    }

    private func column<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        ScrollView(.vertical) {
            content()
                .padding(.horizontal, 20)
                .padding(.top, 4)
                .padding(.bottom, 16)
                .frame(maxWidth: 620)
                .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    @ViewBuilder private var recentPage: some View {
        let list = directory.chatList(pins: pins)
        LazyVStack(alignment: .leading, spacing: 0) {
            if list.pinned.isEmpty && list.recent.isEmpty {
                if navigation == nil && error == nil {
                    loadingPacks
                } else {
                    Text("No recent conversations")
                        .font(WolfpackType.font(16, relativeTo: .body))
                        .foregroundStyle(palette.quiet)
                    Button("See your Packs") { show(.packs) }
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44)
                }
            }
            if !list.pinned.isEmpty {
                listLabel("Pinned", icon: "pin.fill")
                chatRows(list.pinned, pinned: true)
                if !list.recent.isEmpty { listLabel("Recent", icon: nil).padding(.top, 18) }
            }
            chatRows(list.recent, pinned: false)
            if list.pinned.isEmpty && !list.recent.isEmpty {
                Text("Touch and hold a chat to pin it.")
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 18)
            }
        }
    }

    private func listLabel(_ title: String, icon: String?) -> some View {
        HStack(spacing: 6) {
            if let icon { Image(systemName: icon).font(.system(size: 11)).accessibilityHidden(true) }
            Text(title).font(WolfpackType.font(13, relativeTo: .caption, weight: .semibold))
        }
        .foregroundStyle(palette.quiet)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .padding(.bottom, 4)
    }

    private func chatRows(_ chats: [CommandCenterHome.RecentChat], pinned: Bool) -> some View {
        ForEach(chats) { chat in
            let title = pinned ? "Unpin chat" : "Pin chat"
            let toggle = {
                withAnimation(reduceMotion ? nil : .snappy) { setPin(chat, !pinned) }
            }
            recentRow(chat)
                .contextMenu { Button(title, systemImage: pinned ? "pin.slash" : "pin", action: toggle) }
                .accessibilityAction(named: Text(title), toggle)
                // A row that keeps its identity across sections also keeps its old menu.
                .id((pinned ? "pinned/" : "recent/") + chat.id)
            if chat.id != chats.last?.id { divider }
        }
    }

    private var loadingPacks: some View {
        VStack(spacing: 12) {
            WolfpackLaunchEmblem(size: 112)
            WolfpackLoadingLine("Loading Packs", palette: palette)
        }
        .frame(maxWidth: .infinity)
    }

    private var packsPage: some View {
        let dens = PackDen.dens(in: directory, home: live)
        let lively = dens.filter(\.isLively)
        let resting = dens.filter { !$0.isLively }
        return LazyVStack(alignment: .leading, spacing: 14) {
            if !dens.isEmpty { briefing(dens) }
            if admin { chiefRow }
            if dens.isEmpty {
                if navigation == nil && error == nil { loadingPacks }
                else { Text("No Packs yet").foregroundStyle(palette.quiet) }
            }
            ForEach(lively) { den in
                PackDenCard(den: den, palette: palette, iconURL: iconURL(den.project), moving: visible && browsingPacks,
                            unread: { unread(den.id, $0) }, openingPhase: openingPhase(for:),
                            openPack: {
                                cancelOpening()
                                openPack(den.id)
                            }, openWolf: { wolf in
                                selectChat(.wolf(den.id, wolf.id), name: wolf.contact.name, target: den.project.target(for: wolf.contact))
                            }, openLine: { line in
                                selectChat(.packLine(den.id, line.id), name: line.agent, target: line.target)
                            }, showAll: {
                                cancelOpening()
                                picker = .init(project: den.project, assign: false)
                            }) { packOptions(den.project) }
            }
            if !resting.isEmpty {
                if !lively.isEmpty { sectionTitle(live == nil ? "Packs" : "Resting").padding(.top, 6) }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top),
                                         count: textSize.isAccessibilitySize ? 1 : 2), spacing: 12) {
                    ForEach(resting) { den in
                        let row = ChatOpeningRow.alpha(den.id, den.project.alpha?.thread)
                        PackDenTile(den: den, palette: palette, iconURL: iconURL(den.project), caption: caption(den),
                                    unread: packUnread(den.project), phase: openingPhase(for: row),
                                    open: {
                                        cancelOpening()
                                        openPack(den.id)
                                    }) { packOptions(den.project) }
                    }
                }
            }
        }
    }

    private func briefing(_ dens: [PackDen]) -> some View {
        let words = PackDen.briefing(dens)
        return VStack(alignment: .leading, spacing: 3) {
            if live != nil {
                Text(words.title)
                    .font(WolfpackType.font(24, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Text(words.detail)
                    .font(WolfpackType.font(15, relativeTo: .subheadline))
                    .foregroundStyle(palette.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if liveFailed {
                Text(liveChecked.map { "Couldn’t refresh. Last checked \(WolfpackDate.label($0, inSentence: true))." }
                     ?? "Couldn’t check who’s working. Pull down to try again.")
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
            } else if live == nil {
                WolfpackLoadingLine("Checking who’s working", palette: palette)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 4)
    }

    private func caption(_ den: PackDen) -> String {
        guard let alpha = den.project.alpha else {
            return "Open Pack"
        }
        return alpha.name + (den.project.paused == true ? " · Paused" : "")
    }

    private func iconURL(_ pack: MobileNavigation.Project) -> URL? {
        // The root's copy is updated as soon as an icon is saved; the directory catches up on its next load.
        PackHome.iconURL(icon: cachedPacks.first(where: { $0.id == pack.id })?.icon ?? pack.icon, server: client.config.api)
    }

    private func packUnread(_ pack: MobileNavigation.Project) -> Int {
        Set((pack.contacts ?? []).map(\.thread) + (pack.groups ?? []).map(\.thread) + (pack.alpha.map { [$0.thread] } ?? []))
            .reduce(0) { $0 + unread(pack.id, $1) }
    }

    private var searchField: some View {
        HStack(spacing: 9) {
            Image(systemName: "magnifyingglass").foregroundStyle(palette.quiet)
                .accessibilityHidden(true)
            TextField("Find a chat or Pack", text: $query)
                .font(WolfpackType.font(16, relativeTo: .body))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($searchFocused)
                .accessibilityIdentifier("mobile-chat-search")
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(palette.quiet)
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 10)
        .frame(minHeight: 48)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
        .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    private var chiefRow: some View {
        let count = directory.chief.map { unread($0.pack, $0.thread) } ?? 0
        let phase = openingPhase(for: .chief)
        let working = isWorking(directory.chief)
        return Button {
            selectChat(.chief, name: "Chief", target: directory.chief)
        } label: {
            HStack(spacing: 13) {
                WolfpackFace(color: "coral").frame(width: 44, height: 44)
                    .frame(width: 56, height: 56)
                    .background(palette.accent.opacity(0.13), in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(navigation != nil && directory.chief == nil ? "Set up Chief" : "Chief").font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                    Text("Across all your Packs").font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                    if working { workingLabel }
                }
                Spacer(minLength: 0)
                unreadDot(count)
                ChatOpeningIndicator(phase: phase, palette: palette)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 17))
            .overlay { RoundedRectangle(cornerRadius: 17).strokeBorder(palette.line).allowsHitTesting(false) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .chatOpeningAccessibility(phase, unread: count, detail: working ? "Working" : "")
        .accessibilityIdentifier("mobile-chief-chat")
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
            .foregroundStyle(palette.ink)
            .accessibilityAddTraits(.isHeader)
    }

    private func alphaRow(_ pack: MobileNavigation.Project) -> some View {
        let count = pack.alpha.map { unread(pack.id, $0.thread) } ?? 0
        let row = ChatOpeningRow.alpha(pack.id, pack.alpha?.thread)
        let phase = openingPhase(for: row)
        let working = isWorking(pack.alpha.map { pack.target(for: $0) })
        return HStack(spacing: 4) {
            Button {
                openAlpha(pack)
            } label: {
                HStack(spacing: 13) {
                    if let alpha = pack.alpha { face(alpha.color, glasses: alpha.glasses, packColor: pack.colorTheme) }
                    else { PackHeaderIcon(url: PackHome.iconURL(icon: pack.icon, server: client.config.api), size: 44)
                            .frame(width: 60, height: 60).accessibilityHidden(true) }
                    VStack(alignment: .leading, spacing: 4) {
                        Text(pack.alpha?.name ?? pack.name)
                            .font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                        Text(pack.alpha == nil
                             ? (pack.contacts?.isEmpty == false && canManage ? "Choose an Alpha" : "Open Pack")
                             : pack.name + (pack.paused == true ? " · Paused" : ""))
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                        if working { workingLabel }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    unreadDot(count)
                    ChatOpeningIndicator(phase: phase, palette: palette)
                }
                .frame(minHeight: 68)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .chatOpeningAccessibility(phase, unread: count, detail: working ? "Working" : "")
            .accessibilityIdentifier("mobile-alpha-" + pack.id)
            packOptions(pack)
        }
    }

    private func openAlpha(_ pack: MobileNavigation.Project) {
        let row = ChatOpeningRow.alpha(pack.id, pack.alpha?.thread)
        if let alpha = pack.alpha {
            selectChat(row, name: alpha.name, target: pack.target(for: alpha))
        } else {
            cancelOpening()
            if pack.contacts?.isEmpty == false {
                picker = .init(project: pack, assign: canManage)
            } else {
                openPack(pack.id)
            }
        }
    }

    private func packOptions(_ pack: MobileNavigation.Project) -> some View {
        Menu {
            if let alpha = pack.alpha {
                Button("Chat with " + alpha.name, systemImage: "bubble.left") { openAlpha(pack) }
            }
            if let contacts = pack.contacts, !contacts.isEmpty {
                Button("All chats", systemImage: "bubble.left.and.bubble.right") {
                    cancelOpening()
                    picker = .init(project: pack, assign: false)
                }
                if canManage {
                    Button(pack.alpha == nil ? "Choose Alpha" : "Change Alpha", systemImage: "person.crop.circle.badge.checkmark") {
                        cancelOpening()
                        picker = .init(project: pack, assign: true)
                    }
                }
            }
            Button("Pack details", systemImage: "square.stack.3d.up") {
                cancelOpening()
                openPack(pack.id)
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(palette.quiet)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Options for " + pack.name)
        .accessibilityIdentifier("mobile-pack-options-" + pack.id)
    }

    private func recentRow(_ chat: CommandCenterHome.RecentChat) -> some View {
        let count = unread(chat.pack, chat.thread)
        let pack = directory.packs.first { $0.id == chat.pack }
        let preview = chat.plainPreview.map { preview in
            chat.sender.map { $0 + ": " + preview } ?? preview
        }
        let timestamp = chat.date.map { date in
            WolfpackDate.label(date, .compact)
        }
        let spokenLabel = [chat.title, chat.packName, timestamp, preview].compactMap { $0 }.joined(separator: ", ")
        let row = ChatOpeningRow.recent(chat.id)
        let phase = openingPhase(for: row)
        let working = isWorking(chat.target)
        return Button {
            selectChat(row, name: chat.title, target: chat.target)
        } label: {
            HStack(alignment: .center, spacing: 10) {
                recentAvatar(chat, pack: pack)
                VStack(alignment: .leading, spacing: 4) {
                    recentHeading(chat.title, timestamp: timestamp)
                    if let preview {
                        Text(preview)
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if working { workingLabel }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                unreadDot(count)
                ChatOpeningIndicator(phase: phase, palette: palette)
            }
            .padding(.vertical, 6)
            .frame(minHeight: 64)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(spokenLabel))
        .chatOpeningAccessibility(phase, unread: count, detail: working ? "Working" : "")
        .accessibilityIdentifier("recent-chat-" + chat.id)
    }

    private func recentAvatar(_ chat: CommandCenterHome.RecentChat, pack: MobileNavigation.Project?) -> some View {
        Group {
            if chat.isGroup == true {
                Image(systemName: "person.2.fill").font(.system(size: 21))
                    .foregroundStyle(palette.accent)
                    .frame(width: 60, height: 60)
                    .background(palette.surface, in: Circle())
            } else {
                face(chat.color, glasses: chat.glasses, packColor: nil)
            }
        }
        // Reserve room for the badge at the edge instead of pushing it into the face.
        .padding(.trailing, 3)
        .padding(.bottom, 3)
        .overlay(alignment: .bottomTrailing) {
            PackHeaderIcon(url: PackHome.iconURL(icon: pack?.icon, server: client.config.api), size: 14)
                .foregroundStyle(palette.ink)
                .frame(width: 22, height: 22)
                .background(palette.surface, in: Circle())
                .overlay { Circle().strokeBorder(palette.packAccent(pack?.colorTheme), lineWidth: 2) }
                .allowsHitTesting(false)
        }
        .accessibilityHidden(true)
    }

    private func recentHeading(_ title: String, timestamp: String?) -> some View {
        let name = Text(title).font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
        let time = timestamp.map {
            Text($0).font(WolfpackType.font(13, relativeTo: .caption)).foregroundStyle(palette.quiet)
        }
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                name
                Spacer(minLength: 0)
                if let time { time }
            }
            VStack(alignment: .leading, spacing: 2) {
                name
                if let time { time }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var searchResults: some View {
        let packs = directory.packs
        let matchesPack = packs.contains { pack in
            pack.name.localizedCaseInsensitiveContains(search) ||
            (pack.contacts ?? []).contains { $0.name.localizedCaseInsensitiveContains(search) }
        }
        let matchesGroup = packs.contains { pack in
            (pack.groups ?? []).contains {
                $0.name.localizedCaseInsensitiveContains(search) || pack.name.localizedCaseInsensitiveContains(search)
            }
        }
        let matchesChief = admin && "chief".localizedCaseInsensitiveContains(search)
        return VStack(alignment: .leading, spacing: 2) {
            if !matchesPack && !matchesChief && !matchesGroup {
                Text("No matching chats").foregroundStyle(palette.quiet)
                    .font(WolfpackType.font(16, relativeTo: .body))
                    .padding(.vertical, 20)
            }
            if admin && "chief".localizedCaseInsensitiveContains(search) { chiefRow }
            ForEach(packs) { pack in
                let matching = (pack.contacts ?? []).filter {
                    $0.name.localizedCaseInsensitiveContains(search) || pack.name.localizedCaseInsensitiveContains(search)
                }
                if matching.isEmpty && pack.name.localizedCaseInsensitiveContains(search) {
                    alphaRow(pack)
                }
                ForEach(matching) { contact in
                    let count = unread(pack.id, contact.thread)
                    let row = ChatOpeningRow.searchContact(pack.id, contact.id)
                    let phase = openingPhase(for: row)
                    let working = isWorking(pack.target(for: contact))
                    Button {
                        selectChat(row, name: contact.name, target: pack.target(for: contact))
                    } label: {
                        HStack(spacing: 13) {
                            face(contact.color, glasses: contact.glasses, packColor: pack.colorTheme)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(contact.name).font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                                Text(pack.name).font(WolfpackType.font(14, relativeTo: .subheadline))
                                    .foregroundStyle(palette.quiet)
                                if working { workingLabel }
                            }
                            Spacer(minLength: 0)
                            unreadDot(count)
                            ChatOpeningIndicator(phase: phase, palette: palette)
                        }
                        .frame(minHeight: 64)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .chatOpeningAccessibility(phase, unread: count, detail: working ? "Working" : "")
                    divider
                }
                ForEach((pack.groups ?? []).filter {
                    $0.name.localizedCaseInsensitiveContains(search) || pack.name.localizedCaseInsensitiveContains(search)
                }) { group in
                    let count = unread(pack.id, group.thread)
                    let row = ChatOpeningRow.searchGroup(pack.id, group.id)
                    let phase = openingPhase(for: row)
                    Button {
                        selectChat(row, name: group.name, target: pack.target(for: group))
                    } label: {
                        HStack(spacing: 13) {
                            Image(systemName: "person.2.fill").font(.system(size: 21))
                                .foregroundStyle(palette.accent)
                                .frame(width: 60, height: 60)
                                .background(palette.packAvatar(pack.colorTheme), in: Circle())
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(group.name).font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                                Text(pack.name).font(WolfpackType.font(14, relativeTo: .subheadline))
                                    .foregroundStyle(palette.quiet)
                            }
                            Spacer(minLength: 0)
                            unreadDot(count)
                            ChatOpeningIndicator(phase: phase, palette: palette)
                        }
                        .frame(minHeight: 64)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .chatOpeningAccessibility(phase, unread: count)
                    .accessibilityIdentifier("mobile-search-group-" + group.id)
                    divider
                }
            }
        }
    }

    private func face(_ color: String?, glasses: Bool?, packColor: String?) -> some View {
        WolfpackFace(color: color ?? "coral", glasses: glasses ?? false)
            .frame(width: 48, height: 48)
            .frame(width: 60, height: 60)
            .background(palette.packAvatar(packColor), in: Circle())
            .accessibilityHidden(true)
    }

    @ViewBuilder private func unreadDot(_ count: Int) -> some View {
        if count > 0 {
            Circle()
                .fill(palette.accent)
                .frame(width: 8, height: 8)
                .accessibilityHidden(true)
        }
    }

    private var divider: some View {
        Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 73).accessibilityHidden(true)
    }

    private var tabBar: some View {
        HStack(spacing: 0) {
            tabButton(.chats, icon: "bubble.left.and.bubble.right")
            tabButton(.work, icon: "waveform.path.ecg")
        }
        .padding(.top, 8)
        .background(palette.surface, ignoresSafeAreaEdges: [])
        .overlay(alignment: .top) {
            Rectangle().fill(palette.line.opacity(0.65)).frame(height: 1)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    private func tabButton(_ choice: MobileHomeTab, icon: String) -> some View {
        let selected = tab == choice
        return Button {
            searchFocused = false
            cancelOpening()
            tab = choice
        } label: {
            VStack(spacing: 2) {
                Image(systemName: icon)
                    .font(.system(size: tabIconSize, weight: selected ? .semibold : .regular))
                    .frame(height: tabIconSize + 2)
                    .accessibilityHidden(true)
                Text(choice.rawValue)
                    .font(WolfpackType.font(11, relativeTo: .caption2, weight: selected ? .semibold : .medium))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, minHeight: 46)
            .foregroundStyle(selected ? palette.accent : palette.quiet)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("mobile-tab-" + choice.rawValue.lowercased())
    }

    private func isWorking(_ target: CommandCenterHome.Target?) -> Bool {
        showsChatActivity && activity?.isWorking(target) == true
    }

    private var workingLabel: some View {
        Label("Working", systemImage: "waveform")
            .font(WolfpackType.font(13, relativeTo: .caption, weight: .semibold))
            .foregroundStyle(palette.accent)
            .accessibilityHidden(true)
    }

    private func followChatActivity() async {
        while !Task.isCancelled {
            do {
                let update = try await client.mobileChatActivity(admin: admin)
                guard !Task.isCancelled, showsChatActivity else { return }
                activity = update
                guard update != nil else { return }
            } catch WolfpackError.signedOut {
                if !Task.isCancelled {
                    activity = nil
                    await signedOut()
                }
                return
            } catch WolfpackError.server(403, _) {
                if !Task.isCancelled { activity = nil }
                return
            } catch {
                guard !Task.isCancelled else { return }
                activity = nil
            }
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
        }
    }

    private func reloadLive() async {
        do {
            let result = try await client.commandCenterHome(admin: admin, activityFeed: true, workFeed: true)
            // Cards must not reorder under a pending selection.
            guard !Task.isCancelled, opening == nil else { return }
            withAnimation(reduceMotion || live == nil ? nil : .snappy) { live = result }
            liveChecked = Date()
            liveFailed = false
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch WolfpackError.server(403, _) {
            guard !Task.isCancelled else { return }
            live = nil
            liveChecked = nil
            liveFailed = true
        } catch {
            if !Task.isCancelled { liveFailed = true }
        }
    }

    private func reload() async {
        do {
            let result = try await client.mobileNavigation(admin: admin)
            // A concurrent refresh must not reorder the list under the pending selection.
            guard !Task.isCancelled, opening == nil else { return }
            navigation = result
            updatePacks(result.packs.map {
                .init(id: $0.id, name: $0.name, icon: $0.icon, paused: $0.paused == true ? 1 : 0, colorTheme: $0.colorTheme)
            })
            error = nil
            await startupCache.saveNavigation(result, in: startupScope)
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch WolfpackError.server(403, _) {
            guard !Task.isCancelled else { return }
            navigation = nil
            await startupCache.clearNavigation(startupScope)
            if opening == nil { error = "Couldn’t refresh chats. Check your Pack access." }
        } catch {
            if !Task.isCancelled, opening == nil { self.error = "Couldn’t refresh chats. Your Packs are still available." }
        }
    }

    @MainActor private func selectChat(_ row: ChatOpeningRow, name: String, target: CommandCenterHome.Target?) {
        guard canNavigate(), visible, tab == row.tab else { return }
        let destination: CommandCenterHome.Target?
        if let current = chatOpening, current.row == row {
            switch current.phase {
            case .waiting: return
            case .loading:
                cancelOpening()
                UIAccessibility.post(notification: .announcement, argument: "Canceled opening \(current.name).")
                return
            case .failed: destination = current.target
            }
        } else {
            destination = target
        }
        cancelOpening()
        let attempt = ChatOpening(row: row, name: name, target: destination)
        chatOpening = attempt
        opening = Task {
            guard !Task.isCancelled, chatOpening?.id == attempt.id else { return }
            do {
                let resolved: CommandCenterHome.Target
                if let target = attempt.target { resolved = target }
                else { resolved = try await client.setupChief() }
                guard !Task.isCancelled, chatOpening?.id == attempt.id else { return }
                guard canNavigate(), visible, tab == row.tab else { throw CancellationError() }
                chatOpening?.target = resolved
                // The root checks this task's cancellation before committing the exact Pack/thread.
                try await openChat(resolved)
                guard !Task.isCancelled, chatOpening?.id == attempt.id else { return }
                chatOpening = nil
                opening = nil
                picker = nil
                query = ""
            } catch WolfpackError.signedOut {
                guard !Task.isCancelled, chatOpening?.id == attempt.id else { return }
                chatOpening = nil
                opening = nil
                await signedOut()
            } catch is CancellationError {
                guard chatOpening?.id == attempt.id else { return }
                chatOpening = nil
                opening = nil
            } catch {
                guard !Task.isCancelled else { return }
                failOpening(attempt.id)
            }
        }
    }

    @MainActor private func watchOpening(_ id: UUID) async {
        do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
        guard !Task.isCancelled, let attempt = chatOpening, attempt.id == id, opening != nil else { return }
        chatOpening?.phase = .loading
        UIAccessibility.post(notification: .announcement, argument: "Opening \(attempt.name). Activate again to cancel.")
        // The request owns its timeout. Keep the row cancellable while it is
        // waiting for the server, including on a slow cellular connection.
    }

    private func failOpening(_ id: UUID) {
        guard let attempt = chatOpening, attempt.id == id, opening != nil else { return }
        opening?.cancel()
        opening = nil
        chatOpening?.phase = .failed
        UIAccessibility.post(notification: .announcement, argument: "Couldn’t open \(attempt.name). Activate again to retry.")
    }

    private func cancelOpening() {
        opening?.cancel()
        opening = nil
        chatOpening = nil
    }

    @MainActor private func assignAlpha(_ contact: MobileNavigation.Contact, in project: MobileNavigation.Project) async {
        guard !choosingAlpha else { return }
        choosingAlpha = true
        defer { choosingAlpha = false }
        do {
            let result = try await client.setPackAlpha(pack: project.id, member: contact.member)
            guard result.member == contact.member, result.thread == contact.thread else {
                throw WolfpackError.invalidResponse
            }
            picker = nil
            await reload()
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            picker = nil
            self.error = "Couldn’t save the Alpha. Refresh and try again."
        }
    }
}

enum ChatOpeningRow: Equatable {
    case chief, alpha(String, String?), recent(String)
    case wolf(String, String), packLine(String, String)
    case searchContact(String, String), searchGroup(String, String)
    case pickerContact(String, String), pickerGroup(String, String)
    case activityWork(String), activityOutcome(String), activityDeck

    var tab: MobileHomeTab {
        switch self {
        case .activityWork, .activityOutcome, .activityDeck: .work
        default: .chats
        }
    }
}

enum ChatOpeningPhase: Equatable {
    case waiting, loading, failed

    var status: String {
        switch self {
        case .waiting: ""
        case .loading: "Opening chat"
        case .failed: "Couldn’t open chat"
        }
    }

    var hint: String {
        switch self {
        case .waiting: ""
        case .loading: "Cancel opening this chat"
        case .failed: "Retry opening this chat"
        }
    }
}

/// The row remains the same button and the symbol always occupies the same slot.
struct ChatOpeningIndicator: View {
    let phase: ChatOpeningPhase?
    let palette: WolfpackPalette

    private var symbol: String {
        switch phase {
        case nil, .waiting, .loading: "chevron.right"
        case .failed: "arrow.clockwise.circle"
        }
    }

    var body: some View {
        Group {
            if phase == .loading {
                ProgressView()
                    .controlSize(.small)
                    .tint(palette.accent)
            } else {
                Image(systemName: symbol)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle((phase?.status.isEmpty ?? true) ? palette.quiet : palette.accent)
            }
        }
        .frame(width: 22, height: 22)
        .accessibilityHidden(true)
    }
}

extension View {
    func chatOpeningAccessibility(_ phase: ChatOpeningPhase?, unread: Int = 0, detail: String = "") -> some View {
        let parts = [detail, unread > 0 ? "\(unread) unread" : "", phase?.status ?? ""]
        return accessibilityValue(parts.filter { !$0.isEmpty }.joined(separator: ", "))
            .accessibilityHint(phase?.hint ?? "")
    }
}

private struct MobileContactPicker: View {
    let projects: [MobileNavigation.Project]
    let scoped: Bool
    let assign: Bool
    let palette: WolfpackPalette
    let busy: Bool
    let close: () -> Void
    let openingPhase: (ChatOpeningRow) -> ChatOpeningPhase?
    let cancelOpening: () -> Void
    let createPack: (() -> Void)?
    let openProject: (MobileNavigation.Project) -> Void
    let select: (MobileNavigation.Project, MobileNavigation.Contact) -> Void
    let selectGroup: (MobileNavigation.Project, MobileNavigation.Group) -> Void
    @State private var query = ""

    private var hasMatches: Bool {
        projects.contains { project in
            project.name.localizedCaseInsensitiveContains(query) ||
            (project.contacts ?? []).contains { $0.name.localizedCaseInsensitiveContains(query) } ||
            (!assign && (project.groups ?? []).contains { $0.name.localizedCaseInsensitiveContains(query) })
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(assign ? "Choose Alpha" : "New chat")
                        .font(WolfpackType.font(24, relativeTo: .title2, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                    if scoped, let project = projects.first {
                        Text(project.name)
                            .font(WolfpackType.font(15, relativeTo: .body))
                            .foregroundStyle(palette.quiet)
                    }
                }
                Spacer(minLength: 0)
                if let createPack {
                    Button(action: createPack) {
                        Image(systemName: "plus").font(.system(size: 20, weight: .medium))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Create a Pack")
                }
                Button("Done", action: close)
                    .frame(minHeight: 44)
                    .disabled(busy)
            }
            .padding(.top, 14)
            TextField("Find a wolf or chat", text: $query)
                .font(WolfpackType.font(16, relativeTo: .body))
                .padding(12)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                .autocorrectionDisabled()
            if busy { WolfpackLoadingLine("Saving Alpha", palette: palette) }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(projects) { project in
                        let packMatches = query.isEmpty || project.name.localizedCaseInsensitiveContains(query)
                        let contacts = (project.contacts ?? []).filter {
                            packMatches || $0.name.localizedCaseInsensitiveContains(query)
                        }
                        let groups = assign ? [] : (project.groups ?? []).filter {
                            packMatches || $0.name.localizedCaseInsensitiveContains(query)
                        }
                        if !contacts.isEmpty || !groups.isEmpty || project.contacts == nil && packMatches {
                            if !scoped {
                                Text(project.name)
                                    .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                                    .accessibilityAddTraits(.isHeader)
                                    .padding(.top, 18)
                            }
                            ForEach(contacts) { contact in
                                let phase = openingPhase(.pickerContact(project.id, contact.id))
                                Button { select(project, contact) } label: {
                                    HStack(spacing: 12) {
                                        WolfpackFace(color: contact.color ?? "coral", glasses: contact.glasses ?? false)
                                            .frame(width: 46, height: 46)
                                            .frame(width: 58, height: 58)
                                            .background(palette.packAvatar(project.colorTheme), in: Circle())
                                            .accessibilityHidden(true)
                                        Text(contact.name).font(WolfpackType.font(17, relativeTo: .headline))
                                        Spacer(minLength: 0)
                                        if project.alpha?.id == contact.id {
                                            Image(systemName: "checkmark.circle.fill").foregroundStyle(palette.accent)
                                                .accessibilityLabel("Current Alpha")
                                        }
                                        if !assign { ChatOpeningIndicator(phase: phase, palette: palette) }
                                    }
                                    .frame(minHeight: 68)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .disabled(busy)
                                .chatOpeningAccessibility(phase)
                                .accessibilityIdentifier("mobile-contact-" + contact.id)
                                Divider().overlay(palette.line).accessibilityHidden(true)
                            }
                            ForEach(groups) { group in
                                let phase = openingPhase(.pickerGroup(project.id, group.id))
                                Button { selectGroup(project, group) } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "person.2.fill")
                                            .foregroundStyle(palette.accent)
                                            .frame(width: 58, height: 58)
                                            .background(palette.packAvatar(project.colorTheme), in: Circle())
                                            .accessibilityHidden(true)
                                        Text(group.name).font(WolfpackType.font(17, relativeTo: .headline))
                                        Spacer(minLength: 0)
                                        ChatOpeningIndicator(phase: phase, palette: palette)
                                    }
                                    .frame(minHeight: 68)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .chatOpeningAccessibility(phase)
                                .accessibilityIdentifier("mobile-group-" + group.id)
                                Divider().overlay(palette.line).accessibilityHidden(true)
                            }
                            if project.contacts == nil {
                                Button("Open Pack") { openProject(project) }
                                    .frame(minHeight: 44)
                            }
                        }
                    }
                    if !query.isEmpty && !hasMatches {
                        Text("No matching chats").foregroundStyle(palette.quiet)
                            .font(WolfpackType.font(16, relativeTo: .body))
                            .padding(.vertical, 16)
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .onChange(of: query) { cancelOpening() }
        .padding(.horizontal, 20)
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
    }
}
