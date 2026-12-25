import SwiftUI
import UIKit
import WolfpackKit

public struct WolfpackMarkdown: View {
    private let blocks: [LibraryMarkdown.Block]
    private let palette: WolfpackPalette
    private let image: ((URL) async -> UIImage?)?
    private let chat: Bool
    private let selectable: Bool
    private let lazy: Bool
    private let eager: Bool

    /// Pass `eager` when other content follows in the same scroll view. A lazy stack only
    /// estimates its height, so that content can be drawn over the last lines.
    public init(blocks: [LibraryMarkdown.Block], palette: WolfpackPalette, chat: Bool = false,
                selectable: Bool = true, lazy: Bool = false, eager: Bool = false,
                image: ((URL) async -> UIImage?)? = nil) {
        self.blocks = blocks
        self.palette = palette
        self.chat = chat
        self.selectable = selectable
        self.lazy = lazy
        self.eager = eager
        self.image = image
    }

    public var body: some View {
        Group {
            if eager || (chat && !lazy) {
                VStack(alignment: .leading, spacing: 8) { rows }
            } else {
                LazyVStack(alignment: .leading, spacing: 9) { rows }
            }
        }
        .font(WolfpackType.font(chat ? 17 : 16, relativeTo: .body))
        .frame(maxWidth: .infinity, alignment: .leading)
        .tint(palette.accent)
    }

    private var rows: some View {
        ForEach(blocks, id: \.readerID) { block in
            row(block)
        }
    }

    @ViewBuilder private func row(_ block: LibraryMarkdown.Block) -> some View {
        switch block.style {
        case .paragraph:
            prose(block.text)
        case .heading(let level, _):
            prose(block.text)
                .font(WolfpackType.font(level == 1 ? (chat ? 22 : 27) : level == 2 ? (chat ? 19 : 21) : 17,
                                        relativeTo: level == 1 ? .title : level == 2 ? .title2 : .headline,
                                        weight: .semibold))
                .foregroundStyle(palette.ink)
                .accessibilityAddTraits(.isHeader)
                .padding(.top, level == 1 ? 2 : (chat ? 3 : 8))
        case .list(let marker, let depth):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if let marker {
                    Text(marker).monospacedDigit().foregroundStyle(palette.quiet)
                } else {
                    Text("•").hidden().accessibilityHidden(true)
                }
                prose(block.text)
            }
            .padding(.leading, CGFloat(min(depth, 4) - 1) * 13)
        case .quote:
            prose(block.text)
                .foregroundStyle(palette.quiet)
                .padding(.leading, 11)
                .overlay(alignment: .leading) { Rectangle().fill(palette.line).frame(width: 2) }
        case .code(let language):
            let source = String(block.text.characters)
            let code = source.last?.isNewline == true ? String(source.dropLast()) : source
            MarkdownCodeBlock(code: code, language: language, palette: palette, selectable: selectable)
        case .table(let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                    ForEach(rows) { row in
                        GridRow {
                            ForEach(row.cells.indices, id: \.self) { cell in
                                prose(row.cells[cell])
                                    .fontWeight(row.header ? .semibold : .regular)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 7)
                                    .frame(minWidth: 64, maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                                    .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
                            }
                        }
                        .background(row.header ? palette.surface : .clear)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .containerRelativeFrame(.horizontal) { width, _ in
                    max(width, 96 * CGFloat(rows.map(\.cells.count).max() ?? 1))
                }
            }
            .background(palette.surface.opacity(0.45), in: RoundedRectangle(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(palette.line).allowsHitTesting(false) }
        case .divider:
            Rectangle().fill(palette.line).frame(height: 1).accessibilityHidden(true)
        case .image(let url):
            if let image {
                MarkdownDocumentImage(url: url, alt: String(block.text.characters), palette: palette, load: image)
            } else {
                prose(block.text)
            }
        }
    }

    @ViewBuilder private func prose(_ text: AttributedString) -> some View {
        let content = Text(text).lineSpacing(chat ? 3 : 4).fixedSize(horizontal: false, vertical: true)
        if selectable { content.textSelection(.enabled) }
        else { content }
    }
}

private struct MarkdownDocumentImage: View {
    let url: URL
    let alt: String
    let palette: WolfpackPalette
    let load: (URL) async -> UIImage?
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                    .accessibilityLabel(alt.isEmpty ? "Document image" : alt)
            } else if !alt.isEmpty {
                Label(alt, systemImage: "photo")
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
            }
        }
        .task(id: url) {
            let loaded = await load(url)
            if !Task.isCancelled { image = loaded }
        }
    }
}

extension LibraryMarkdown.Block {
    var readerID: String {
        if case .heading(_, let anchor) = style { return "heading-" + anchor }
        return "block-\(id)"
    }
}

private struct MarkdownCodeBlock: View {
    let code: String
    let language: String?
    let palette: WolfpackPalette
    let selectable: Bool

    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(language.flatMap { $0.isEmpty ? nil : $0 } ?? "Code")
                    .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                    .foregroundStyle(palette.quiet)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(WolfpackType.font(12, relativeTo: .caption, weight: .semibold))
                        .padding(.horizontal, 4)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.accent)
                .transaction { $0.animation = nil }
                .accessibilityLabel(copied ? "Code copied" : "Copy code")
                .task(id: copied) {
                    guard copied else { return }
                    do { try await Task.sleep(for: .seconds(2)) } catch { return }
                    copied = false
                }
            }
            .padding(.horizontal, 11)
            .background(palette.hover.opacity(0.42))
            Rectangle().fill(palette.line).frame(height: 1).accessibilityHidden(true)
            ScrollView(.horizontal) {
                let content = Text(verbatim: code)
                    .font(.system(.footnote, design: .monospaced))
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(11)
                if selectable { content.textSelection(.enabled) }
                else { content }
            }
        }
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
        .clipShape(RoundedRectangle(cornerRadius: 11))
        .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line).allowsHitTesting(false) }
    }
}
