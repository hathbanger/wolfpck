import SwiftUI
import WolfpackKit

struct ChatOwnerPageReader: View {
    let id: String
    let palette: WolfpackPalette
    let read: (@MainActor (String) async throws -> WolfpackOwnerPage)?
    let close: () -> Void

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
                    WolfpackMarkdown(blocks: document, palette: palette, lazy: true)
                        .frame(maxWidth: 680, alignment: .leading)
                        .padding(18)
                        .frame(maxWidth: .infinity, alignment: .top)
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
                if !Task.isCancelled { document = blocks }
            } catch {
                if !Task.isCancelled { unavailable = true }
            }
        }
    }
}
