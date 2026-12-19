import SwiftUI
import UIKit
import WolfpackKit

struct ChatMessageReader: View {
    struct Message {
        let quote: WolfpackChatEntry.Quote
        let author: WolfpackMember?
        let timestamp: Date?
        let canReply: Bool

        init(entry: WolfpackChatEntry, text: String, author: WolfpackMember?, canReply: Bool) {
            quote = .init(id: entry.id, sender: author?.name ?? "You", text: text)
            self.author = author
            timestamp = entry.timestamp
            self.canReply = canReply
        }
    }

    let message: Message
    let palette: WolfpackPalette
    let reply: (() -> Void)?
    let saved: Bool
    let setSaved: (() -> Void)?
    let saving: Bool
    let saveError: String?
    let openOwnerPage: (@MainActor @Sendable (String) -> Void)?
    let close: () -> Void

    @Environment(\.openURL) private var openURL
    @State private var copies = 0
    @State private var document: [LibraryMarkdown.Block]?
    @State private var showsSections = false

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                byline
                Spacer(minLength: 4)
                control("Copy message", icon: copies > 0 ? "checkmark" : "doc.on.doc", action: copy)
                    .foregroundStyle(copies > 0 ? palette.accent : palette.quiet)
                    .accessibilityValue(copies > 0 ? "Copied" : "")
                if let reply {
                    control("Reply to message", icon: "arrowshape.turn.up.left", action: reply)
                        .foregroundStyle(palette.accent)
                        .background(palette.accent.opacity(0.13), in: Circle().inset(by: 3))
                        .accessibilityHint("Quote this message in the composer")
                }
                if let setSaved {
                    control(saved ? "Remove saved message" : "Save message",
                            icon: saved ? "bookmark.fill" : "bookmark", action: setSaved)
                        .foregroundStyle(saved ? palette.accent : palette.quiet)
                        .disabled(saving)
                        .accessibilityIdentifier("reader-save-message")
                }
                control("Close message", icon: "xmark", action: close)
                    .foregroundStyle(palette.quiet)
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .padding(.vertical, 6)
            .background(palette.surface)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }

            if let saveError {
                Text(saveError)
                    .font(WolfpackType.font(13, relativeTo: .footnote))
                    .foregroundStyle(palette.quiet)
                    .padding(8)
            }

            reader
        }
        .foregroundStyle(palette.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(palette.canvas)
        .accessibilityAction(.escape) {
            if showsSections { showsSections = false }
            else { close() }
        }
        .sensoryFeedback(.success, trigger: copies)
        .task(id: message.quote.text) {
            guard message.author != nil else { return }
            let text = message.quote.text
            let ownerPageLinks = openOwnerPage != nil
            let parsed = await Task.detached {
                LibraryMarkdown.blocks(in: text, webLinksOnly: true, ownerPageLinks: ownerPageLinks)
            }.value
            if !Task.isCancelled { document = parsed }
        }
    }

    private var reader: some View {
        WolfpackReaderSections(blocks: document ?? [], kind: .reply, palette: palette, isPresented: $showsSections) { _ in
            ScrollView {
                messageText
                    .frame(maxWidth: 680, alignment: .leading)
                    .padding(18)
                    .frame(maxWidth: .infinity, alignment: .top)
            }
            .accessibilityLabel("Message text")
        }
    }

    @ViewBuilder private var messageText: some View {
        if message.author == nil || document?.isEmpty == true {
            ChatMessageText(text: message.quote.text, markdown: false, selectable: true, palette: palette)
        } else if let document {
            WolfpackMarkdown(blocks: document, palette: palette, chat: true, lazy: true)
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
            WolfpackLoadingLine("Opening reply", palette: palette)
        }
    }

    private var byline: some View {
        HStack(spacing: 9) {
            if let author = message.author {
                Group {
                    if author.isOutsideAgent { OutsideAgentFace(palette: palette) }
                    else { WolfpackFace(color: author.color, glasses: author.glasses) }
                }
                .frame(width: 29, height: 29)
                .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(message.quote.sender)
                        .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                        .lineLimit(1)
                    if message.author?.isOutsideAgent == true { OutsideAgentBadge(palette: palette) }
                }
                if let date = message.timestamp {
                    Text(date.formatted(date: .abbreviated, time: .shortened))
                        .font(WolfpackType.font(12, relativeTo: .caption))
                        .foregroundStyle(palette.quiet)
                        .lineLimit(2)
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func control(_ label: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .semibold))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private func copy() {
        UIPasteboard.general.string = message.quote.text
        copies += 1
        UIAccessibility.post(notification: .announcement, argument: "Message copied")
    }
}
