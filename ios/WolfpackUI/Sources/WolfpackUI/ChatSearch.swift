import SwiftUI

public struct WolfpackPackChatSearch {
    public struct Preferences: Equatable {
        public var text = ""
        public var searchPack = true

        public init() {}
    }

    public struct Message: Sendable {
        let id: String
        let thread: String
        let chat: WolfpackMember?
        let group: WolfpackChatGroup?
        let sender: String
        let text: String
        let timestamp: Date

        public init(id: String, thread: String, chat: WolfpackMember, sender: String, text: String, timestamp: Date) {
            self.id = id
            self.thread = thread
            self.chat = chat
            self.group = nil
            self.sender = sender
            self.text = text
            self.timestamp = timestamp
        }
        public init(id: String, thread: String, group: WolfpackChatGroup, sender: String, text: String, timestamp: Date) {
            self.id = id
            self.thread = thread
            self.chat = nil
            self.group = group
            self.sender = sender
            self.text = text
            self.timestamp = timestamp
        }
    }

    let revision: Int
    let preferences: Binding<Preferences>
    let returnAnchor: String?
    let read: @Sendable () -> [Message]
    let remote: (@Sendable (String) async -> [Message])?
    let open: (String, String) -> Bool

    public init(revision: Int, preferences: Binding<Preferences>, returnAnchor: String? = nil,
                read: @escaping @Sendable () -> [Message],
                remote: (@Sendable (String) async -> [Message])? = nil,
                open: @escaping (String, String) -> Bool) {
        self.revision = revision
        self.preferences = preferences
        self.returnAnchor = returnAnchor
        self.read = read
        self.remote = remote
        self.open = open
    }
}

struct ChatSearch: View {
    let entries: [WolfpackChatEntry]
    let packSearch: WolfpackPackChatSearch?
    let palette: WolfpackPalette
    let close: () -> Void
    let open: (String) -> Void

    private let savedPreferences: Binding<WolfpackPackChatSearch.Preferences>
    @State private var preferences: WolfpackPackChatSearch.Preferences
    @State private var resultToRestore: String?
    @State private var inspectedResult: String?
    @State private var results: [Match] = []
    @State private var searched: Query?
    @State private var unavailable = false
    @FocusState private var searchFocused: Bool

    init(entries: [WolfpackChatEntry], packSearch: WolfpackPackChatSearch?,
         preferences: Binding<WolfpackPackChatSearch.Preferences>, restoring result: String?,
         palette: WolfpackPalette, close: @escaping () -> Void, open: @escaping (String) -> Void) {
        self.entries = entries
        self.packSearch = packSearch
        savedPreferences = preferences
        self.palette = palette
        self.close = close
        self.open = open
        _preferences = State(initialValue: preferences.wrappedValue)
        _resultToRestore = State(initialValue: result)
        _inspectedResult = State(initialValue: result)
    }

    private var query: Query {
        let usePack = preferences.searchPack && packSearch != nil
        return Query(term: preferences.text.split(whereSeparator: \.isWhitespace).joined(separator: " "),
                     pack: usePack, revision: packSearch?.revision,
                     latest: usePack ? nil : entries.last?.id, count: usePack ? 0 : entries.count)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 9) {
                Image(systemName: "magnifyingglass").accessibilityHidden(true)
                TextField("Search messages", text: $preferences.text)
                    .font(WolfpackType.font(16, relativeTo: .body))
                    .foregroundStyle(palette.ink)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .focused($searchFocused)
                    .submitLabel(.search)
                    .onSubmit { searchFocused = false }
                if !preferences.text.isEmpty {
                    Button { preferences.text = "" } label: {
                        Image(systemName: "xmark.circle.fill")
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear search")
                }
                Button("Done", action: finish)
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close search")
            }
            .foregroundStyle(palette.quiet)
            .padding(.horizontal, 16)
            .padding(.vertical, 6)
            .background(palette.surface)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }

