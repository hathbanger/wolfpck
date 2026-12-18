import SwiftUI

public struct WolfpackChatDirectorySource: Sendable {
    public struct Preview: Sendable {
        public let text: String
        public let date: Date

        public init(text: String, date: Date) {
            self.text = text
            self.date = date
        }
    }

    let revision: Int
    let read: @Sendable () -> [String: Preview]

    /// Use the Pack snapshot revision. Direct chat keys are member IDs, group chat keys are thread IDs.
    public init(revision: Int, read: @escaping @Sendable () -> [String: Preview]) {
        self.revision = revision
        self.read = read
    }
}

struct WolfpackChatDirectory: View {
    private enum Chat: Identifiable {
        case direct(WolfpackMember)
        case group(WolfpackChatGroup)

        var id: String {
            switch self {
            case .direct(let member): member.id
            case .group(let group): group.id
            }
        }

        var identifier: String {
            switch self {
            case .direct: "direct-chat-" + id
            case .group: "group-chat-" + id
            }
        }

        var name: String {
            switch self {
            case .direct(let member): member.name
            case .group(let group): group.name
            }
        }

        var roster: String? {
            if case .group(let group) = self, !group.title.isEmpty { return group.rosterName }
            return nil
        }
    }

    let palette: WolfpackPalette
    let packName: String
    let member: WolfpackMember
    let members: [WolfpackMember]
    let packIconURL: URL?
    let group: WolfpackChatGroup?
    let groups: [WolfpackChatGroup]
    let model: String?
    let unreadMembers: [String: Int]
    let unreadGroups: [String: Int]
    let source: WolfpackChatDirectorySource?
    let pinnedChats: Binding<Set<String>>?
    let choosePack: (() -> Void)?
    let openDashboard: (() -> Void)?
    let openTeam: (() -> Void)?
    let openModels: (() -> Void)?
    let createGroup: (() -> Void)?
    let renameGroup: ((WolfpackChatGroup) -> Void)?
    let selectMember: (WolfpackMember) -> Void
    let selectGroup: ((WolfpackChatGroup) -> Void)?
    let openSavedMessages: (() -> Void)?
    let close: () -> Void

