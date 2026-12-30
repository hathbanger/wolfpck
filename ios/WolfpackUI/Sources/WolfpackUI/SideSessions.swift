import SwiftUI
import WolfpackKit

/// What one agent chat can do with its side sessions. Reading wakes nobody.
public struct SideSessionActions {
    public typealias Start = @MainActor (String, WolfpackChatDraft) async throws -> Void
    public typealias Send = @MainActor (SideRecord, String) async throws -> Void
    public typealias End = @MainActor (String, SideSessions.Ending) async throws -> Void

    let chat: String
    let revision: Int
    let drafts: SideDrafts
    let list: @MainActor () async throws -> SideSessionList
    let read: @MainActor (String, Int?) async throws -> SideRecord
    let start: Start?
    let send: Send?
    let end: End?

    /// `revision` changes with the chat's data. Without `start`, `send` and `end` the sessions can only be read.
    public init(chat: String, revision: Int, drafts: SideDrafts,
                list: @escaping @MainActor () async throws -> SideSessionList,
                read: @escaping @MainActor (String, Int?) async throws -> SideRecord,
                start: Start? = nil, send: Send? = nil, end: End? = nil) {
        self.chat = chat
        self.revision = revision
        self.drafts = drafts
        self.list = list
        self.read = read
        self.start = start
        self.send = send
        self.end = end
    }
}

struct SideTarget: Identifiable {
    /// The list when nil.
    var side: String?
    let id = UUID()
}

/// Reads again after the chat changed. Changes that arrive together are one read, and a steady stream cannot hold it up.
@MainActor @Observable final class SideReading<Value: Equatable> {
    private(set) var value: Value?
    private(set) var failure: String?
    @ObservationIgnored private var pending: Task<Void, Never>?
    @ObservationIgnored private var latest = 0

    func refresh(after delay: Duration = .milliseconds(400), _ read: @escaping @MainActor () async throws -> Value) {
        guard pending == nil else { return }
        pending = Task {
            try? await Task.sleep(for: delay)
            pending = nil
            guard !Task.isCancelled else { return }
            await now(read)
        }
    }

    func now(_ read: @MainActor () async throws -> Value) async {
        latest += 1
        let turn = latest
        do {
            let next = try await read()
            guard turn == latest else { return }
            if value != next { value = next }
            failure = nil
        } catch {
            if turn == latest, !(error is CancellationError) { failure = error.localizedDescription }
        }
    }

    func stop() {
        pending?.cancel()
        pending = nil
        latest += 1
    }
}

private struct SideStateIcon: View {
    let state: SideSession.State
    let palette: WolfpackPalette

    var body: some View {
        Group {
            switch state {
            case .needsYou: Image(systemName: "questionmark.circle.fill")
            case .stuck: Image(systemName: "exclamationmark.circle.fill")
            case .sleeping, .resting: Image(systemName: "moon.fill")
            case .waiting: Image(systemName: "clock")
            case .returned: Image(systemName: "checkmark.circle")
            case .stopped: Image(systemName: "stop.circle")
            case .working, .returning, .stopping: Image(systemName: "circle.fill").imageScale(.small)
            }
        }
        .font(WolfpackType.font(12, relativeTo: .caption))
        .frame(minWidth: 16)
        .foregroundStyle(state.needsAttention || state == .working ? palette.accent : palette.quiet)
        .accessibilityHidden(true)
    }
}

@ViewBuilder private func withSideLabel<Content: View>(_ side: SideSession, @ViewBuilder content: @escaping (String) -> Content) -> some View {
    if side.state == .waiting {
        TimelineView(.everyMinute) { tick in content(side.label(at: tick.date)) }
    } else {
        content(side.state.label)
    }
}

