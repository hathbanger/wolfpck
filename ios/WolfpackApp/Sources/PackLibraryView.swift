import SwiftUI
import WolfpackKit
import WolfpackUI

struct PackLibraryView: View {
    enum Section: String, CaseIterable {
        case documents = "Documents"
        case librarian = "Librarian"
        case garden = "Garden"

        var symbol: String {
            switch self {
            case .documents: "doc.text"
            case .librarian: "text.bubble"
            case .garden: "leaf"
            }
        }
    }

    let pack: WolfpackKit.Pack
    let client: WolfpackClient
    let theme: String
    let initialSection: Section
    let canAsk: Bool
    let canEnableCleanup: Bool
    let historyRevision: Int
    let workspaceHomebase: String?
    let editWorkspace: (() -> Void)?
    let agents: [WolfpackMember]
    let openAssignment: (String) -> Void
    let close: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase
    @State private var selectedSection: Section?
    @State private var library: ProjectLibrary?
    @State private var query = ""
    @State private var path: [Route] = []
    @State private var loadError: String?
    @State private var historyError: String?
    @State private var sendError: String?
    @State private var exchanges: [LibrarianExchange] = []
    @State private var historyLoaded = false
    @State private var historyVersion = 0
    @State private var loadedHistoryVersion: Int?
    @State private var draft = ""
    @State private var subject: String?
    @State private var failed: Question?
    @State private var sending = false
    @State private var recommendations: [LibrarianQuestion] = []
    @State private var recommendationsLoaded = false
    @State private var suggestionsError: String?
    @State private var showsQuestions = false
    @State private var restoreQuestionFocus = false
    @State private var cleanup: String?
    @State private var expandedNotes: Set<String> = []
    @State private var replyToReveal: String?
    @State private var followsLatest = true
    @State private var isScrollingByHand = false
    @State private var transcriptGeometry: TranscriptGeometry?
    @FocusState private var searchFocused: Bool
    @FocusState private var questionFocused: Bool

    private struct TranscriptGeometry: Equatable {
        let contentHeight: CGFloat
        let viewportHeight: CGFloat
        let offset: CGFloat
        let distanceToBottom: CGFloat
    }

    private enum Route: Hashable {
        case document(LibraryDocumentRoute)
        case review(String)
    }

    private struct Question {
        let id = UUID().uuidString
        let text: String
        let keys: [String]
        var reviewsDocuments = false
    }

    private var section: Section {
        get { selectedSection ?? initialSection }
        nonmutating set { selectedSection = newValue }
    }

    private var palette: WolfpackPalette { .resolve(theme, scheme: colorScheme) }
    private var observingHistory: Bool { section == .librarian && scenePhase == .active }
    private var historyPending: Bool { exchanges.contains { $0.pending && $0.id != failed?.id } }
    private var shouldRefreshHistory: Bool {
        observingHistory && !sending && (historyVersion != loadedHistoryVersion || (historyError == nil && historyPending))
    }
    private var readyToAsk: Bool {
        historyLoaded && !sending && !historyPending
    }
    private var cleanupAvailable: Bool {
        subject == nil && (cleanup == "ready" || (cleanup == "enable" && canEnableCleanup))
    }
    private var canRestoreQuestionFocus: Bool {
        restoreQuestionFocus && !showsQuestions && path.isEmpty && observingHistory
    }
    private var legacyViewportHeight: CGFloat? {
        if #available(iOS 18, *) { return nil }
        return transcriptGeometry?.viewportHeight
    }

    private func documentTitle(_ path: String) -> String {
        library?.cards.first(where: { $0.path == path })?.title ?? URL(fileURLWithPath: path).lastPathComponent
    }

