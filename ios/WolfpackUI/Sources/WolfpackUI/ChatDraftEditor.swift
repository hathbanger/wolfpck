import SwiftUI

struct ChatDraftEditor: View {
    @Binding var text: String
    let destination: String
    let quote: WolfpackChatEntry.Quote?
    let attachmentCount: Int
    let palette: WolfpackPalette
    let close: () -> Void

    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Draft")
                        .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                    Text("To " + destination)
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                        .lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button(action: close) {
                    Text("Done")
                        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("close-chat-draft-editor")
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 8)

            if quote != nil || attachmentCount > 0 {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 14) { draftContext }
                        .fixedSize(horizontal: true, vertical: false)
                    VStack(alignment: .leading, spacing: 4) { draftContext }
                }
                .font(WolfpackType.font(12, relativeTo: .caption))
                .foregroundStyle(palette.quiet)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 18)
                .padding(.bottom, 8)
            }

            Rectangle().fill(palette.line).frame(height: 1)

            TextEditor(text: $text)
                .font(WolfpackType.font(17, relativeTo: .body))
                .scrollContentBackground(.hidden)
                .scrollDismissesKeyboard(.interactively)
                .padding(.horizontal, 13)
                .padding(.vertical, 6)
                .focused($focused)
                .accessibilityLabel("Draft message")
                .accessibilityIdentifier("expanded-chat-draft")
        }
        .foregroundStyle(palette.ink)
        .tint(palette.accent)
        .background(palette.canvas)
        .task {
            await Task.yield()
            if !Task.isCancelled { focused = true }
        }
    }

    @ViewBuilder private var draftContext: some View {
        if let quote {
            Label(quote.sender + " · " + quote.text, systemImage: "arrowshape.turn.up.left")
                .lineLimit(1)
                .accessibilityLabel("Replying to " + quote.sender)
                .accessibilityValue(quote.text)
        }
        if attachmentCount > 0 {
            Label {
                Text(attachmentCount == 1 ? "1 attachment" : "\(attachmentCount) attachments")
            } icon: {
                Image(systemName: "paperclip")
            }
            .lineLimit(1)
        }
    }
}
