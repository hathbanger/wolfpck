import SwiftUI
import WolfpackKit
import WolfpackUI

struct ExternalConversationsView: View {
    let client: WolfpackClient
    let updates: ExternalConversationUpdates
    let packID: String
    let palette: WolfpackPalette
    let signedOut: () async -> Void
    @Binding var forwardAttempts: [ExternalForward.Source: ExternalForwardAttempt]

    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    @State private var requests = ExternalConversationRequests()
    @State private var directory: [ExternalConversations.Conversation]?
    @State private var error: String?
    @State private var path: [ExternalConversations.Conversation] = []

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if let error {
                    ContentUnavailableView("Conversations unavailable", systemImage: "wifi.exclamationmark",
                                           description: Text(error))
                } else if let directory, directory.isEmpty {
                    ContentUnavailableView("No conversations yet", systemImage: "tray",
                                           description: Text("Outside users appear when they message a connected Telegram bot."))
                } else if let directory {
                    List {
                        Section("Read-only · Telegram") {
                            ForEach(directory) { conversation in
                                NavigationLink(value: conversation) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(conversation.participant).font(.headline)
                                        Text(conversation.agent)
                                            .font(.subheadline).foregroundStyle(palette.quiet)
                                    }
                                    .padding(.vertical, 4)
                                }
                            }
                        }
                    }
                    .refreshable { await load() }
                } else {
                    ProgressView("Loading conversations")
                }
            }
            .navigationTitle("External conversations")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .navigationDestination(for: ExternalConversations.Conversation.self) { conversation in
                ExternalTranscriptView(client: client, updates: updates, packID: packID, palette: palette, conversation: conversation, signedOut: signedOut,
                                       forwardAttempts: $forwardAttempts)
            }
        }
        .task(id: scene == .active && path.isEmpty) {
            guard scene == .active, path.isEmpty else { return }
            await updates.follow {
                await load()
                return error == nil
            }
        }
    }

    private func load() async {
        do {
            guard let conversations = try await requests.load({
                try await client.externalConversations(pack: packID).conversations
            }) else { return }
            if directory != conversations { directory = conversations }
            error = nil
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            guard !Task.isCancelled else { return }
            self.error = error.localizedDescription
        }
    }
}

private struct ExternalTranscriptView: View {
    let client: WolfpackClient
    let updates: ExternalConversationUpdates
    let packID: String
    let palette: WolfpackPalette
    let conversation: ExternalConversations.Conversation
    let signedOut: () async -> Void

    @Environment(\.scenePhase) private var scene
    @State private var requests = ExternalConversationRequests()
    @State private var window: ExternalConversations.Window?
    @State private var historyRevision: Int?
    private var cursor: Int? { window?.before }
    @State private var unavailable = false
    @State private var error: String?
    @State private var pagingError: String?
    @State private var paging = false
    @State private var latestVisible = true
    @State private var jumpTo: String?
    @State private var forwardMessage: ExternalConversations.Message?
    @Binding var forwardAttempts: [ExternalForward.Source: ExternalForwardAttempt]

