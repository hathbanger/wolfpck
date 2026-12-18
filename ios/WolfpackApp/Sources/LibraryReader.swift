import SwiftUI
import UIKit
import WolfpackKit
import WolfpackUI

struct LibraryReader: View {
    let pack: String
    let route: LibraryDocumentRoute
    let client: WolfpackClient
    let palette: WolfpackPalette
    let back: () -> Void
    let open: (LibraryDocumentRoute) -> Void
    let ask: (() -> Void)?

    @State private var document: [LibraryMarkdown.Block]?
    @State private var error: String?
    @State private var showsSections = false

    private var name: String { URL(fileURLWithPath: route.path).lastPathComponent }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button("Back to Library", systemImage: "chevron.left", action: back)
                    .labelStyle(.iconOnly)
                    .frame(width: 44, height: 44)
                Text(name)
                    .font(WolfpackType.font(15, relativeTo: .headline, weight: .semibold))
                    .lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if let ask, document != nil {
                    Button(action: ask) {
                        Label("Ask Librarian", systemImage: "book.closed")
                            .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                            .padding(.horizontal, 10)
                            .frame(minHeight: 44)
                    }
                    .foregroundStyle(palette.accent)
                }
            }
            .padding(.trailing, 10)
            .background(palette.surface)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
            .buttonStyle(.plain)
            bodyContent
        }
        .background(palette.canvas)
        .foregroundStyle(palette.ink)
        .toolbar(.hidden, for: .navigationBar)
        .accessibilityAction(.escape) {
            if showsSections { showsSections = false }
            else { back() }
        }
        .task(id: route.path) { await load() }
    }

    private var bodyContent: some View {
        WolfpackReaderSections(blocks: document ?? [], kind: .document, palette: palette, isPresented: $showsSections) { reader in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let document {
                        Text(route.path)
                            .font(WolfpackType.font(12, relativeTo: .caption))
                            .foregroundStyle(palette.quiet)
                            .id("document-path")
                        if document.first?.isHeading != true {
                            Text(name)
                                .font(WolfpackType.font(27, relativeTo: .title, weight: .semibold))
                                .accessibilityAddTraits(.isHeader)
                        }
                        if document.isEmpty {
                            Text("This document is empty.").foregroundStyle(palette.quiet)
                        } else {
                            WolfpackMarkdown(blocks: document, palette: palette, image: readImage)
                                .task {
                                    if let heading = route.heading {
                                        await Task.yield()
                                        reader.scrollTo("heading-" + heading, anchor: .top)
                                    }
                                }
                        }
                    } else if let error {
                        Text(error).foregroundStyle(palette.quiet)
                        Button("Retry") { Task { await load() } }
                            .buttonStyle(.plain)
                            .foregroundStyle(palette.accent)
                            .frame(minHeight: 44)
                    } else {
                        WolfpackLoadingLine("Opening document", palette: palette)
                    }
                }
                .padding(18)
                .frame(maxWidth: 720, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .accessibilityLabel("Document text")
            .environment(\.openURL, OpenURLAction { url in
                if let target = LibraryDocumentRoute.document(from: route.path, link: url) {
                    if target.path == route.path {
                        reader.scrollTo(target.heading.map { "heading-" + $0 } ?? "document-path", anchor: .top)
                    } else {
                        open(target)
                    }
                    return .handled
                }
                return LibraryDocumentRoute.webLink(url) ? .systemAction : .discarded
            })
        }
    }

    private func load() async {
        do {
            let source = try await client.libraryDocument(pack: pack, path: route.path)
            let suffix = (source.path as NSString).pathExtension.lowercased()
            let blocks = await Task.detached {
                if ["txt", "rst", "adoc"].contains(suffix), !source.text.isEmpty {
                    return LibraryMarkdown.plainText(source.text)
                }
                return LibraryMarkdown.blocks(in: source.text)
            }.value
            guard !Task.isCancelled else { return }
            document = blocks
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func readImage(_ url: URL) async -> UIImage? {
        guard let path = LibraryDocumentRoute.image(from: route.path, link: url),
              let data = try? await client.libraryImage(pack: pack, path: path),
              !Task.isCancelled else { return nil }
        return await Task.detached {
            WolfpackChatAttachment.preview(data, size: 1440)
        }.value
    }
}

struct LibraryText: View {
    let source: String
    let palette: WolfpackPalette
    var baseURL: URL? = nil
    @State private var blocks: [LibraryMarkdown.Block]?

    var body: some View {
        Group {
            if let blocks {
                WolfpackMarkdown(blocks: blocks, palette: palette)
            } else {
                WolfpackLoadingLine("Opening text", palette: palette)
            }
        }
        .environment(\.openURL, OpenURLAction { link in
            if LibraryDocumentRoute.webLink(link) { return .systemAction }
            guard link.scheme == nil, let baseURL,
                  let target = URL(string: link.relativeString, relativeTo: baseURL)?.absoluteURL,
                  LibraryDocumentRoute.webLink(target) else { return .discarded }
            return .systemAction(target)
        })
        .task(id: source) {
            let parsed = await Task.detached { LibraryMarkdown.blocks(in: source) }.value
            if !Task.isCancelled { blocks = parsed }
        }
    }
}

private extension LibraryMarkdown.Block {
    var isHeading: Bool {
        if case .heading = style { return true }
        return false
    }

}
