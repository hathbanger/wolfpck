import SwiftUI
import WolfpackKit
import WolfpackUI

struct CommandCenterHomeView: View {
    let client: WolfpackClient
    let palette: WolfpackPalette
    let admin: Bool
    let openChat: (CommandCenterHome.Target) async throws -> Void
    let openPack: (String) -> Void
    let choosePack: () -> Void
    let settings: () -> Void
    let signedOut: () async -> Void
    let back: (() -> Void)?
    @Binding var peoplePending: Int?

    @State private var data: CommandCenterHome?
    @State private var error: String?
    @State private var showingDeck = false
    @State private var activeWorkID: String?
    @State private var deckDestination: CommandCenterHome.Target?
    @State private var opening = false
    @Environment(\.scenePhase) private var scene
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicType

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                header
                if let error {
                    Text(error).font(WolfpackType.font(13, relativeTo: .footnote))
                        .foregroundStyle(palette.quiet)
                }
                if let data {
                    deckBanner(data.deck)
                    section("Active work", icon: "waveform.path") {
                        if data.work.isEmpty { empty("No work running or queued.") }
                        else { workCarousel(data.work) }
                    }
                    section("Packs", icon: "square.stack.3d.up") {
                        if data.packs.isEmpty { empty("No project Packs yet.") }
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: 8)], alignment: .leading, spacing: 8) {
                            ForEach(data.packs) { pack in
                                Button { openPack(pack.id) } label: {
                                    VStack(spacing: 7) {
                                        PackHeaderIcon(url: PackHome.iconURL(icon: pack.icon, server: client.config.api), size: 34)
                                            .frame(width: 56, height: 56)
                                            .background(palette.canvas, in: RoundedRectangle(cornerRadius: 14))
                                        Text(pack.name)
                                            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                                            .multilineTextAlignment(.center)
                                            .lineLimit(2)
                                    }
                                    .frame(maxWidth: .infinity, minHeight: 84, alignment: .top)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    if let chats = data.recentChats {
                        section("Recent chats", icon: "bubble.left.and.bubble.right") {
                            if chats.isEmpty { empty("No recent chats.") }
                            VStack(spacing: 0) {
                                ForEach(chats.prefix(5)) { chat in
                                    if chat.id != chats.first?.id {
                                        Rectangle().fill(palette.line)
                                            .frame(height: 1)
                                            .padding(.leading, 58)
                                            .accessibilityHidden(true)
                                    }
                                    recentChatRow(chat, pack: data.packs.first { $0.id == chat.pack })
                                }
                            }
                        }
                    }
                } else if error == nil {
                    loading
                } else {
                    Button("Retry") { Task { await reload() } }
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 16)
            .frame(maxWidth: 620)
            .frame(maxWidth: .infinity)
        }
        .background { WolfpackWelcomeBackground(palette: palette).ignoresSafeArea() }
        .foregroundStyle(palette.ink)
        .refreshable { await reload() }
        .task(id: scene) {
            guard scene == .active else { return }
            while !Task.isCancelled {
                if !showingDeck { await reload() }
                do { try await Task.sleep(for: .seconds(20)) } catch { return }
            }
        }
        .sheet(isPresented: $showingDeck, onDismiss: {
            Task {
                if let target = deckDestination {
                    deckDestination = nil
                    await perform { try await openChat(target) }
                } else {
                    await reload()
                }
            }
        }) {
            if let data {
                ClearTheDeckView(client: client, deck: data.deck, members: [], palette: palette,
                                 openChat: { pack, thread in
                    deckDestination = .init(pack: pack, thread: thread)
                    showingDeck = false
                }, signedOut: signedOut, close: { showingDeck = false })
                .presentationBackground(palette.canvas)
                .presentationDragIndicator(.visible)
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 14) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 4) {
                    backButton
                    title.fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 4)
                    headerActions
                }
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        backButton
                        Spacer(minLength: 0)
                        headerActions
                    }
                    title
                }
            }
            .buttonStyle(.plain)
            if admin, let data {
                Button {
                    Task {
                        await perform {
                            let target: CommandCenterHome.Target
                            if let existing = data.chief { target = existing }
                            else { target = try await client.setupChief() }
                            try await openChat(target)
                        }
                    }
                } label: {
                    Label(data.chief == nil ? "Set up Chief" : "Chat with Chief", systemImage: "bubble.left.and.bubble.right")
                        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                        .foregroundStyle(palette.canvas)
                        .background(palette.accent, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(opening)
            }
        }
    }

    private var title: some View {
        HStack(spacing: 11) {
            WolfpackFace(color: "coral")
                .frame(width: 27, height: 27)
                .frame(width: 44, height: 44)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
                .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(palette.line) }
                .accessibilityHidden(true)
            Text("Command Center")
                .font(WolfpackType.font(27, relativeTo: .largeTitle, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
        }
    }

    @ViewBuilder private var backButton: some View {
        if let back { headerButton("Back to Pack", icon: "chevron.left", action: back) }
    }

    private var headerActions: some View {
        HStack(spacing: 2) {
            headerButton("Switch Pack", icon: "square.stack.3d.up", action: choosePack)
                .accessibilityIdentifier("command-center-switch-pack")
            headerButton("Settings", icon: "gearshape", action: settings)
                .accessibilityIdentifier("command-center-settings")
        }
    }

    private var loading: some View {
        VStack(spacing: 16) {
            WolfpackWelcomeMark(palette: palette)
                .accessibilityHidden(true)
            HStack(spacing: 9) {
                if !reduceMotion {
                    ProgressView().tint(palette.accent).accessibilityHidden(true)
                }
                Text("Loading Command Center…")
                    .font(WolfpackType.font(15, relativeTo: .body))
                    .foregroundStyle(palette.quiet)
            }
            .accessibilityIdentifier("command-center-loading")
        }
        .multilineTextAlignment(.center)
        .padding(.vertical, 30)
        .frame(maxWidth: .infinity, minHeight: 300)
    }

    private func headerButton(_ label: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(label)
    }

    @ViewBuilder private func deckBanner(_ deck: PackDeck) -> some View {
        if !deck.needsOwner.isEmpty {
            ClearTheDeckBanner(deck: deck, palette: palette) { showingDeck = true }
        } else {
            Button { showingDeck = true } label: {
                Label("Clear the deck · You’re caught up", systemImage: "rectangle.stack.badge.person.crop")
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    .padding(14)
                    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            }
            .buttonStyle(.plain)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
        }
    }

    private func section<Content: View>(_ title: String, icon: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Label(title, systemImage: icon)
                .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
                .padding(.bottom, 6)
            content()
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    private func workCarousel(_ work: [CommandCenterHome.Activity]) -> some View {
        let index = work.firstIndex { $0.scopedID == activeWorkID } ?? 0
        let peek: CGFloat = work.count > 1 ? 24 : 0
        return VStack(spacing: 4) {
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(work, id: \.scopedID) { row in
                        workCard(row)
                            .containerRelativeFrame(.horizontal) { length, _ in max(0, length - peek) }
                            .id(row.scopedID)
                    }
                }
                .scrollTargetLayout()
                .padding(.trailing, peek)
            }
            .scrollIndicators(.hidden)
            .scrollTargetBehavior(.viewAligned(limitBehavior: .always))
            .scrollPosition(id: $activeWorkID, anchor: .leading)
            .accessibilityIdentifier("active-work-carousel")
            .onChange(of: work.map(\.scopedID), initial: true) { previous, ids in
                guard let first = ids.first else { activeWorkID = nil; return }
                if let activeWorkID, ids.contains(activeWorkID) { return }
                if let activeWorkID, let previousIndex = previous.firstIndex(of: activeWorkID) {
                    self.activeWorkID = ids[min(previousIndex, ids.count - 1)]
                } else {
                    activeWorkID = first
                }
            }
            if work.count > 1 {
                HStack {
                    workPageButton("Previous work item", icon: "chevron.left", disabled: index == 0) {
                        moveWork(work, to: index - 1)
                    }
                    Text("\(index + 1) of \(work.count)")
                        .font(WolfpackType.font(12, relativeTo: .caption))
                        .monospacedDigit()
                        .foregroundStyle(palette.quiet)
                        .accessibilityIdentifier("active-work-page")
                    workPageButton("Next work item", icon: "chevron.right", disabled: index == work.count - 1) {
                        moveWork(work, to: index + 1)
                    }
                }
            }
        }
    }

    private func moveWork(_ work: [CommandCenterHome.Activity], to index: Int) {
        guard work.indices.contains(index) else { return }
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.22)) {
            activeWorkID = work[index].scopedID
        }
    }

    private func workPageButton(_ label: String, icon: String, disabled: Bool, action: @escaping () -> Void) -> some View {
        headerButton(label, icon: icon, action: action)
            .buttonStyle(.plain)
            .foregroundStyle(disabled ? palette.quiet : palette.accent)
            .disabled(disabled)
    }

    private func workCard(_ row: CommandCenterHome.Activity) -> some View {
        Button {
            Task { await perform { try await openChat(row.target) } }
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                Text(row.summary ?? row.title)
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    .lineLimit(2, reservesSpace: true)
                Text("\(row.packName) · \(row.agent) · \(row.state == "queued" ? "Queued" : "Running")")
                    .font(WolfpackType.font(12, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                    .lineLimit(2)
            }
            .multilineTextAlignment(.leading)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.canvas, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line).allowsHitTesting(false) }
            .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .disabled(opening)
        .accessibilityIdentifier("active-work-item-" + row.id)
    }

    private func recentChatRow(_ chat: CommandCenterHome.RecentChat, pack: CommandCenterHome.PackCard?) -> some View {
        let preview = chat.preview.map { text in chat.sender.map { $0 + ": " + text } ?? text }
        return Button {
            Task { await perform { try await openChat(chat.target) } }
        } label: {
            HStack(alignment: .top, spacing: 11) {
                Group {
                    if chat.isGroup == true {
                        Image(systemName: "person.2.fill")
                            .font(.system(size: 19, weight: .semibold))
                            .foregroundStyle(palette.accent)
                    } else {
                        WolfpackFace(color: chat.color ?? "coral", glasses: chat.glasses ?? false)
                            .frame(width: 32, height: 32)
                    }
                }
                .frame(width: 46, height: 46)
                .background(palette.accent.opacity(0.09), in: Circle())
                .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 4) {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            recentChatName(chat.title).fixedSize(horizontal: true, vertical: false)
                            Spacer(minLength: 0)
                            recentChatTime(chat.date)
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            recentChatName(chat.title)
                            recentChatTime(chat.date)
                        }
                    }
                    HStack(spacing: 5) {
                        PackHeaderIcon(url: PackHome.iconURL(icon: pack?.icon, server: client.config.api), size: 14)
                        Text(chat.packName)
                            .font(WolfpackType.font(12, relativeTo: .caption, weight: .medium))
                            .lineLimit(dynamicType.isAccessibilitySize ? 2 : 1)
                    }
                    .foregroundStyle(palette.quiet)
                    if let preview, !preview.isEmpty {
                        Text(verbatim: preview)
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                            .lineLimit(dynamicType.isAccessibilitySize ? 2 : 1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 10)
            .frame(minHeight: 58)
            .multilineTextAlignment(.leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(opening)
        .accessibilityIdentifier("command-center-recent-chat-" + chat.thread)
    }

    private func recentChatName(_ title: String) -> some View {
        Text(title)
            .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
            .lineLimit(2)
    }

    @ViewBuilder private func recentChatTime(_ date: Date?) -> some View {
        if let date {
            Text(Calendar.current.isDateInToday(date)
                 ? date.formatted(.dateTime.hour().minute())
                 : date.formatted(.dateTime.month(.abbreviated).day()))
                .font(WolfpackType.font(11, relativeTo: .caption2))
                .foregroundStyle(palette.quiet)
                .fixedSize(horizontal: true, vertical: false)
        }
    }

    private func empty(_ text: String) -> some View {
        Text(text).font(WolfpackType.font(13, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
    }

    private func reload() async {
        do {
            let loaded = try await client.commandCenterHome(admin: admin)
            guard !Task.isCancelled else { return }
            data = loaded
            if admin { peoplePending = loaded.peoplePending }
            error = nil
        } catch WolfpackError.signedOut {
            if !Task.isCancelled { await signedOut() }
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    private func perform(_ run: () async throws -> Void) async {
        guard !opening else { return }
        opening = true
        defer { opening = false }
        do { try await run() }
        catch WolfpackError.signedOut { await signedOut() }
        catch { self.error = error.localizedDescription }
    }
}