private struct SideLine: View {
    let side: SideSession
    let palette: WolfpackPalette
    var roomy = false
    let open: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        withSideLabel(side) { label in line(label) }
    }

    private func line(_ label: String) -> some View {
        let detail = [label, side.wait].compactMap { $0 }.joined(separator: " · ")
        return Button(action: open) {
            Group {
                if roomy {
                    HStack(alignment: .firstTextBaseline, spacing: 9) {
                        SideStateIcon(state: side.state, palette: palette)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(side.goal).lineLimit(2).foregroundStyle(palette.ink)
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                            Text(detail)
                                .lineLimit(2).foregroundStyle(palette.quiet)
                                .font(WolfpackType.font(13, relativeTo: .caption))
                        }
                    }
                    .multilineTextAlignment(.leading)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                } else if typeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(side.goal).foregroundStyle(palette.ink)
                        Text(detail).foregroundStyle(side.state.needsAttention ? palette.accent : palette.quiet)
                    }
                    .lineLimit(1)
                    .font(WolfpackType.font(13, relativeTo: .caption))
                    .padding(.horizontal, 8)
                } else {
                    HStack(spacing: 7) {
                        SideStateIcon(state: side.state, palette: palette)
                        Text(side.goal).foregroundStyle(palette.ink)
                            .frame(minWidth: side.state == .waiting ? 72 : nil, alignment: .leading)
                        Text(label).fontWeight(.semibold).layoutPriority(1)
                            .foregroundStyle(side.state.needsAttention ? palette.accent : palette.quiet)
                        if let wait = side.wait {
                            Text(wait).foregroundStyle(palette.quiet).layoutPriority(side.state == .waiting ? -1 : 0)
                        }
                    }
                    .lineLimit(1)
                    .font(WolfpackType.font(13, relativeTo: .caption))
                    .padding(.horizontal, 8)
                }
            }
            .frame(maxWidth: .infinity, minHeight: roomy ? 52 : 0, maxHeight: roomy ? nil : .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(side.goal)
        .accessibilityValue(detail)
        .accessibilityHint("Opens its record")
    }
}

/// The open side sessions, right above the chat box. Nothing when there are none.
struct SideSessionStrip: View {
    let actions: SideSessionActions
    let focused: Bool
    let typing: Bool
    let palette: WolfpackPalette
    let open: (SideTarget) -> Void

    @State private var reading = SideReading<SideSessionList>()
    @State private var held: Int?
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .caption) private var rowHeight: CGFloat = 36

    private var most: Int { typeSize.isAccessibilitySize ? 1 : 3 }

    var body: some View {
        let sides = reading.value?.open ?? []
        // At these sizes the keyboard leaves room for the chat box only.
        let hidden = focused && typeSize.isAccessibilitySize
        let strip = SideSessions.strip(hidden ? [] : sides, held: typing && !hidden ? held : nil, most: most)
        let height = typeSize.isAccessibilitySize ? rowHeight * 1.4 : rowHeight
        VStack(spacing: 0) {
            ForEach(strip.shown) { side in
                HStack(spacing: 0) {
                    SideLine(side: side, palette: palette) { open(.init(side: side.id)) }
                    if strip.more > 0, side.id == strip.shown.last?.id {
                        Button("\(strip.more) more") { open(.init()) }
                            .buttonStyle(.plain)
                            .font(WolfpackType.font(13, relativeTo: .caption, weight: .semibold))
                            .foregroundStyle(palette.accent)
                            .padding(.horizontal, 10)
                            .frame(minWidth: 44, maxHeight: .infinity)
                            .contentShape(Rectangle())
                            .accessibilityLabel(strip.more == 1 ? "1 more side session" : "\(strip.more) more side sessions")
                    }
                }
                .frame(height: height)
            }
        }
        .frame(height: CGFloat(strip.lines) * height, alignment: .top)
        .padding(.bottom, strip.lines > 0 ? 4 : 0)
        .frame(maxWidth: 846)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Side sessions")
        .accessibilityIdentifier("side-session-strip")
        .onChange(of: typing) { _, now in
            held = now ? SideSessions.strip(sides, held: nil, most: most).lines : nil
        }
        .onChange(of: sides.filter(\.state.needsAttention).count) { before, now in
            guard now > before else { return }
            UIAccessibility.post(notification: .announcement,
                                 argument: now == 1 ? "1 side session needs attention" : "\(now) side sessions need attention")
        }
        .onChange(of: actions.revision, initial: true) { _, _ in
            reading.refresh(after: reading.value == nil ? .zero : .milliseconds(400), actions.list)
        }
        .onDisappear { reading.stop() }
    }
}