    private var suggestedQuestions: [Question] {
        let asked = Set(exchanges.map(\.question))
        if let subject {
            let key = "doc/" + subject
            let related = recommendations.filter { $0.keys.contains(key) && !asked.contains($0.text) }
            if !related.isEmpty {
                return related.prefix(3).map { Question(text: $0.text, keys: $0.keys) }
            }
            let name = documentTitle(subject)
            return ["What should I take away from \(name)?", "How does \(name) connect to the rest of the project?"]
                .filter { !asked.contains($0) }
                .map { Question(text: $0, keys: [key]) }
        }
        let available = recommendations.filter { !asked.contains($0.text) }
        var topics = Set<String>()
        let distinct = available.filter { topics.insert($0.topic).inserted }
        let first = Set(distinct.map(\.text))
        return (distinct + available.filter { !first.contains($0.text) }).prefix(3).map {
            Question(text: $0.text, keys: $0.keys)
        }
    }

    var body: some View {
        NavigationStack(path: $path) {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Image(systemName: "books.vertical")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        .frame(width: 34, height: 34)
                        .background(palette.accent.opacity(0.13), in: RoundedRectangle(cornerRadius: 10))
                        .accessibilityHidden(true)
                    Text("Library").font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    Button(action: close) {
                        Image(systemName: "xmark")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(palette.quiet)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close Library")
                }
                .padding(.horizontal, 16)
                HStack(spacing: 4) {
                    ForEach(Section.allCases, id: \.self) { item in
                        Button {
                            searchFocused = false
                            if item != .librarian {
                                questionFocused = false
                                restoreQuestionFocus = false
                                showsQuestions = false
                            }
                            section = item
                        } label: {
                            ViewThatFits(in: .horizontal) {
                                Label(item.rawValue, systemImage: item.symbol).fixedSize()
                                Text(item.rawValue).multilineTextAlignment(.center)
                            }
                                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                                .foregroundStyle(section == item ? palette.accent : palette.quiet)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(section == item ? palette.accent.opacity(0.12) : .clear,
                                            in: RoundedRectangle(cornerRadius: 10))
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(section == item ? .isSelected : [])
                    }
                }
                .padding(3)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 13))
                .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(palette.line).allowsHitTesting(false) }
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
                switch section {
                case .documents: shelf
                case .librarian: librarian
                case .garden:
                    LibraryGardenView(pack: pack.id, client: client, folders: gardenFolders, canManage: canAsk,
                                      canEnableCleanup: canEnableCleanup, palette: palette,
                                      openReview: { path.append(.review($0)) }, indexFinished: loadLibrary)
                }
            }
            .background(palette.canvas)
            .foregroundStyle(palette.ink)
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .document(let document):
                    LibraryReader(
                        pack: pack.id, route: document, client: client, palette: palette,
                        back: popRoute, open: { path.append(.document($0)) },
                        ask: canAsk ? {
                            subject = document.path
                            showsQuestions = true
                            path = []
                            followsLatest = true
                            section = .librarian
                        } : nil
                    )
                case .review(let id):
                    LibrarianRecommendationsView(pack: pack.id, reviewID: id, client: client, agents: agents,
                                                  palette: palette, canManage: canAsk, openChat: openAssignment,
                                                  openDocument: { path.append(.document(.init(path: $0))) },
                                                  close: popRoute)
                }
            }
        }
        .tint(palette.accent)
        .task(id: workspaceHomebase) { await loadLibrary() }
        .onChange(of: historyRevision) { _, _ in historyVersion &+= 1 }
        .onChange(of: observingHistory) { _, observing in
            if observing { historyVersion &+= 1 }
        }
        .task(id: shouldRefreshHistory) {
            if shouldRefreshHistory { await loadHistory() }
        }
        .task(id: canRestoreQuestionFocus) {
            guard canRestoreQuestionFocus else { return }
            await Task.yield()
            guard !Task.isCancelled, canRestoreQuestionFocus else { return }
            questionFocused = true
            restoreQuestionFocus = false
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { restoreQuestionFocus = false }
        }
        .task(id: section) {
            guard section == .librarian, canAsk else { return }
            await loadRecommendations()
        }
    }

    private var gardenFolders: [String] {
        let paths = library?.cards.map(\.path) ?? []
        return Set(paths.flatMap { path in
            let parts = path.split(separator: "/").dropLast()
            return parts.indices.map { parts.prefix(through: $0).joined(separator: "/") }
        }).sorted()
    }

    private func popRoute() {
        if !path.isEmpty { path.removeLast() }
    }

    private var shelf: some View {
        VStack(spacing: 0) {
            if library?.configured == true {
                documentSearch
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
            }
            ScrollView {
                if let library, library.configured {
                    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
                    let cards = library.cards.filter { card in
                        needle.isEmpty || ([card.title, card.path] + card.bullets).contains {
                            $0.localizedCaseInsensitiveContains(needle)
                        }
                    }
                    VStack(spacing: 15) {
                        if cards.isEmpty {
                            if needle.isEmpty {
                                emptyState("No project documents", icon: "books.vertical",
                                           detail: "Documents from this Pack’s project folder will appear here.")
                            } else {
                                emptyState("No matching documents", icon: "magnifyingglass",
                                           detail: "Try a title, file name, or a shorter search.")
                            }
                        } else {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 255), spacing: 14)], spacing: 18) {
                                ForEach(cards) { card in
                                    NavigationLink(value: Route.document(.init(path: card.path))) { LibraryPaperCard(card: card, palette: palette) }
                                        .buttonStyle(.plain)
                                        .disabled(card.state == "unavailable")
                                        .accessibilityLabel("Open " + card.title)
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                } else if library != nil {
                    VStack(spacing: 0) {
                        emptyState("No documents yet", icon: "books.vertical",
                                   detail: "Choose a project folder for this Pack to build its Library.")
                        if let editWorkspace {
                            Button("Open Pack workspace", action: editWorkspace)
                                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                                .buttonStyle(.plain).foregroundStyle(palette.accent)
                                .frame(minHeight: 44)
                        }
                    }
                    .padding(.horizontal, 16)
                } else if let loadError {
                    VStack(spacing: 8) {
                        Text(loadError).foregroundStyle(palette.quiet)
                        Button("Retry") { Task { await loadLibrary() } }
                            .buttonStyle(.plain).foregroundStyle(palette.accent)
                            .frame(minHeight: 44)
                    }
                    .font(WolfpackType.font(15, relativeTo: .body))
                    .padding(16)
                } else {
                    WolfpackLoadingLine("Opening Library", palette: palette).padding(20)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await loadLibrary() }
        }
    }

    private var documentSearch: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(palette.quiet)
                .accessibilityHidden(true)
            TextField("Search documents", text: $query)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($searchFocused)
                .onSubmit { searchFocused = false }
                .font(WolfpackType.font(15, relativeTo: .body))
            if !query.isEmpty {
                Button {
                    query = ""
                    searchFocused = true
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(palette.quiet)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear document search")
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, query.isEmpty ? 14 : 1)
        .frame(minHeight: 46)
        .background(palette.surface, in: Capsule())
        .overlay { Capsule().strokeBorder(searchFocused ? palette.accent : palette.line).allowsHitTesting(false) }
    }

    private func emptyState(_ title: String, icon: String, detail: String) -> some View {
        VStack(spacing: 9) {
            Image(systemName: icon)
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(palette.accent)
                .frame(width: 44, height: 44)
                .background(palette.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 13))
                .accessibilityHidden(true)
            Text(title)
                .font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            Text(detail)
                .font(WolfpackType.font(14, relativeTo: .subheadline))
                .foregroundStyle(palette.quiet)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(20)
        .padding(.top, 12)
    }

    private var librarian: some View {
        let startsWithSuggestions = exchanges.isEmpty && canAsk && readyToAsk && !suggestedQuestions.isEmpty
        return VStack(spacing: 0) {
            ScrollViewReader { reader in
                let transcript = ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        if !historyLoaded && historyError == nil {
                            WolfpackLoadingLine("Opening Librarian", palette: palette)
                        } else if startsWithSuggestions {
                            VStack(alignment: .leading, spacing: 9) {
                                Text("Suggested questions")
                                    .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                                    .foregroundStyle(palette.quiet)
                                    .accessibilityAddTraits(.isHeader)
                                questionChoices
                            }
                        } else if exchanges.isEmpty && historyError == nil {
                            if library?.configured == false {
                                emptyState("No documents to ask about", icon: "book.closed",
                                           detail: "The Librarian answers from this Pack’s project folder.")
                            } else if canAsk {
                                emptyState("Ask the Librarian", icon: "text.bubble",
                                           detail: "Ask a question about \(pack.name)’s documents.")
                            } else {
                                emptyState("No Librarian answers yet", icon: "text.bubble",
                                           detail: "Saved answers from this Pack will appear here.")
                            }
                        }
                        ForEach(exchanges) { exchange in
                            librarianExchange(exchange)
                        }
                        if let historyError {
                            Text(historyError).foregroundStyle(palette.quiet)
                            Button("Retry loading history") { historyVersion &+= 1 }
                        }
                        Color.clear.frame(height: 1).id("library-bottom").accessibilityHidden(true)
                    }
                    .padding(16)
                    .frame(minHeight: legacyViewportHeight, alignment: exchanges.isEmpty ? .center : .bottom)
                    .font(WolfpackType.font(15, relativeTo: .body))
                    .onGeometryChange(for: TranscriptGeometry?.self) { proxy in
                        guard let bounds = proxy.bounds(of: .scrollView) else { return nil }
                        return TranscriptGeometry(contentHeight: proxy.size.height, viewportHeight: bounds.height,
                                                  offset: bounds.minY,
                                                  distanceToBottom: proxy.size.height - bounds.maxY)
                    } action: { geometry in
                        guard let geometry, geometry.viewportHeight > 0 else { return }
                        let previous = transcriptGeometry
                        transcriptGeometry = geometry
                        if isScrollingByHand {
                            followsLatest = geometry.distanceToBottom <= 44
                            if !followsLatest { replyToReveal = nil }
                        } else if #unavailable(iOS 18), let previous,
                                  geometry.viewportHeight == previous.viewportHeight,
                                  geometry.offset < previous.offset - 2, geometry.distanceToBottom > 44 {
                            // On iOS 17, the lazy rows can change height during the same update as a backward scroll.
                            followsLatest = false
                            if geometry.contentHeight == previous.contentHeight { replyToReveal = nil }
                        } else if geometry.contentHeight != previous?.contentHeight || geometry.viewportHeight != previous?.viewportHeight {
                            if followsLatest { reader.scrollTo("library-bottom", anchor: .bottom) }
                        } else if #unavailable(iOS 18) {
                            followsLatest = geometry.distanceToBottom <= 44
                        }
                    }
                }
                .scrollDismissesKeyboard(.interactively)
                .accessibilityLabel("Librarian conversation")
                .onChange(of: exchanges.last) { _, exchange in
                    guard let exchange, exchange.id == replyToReveal, !exchange.answer.isEmpty else { return }
                    replyToReveal = nil
                    if exchange.next?.isEmpty == false {
                        // Keep the new answer above the fold while the keyboard and follow-ups share the screen.
                        followsLatest = false
                        reader.scrollTo("answer-" + exchange.id, anchor: .top)
                    } else {
                        followsLatest = true
                        reader.scrollTo("library-bottom", anchor: .bottom)
                    }
                }
                Group {
                    if #available(iOS 18, *) {
                        transcript
                            .defaultScrollAnchor(followsLatest ? .bottom : nil, for: .initialOffset)
                            .defaultScrollAnchor(exchanges.isEmpty ? .center : .bottom, for: .alignment)
                            .onScrollPhaseChange { old, phase, context in
                                let wasScrollingByHand = old == .interacting || old == .decelerating
                                isScrollingByHand = phase == .interacting || phase == .decelerating
                                if wasScrollingByHand || isScrollingByHand {
                                    followsLatest = context.geometry.visibleRect.maxY >= context.geometry.contentSize.height - 44
                                }
                            }
                    } else {
                        transcript
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if !followsLatest {
                        Button {
                            followsLatest = true
                            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.24)) {
                                reader.scrollTo("library-bottom", anchor: .bottom)
                            }
                        } label: {
                            Image(systemName: "arrow.down")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(palette.ink)
                                .frame(width: 44, height: 44)
                                .background(palette.surface, in: Circle())
                                .overlay { Circle().strokeBorder(palette.line) }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Jump to latest")
                        .accessibilityIdentifier("librarian-jump-to-latest")
                        .padding(14)
                    }
                }
            }
            if canAsk, library?.configured == true {
                librarianComposer
            }
        }
        .modifier(WolfpackPanel(isPresented: $showsQuestions, palette: palette, edge: .trailing, maxWidth: 450, inset: 36) {
            questionPanel
        })
    }

    private func librarianExchange(_ exchange: LibrarianExchange) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(exchange.question)
                .padding(.horizontal, 13).padding(.vertical, 9)
                .background(palette.mine, in: UnevenRoundedRectangle(topLeadingRadius: 17, bottomLeadingRadius: 17,
                                                                    bottomTrailingRadius: 6, topTrailingRadius: 17))
                .frame(maxWidth: .infinity, alignment: .trailing)
            if !exchange.answer.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Librarian", systemImage: "books.vertical")
                        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .foregroundStyle(palette.accent)
                    LibraryText(source: exchange.answer, palette: palette)
                    if let notes = exchange.notes, !notes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        answerNotes(notes, exchange: exchange.id)
                    }
                    ForEach(exchange.sources) { source in
                        if source.paths.isEmpty {
                            Label(source.title, systemImage: "book")
                                .font(WolfpackType.font(13, relativeTo: .subheadline))
                        }
                        ForEach(source.paths, id: \.self) { path in
                            NavigationLink(value: Route.document(.init(path: path))) {
                                Label(source.paths.count == 1 ? source.title : path, systemImage: "book")
                                    .font(WolfpackType.font(13, relativeTo: .subheadline))
                            }
                        }
                    }
                    if canAsk {
                        Button {
                            path.append(.review(exchange.id))
                        } label: {
                            Label("Review recommendations", systemImage: "list.bullet")
                                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                                .frame(minHeight: 44)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(palette.accent)
                    }
                }
                .padding(13)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line) }
                .id("answer-" + exchange.id)
                if canAsk, exchange.id == exchanges.last?.id, let next = exchange.next, !next.isEmpty {
                    followUpQuestions(next)
                }
            } else if let failed, failed.id == exchange.id, let sendError {
                VStack(alignment: .trailing, spacing: 0) {
                    Text(sendError)
                        .foregroundStyle(palette.quiet)
                        .multilineTextAlignment(.trailing)
                    Button("Retry") { Task { await send(failed) } }
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44)
                        .buttonStyle(.plain)
                        .disabled(!readyToAsk)
                }
                .font(WolfpackType.font(13, relativeTo: .footnote))
                .frame(maxWidth: .infinity, alignment: .trailing)
            } else if exchange.pending {
                WolfpackLoadingLine("Reading the Library…", palette: palette)
            }
        }
    }

    private func answerNotes(_ notes: String, exchange: String) -> some View {
        let expanded = expandedNotes.contains(exchange)
        return VStack(alignment: .leading, spacing: 5) {
            Button {
                if expanded {
                    expandedNotes.remove(exchange)
                } else {
                    followsLatest = false
                    expandedNotes.insert(exchange)
                }
            } label: {
                HStack {
                    Label("From the stacks", systemImage: "books.vertical")
                    Spacer(minLength: 8)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .accessibilityHidden(true)
                }
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .foregroundStyle(palette.accent)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            if expanded { LibraryText(source: notes, palette: palette) }
        }
        .padding(.horizontal, 10)
        .padding(.bottom, expanded ? 10 : 0)
        .background(palette.canvas, in: RoundedRectangle(cornerRadius: 10))
    }

    private func followUpQuestions(_ questions: [LibrarianExchange.FollowUp]) -> some View {
        let size: GridItem.Size = dynamicTypeSize.isAccessibilitySize ? .flexible() : .adaptive(minimum: 145)
        let columns = [GridItem(size, spacing: 7, alignment: .top)]
        return LazyVGrid(columns: columns, alignment: .leading, spacing: 7) {
            ForEach(questions, id: \.text) { question in
                let style = followUpStyle(question.kind)
                Button {
                    askSuggested(Question(text: question.text, keys: question.keys ?? subject.map { ["doc/" + $0] } ?? []))
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(spacing: 5) {
                            Label(style.title, systemImage: style.icon)
                            Spacer(minLength: 0)
                            Image(systemName: "arrow.up.right").accessibilityHidden(true)
                        }
                        .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        Text(question.text)
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.ink)
                    }
                    .multilineTextAlignment(.leading)
                    .padding(10)
                    .frame(maxWidth: .infinity, minHeight: 70, alignment: .topLeading)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line).allowsHitTesting(false) }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!readyToAsk)
                .accessibilityLabel(style.title + ": " + question.text)
            }
        }
    }

    private func followUpStyle(_ kind: String) -> (title: String, icon: String) {
        switch kind {
        case "deeper": ("Deeper", "arrow.down.right")
        case "sideways": ("Sideways", "arrow.turn.down.right")
        case "tidy": ("Tidy up", "sparkles")
        case "wild": ("A hunch", "lightbulb")
        default: ("Follow-up", "text.bubble")
        }
    }

    private var questionPanel: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Suggested questions")
                        .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                    if let subject {
                        Text(documentTitle(subject))
                            .font(WolfpackType.font(13, relativeTo: .footnote))
                            .foregroundStyle(palette.quiet)
                            .lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
                Button("Close suggestions", systemImage: "xmark") { showsQuestions = false }
                    .labelStyle(.iconOnly)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                    .buttonStyle(.plain)
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .padding(.vertical, 4)
            .background(palette.surface)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }

            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if !readyToAsk && (sending || historyPending) {
                        WolfpackLoadingLine("Reading the Library…", palette: palette)
                    }
                    questionChoices
                    if cleanupAvailable {
                        Button {
                            askSuggested(Question(text: "Which documentation overlaps, and what should we consolidate or keep?",
                                                  keys: [], reviewsDocuments: true))
                        } label: {
                            Label(cleanup == "enable" ? "Enable cleanup skill and review docs" : "Review docs for overlap",
                                  systemImage: "doc.text.magnifyingglass")
                                .frame(minHeight: 44, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(palette.accent)
                        .disabled(!readyToAsk)
                    } else if suggestedQuestions.isEmpty {
                        if let suggestionsError {
                            Text(suggestionsError).foregroundStyle(palette.quiet)
                            Button("Retry loading suggestions") { Task { await loadRecommendations() } }
                                .buttonStyle(.plain)
                                .foregroundStyle(palette.accent)
                                .frame(minHeight: 44)
                        } else if !recommendationsLoaded {
                            WolfpackLoadingLine("Finding questions", palette: palette)
                        } else {
                            Text("No new suggestions").foregroundStyle(palette.quiet)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            }

            Button {
                restoreQuestionFocus = true
                showsQuestions = false
            } label: {
                Label("Write a question", systemImage: "square.and.pencil")
                    .fontWeight(.semibold)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(palette.surface, in: Capsule())
                    .overlay { Capsule().strokeBorder(palette.line).allowsHitTesting(false) }
            }
            .buttonStyle(.plain)
            .foregroundStyle(palette.accent)
            .padding(16)
        }
        .font(WolfpackType.font(15, relativeTo: .body))
        .foregroundStyle(palette.ink)
    }

    private var questionChoices: some View {
        ForEach(suggestedQuestions, id: \.text) { question in
            Button { askSuggested(question) } label: {
                HStack(spacing: 12) {
                    Text(question.text)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minHeight: 44)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(palette.line).allowsHitTesting(false) }
            }
            .buttonStyle(.plain)
            .disabled(!readyToAsk)
        }
    }

    private func askSuggested(_ question: Question) {
        Task {
            guard readyToAsk else { return }
            showsQuestions = false
            await send(question)
        }
    }

    private var librarianComposer: some View {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let enabled = readyToAsk && !text.isEmpty && text.utf16.count <= 3000
        return VStack(alignment: .leading, spacing: 5) {
            if let subject {
                HStack(spacing: 4) {
                    Button {
                        holdQuestionFocus()
                        path.append(.document(.init(path: subject)))
                    } label: {
                        Label(documentTitle(subject), systemImage: "doc.text")
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Read context document " + documentTitle(subject))
                    Button("Remove document context", systemImage: "xmark") { self.subject = nil }
                        .labelStyle(.iconOnly)
                        .foregroundStyle(palette.quiet)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .padding(.leading, 12)
                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.accent)
                .buttonStyle(.plain)
                .background(palette.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 16))
                .accessibilityIdentifier("librarian-document-context")
            }
            HStack(alignment: .bottom, spacing: 6) {
                Button {
                    holdQuestionFocus()
                    showsQuestions = true
                } label: {
                    Image(systemName: "lightbulb")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        .frame(width: 44, height: 44)
                        .background(palette.accent.opacity(0.12), in: Circle().inset(by: 3))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Suggested questions")
                TextField("Ask the Librarian", text: $draft, axis: .vertical)
                    .lineLimit(1...4)
                    .font(WolfpackType.font(17, relativeTo: .body))
                    .padding(.vertical, 11)
                    .focused($questionFocused)
                    .accessibilityIdentifier("library-question")
                Button {
                    let question = Question(text: text, keys: subject.map { ["doc/" + $0] } ?? [])
                    let submittedDraft = draft
                    Task { await send(question, clearing: submittedDraft) }
                } label: {
                    Image(systemName: "arrow.up")
                        .fontWeight(.semibold)
                        .frame(width: 36, height: 36)
                        .foregroundStyle(palette.canvas)
                        .background(palette.ink.opacity(enabled ? 1 : 0.3), in: Circle())
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Send question")
                .disabled(!enabled)
            }
        }
        .padding(4)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 23))
        .overlay { RoundedRectangle(cornerRadius: 23).strokeBorder(questionFocused ? palette.accent.opacity(0.65) : palette.line) }
        .padding(.horizontal, 13)
        .padding(.bottom, 8)
    }

    private func holdQuestionFocus() {
        restoreQuestionFocus = questionFocused
        questionFocused = false
    }

    private func loadLibrary() async {
        do { library = try await client.library(pack: pack.id); loadError = nil }
        catch is CancellationError {}
        catch { loadError = error.localizedDescription }
    }

    private func loadHistory() async {
        while !Task.isCancelled && shouldRefreshHistory {
            let version = historyVersion
            do {
                var saved = try await client.librarianHistory(pack: pack.id)
                guard !Task.isCancelled, observingHistory, !sending else { return }
                if let failed {
                    if let receipt = saved.first(where: { $0.id == failed.id }) {
                        if receipt.pending || !receipt.answer.isEmpty {
                            self.failed = nil
                            sendError = nil
                        }
                    } else {
                        let earlier = Set(exchanges.prefix(while: { $0.id != failed.id }).map(\.id))
                        let position = saved.lastIndex(where: { earlier.contains($0.id) }).map { $0 + 1 } ?? 0
                        saved.insert(.init(id: failed.id, pendingQuestion: failed.text), at: position)
                    }
                }
                if exchanges != saved { exchanges = saved }
                historyError = nil
                historyLoaded = true
                loadedHistoryVersion = version
                if historyPending, historyVersion == version { try await Task.sleep(for: .seconds(2)) }
            } catch is CancellationError { return }
            catch {
                guard !Task.isCancelled else { return }
                historyError = error.localizedDescription
                loadedHistoryVersion = version
            }
        }
    }

    private func loadRecommendations() async {
        let desk: LibrarianDesk
        suggestionsError = nil
        do { desk = try await client.librarianDesk(pack: pack.id) }
        catch is CancellationError { return }
        catch {
            if !Task.isCancelled { suggestionsError = error.localizedDescription }
            return
        }
        guard !Task.isCancelled else { return }
        recommendationsLoaded = true
        recommendations = desk.questions
        cleanup = desk.cleanup
        if desk.generating,
           let generated = try? await client.librarianQuestions(pack: pack.id), !Task.isCancelled, !generated.isEmpty {
            recommendations = generated
        }
    }

    private func send(_ question: Question, clearing submittedDraft: String? = nil) async {
        guard readyToAsk else { return }
        if let submittedDraft, draft == submittedDraft { draft = "" }
        followsLatest = true
        replyToReveal = question.id
        sending = true
        failed = nil
        sendError = nil
        exchanges.removeAll { $0.id == question.id }
        exchanges.append(.init(id: question.id, pendingQuestion: question.text))
        defer { sending = false }
        do {
            if question.reviewsDocuments && cleanup == "enable" {
                try await client.enableLibraryCleanup(pack: pack.id)
                cleanup = "ready"
            }
            exchanges = try await client.askLibrarian(pack: pack.id, id: question.id,
                                                       question: question.text, keys: question.keys,
                                                       cleanup: question.reviewsDocuments)
        } catch {
            failed = question
            sendError = error.localizedDescription
        }
    }
}

