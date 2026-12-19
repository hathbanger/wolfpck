import SwiftUI
import WolfpackKit
import WolfpackUI

/// The iPhone's conversation index. Work is one distinct destination, and
/// opening any conversation always leaves the index rather than stacking it.
enum MobileHomeTab: String { case chats = "Chats", activity = "Activity" }

struct MobileHomeView: View {
    let client: WolfpackClient
    let palette: WolfpackPalette
    let admin: Bool
    let canManage: Bool
    let visible: Bool
    let cachedPacks: [WolfpackKit.Pack]
    let resumeCachedChat: (() -> Void)?
    let unread: (String, String) -> Int
    let openChat: (CommandCenterHome.Target) async throws -> Void
    let openPack: (String) -> Void
    let updatePacks: ([WolfpackKit.Pack]) -> Void
    let createPack: () -> Void
    let settings: () -> Void
    let signedOut: () async -> Void
    @Binding var peoplePending: Int?

    @Binding var tab: MobileHomeTab
    @State private var navigation: MobileNavigation?
    @State private var error: String?
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    @State private var picker: ContactPicker?
    @State private var opening: Task<Void, Never>?
    @State private var openingLabel: String?
    @State private var choosingAlpha = false
    @Environment(\.scenePhase) private var scene

    private struct ContactPicker: Identifiable {
        let project: MobileNavigation.Project?
        let assign: Bool
        var id: String { (project?.id ?? "all") + (assign ? "/alpha" : "/chats") }
    }