/// The list, or one record with its message box, Bring back and Stop.
struct SideSessionsSheet: View {
    let actions: SideSessionActions
    let agent: String
    let palette: WolfpackPalette
    let close: () -> Void
    @State var side: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                if side != nil {
                    icon("All side sessions", "chevron.left") { side = nil }
                }
                Text(side == nil ? "Side sessions" : "Side session")
                    .font(WolfpackType.font(18, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                    .padding(.leading, side == nil ? 12 : 0)
                Spacer(minLength: 0)
                icon("Close", "xmark", close)
            }
            .padding(.horizontal, 6).padding(.vertical, 5)
            .background(palette.surface)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
            if let side {
                SideRecordView(actions: actions, side: side, agent: agent, palette: palette).id(side)
            } else {
                SideList(actions: actions, palette: palette) { side = $0 }
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .foregroundStyle(palette.ink)
        .tint(palette.accent)
        .background(palette.canvas.ignoresSafeArea())
        .accessibilityElement(children: .contain)
        .accessibilityAction(.escape, close)
        .accessibilityIdentifier("side-sessions-sheet")
    }

    private func icon(_ title: String, _ name: String, _ run: @escaping () -> Void) -> some View {
        Button(title, systemImage: name, action: run)
            .labelStyle(.iconOnly).buttonStyle(.plain)
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(palette.quiet)
            .frame(width: 44, height: 44).contentShape(Rectangle())
    }
}

private struct SideList: View {
    let actions: SideSessionActions
    let palette: WolfpackPalette
    let open: (String) -> Void

    @State private var reading = SideReading<SideSessionList>()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let list = reading.value {
                    if list.open.isEmpty {
                        text(list.on ? "No open side sessions. Type /side and a goal in the chat to start one."
                             : "Side sessions are off in this Pack.")
                    } else {
                        rows(list.open)
                    }
                    if !list.ended.isEmpty {
                        DisclosureGroup {
                            rows(list.ended).padding(.top, 8)
                        } label: {
                            Text("Ended").font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                                .frame(minHeight: 44)
                        }
                    }
                } else if let failure = reading.failure {
                    text(failure)
                    Button("Retry") { reading.refresh(after: .zero, actions.list) }
                        .buttonStyle(.plain).foregroundStyle(palette.accent).frame(minHeight: 44)
                } else {
                    WolfpackLoadingLine("Opening side sessions", palette: palette)
                }
            }
            .frame(maxWidth: 520, alignment: .leading)
            .padding(14)
            .frame(maxWidth: .infinity)
        }
        .onChange(of: actions.revision, initial: true) { _, _ in
            reading.refresh(after: reading.value == nil ? .zero : .milliseconds(400), actions.list)
        }
        .onDisappear { reading.stop() }
    }

    private func text(_ value: String) -> some View {
        Text(value).font(WolfpackType.font(14, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
    }

    private func rows(_ sides: [SideSession]) -> some View {
        VStack(spacing: 0) {
            ForEach(sides) { side in
                if side.id != sides.first?.id { Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 14) }
                SideLine(side: side, palette: palette, roomy: true) { open(side.id) }
            }
        }
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line).allowsHitTesting(false) }
    }
}

private struct SideRecordView: View {
    let actions: SideSessionActions
    let side: String
    let agent: String
    let palette: WolfpackPalette

    @State private var reading = SideReading<SideRecord>()
    @State private var from: Int?
    @State private var draft: String
    @State private var busy = false
    @State private var asking = false
    @State private var failed: String?
    @FocusState private var focused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    init(actions: SideSessionActions, side: String, agent: String, palette: WolfpackPalette) {
        self.actions = actions
        self.side = side
        self.agent = agent
        self.palette = palette
        _draft = State(initialValue: actions.drafts.texts[side] ?? "")
    }