            if packSearch != nil {
                HStack(spacing: 8) {
                    scopeButton("This Pack", inPack: true)
                        .accessibilityHint("Search personal chats with agents in this Pack")
                    scopeButton("This chat", inPack: false)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            if unavailable {
                Text("This message is no longer available.")
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
                    .padding(.horizontal, 16)
            }
            if searched?.term == query.term && searched?.pack == query.pack && !query.term.isEmpty {
                if results.isEmpty {
                    Label("No matching messages", systemImage: "magnifyingglass")
                        .font(WolfpackType.font(15, relativeTo: .body))
                        .foregroundStyle(palette.quiet)
                        .padding(.top, 36)
                } else {
                    resultList
                }
            }
            Spacer(minLength: 0)
        }
        .background(palette.canvas)
        .accessibilityAction(.escape, finish)
        .onDisappear(perform: rememberSearch)
        .onChange(of: preferences) { _, _ in
            resultToRestore = nil
            inspectedResult = nil
        }
        .task {
            await Task.yield()
            if !Task.isCancelled, inspectedResult == nil { searchFocused = true }
        }
        .task(id: query) { [query] in
            let changedTerm = searched?.term != query.term || searched?.pack != query.pack
            if changedTerm { unavailable = false }
            guard !query.term.isEmpty else { results = []; searched = nil; return }
            if changedTerm {
                do { try await Task.sleep(for: .milliseconds(130)) } catch { return }
            }
            let read = query.pack ? packSearch?.read : nil
            let work = Task.detached(priority: .userInitiated) { [entries] in
                if let read { return Match.find(query.term, in: read()) }
                return Match.find(query.term, in: entries)
            }
            let matches = await withTaskCancellationHandler {
                await work.value
            } onCancel: {
                work.cancel()
            }
            guard !Task.isCancelled else { return }
            results = matches
            searched = query
            guard query.pack, let remote = packSearch?.remote else { return }
            let found = Match.find(query.term, in: await remote(query.term))
            guard !Task.isCancelled, searched == query else { return }
            let known = Set(results.map(\.id))
            let older = found.filter { !known.contains($0.id) }
            if !older.isEmpty {
                results = (results + older).sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
            }
        }
    }

