import SwiftUI
import WolfpackKit
import WolfpackUI

struct ClearTheDeckBanner: View {
    let deck: PackDeck
    let palette: WolfpackPalette
    var openingPhase: ChatOpeningPhase? = nil
    let open: () -> Void

    var body: some View {
        let waiting = deck.needsOwner.count
        let countLabel = waiting == 1 ? "1 needs you" : "\(waiting) need you"
        let automatic = automaticSummary
        VStack(alignment: .leading, spacing: 6) {
            if waiting > 0 {
                Button(action: open) {
                    HStack(spacing: 12) {
                        Image(systemName: "rectangle.stack.badge.person.crop")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundStyle(palette.canvas)
                            .frame(width: 40, height: 40)
                            .background(palette.accent, in: RoundedRectangle(cornerRadius: 11))
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Clear the deck · " + countLabel)
                                .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                            Text("See what’s blocked and choose what happens next")
                                .font(WolfpackType.font(13, relativeTo: .subheadline))
                                .foregroundStyle(palette.quiet)
                        }
                        Spacer(minLength: 0)
                        ChatOpeningIndicator(phase: openingPhase, palette: palette)
                    }
                    .padding(12)
                    .frame(minHeight: 64)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.accent.opacity(0.6)).allowsHitTesting(false) }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear the deck")
                .chatOpeningAccessibility(openingPhase, detail: countLabel)
            }
            if let automatic {
                Text(automatic)
                    .font(WolfpackType.font(12, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                    .padding(.horizontal, 4)
            }
        }
    }