    var body: some View {
        VStack(spacing: 0) {
            if let record = reading.value {
                head(record)
                entries(record)
                if let failed = failed ?? reading.failure {
                    Text(failed).font(WolfpackType.font(13, relativeTo: .footnote))
                        .foregroundStyle(palette.accent)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16).padding(.vertical, 6)
                        .accessibilityIdentifier("side-session-error")
                }
                if record.open, actions.send != nil { controls(record) }
            } else if let failure = reading.failure {
                VStack(alignment: .leading) {
                    Text(failure).foregroundStyle(palette.quiet)
                    Button("Retry") { refresh(after: .zero) }
                        .buttonStyle(.plain).foregroundStyle(palette.accent).frame(minHeight: 44)
                }
                .font(WolfpackType.font(14, relativeTo: .subheadline))
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
            } else {
                WolfpackLoadingLine("Opening the record", palette: palette).padding(16)
            }
        }
        .onChange(of: actions.revision, initial: true) { _, _ in refresh(after: reading.value == nil ? .zero : .milliseconds(400)) }
        .onChange(of: draft) { _, text in actions.drafts.texts[side] = text.isEmpty ? nil : text }
        .onDisappear { reading.stop() }
    }

    private func load() async throws -> SideRecord {
        let record = try await actions.read(side, from)
        if from == nil { from = record.from }
        return record
    }

    private func refresh(after delay: Duration = .milliseconds(400)) {
        reading.refresh(after: delay, load)
    }

    private func head(_ record: SideRecord) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(record.goal).font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                .lineLimit(focused ? 1 : 5)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                SideStateIcon(state: record.state, palette: palette)
                withSideLabel(record.session) { label in Text(label).fontWeight(.semibold) }
                    .foregroundStyle(record.state.needsAttention ? palette.accent : palette.quiet)
                if let missing = record.state == .waiting ? record.session.wait : record.missing {
                    Text(missing).foregroundStyle(palette.quiet).lineLimit(focused ? 1 : 4)
                }
            }
            .font(WolfpackType.font(13, relativeTo: .footnote))
            .accessibilityElement(children: .combine)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.vertical, 12)
    }

    private func entries(_ record: SideRecord) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if record.from > 0 {
                        Button("Show earlier") {
                            let first = record.entries.first?.id
                            from = max(0, record.from - 60)
                            Task {
                                await reading.now(load)
                                if let first { proxy.scrollTo(first, anchor: .top) }
                            }
                        }
                        .buttonStyle(.plain).foregroundStyle(palette.accent)
                        .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    ForEach(record.entries) { SideEntryView(entry: $0, agent: agent, palette: palette) }
                }
                .frame(maxWidth: 640, alignment: .leading)
                .padding(16)
                .frame(maxWidth: .infinity)
            }
            .modifier(OpensAtNewest())
            .scrollDismissesKeyboard(.interactively)
            .accessibilityLabel("Record")
        }
        .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private func controls(_ record: SideRecord) -> some View {
        let empty = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(spacing: 8) {
            HStack(alignment: .bottom, spacing: 4) {
                TextField("Message this side session…", text: $draft, axis: .vertical)
                    .font(WolfpackType.font(17, relativeTo: .body))
                    .lineLimit(1...5)
                    .focused($focused)
                    .padding(.vertical, 11).padding(.leading, 12)
                    .accessibilityIdentifier("side-session-message")
                Button { send(record) } label: {
                    Image(systemName: "arrow.up").font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(palette.surface)
                        .frame(width: 34, height: 34)
                        .background(palette.ink.opacity(busy || empty ? 0.28 : 1), in: Circle())
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(busy || empty)
                .accessibilityLabel("Send to this side session")
            }
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 22))
            .overlay { RoundedRectangle(cornerRadius: 22).strokeBorder(focused ? palette.accent.opacity(0.65) : palette.line) }
            HStack(spacing: 8) {
                action("Bring back", "arrow.uturn.backward") { end(.bringBack) }
                action("Stop", "stop.circle") { focused = false; asking = true }
                Spacer(minLength: 0)
            }
            .disabled(busy || !record.canEnd)
        }
        .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 6)
        .overlay(alignment: .top) { Rectangle().fill(palette.line).frame(height: 1) }
        .confirmationDialog("Stop this side session?", isPresented: $asking, titleVisibility: .visible) {
            Button("Stop", role: .destructive) { end(.stop) }
            Button("Keep it", role: .cancel) {}
        } message: { Text("What it did stays in the record.") }
    }

    private func action(_ title: String, _ icon: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            HStack(spacing: 7) {
                if !typeSize.isAccessibilitySize { Image(systemName: icon).accessibilityHidden(true) }
                Text(title).lineLimit(1)
            }
            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
            .padding(.horizontal, 12).frame(minHeight: 44)
            .background(palette.surface, in: Capsule())
            .overlay { Capsule().strokeBorder(palette.line) }
            .contentShape(Capsule())
        }
        .buttonStyle(SideButtonStyle())
    }

    private func send(_ record: SideRecord) {
        guard let send = actions.send else { return }
        let text = draft
        run {
            try await send(record, text)
            // Somebody may have gone on typing while it was sent.
            if draft == text { draft = "" }
        }
    }

    private func end(_ how: SideSessions.Ending) {
        guard let end = actions.end else { return }
        run { try await end(side, how) }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        failed = nil
        Task {
            defer { busy = false }
            do {
                try await work()
                await reading.now(load)
            } catch {
                failed = error.localizedDescription
                UIAccessibility.post(notification: .announcement, argument: error.localizedDescription)
            }
        }
    }
}