private struct LibraryPaperCard: View {
    let card: LibraryCard
    let palette: WolfpackPalette

    private var appearance: (icon: String, color: Color) {
        let path = card.path.lowercased()
        if path.contains("readme") { return ("book", .green) }
        if path.contains("architect") || path.contains("reference") { return ("point.3.connected.trianglepath.dotted", .pink) }
        if ["test", "review", "progress"].contains(where: path.contains) { return ("checkmark.seal", .purple) }
        if ["contribut", "setup", "build", "toolkit"].contains(where: path.contains) { return ("wrench.adjustable", .orange) }
        return ("doc.text", .teal)
    }

    var body: some View {
        let style = appearance
        let folder = card.path.split(separator: "/").dropLast().joined(separator: "/")
        return VStack(alignment: .leading, spacing: 0) {
            Label(folder.isEmpty ? "Project root" : folder, systemImage: style.icon)
                .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                .lineLimit(1)
                .padding(.horizontal, 11)
                .padding(.vertical, 6)
                .background(style.color.opacity(palette.dark ? 0.24 : 0.20),
                            in: UnevenRoundedRectangle(topLeadingRadius: 9, topTrailingRadius: 12))
            VStack(alignment: .leading, spacing: 7) {
                Text(card.title)
                    .font(WolfpackType.font(19, relativeTo: .headline, weight: .semibold))
                ForEach(Array(card.bullets.enumerated()), id: \.offset) { _, bullet in
                    Label(bullet, systemImage: "circle.fill")
                        .labelStyle(LibraryBullet())
                }
                HStack {
                    Text(URL(fileURLWithPath: card.path).lastPathComponent).lineLimit(1)
                    Spacer()
                    Image(systemName: "arrow.up.right")
                }
                .font(WolfpackType.font(12, relativeTo: .caption))
                .foregroundStyle(palette.quiet)
                .padding(.top, 5)
            }
            .font(WolfpackType.font(14, relativeTo: .body))
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(style.color.opacity(palette.dark ? 0.07 : 0.06), in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(style.color.opacity(0.27)) }
        }
    }
}

private struct LibraryBullet: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            configuration.icon.font(.system(size: 4))
            configuration.title
        }
    }
}