    private var automaticSummary: String? {
        var parts: [String] = []
        if deck.finishing > 0 {
            parts.append(deck.finishing == 1 ? "1 finished item will clear automatically" : "\(deck.finishing) finished items will clear automatically")
        }
        if deck.retrying > 0 {
            parts.append(deck.retrying == 1 ? "1 hiccup will retry automatically" : "\(deck.retrying) hiccups will retry automatically")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

struct ClearTheDeckView: View {
    private struct Toast: Equatable {
        let id = UUID()
        let text: String
        let undo: PackDeck.Item?
    }

    let pack: String?
    let client: WolfpackClient
    let members: [WolfpackMember]
    let projects: [MobileNavigation.Project]
    let palette: WolfpackPalette
    let openChat: (String, String) -> Void
    let signedOut: () async -> Void
    let close: () -> Void

    @State private var queue: [PackDeck.Item]
    @State private var cleared: [PackDeck.Cleared]
    @State private var resumed = 0
    @State private var dropped = 0
    @State private var answered = 0
    @State private var offset: CGFloat = 0
    @State private var contentHeight: CGFloat?
    @State private var busy = false
    @State private var failure: String?
    @State private var answer = ""
    @State private var toast: Toast?
    @State private var commits = 0
    @State private var showingCleared = false
    @State private var restoring: String?
    @FocusState private var answering: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(pack: String? = nil, client: WolfpackClient, deck: PackDeck, members: [WolfpackMember], projects: [MobileNavigation.Project] = [], palette: WolfpackPalette,
         openChat: @escaping (String, String) -> Void, signedOut: @escaping () async -> Void, close: @escaping () -> Void) {
        self.pack = pack
        self.client = client
        self.members = members
        self.projects = projects
        self.palette = palette
        self.openChat = openChat
        self.signedOut = signedOut
        self.close = close
        _queue = State(initialValue: pack == nil ? deck.needsOwner : deck.items)
        _cleared = State(initialValue: deck.cleared)
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            VStack(spacing: 0) { toastView }
                .clipped()
            if queue.isEmpty {
                ScrollView { done.padding(16) }
            } else {
                stack
                    .padding(.horizontal, 16)
                    .padding(.bottom, 12)
            }
        }
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .foregroundStyle(palette.ink)
        .background(palette.canvas.ignoresSafeArea())
        .sensoryFeedback(.impact(weight: .medium), trigger: commits)
        .task(id: toast) {
            guard toast != nil else { return }
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { toast = nil }
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Clear the deck")
                    .font(WolfpackType.font(22, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                if !queue.isEmpty {
                    Text(queue.count == 1 ? "1 card left" : "\(queue.count) cards left")
                        .font(WolfpackType.font(13, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                        .monospacedDigit()
                }
            }
            Spacer(minLength: 0)
            Button("Done", action: close)
                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                .foregroundStyle(palette.accent)
                .buttonStyle(.plain)
                .frame(minWidth: 44, minHeight: 44)
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 10)
    }

    private var stack: some View {
        ZStack(alignment: .top) {
            ForEach(Array(queue.prefix(1)), id: \.id) { item in
                card(item)
                    .offset(x: offset)
                    .rotationEffect(.degrees(!reduceMotion ? Double(offset / 28) : 0))
                    .background(alignment: .top) {
                        if queue.count > 1 {
                            RoundedRectangle(cornerRadius: 20)
                                .fill(palette.surface)
                                .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(palette.line) }
                                .padding(.horizontal, 8)
                                .offset(y: 8)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private func canResume(_ item: PackDeck.Item) -> Bool {
        item.kind != .question && item.question == nil && item.canResume != false && (item.unconfirmed?.isEmpty ?? true)
    }

    private func card(_ item: PackDeck.Item) -> some View {
        let allowsResume = canResume(item)
        return VStack(alignment: .leading, spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    cardHeader(item)
                    Text(headline(item.question?.text ?? item.reason))
                        .font(WolfpackType.font(20, relativeTo: .title3, weight: .semibold))
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .accessibilityAddTraits(.isHeader)
                    if item.question == nil, !item.ask.isEmpty {
                        Text(item.ask)
                            .font(WolfpackType.font(15, relativeTo: .body))
                            .foregroundStyle(palette.quiet)
                            .lineLimit(2)
                    }
                    if let question = item.question, let choices = question.choices {
                        VStack(spacing: 8) {
                            ForEach(Array(choices.enumerated()), id: \.offset) { _, choice in
                                Button {
                                    Task { await send(item, question: question, choice: choice.answer) }
                                } label: {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(choice.label)
                                            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                                        if choice.answer != choice.label {
                                            Text(choice.answer)
                                                .font(WolfpackType.font(13, relativeTo: .footnote))
                                        }
                                    }
                                    .multilineTextAlignment(.leading)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 4)
                                    .foregroundStyle(palette.ink)
                                    .background(palette.canvas, in: RoundedRectangle(cornerRadius: 12))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .disabled(busy)
                    }
                    if let context = item.question?.context, !context.isEmpty {
                        Text(context)
                            .font(WolfpackType.font(15, relativeTo: .body))
                            .foregroundStyle(palette.quiet)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if !item.refs.isEmpty { refs(item.refs) }
                    if let unconfirmed = item.unconfirmed, !unconfirmed.isEmpty {
                        Label("Open the chat to check which actions went through.",
                              systemImage: "exclamationmark.triangle")
                            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if !item.ask.isEmpty || !item.said.isEmpty || item.technicalReason != nil {
                        DisclosureGroup("Task details") {
                            VStack(alignment: .leading, spacing: 10) {
                                if !item.ask.isEmpty { detail("Original request", item.ask) }
                                if !item.said.isEmpty { detail("Last reply", item.said) }
                                if let technicalReason = item.technicalReason { detail("Technical reason", technicalReason) }
                                if let unconfirmed = item.unconfirmed, !unconfirmed.isEmpty {
                                    detail("Unconfirmed actions", unconfirmed.map { $0.count == 1 ? $0.tool : "\($0.tool) ×\($0.count)" }.joined(separator: ", "))
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 8)
                        }
                        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                        .tint(palette.accent)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
            }
            .frame(maxHeight: contentHeight ?? .infinity)
            .scrollDismissesKeyboard(.interactively)
            if let failure {
                Label(failure, systemImage: "exclamationmark.triangle.fill")
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(.red)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Rectangle().fill(palette.line).frame(height: 1)
            actions(item)
                .padding(12)
        }
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 20))
        .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(palette.line).allowsHitTesting(false) }
        .overlay(alignment: .top) { if offset < 0 || allowsResume { swipeHint } }
        .simultaneousGesture(!busy ? swipe(item, allowsResume: allowsResume) : nil)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("deck-card-" + item.root)
        .accessibilityAction(named: "Drop") { Task { await drop(item) } }
        .accessibilityAction(named: allowsResume ? "Resume" : "Open chat") {
            if allowsResume { Task { await resume(item) } } else { openItem(item) }
        }
    }

    private func cardHeader(_ item: PackDeck.Item) -> some View {
        HStack(spacing: 10) {
            if let member = members.first(where: { $0.id == item.agent.id }) {
                WolfpackFace(color: member.color, glasses: member.glasses)
                    .frame(width: 34, height: 34).accessibilityHidden(true)
            } else if let project = projects.first(where: { $0.id == item.pack }),
                      let contact = project.contacts?.first(where: { $0.id == item.agent.id }) {
                WolfpackFace(color: contact.color ?? "coral", glasses: contact.glasses ?? false)
                    .frame(width: 34, height: 34).accessibilityHidden(true)
            } else {
                WolfpackFace(palette: palette)
                    .frame(width: 34, height: 34).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(item.packName.map { "\(item.agent.name) · \($0)" } ?? item.agent.name).font(WolfpackType.font(15, relativeTo: .headline, weight: .semibold))
                HStack(spacing: 4) {
                    Text(item.fromOwner ? "Your request" : "Team request")
                    Text("·")
                    Text(item.date, format: .relative(presentation: .named))
                }
                .font(WolfpackType.font(12, relativeTo: .caption))
                .foregroundStyle(palette.quiet)
            }
            Spacer(minLength: 0)
            Text(label(item.kind))
                .font(WolfpackType.font(11, relativeTo: .caption, weight: .semibold))
                .foregroundStyle(palette.accent)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(palette.accent.opacity(0.12), in: Capsule())
        }
    }

    private func label(_ kind: PackDeck.Kind) -> String {
        switch kind {
        case .decide: "Work stopped"
        case .question: "Your decision"
        case .retry: "Automatic recovery"
        case .finished: "Looks finished"
        }
    }

    private func headline(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(text)
    }

    private func detail(_ title: String, _ text: String) -> some View {
        (Text("\(title): ").font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
            + Text(text).font(WolfpackType.font(14, relativeTo: .subheadline)))
            .foregroundStyle(palette.quiet)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func refs(_ refs: [PackDeck.Ref]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(refs, id: \.url) { ref in
                    let chip = HStack(spacing: 5) {
                        Text(ref.label).font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                        Text(ref.state).font(WolfpackType.font(12, relativeTo: .caption))
                            .foregroundStyle(palette.quiet)
                    }
                    .padding(.horizontal, 10).frame(minHeight: 30)
                    .background(palette.canvas, in: Capsule())
                    .overlay { Capsule().strokeBorder(palette.line) }
                    if let url = URL(string: ref.url) {
                        Link(destination: url) { chip }.buttonStyle(.plain)
                    } else {
                        chip
                    }
                }
            }
        }
    }

    @ViewBuilder private var swipeHint: some View {
        let progress = min(abs(offset) / 120, 1)
        if progress > 0.05 {
            Text(offset > 0 ? "Resume" : "Drop")
                .font(WolfpackType.font(15, relativeTo: .headline, weight: .bold))
                .foregroundStyle(palette.canvas)
                .padding(.horizontal, 14).padding(.vertical, 7)
                .background(offset > 0 ? palette.accent : Color.red, in: Capsule())
                .opacity(progress)
                .padding(.top, 10)
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder private func actions(_ item: PackDeck.Item) -> some View {
        VStack(spacing: 10) {
            if let question = item.question {
                HStack(alignment: .bottom, spacing: 8) {
                    TextField("Your answer", text: $answer, prompt: Text("Your answer").foregroundStyle(palette.quiet), axis: .vertical)
                        .font(WolfpackType.font(16, relativeTo: .body))
                        .lineLimit(1...5)
                        .focused($answering)
                        .padding(.horizontal, 12).padding(.vertical, 10)
                        .background(palette.canvas, in: RoundedRectangle(cornerRadius: 12))
                        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(answering ? palette.accent : palette.line) }
                    Button {
                        Task { await send(item, question: question) }
                    } label: {
                        Image(systemName: "arrow.up").font(.system(size: 16, weight: .bold))
                            .foregroundStyle(palette.canvas)
                            .frame(width: 44, height: 44)
                            .background(palette.accent, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .disabled(busy || answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .opacity(answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.5 : 1)
                    .accessibilityLabel("Send answer")
                }
                HStack(spacing: 8) {
                    pill("Drop", icon: "xmark", filled: false) { Task { await drop(item) } }
                        .accessibilityIdentifier("deck-drop-" + item.root)
                    pill("Open chat", icon: "bubble.left", filled: false) { openItem(item) }
                }
            } else {
                HStack(spacing: 8) {
                    pill("Drop", icon: "xmark", filled: false) { Task { await drop(item) } }
                        .accessibilityIdentifier("deck-drop-" + item.root)
                    if canResume(item) {
                        pill("Resume", icon: "arrow.clockwise", filled: true) { Task { await resume(item) } }
                    } else {
                        pill("Open chat", icon: "bubble.left", filled: true) { openItem(item) }
                    }
                }
                if canResume(item) {
                    Button("Open chat", systemImage: "bubble.left") { openItem(item) }
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                        .foregroundStyle(palette.quiet)
                        .buttonStyle(.plain)
                        .frame(minHeight: 44)
                }
            }
        }
        .disabled(busy)
    }

    private func pill(_ title: String, icon: String, filled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                .foregroundStyle(filled ? palette.canvas : palette.ink)
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(filled ? palette.accent : palette.canvas, in: RoundedRectangle(cornerRadius: 13))
                .overlay { RoundedRectangle(cornerRadius: 13).strokeBorder(filled ? .clear : palette.line) }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func swipe(_ item: PackDeck.Item, allowsResume: Bool) -> some Gesture {
        DragGesture(minimumDistance: 24)
            .onChanged { value in
                guard abs(value.translation.width) > abs(value.translation.height) else { return }
                offset = allowsResume ? value.translation.width : min(0, value.translation.width)
            }
            .onEnded { value in
                let moved = abs(value.translation.width) > abs(value.translation.height) ? value.translation.width : 0
                let flung = value.predictedEndTranslation.width
                if allowsResume && (moved > 110 || (moved > 40 && flung > 180)) {
                    commits += 1
                    Task { await resume(item) }
                } else if moved < -110 || (moved < -40 && flung < -180) {
                    commits += 1
                    Task { await drop(item) }
                } else {
                    settle()
                }
            }
    }

    private func settle() {
        withAnimation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.8)) { offset = 0 }
    }

    private func advance(_ direction: CGFloat) async {
        if !reduceMotion {
            withAnimation(.easeIn(duration: 0.2)) { offset = direction * 700 }
            try? await Task.sleep(for: .milliseconds(200))
        }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            if !queue.isEmpty { queue.removeFirst() }
            offset = 0
        }
        answer = ""
        failure = nil
    }

    private func perform(_ run: () async throws -> Void) async -> Bool {
        busy = true
        failure = nil
        defer { busy = false }
        do {
            try await run()
            return true
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            failure = error.localizedDescription
        }
        settle()
        return false
    }

    private func sourcePack(_ source: String?) throws -> String {
        guard let id = source ?? pack else { throw WolfpackError.invalidResponse }
        return id
    }

    private func openItem(_ item: PackDeck.Item) {
        if let source = item.pack ?? pack { openChat(source, item.thread) }
    }

    private func loadDeck() async throws -> PackDeck {
        if let pack { return try await client.deck(pack: pack) }
        return try await client.commandCenterHome().deck
    }

    private func resume(_ item: PackDeck.Item) async {
        guard !busy, canResume(item) else { return }
        guard await perform({ _ = try await client.deckResume(pack: sourcePack(item.pack), root: item.root) }) else { return }
        resumed += 1
        await advance(1)
        show(Toast(text: "Resumed · \(item.agent.name) is on it", undo: nil))
    }

    private func drop(_ item: PackDeck.Item) async {
        guard !busy else { return }
        guard await perform({ _ = try await client.deckClear(pack: sourcePack(item.pack), root: item.root, note: "Dropped from Clear the deck.") }) else { return }
        dropped += 1
        await advance(-1)
        show(Toast(text: "Dropped", undo: item))
        await refreshCleared()
    }

    private func send(_ item: PackDeck.Item, question: PackDeck.Question, choice: String? = nil) async {
        let text = (choice ?? answer).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, !text.isEmpty else { return }
        guard await perform({ try await client.answerInput(pack: sourcePack(item.pack), card: question.card, version: question.version, answer: text) }) else { return }
        answering = false
        answered += 1
        await advance(1)
        show(Toast(text: "Answer sent to \(item.agent.name)", undo: nil))
    }

    private func show(_ next: Toast) {
        withAnimation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.85)) { toast = next }
    }

    private func undo(_ item: PackDeck.Item) async {
        do {
            _ = try await client.deckRestore(pack: sourcePack(item.pack), root: item.root)
            dropped = max(0, dropped - 1)
            withAnimation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.85)) {
                toast = nil
                queue.insert(item, at: 0)
            }
            await refreshCleared()
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            show(Toast(text: error.localizedDescription, undo: nil))
        }
    }

    private func restore(_ entry: PackDeck.Cleared) async {
        restoring = entry.id
        defer { restoring = nil }
        do {
            _ = try await client.deckRestore(pack: sourcePack(entry.pack), root: entry.root)
            let fresh = try await loadDeck()
            cleared = fresh.cleared
            let items = pack == nil ? fresh.needsOwner : fresh.items
            if let item = items.first(where: { $0.id == entry.id }), !queue.contains(where: { $0.id == item.id }) {
                withAnimation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.85)) { queue.append(item) }
            } else {
                show(Toast(text: "Restored", undo: nil))
            }
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            show(Toast(text: error.localizedDescription, undo: nil))
        }
    }

    private func refreshCleared() async {
        if let fresh = try? await loadDeck() { cleared = fresh.cleared }
    }

    @ViewBuilder private var toastView: some View {
        if let toast {
            HStack(spacing: 12) {
                Text(toast.text)
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .lineLimit(2)
                Spacer(minLength: 0)
                if let item = toast.undo {
                    Button("Undo") { Task { await undo(item) } }
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .bold))
                        .foregroundStyle(palette.accent)
                        .buttonStyle(.plain)
                        .frame(minWidth: 44, minHeight: 44)
                }
            }
            .foregroundStyle(palette.canvas)
            .padding(.horizontal, 16)
            .frame(minHeight: 48)
            .background(palette.ink, in: RoundedRectangle(cornerRadius: 14))
            .padding(.horizontal, 16)
            .padding(.bottom, 12)
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    private var done: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 8) {
                Image(systemName: "checkmark.circle.fill").font(.system(size: 40)).foregroundStyle(palette.accent)
                    .accessibilityHidden(true)
                Text("Deck clear").font(WolfpackType.font(27, relativeTo: .title, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Text("Resumed \(resumed) · Dropped \(dropped) · Answered \(answered)")
                    .font(WolfpackType.font(15, relativeTo: .body))
                    .foregroundStyle(palette.quiet)
                    .monospacedDigit()
            }
            if !cleared.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { showingCleared.toggle() }
                    } label: {
                        HStack {
                            Text("Recently cleared · \(cleared.count)")
                            Spacer()
                            Image(systemName: showingCleared ? "chevron.up" : "chevron.down").accessibilityHidden(true)
                        }
                        .font(WolfpackType.font(15, relativeTo: .headline, weight: .semibold))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityValue(showingCleared ? "Expanded" : "Collapsed")
                    if showingCleared {
                        LazyVStack(spacing: 0) {
                            ForEach(cleared) { entry in
                                if entry.id != cleared.first?.id {
                                    Rectangle().fill(palette.line).frame(height: 1)
                                }
                                clearedRow(entry)
                            }
                        }
                        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
                        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line).allowsHitTesting(false) }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func clearedRow(_ entry: PackDeck.Cleared) -> some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(entry.ask.isEmpty ? "No request text" : entry.ask)
                    .font(WolfpackType.font(14, relativeTo: .body, weight: .semibold))
                    .lineLimit(3)
                HStack(spacing: 4) {
                    Text(entry.agent)
                    Text("·")
                    Text(entry.automatic ? "Cleared automatically" : "Dropped")
                    Text("·")
                    Text(entry.date, format: .relative(presentation: .named))
                }
                .font(WolfpackType.font(12, relativeTo: .caption))
                .foregroundStyle(palette.quiet)
                if entry.automatic, !entry.note.isEmpty {
                    Text(entry.note).font(WolfpackType.font(12, relativeTo: .caption))
                        .foregroundStyle(palette.quiet).lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            Button(restoring == entry.id ? "Restoring…" : "Restore") { Task { await restore(entry) } }
                .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.accent)
                .buttonStyle(.plain)
                .frame(minWidth: 44, minHeight: 44)
                .disabled(restoring != nil)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }
}
