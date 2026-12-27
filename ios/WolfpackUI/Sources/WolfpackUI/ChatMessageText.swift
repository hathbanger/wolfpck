import SwiftUI
import WolfpackKit

struct ChatMessageText: View, Equatable {
    let text: String
    let mentions: [AgentMention]
    let markdown: Bool
    let selectable: Bool
    let palette: WolfpackPalette
    let openOwnerPage: (@MainActor @Sendable (String) -> Void)?
    let readFull: (@MainActor @Sendable () -> Void)?
    let summary: String?
    let showsRecord: Bool
    let toggleRecord: (@MainActor @Sendable () -> Void)?

    @Environment(\.openURL) private var openURL

    init(text: String, mentions: [AgentMention] = [], markdown: Bool, selectable: Bool, palette: WolfpackPalette,
         openOwnerPage: (@MainActor @Sendable (String) -> Void)? = nil,
         summary: String? = nil, showsRecord: Bool = false,
         toggleRecord: (@MainActor @Sendable () -> Void)? = nil,
         readFull: (@MainActor @Sendable () -> Void)? = nil) {
        self.text = text
        self.mentions = mentions
        self.markdown = markdown
        self.selectable = selectable
        self.palette = palette
        self.openOwnerPage = openOwnerPage
        self.readFull = readFull
        self.summary = summary
        self.showsRecord = showsRecord
        self.toggleRecord = toggleRecord
    }

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.text == rhs.text && lhs.mentions == rhs.mentions && lhs.markdown == rhs.markdown && lhs.selectable == rhs.selectable &&
            lhs.palette.id == rhs.palette.id && lhs.summary == rhs.summary && lhs.showsRecord == rhs.showsRecord &&
            (lhs.readFull == nil) == (rhs.readFull == nil) &&
            (lhs.openOwnerPage == nil) == (rhs.openOwnerPage == nil)
    }

    private var compact: Bool {
        // A summarized reply is either its summary or the whole record.
        guard summary == nil, readFull != nil else { return false }
        return text.count >= 1_100 || text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).count > 17
    }

    private var shown: String { showsRecord ? text : summary ?? text }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if markdown {
                markdownContent
                    .environment(\.openURL, OpenURLAction { link in
                        if let openOwnerPage, let id = WolfpackOwnerPage.id(for: link) {
                            openOwnerPage(id)
                            return .handled
                        }
                        guard LibraryDocumentRoute.webLink(link) else { return .discarded }
                        openURL(link)
                        return .handled
                    })
            } else {
                prose(taggedText, lines: compact ? 7 : nil)
            }
            if summary != nil, let toggleRecord {
                Button(action: toggleRecord) {
                    Label(showsRecord ? "Hide work record" : "Work record",
                          systemImage: showsRecord ? "chevron.up" : "chevron.down")
                        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(showsRecord ? "Expanded" : "Collapsed")
            }
            if compact, let readFull {
                Button(action: readFull) {
                    Label(markdown ? "Read full reply" : "Read full message", systemImage: "arrow.up.right")
                        .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private var taggedText: AttributedString {
        var result = AttributedString(text)
        for mention in AgentMentions.valid(mentions, in: text) {
            let start = text.utf16.index(text.utf16.startIndex, offsetBy: mention.start)
            let end = text.utf16.index(start, offsetBy: mention.end - mention.start)
            guard let range = Range(start..<end, in: result) else { continue }
            result[range].inlinePresentationIntent = .stronglyEmphasized
            result[range].backgroundColor = palette.accent.opacity(0.18)
        }
        return result
    }

    @ViewBuilder private var markdownContent: some View {
        let blocks = LibraryMarkdown.blocks(in: shown, webLinksOnly: true, ownerPageLinks: openOwnerPage != nil)
        let visible = compact ? LibraryMarkdown.replyPreview(in: blocks) : blocks
        if let first = visible.first, visible.count == 1, case .paragraph = first.style {
            prose(first.text)
        } else if !visible.isEmpty {
            WolfpackMarkdown(blocks: visible, palette: palette, chat: true, selectable: selectable)
        } else if compact, let first = blocks.first {
            compactBlock(first)
        } else {
            prose(AttributedString(shown), lines: compact ? 7 : nil)
        }
    }

    @ViewBuilder private func compactBlock(_ block: LibraryMarkdown.Block) -> some View {
        switch block.style {
        case .table(let rows):
            Label("Table · \(max(0, rows.count - 1)) rows", systemImage: "tablecells")
                .font(WolfpackType.font(14, relativeTo: .subheadline))
                .foregroundStyle(palette.quiet)
        case .code:
            Text(verbatim: String(block.text.characters))
                .font(.system(.footnote, design: .monospaced))
                .lineLimit(5)
                .padding(9)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 8))
        default:
            prose(block.text, lines: 7)
        }
    }

    @ViewBuilder private func prose(_ text: AttributedString, lines: Int? = nil) -> some View {
        let content = Text(text)
            .font(WolfpackType.font(17, relativeTo: .body))
            .lineSpacing(3)
            .lineLimit(lines)
        if selectable { content.textSelection(.enabled) }
        else { content }
    }
}
