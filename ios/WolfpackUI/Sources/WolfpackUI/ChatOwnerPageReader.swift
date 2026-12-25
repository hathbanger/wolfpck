import SwiftUI
import WolfpackKit

struct ChatOwnerPageReader: View {
    let id: String
    let palette: WolfpackPalette
    let read: (@MainActor (String) async throws -> WolfpackOwnerPage)?
    let ask: WolfpackChat.Actions.AskPage?
    let close: () -> Void

    @State private var page: WolfpackOwnerPage?
    @State private var question = ""
    @State private var request = UUID()
    @State private var sending = false
    @State private var failed = false

    @State private var document: [LibraryMarkdown.Block]?
    @State private var unavailable = false
    @State private var attempt = 0

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label("Owner-only Wolfpack Page", systemImage: "lock")
                    .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button(action: close) {
                    Image(systemName: "xmark")
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close Page")
            }
            .padding(.leading, 18)
            .padding(.trailing, 8)
            Divider()
            if let document {
                ScrollView {
                    WolfpackMarkdown(blocks: document, palette: palette, eager: true)
                        .frame(maxWidth: 680, alignment: .leading)
                        .padding(18)
                        .frame(maxWidth: .infinity, alignment: .top)
                    if let lead = page?.lead, let ask {
                        VStack(alignment: .leading, spacing: 12) {
                            Divider()
                            Label("Ask \(lead) privately", systemImage: "lock").font(.headline)
                            ForEach(Array((page?.messages ?? []).enumerated()), id: \.offset) { _, row in
                                Text("You").font(.caption.bold())
                                Text(verbatim: row.question)
                                Text(verbatim: row.author).font(.caption.bold())
                                Text(verbatim: row.answer).textSelection(.enabled)
                            }
                            HStack(alignment: .bottom) {
                                TextField("Ask about this page…", text: $question, axis: .vertical)
                                    .lineLimit(1...6).textFieldStyle(.roundedBorder)
                                    .disabled(sending)
                                    .onChange(of: question) { _ in request = UUID(); failed = false }
                                Button(sending ? "Asking…" : "Send") {
                                    sending = true
                                    failed = false
                                    Task { @MainActor in
                                        defer { sending = false }
                                        do {
                                            let reply = try await ask(id, question, request.uuidString.lowercased())
                                            guard reply.id == id else { throw WolfpackError.invalidResponse }
                                            self.page = reply
                                            question = ""
                                        } catch { failed = true }
                                    }
                                }
                                .frame(minHeight: 44)
                                .foregroundStyle(palette.accent)
                                .disabled(sending || question.utf16.count > 2000 ||
                                          question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            }
                            if failed { Text("Couldn’t load the reply. Try sending again.").font(.caption) }
                        }
                        .frame(maxWidth: 680, alignment: .leading)
                        .padding(18)
                    }
                }
                .environment(\.openURL, OpenURLAction { link in
                    LibraryDocumentRoute.webLink(link) ? .systemAction : .discarded
                })
            } else if unavailable {
                VStack(spacing: 12) {
                    Text("This owner Page is unavailable.")
                    Button("Try again") { attempt += 1 }
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44)
                }
                .padding(18)
            } else {
                WolfpackLoadingLine("Opening Page", palette: palette)
                    .padding(18)
            }
        }
        .foregroundStyle(palette.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(palette.canvas)
        .accessibilityAction(.escape) { close() }
        .task(id: attempt) {
            document = nil
            unavailable = false
            do {
                guard let read else { throw WolfpackError.invalidResponse }
                let page = try await read(id)
                let markdown = page.result
                let blocks = await Task.detached { LibraryMarkdown.blocks(in: markdown, webLinksOnly: true) }.value
                if !Task.isCancelled { self.page = page; document = blocks }
            } catch {
                if !Task.isCancelled { unavailable = true }
            }
        }
    }
}