    private var directory: MobileNavigation { navigation ?? .init(legacyPacks: cachedPacks) }
    private var search: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(spacing: 0) {
            header
            if tab == .chats {
                chats
            } else {
                CommandCenterHomeView(client: client, palette: palette, admin: admin,
                                      openChat: openChat, signedOut: signedOut, visible: visible, peoplePending: $peoplePending)
            }
            if canManage { tabBar }
        }
        .background(palette.canvas.ignoresSafeArea())
        .foregroundStyle(palette.ink)
        .task(id: scene == .active && tab == .chats && visible) {
            guard scene == .active, tab == .chats, visible else { return }
            while !Task.isCancelled {
                await reload()
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
            }
        }
        .onChange(of: visible) { _, isVisible in if !isVisible { searchFocused = false; cancelOpening() } }
        .onDisappear { opening?.cancel() }
        .sheet(item: $picker) { chosen in
            MobileContactPicker(projects: chosen.project.map { [$0] } ?? directory.packs,
                                scoped: chosen.project != nil, assign: chosen.assign, palette: palette,
                                busy: choosingAlpha, close: { picker = nil },
                                createPack: chosen.project == nil && canManage ? {
                                    picker = nil
                                    createPack()
                                } : nil,
                                openProject: { project in
                                    picker = nil
                                    openPack(project.id)
                                },
                                select: { project, contact in
                if chosen.assign {
                    Task { await assignAlpha(contact, in: project) }
                } else {
                    picker = nil
                    beginOpening(contact.name) { try await openChat(project.target(for: contact)) }
                }
            }, selectGroup: { project, group in
                picker = nil
                beginOpening(group.name) { try await openChat(project.target(for: group)) }
            })
            .presentationBackground(palette.canvas)
            .presentationDragIndicator(.visible)
            .interactiveDismissDisabled(choosingAlpha)
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            Text(tab.rawValue)
                .font(WolfpackType.font(32, relativeTo: .largeTitle, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            Button(action: settings) {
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

    private var chats: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                searchField
                if let openingLabel {
                    HStack(spacing: 10) {
                        WolfpackLoadingLine("Opening " + openingLabel, palette: palette)
                        Spacer(minLength: 8)
                        Button("Cancel") { cancelOpening() }
                            .frame(minHeight: 44)
                            .foregroundStyle(palette.accent)
                    }
                    .font(WolfpackType.font(15, relativeTo: .body))
                    .accessibilityIdentifier("mobile-opening-chat")
                }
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
                        Button(action: resumeCachedChat) {
                            Label("Resume saved conversation", systemImage: "bubble.left")
                                .font(WolfpackType.font(16, relativeTo: .body, weight: .semibold))
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(palette.accent)
                    }
                    if admin {
                        chiefRow
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        sectionTitle("Pack Alphas")
                        Spacer(minLength: 0)
                        Button {
                            searchFocused = false
                            picker = .init(project: nil, assign: false)
                        } label: {
                            Text("All chats")
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                                .foregroundStyle(palette.accent)
                                .frame(minHeight: 44)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("mobile-all-chats")
                        .disabled(opening != nil)
                    }
                    if directory.packs.isEmpty {
                        if navigation == nil && error == nil {
                            WolfpackLoadingLine("Loading Packs", palette: palette)
                        } else {
                            Text("No Packs yet").foregroundStyle(palette.quiet)
                        }
                    } else {
                        VStack(spacing: 0) {
                            ForEach(directory.packs) { pack in
                                alphaRow(pack)
                                if pack.id != directory.packs.last?.id { divider }
                            }
                        }
                    }
                    let recents = recentChats
                    if !recents.isEmpty {
                        sectionTitle("Recent chats")
                        VStack(spacing: 0) {
                            ForEach(recents) { chat in
                                recentRow(chat)
                                if chat.id != recents.last?.id { divider }
                            }
                        }
                    }
                } else {
                    searchResults
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
            .frame(maxWidth: 620)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await reload() }
        .accessibilityIdentifier("mobile-chats-home")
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
        Button {
            beginOpening("Chief") {
                let target: CommandCenterHome.Target
                if let current = directory.chief { target = current }
                else { target = try await client.setupChief() }
                try await openChat(target)
            }
        } label: {
            HStack(spacing: 13) {
                WolfpackFace(color: "coral").frame(width: 52, height: 52)
                    .frame(width: 66, height: 66)
                    .background(palette.accent.opacity(0.13), in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(navigation != nil && directory.chief == nil ? "Set up Chief" : "Chief").font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                    Text("Across all your Packs").font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                }
                Spacer(minLength: 0)
                if let chief = directory.chief { unreadBadge(unread(chief.pack, chief.thread)) }
                chevron
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 17))
            .overlay { RoundedRectangle(cornerRadius: 17).strokeBorder(palette.line).allowsHitTesting(false) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(opening != nil)
        .accessibilityIdentifier("mobile-chief-chat")
    }

    private func sectionTitle(_ title: String) -> some View {
        Text(title)
            .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
            .foregroundStyle(palette.ink)
            .accessibilityAddTraits(.isHeader)
    }

    private func alphaRow(_ pack: MobileNavigation.Project) -> some View {
        HStack(spacing: 4) {
            Button {
                if let alpha = pack.alpha {
                    beginOpening(alpha.name) { try await openChat(pack.target(for: alpha)) }
                } else if pack.contacts?.isEmpty == false {
                    picker = .init(project: pack, assign: canManage)
                } else {
                    openPack(pack.id)
                }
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
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if let alpha = pack.alpha { unreadBadge(unread(pack.id, alpha.thread)) }
                    chevron
                }
                .frame(minHeight: 68)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(opening != nil)
            .accessibilityIdentifier("mobile-alpha-" + pack.id)
            Menu {
                if let contacts = pack.contacts, !contacts.isEmpty {
                    Button("All chats", systemImage: "bubble.left.and.bubble.right") {
                        picker = .init(project: pack, assign: false)
                    }
                    if canManage {
                        Button(pack.alpha == nil ? "Choose Alpha" : "Change Alpha", systemImage: "person.crop.circle.badge.checkmark") {
                            picker = .init(project: pack, assign: true)
                        }
                    }
                }
                Button("Pack details", systemImage: "square.stack.3d.up") { openPack(pack.id) }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 19, weight: .semibold))
                    .foregroundStyle(palette.quiet)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Options for " + pack.name)
            .accessibilityIdentifier("mobile-pack-options-" + pack.id)
            .disabled(opening != nil)
        }
    }

    private var recentChats: [CommandCenterHome.RecentChat] {
        let leads = Set(directory.packs.compactMap { pack in pack.alpha.map { pack.id + "/" + $0.thread } })
        return (directory.recentChats ?? []).filter { !leads.contains($0.id) }
    }

    private func recentRow(_ chat: CommandCenterHome.RecentChat) -> some View {
        Button {
            beginOpening(chat.title) { try await openChat(chat.target) }
        } label: {
            HStack(alignment: .center, spacing: 13) {
                if chat.isGroup == true {
                    Image(systemName: "person.2.fill").font(.system(size: 21))
                        .foregroundStyle(palette.accent)
                        .frame(width: 60, height: 60)
                        .background(palette.packAvatar(color(for: chat.pack)), in: Circle())
                        .accessibilityHidden(true)
                } else {
                    face(chat.color, glasses: chat.glasses, packColor: color(for: chat.pack))
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(chat.title).font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                    Text(chat.packName).font(WolfpackType.font(13, relativeTo: .caption))
                        .foregroundStyle(palette.quiet)
                    if let preview = chat.preview {
                        Text(chat.sender.map { $0 + ": " + preview } ?? preview)
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                            .lineLimit(2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                unreadBadge(unread(chat.pack, chat.thread))
                chevron
            }
            .padding(.vertical, 10)
            .frame(minHeight: 64)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(opening != nil)
        .accessibilityIdentifier("recent-chat-" + chat.id)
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
                    Button {
                        beginOpening(contact.name) { try await openChat(pack.target(for: contact)) }
                    } label: {
                        HStack(spacing: 13) {
                            face(contact.color, glasses: contact.glasses, packColor: pack.colorTheme)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(contact.name).font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                                Text(pack.name).font(WolfpackType.font(14, relativeTo: .subheadline))
                                    .foregroundStyle(palette.quiet)
                            }
                            Spacer(minLength: 0)
                            unreadBadge(unread(pack.id, contact.thread))
                            chevron
                        }
                        .frame(minHeight: 64)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(opening != nil)
                    divider
                }
                ForEach((pack.groups ?? []).filter {
                    $0.name.localizedCaseInsensitiveContains(search) || pack.name.localizedCaseInsensitiveContains(search)
                }) { group in
                    Button {
                        beginOpening(group.name) { try await openChat(pack.target(for: group)) }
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
                            unreadBadge(unread(pack.id, group.thread))
                            chevron
                        }
                        .frame(minHeight: 64)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(opening != nil)
                    .accessibilityIdentifier("mobile-search-group-" + group.id)
                    divider
                }
            }
        }
    }

    private func color(for pack: String) -> String? {
        directory.packs.first { $0.id == pack }?.colorTheme
    }

    private func face(_ color: String?, glasses: Bool?, packColor: String?) -> some View {
        WolfpackFace(color: color ?? "coral", glasses: glasses ?? false)
            .frame(width: 48, height: 48)
            .frame(width: 60, height: 60)
            .background(palette.packAvatar(packColor), in: Circle())
            .accessibilityHidden(true)
    }

    @ViewBuilder private func unreadBadge(_ count: Int) -> some View {
        if count > 0 {
            Text(count > 99 ? "99+" : String(count))
                .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                .padding(.horizontal, 8).padding(.vertical, 5)
                .background(palette.accent, in: Capsule())
                .foregroundStyle(palette.canvas)
                .accessibilityLabel("\(count) unread")
        }
    }

    private var chevron: some View {
        Image(systemName: "chevron.right").font(.caption.weight(.semibold))
            .foregroundStyle(palette.quiet).accessibilityHidden(true)
    }

    private var divider: some View {
        Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 73).accessibilityHidden(true)
    }

    private var tabBar: some View {
        HStack(spacing: 12) {
            tabButton(.chats, icon: "bubble.left.and.bubble.right")
            tabButton(.activity, icon: "waveform.path")
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 7)
        .background(palette.surface)
        .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1).accessibilityHidden(true) }
    }

    private func tabButton(_ choice: MobileHomeTab, icon: String) -> some View {
        Button {
            searchFocused = false
            cancelOpening()
            tab = choice
        } label: {
            VStack(spacing: 5) {
                Image(systemName: icon).font(.system(size: 22, weight: tab == choice ? .semibold : .regular))
                Text(choice.rawValue).font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
            }
            .frame(maxWidth: .infinity, minHeight: 49)
            .foregroundStyle(tab == choice ? palette.accent : palette.quiet)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(tab == choice ? .isSelected : [])
        .accessibilityIdentifier("mobile-tab-" + choice.rawValue.lowercased())
    }

    private func reload() async {
        do {
            let result = try await client.mobileNavigation(admin: admin)
            guard !Task.isCancelled else { return }
            navigation = result
            updatePacks(result.packs.map {
                .init(id: $0.id, name: $0.name, icon: $0.icon, paused: $0.paused == true ? 1 : 0, colorTheme: $0.colorTheme)
            })
            error = nil
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            if !Task.isCancelled { self.error = "Couldn’t refresh chats. Your Packs are still available." }
        }
    }

    @MainActor private func beginOpening(_ name: String, _ action: @escaping () async throws -> Void) {
        guard opening == nil else { return }
        searchFocused = false
        openingLabel = name
        error = nil
        opening = Task {
            defer { if !Task.isCancelled { opening = nil; openingLabel = nil } }
            do {
                try await action()
                if !Task.isCancelled { query = "" }
            }
            catch WolfpackError.signedOut { if !Task.isCancelled { await signedOut() } }
            catch {
                if !Task.isCancelled { self.error = "Couldn’t open " + name + ". Try again." }
            }
        }
    }

    private func cancelOpening() {
        opening?.cancel()
        opening = nil
        openingLabel = nil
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

private struct MobileContactPicker: View {
    let projects: [MobileNavigation.Project]
    let scoped: Bool
    let assign: Bool
    let palette: WolfpackPalette
    let busy: Bool
    let close: () -> Void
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
                    Text(assign ? "Choose Alpha" : "All chats")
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
                                    }
                                    .frame(minHeight: 68)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .disabled(busy)
                                .accessibilityIdentifier("mobile-contact-" + contact.id)
                                Divider().overlay(palette.line).accessibilityHidden(true)
                            }
                            ForEach(groups) { group in
                                Button { selectGroup(project, group) } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "person.2.fill")
                                            .foregroundStyle(palette.accent)
                                            .frame(width: 58, height: 58)
                                            .background(palette.packAvatar(project.colorTheme), in: Circle())
                                            .accessibilityHidden(true)
                                        Text(group.name).font(WolfpackType.font(17, relativeTo: .headline))
                                        Spacer(minLength: 0)
                                        Image(systemName: "chevron.right").foregroundStyle(palette.quiet)
                                            .accessibilityHidden(true)
                                    }
                                    .frame(minHeight: 68)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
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
        .padding(.horizontal, 20)
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
    }
}