    var body: some View {
        Group {
            if let error {
                ContentUnavailableView("Messages unavailable", systemImage: "wifi.exclamationmark",
                                       description: Text(error))
            } else if unavailable {
                ContentUnavailableView("Conversation unavailable", systemImage: "tray")
            } else if let messages = window?.messages {
                transcript(messages)
            } else {
                ProgressView("Loading messages")
            }
        }
        .navigationTitle(conversation.participant)
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .top, spacing: 0) {
            Text("\(conversation.pack) · \(conversation.agent) · Telegram")
                .font(.footnote).foregroundStyle(palette.quiet)
                .padding(9).frame(maxWidth: .infinity)
                .background(palette.surface)
        }
        .background(palette.canvas)
        .sheet(item: $forwardMessage) { message in
            let source = ExternalForward.Source(conversation: conversation.id, message: message.id)
            ExternalForwardSheet(client: client, source: source, message: message, pending: forwardAttempts[source],
                                 remember: { forwardAttempts[source] = $0 }, signedOut: signedOut)
        }
        .task(id: scene) {
            guard scene == .active else { return }
            historyRevision = nil
            await updates.follow {
                await load()
                return error == nil
            }
        }
    }

    private func transcript(_ messages: [ExternalConversations.Message]) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 13) {
                    if cursor != nil {
                        Button(paging ? "Loading…" : "Load earlier messages") {
                            Task { await loadEarlier() }
                        }
                        .disabled(paging)
                    }
                    if let pagingError { Text(pagingError).foregroundStyle(palette.quiet) }
                    if messages.isEmpty { Text("No messages available.").foregroundStyle(palette.quiet) }
                    ForEach(messages) { message in
                        messageRow(message).id(message.id)
                    }
                    Color.clear.frame(height: 1).id("latest")
                        .onAppear { latestVisible = true }
                        .onDisappear { latestVisible = false }
                }
                .padding(15)
            }
            .defaultScrollAnchor(.bottom)
            .onChange(of: messages.last?.id) {
                if latestVisible { proxy.scrollTo("latest", anchor: .bottom) }
            }
            .onChange(of: jumpTo) {
                if let jumpTo {
                    proxy.scrollTo(jumpTo, anchor: .top)
                    self.jumpTo = nil
                }
            }
            .safeAreaInset(edge: .bottom) {
                if !latestVisible {
                    Button("Jump to latest", systemImage: "arrow.down") { proxy.scrollTo("latest", anchor: .bottom) }
                        .buttonStyle(.bordered)
                        .padding(4)
                }
            }
            .refreshable { await load() }
        }
    }

    private func messageRow(_ message: ExternalConversations.Message) -> some View {
        let incoming = message.direction == .incoming
        let sender = message.sender ?? (incoming ? conversation.participant : conversation.agent)
        let label = incoming ? "Message from \(sender)" : "Reply from \(sender)"
        return VStack(alignment: .leading, spacing: 5) {
            VStack(alignment: .leading, spacing: 5) {
                Text(label).font(.caption.weight(.semibold))
                if message.delivery == .unverified {
                    Text("Delivery unverified").font(.caption).foregroundStyle(palette.quiet)
                }
                if let at = message.at {
                    Text(Date(timeIntervalSince1970: at / 1000).formatted(date: .abbreviated, time: .shortened))
                        .font(.caption).foregroundStyle(palette.quiet)
                }
            }
            .accessibilityElement(children: .combine)
            Text(verbatim: message.text).font(.body).textSelection(.enabled)
            Button("Forward", systemImage: "arrowshape.turn.up.right") { forwardMessage = message }
                .font(.footnote)
                .buttonStyle(.borderless)
                .frame(minHeight: 44)
                .accessibilityLabel(incoming ? "Forward message from \(sender)" : "Forward reply from \(sender)")
        }
        .padding(12)
        .foregroundStyle(palette.ink)
        .background(incoming ? palette.surface : palette.mine, in: RoundedRectangle(cornerRadius: 13))
        .frame(maxWidth: .infinity, alignment: incoming ? .leading : .trailing)
    }

    private func load() async {
        do {
            let revision = updates.historyRevision
            guard let (available, next) = try await requests.load({
                let result = try await client.externalConversations(pack: packID, conversation: conversation.id)
                let available = result.conversations.contains { $0.id == conversation.id }
                // A manual page can arrive while a reconnect is bridging a gap.
                // Reconcile against that expanded window before publishing.
                while true {
                    try Task.checkCancellation()
                    let previous = window
                    let next = try await result.updating(previous, recheckHistory: historyRevision != revision) { before in
                        try await client.externalConversations(pack: packID, conversation: conversation.id, before: before)
                    }
                    if window?.before == previous?.before { return (available, next) }
                }
            }), revision == updates.historyRevision else { return }
            unavailable = !available
            historyRevision = revision
            if window?.messages != next.messages || window?.before != next.before { window = next }
            error = nil
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            guard !Task.isCancelled else { return }
            self.error = error.localizedDescription
        }
    }

    private func loadEarlier() async {
        guard let cursor, !paging else { return }
        let revision = updates.historyRevision
        paging = true
        pagingError = nil
        defer { paging = false }
        do {
            let page = try await client.externalConversations(pack: packID, conversation: conversation.id, before: cursor)
            guard !Task.isCancelled, let window, window.before == cursor, revision == updates.historyRevision else { return }
            jumpTo = window.messages.first?.id
            self.window = page.prepending(to: window)
        } catch WolfpackError.signedOut {
            await signedOut()
        } catch {
            guard !Task.isCancelled else { return }
            pagingError = error.localizedDescription
        }
    }
}