/// Opens at the newest entry. A short record still starts at the top, where iOS can do both.
private struct OpensAtNewest: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.defaultScrollAnchor(.bottom).defaultScrollAnchor(.top, for: .alignment)
        } else {
            content.defaultScrollAnchor(.bottom)
        }
    }
}

private struct SideButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(!enabled ? 0.45 : configuration.isPressed ? 0.7 : 1)
    }
}

private struct SideEntryView: View {
    let entry: SideRecord.Entry
    let agent: String
    let palette: WolfpackPalette

    var body: some View {
        switch entry.content {
        case .note(let text, let failed):
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                if failed { Image(systemName: "exclamationmark.circle").accessibilityLabel("Failed") }
                Text(text).fixedSize(horizontal: false, vertical: true)
            }
            .font(WolfpackType.font(13, relativeTo: .footnote))
            .foregroundStyle(palette.quiet)
            .accessibilityElement(children: .combine)
        case .said(let text, let mine):
            said(by: mine ? "You" : agent, text, mine: mine)
        case .returned(let text, let open):
            said(by: agent + " reported back", text, open: open)
        }
    }

    private func said(by name: String, _ text: String, mine: Bool = false, open: [String] = []) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(name).fontWeight(.semibold)
                if let at = entry.at { Text(WolfpackDate.label(at)).foregroundStyle(palette.quiet) }
            }
            .font(WolfpackType.font(13, relativeTo: .footnote))
            WolfpackMarkdown(blocks: LibraryMarkdown.blocks(in: text, webLinksOnly: true), palette: palette, chat: true, eager: true)
            ForEach(open, id: \.self) {
                Text("Still open: " + $0).font(WolfpackType.font(14, relativeTo: .subheadline)).foregroundStyle(palette.quiet)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(mine ? 12 : 0)
        .background(mine ? palette.bubble : .clear, in: RoundedRectangle(cornerRadius: 14))
    }
}

/// The line a side session leaves in the chat when it starts or ends.
struct SideOutcomeRow: View {
    let text: String
    let palette: WolfpackPalette
    let open: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(text).foregroundStyle(palette.quiet).lineLimit(4)
            if let open {
                Button("Open record", action: open)
                    .buttonStyle(.plain).fontWeight(.semibold).foregroundStyle(palette.accent)
                    .frame(minHeight: 44).contentShape(Rectangle())
                    .padding(.vertical, -8)
            }
        }
        .font(WolfpackType.font(13, relativeTo: .footnote))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