    private var resultList: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(results) { match in
                        result(match).id(match.id)
                    }
                }
            }
            .accessibilityLabel("Message search results")
            .scrollDismissesKeyboard(.interactively)
            .task(id: resultToRestore) {
                guard let id = resultToRestore, results.contains(where: { $0.id == id }) else { return }
                await Task.yield()
                guard !Task.isCancelled else { return }
                reader.scrollTo(id, anchor: .center)
                // Off-screen rows may still have estimated heights on the first scroll.
                do { try await Task.sleep(for: .milliseconds(120)) } catch { return }
                reader.scrollTo(id, anchor: .center)
                resultToRestore = nil
            }
        }
    }

    private func finish() {
        searchFocused = false
        rememberSearch()
        close()
    }

    private func rememberSearch() {
        if savedPreferences.wrappedValue != preferences { savedPreferences.wrappedValue = preferences }
    }

    private func scopeButton(_ title: String, inPack: Bool) -> some View {
        let selected = preferences.searchPack == inPack
        return Button {
            preferences.searchPack = inPack
        } label: {
            Text(title)
                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(selected ? palette.ink : palette.quiet)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(selected ? palette.accent.opacity(0.17) : palette.surface, in: Capsule())
                .overlay { Capsule().strokeBorder(selected ? palette.accent.opacity(0.45) : palette.line) }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func result(_ match: Match) -> some View {
        Button {
            if let thread = match.thread, let packSearch {
                guard packSearch.open(thread, match.id) else { unavailable = true; return }
            } else {
                guard entries.contains(where: { $0.id == match.id }) else { unavailable = true; return }
                open(match.id)
            }
            finish()
        } label: {
            HStack(alignment: .center, spacing: 12) {
                if let group = match.group {
                    GroupChatFaces(group: group, size: 23, palette: palette)
                } else if let chat = match.chat {
                    WolfpackFace(color: chat.color, glasses: chat.glasses)
                        .frame(width: 29, height: 29)
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 5) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 6) { resultByline(match) }
                        VStack(alignment: .leading, spacing: 3) { resultByline(match) }
                    }
                    .font(WolfpackType.font(12, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                    let emphasis = Text(match.hit).foregroundStyle(palette.accent).bold()
                    Text("\(match.before)\(emphasis)\(match.after)")
                        .font(WolfpackType.font(15, relativeTo: .body))
                        .foregroundStyle(palette.ink)
                        .lineLimit(4)
                }
                Spacer(minLength: 0)
                Image(systemName: "arrow.turn.down.right")
                    .font(.system(size: 12))
                    .foregroundStyle(palette.quiet)
                    .accessibilityHidden(true)
            }
            .multilineTextAlignment(.leading)
            .padding(.vertical, 12)
            .padding(.horizontal, 16)
            .background(inspectedResult == match.id ? palette.accent.opacity(0.10) : .clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-search-result-" + match.id)
        .accessibilityHint("Open original message")
        .overlay(alignment: .bottom) {
            Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 16)
        }
    }

    @ViewBuilder private func resultByline(_ match: Match) -> some View {
        Text(match.sender).fontWeight(.semibold)
        if let group = match.group {
            Text("in " + group.shortName)
        } else if let chat = match.chat, chat.name != match.sender {
            Text("in " + chat.name)
        }
        if let date = match.date {
            if Calendar.current.isDateInToday(date) {
                Text(date, style: .time)
            } else {
                Text(date.formatted(date: .abbreviated, time: .omitted))
            }
        }
    }

    private struct Query: Equatable, Sendable {
        let term: String
        let pack: Bool
        let revision: Int?
        let latest: String?
        let count: Int
    }

    private struct Match: Identifiable, Sendable {
        let id: String
        let thread: String?
        let chat: WolfpackMember?
        let group: WolfpackChatGroup?
        let sender: String
        let date: Date?
        let before: String
        let hit: String
        let after: String

        static func find(_ term: String, in entries: [WolfpackChatEntry]) -> [Self] {
            var results: [Self] = []
            for entry in entries.reversed() {
                if Task.isCancelled { return [] }
                let sender: String
                let body: String
                switch entry.content {
                case .owner(let text): (sender, body) = ("You", text)
                case .reply(let member, let text): (sender, body) = (member.name, text)
                case .attachments(let attachments, let caption, nil):
                    (sender, body) = ("You", ([caption].compactMap { $0 } + attachments.map(\.name)).joined(separator: " "))
                case .question(let member, let question): (sender, body) = (member.name, question.text)
                case .designDecision(let member, let decision): (sender, body) = (member.name, decision.searchableText)
                case .approval(let member, let approval): (sender, body) = (member.name, approval.question)
                default: continue
                }
                if let match = make(term, id: entry.id, sender: sender, date: entry.timestamp, body: body) {
                    results.append(match)
                }
            }
            return results
        }

        static func find(_ term: String, in messages: [WolfpackPackChatSearch.Message]) -> [Self] {
            var results: [Self] = []
            for message in messages.reversed() {
                if Task.isCancelled { return [] }
                if let match = make(term, id: message.id, sender: message.sender, date: message.timestamp,
                                    body: message.text, thread: message.thread, chat: message.chat, group: message.group) {
                    results.append(match)
                }
            }
            return results
        }

        private static func make(_ term: String, id: String, sender: String, date: Date?, body: String,
                                 thread: String? = nil, chat: WolfpackMember? = nil, group: WolfpackChatGroup? = nil) -> Self? {
            let text = body.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            guard let range = text.range(of: term, options: [.caseInsensitive, .diacriticInsensitive]) else { return nil }
            let start = text.index(range.lowerBound, offsetBy: -42, limitedBy: text.startIndex) ?? text.startIndex
            let end = text.index(range.upperBound, offsetBy: 110, limitedBy: text.endIndex) ?? text.endIndex
            return .init(id: id, thread: thread, chat: chat, group: group, sender: sender, date: date,
                         before: (start == text.startIndex ? "" : "…") + text[start..<range.lowerBound],
                         hit: String(text[range]),
                         after: text[range.upperBound..<end] + (end == text.endIndex ? "" : "…"))
        }
    }
}