    @State private var query = ""
    @State private var unreadOnly = false
    @State private var previews: [String: WolfpackChatDirectorySource.Preview] = [:]
    @FocusState private var isSearching: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let pins = pinnedChats?.wrappedValue ?? []
        let chats = matchingChats(search, pins: pins)
        VStack(spacing: 0) {
            topControls
                .padding(.horizontal, 14)
                .padding(.top, 8)
                .padding(.bottom, 8)
            ScrollView {
                if chats.isEmpty {
                    empty(search)
                } else {
                    LazyVStack(spacing: 2) {
                        ForEach(chats) { chat in
                            chatRow(chat, pinned: pins.contains(chat.identifier))
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.bottom, 16)
                }
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .task(id: source?.revision) {
            guard let source else { previews = [:]; return }
            let worker = Task.detached(priority: .userInitiated) { source.read() }
            let result = await withTaskCancellationHandler {
                await worker.value
            } onCancel: {
                worker.cancel()
            }
            guard !Task.isCancelled else { return }
            previews = result
        }
    }

    private var topControls: some View {
        VStack(spacing: 8) {
            HStack(spacing: 4) {
                if let choosePack {
                    Button(action: choosePack) { packHeading }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Switch Pack")
                        .accessibilityValue(packName)
                } else {
                    packHeading.accessibilityAddTraits(.isHeader)
                }
                if let openSavedMessages {
                    control("Saved messages", icon: "bookmark", action: openSavedMessages)
                        .accessibilityIdentifier("open-saved-messages")
                }
                control("Close Pack menu", icon: "xmark", action: close)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) { utilities(iconOnly: false) }
                HStack(spacing: 5) { utilities(iconOnly: true) }
            }
            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass").foregroundStyle(palette.quiet).accessibilityHidden(true)
                TextField("Find a chat", text: $query, prompt: Text("Find a chat").foregroundStyle(palette.quiet))
                    .textFieldStyle(.plain)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .font(WolfpackType.font(15, relativeTo: .body))
                    .focused($isSearching)
                    .submitLabel(.done)
                    .onSubmit { isSearching = false }
                    .accessibilityIdentifier("find-chat")
                if !query.isEmpty {
                    Button("Clear chat search", systemImage: "xmark.circle.fill") { query = "" }
                        .labelStyle(.iconOnly)
                        .foregroundStyle(palette.quiet)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                        .buttonStyle(.plain)
                }
            }
            .padding(.leading, 10)
            .padding(.trailing, 4)
            .frame(minHeight: 44)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
            .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line) }
            HStack(spacing: 5) {
                filter("All", unread: false)
                filter("Unread", unread: true)
                Spacer(minLength: 0)
            }
        }
    }

    private var packHeading: some View {
        HStack(spacing: 8) {
            PackHeaderIcon(url: packIconURL)
                .frame(width: 34, height: 34)
                .accessibilityHidden(true)
            Text(packName)
                .font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                .lineLimit(textSize.isAccessibilitySize ? nil : 1)
            if choosePack != nil {
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(palette.quiet)
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 48)
        .contentShape(Rectangle())
    }

    private func control(_ title: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(title, systemImage: icon, action: action)
            .labelStyle(.iconOnly)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .buttonStyle(.plain)
            .foregroundStyle(palette.quiet)
    }

    @ViewBuilder private func utilities(iconOnly: Bool) -> some View {
        if let openDashboard {
            utility("Dashboard", icon: "square.grid.2x2", label: "Pack dashboard", iconOnly: iconOnly, action: openDashboard)
        }
        if let openTeam { utility("Team", icon: "person.2", label: "Team directory", iconOnly: iconOnly, action: openTeam) }
        if let openModels {
            utility("Models", icon: "cpu", label: "Models for " + member.name, value: model ?? "", iconOnly: iconOnly, action: openModels)
        }
        if let createGroup {
            utility("New group", icon: "plus", label: "New group", identifier: "new-group", iconOnly: iconOnly, action: createGroup)
        }
        if let group, let renameGroup {
            utility("Rename group", icon: "pencil", label: "Rename group", identifier: "rename-group", iconOnly: iconOnly) {
                renameGroup(group)
            }
        }
    }

    private func utility(_ title: String, icon: String, label: String, value: String = "", identifier: String? = nil, iconOnly: Bool,
                         action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: icon).accessibilityHidden(true)
                if !iconOnly { Text(title).fixedSize() }
            }
            .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
            .foregroundStyle(palette.quiet)
            .padding(.horizontal, 6)
            .frame(minWidth: 44, maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(value)
        .accessibilityIdentifier(identifier ?? label)
    }

    private func filter(_ title: String, unread: Bool) -> some View {
        Button {
            isSearching = false
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { unreadOnly = unread }
        } label: {
            Text(title)
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .foregroundStyle(unreadOnly == unread ? palette.ink : palette.quiet)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(unreadOnly == unread ? palette.hover : .clear, in: Capsule())
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(unreadOnly == unread ? .isSelected : [])
        .accessibilityIdentifier(unread ? "switch-chat-unread" : "switch-chat-all")
    }

    private func matchingChats(_ search: String, pins: Set<String>) -> [Chat] {
        let all = members.map(Chat.direct) + (selectGroup == nil ? [] : groups.map(Chat.group))
        let terms = search.split(whereSeparator: \.isWhitespace).map(String.init)
        return all.filter { chat in
            (!unreadOnly || unread(chat) > 0) && terms.allSatisfy { chat.name.localizedStandardContains($0) || chat.roster?.localizedStandardContains($0) == true }
        }.sorted { left, right in
            let leftPinned = pins.contains(left.identifier)
            let rightPinned = pins.contains(right.identifier)
            if leftPinned != rightPinned { return leftPinned }
            return (previews[left.id]?.date ?? .distantPast) > (previews[right.id]?.date ?? .distantPast)
        }
    }

    @ViewBuilder private func chatRow(_ chat: Chat, pinned: Bool) -> some View {
        if let pinnedChats {
            let title = pinned ? "Unpin chat" : "Pin chat"
            let toggle = {
                var pins = pinnedChats.wrappedValue
                if pins.contains(chat.identifier) { pins.remove(chat.identifier) }
                else { pins.insert(chat.identifier) }
                pinnedChats.wrappedValue = pins
            }
            row(chat, pinned: pinned)
                .contextMenu { Button(title, systemImage: pinned ? "pin.slash" : "pin", action: toggle) }
                .accessibilityAction(named: Text(title), toggle)
        } else {
            row(chat, pinned: false)
        }
    }

    private func unread(_ chat: Chat) -> Int {
        switch chat {
        case .direct(let member): unreadMembers[member.id] ?? 0
        case .group(let group): unreadGroups[group.id] ?? 0
        }
    }

    private func row(_ chat: Chat, pinned: Bool) -> some View {
        let preview = previews[chat.id]
        let isSelected = chat.id == (group?.id ?? member.id)
        let count = unread(chat)
        return Button {
            switch chat {
            case .direct(let member): selectMember(member)
            case .group(let group): selectGroup?(group)
            }
        } label: {
            HStack(spacing: 8) {
                face(chat)
                    .frame(width: 43, height: 36)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(chat.name)
                        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                        .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                    if let description = preview?.text ?? chat.roster {
                        Text(description)
                            .font(WolfpackType.font(13, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                            .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .trailing, spacing: 5) {
                    if pinned {
                        Image(systemName: "pin.fill").font(.caption2.weight(.semibold))
                            .foregroundStyle(palette.accent).accessibilityHidden(true)
                    }
                    if let date = preview?.date {
                        Text(date, format: Calendar.current.isDateInToday(date)
                             ? .dateTime.hour().minute() : .dateTime.month(.abbreviated).day())
                            .font(WolfpackType.font(11, relativeTo: .caption2).monospacedDigit())
                            .foregroundStyle(palette.quiet)
                    }
                    if count > 0 {
                        ChatUnreadBadge(count: count, palette: palette)
                    } else if isSelected {
                        Image(systemName: "checkmark").font(.caption.weight(.semibold))
                            .foregroundStyle(palette.accent).accessibilityHidden(true)
                    }
                }
            }
            .padding(.horizontal, 8).padding(.vertical, 8)
            .frame(minHeight: 54)
            .background(isSelected ? palette.hover : .clear, in: RoundedRectangle(cornerRadius: 11))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(chat.name)
        .accessibilityValue(([pinned ? "Pinned" : "", ChatUnreadBadge.label(count)]
            .filter { !$0.isEmpty }).joined(separator: ", "))
        .accessibilityHint(preview?.text ?? chat.roster ?? "")
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(chat.identifier)
    }

    @ViewBuilder private func face(_ chat: Chat) -> some View {
        switch chat {
        case .direct(let member): WolfpackFace(color: member.color, glasses: member.glasses).frame(width: 30, height: 30)
        case .group(let group): GroupChatFaces(group: group, size: 19, palette: palette)
        }
    }

    private func empty(_ search: String) -> some View {
        Text(search.isEmpty ? "You’re caught up" : "No matching chats")
            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
            .foregroundStyle(palette.quiet)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
    }
}
