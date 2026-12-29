import SwiftUI
import WolfpackKit

struct SentMessagesView: View {
    let messages: [SentMessage]
    let palette: WolfpackPalette

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(messages) { SentMessageRow(message: $0, palette: palette) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct SentMessageRow: View {
    let message: SentMessage
    let palette: WolfpackPalette
    @State private var expanded = false

    private var symbol: String {
        switch message.state {
        case .sent: "checkmark.circle"
        case .sending, .handedOver: "clock"
        case .unconfirmed: "questionmark.circle"
        case .notSent: "exclamationmark.circle"
        case .deleted: "trash"
        }
    }

    private var needsAttention: Bool { message.state == .unconfirmed || message.state == .notSent }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(message.label, systemImage: symbol)
                .font(WolfpackType.font(13, relativeTo: .footnote))
                .foregroundStyle(needsAttention ? palette.ink : palette.quiet)
            if !message.text.isEmpty {
                Text(message.text)
                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                    .foregroundStyle(palette.ink)
                    .lineLimit(message.isLong && !expanded ? 4 : nil)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) { Rectangle().fill(palette.line).frame(width: 2) }
            }
            if message.isLong {
                Button(expanded ? "Show less" : "Show full message") { expanded.toggle() }
                    .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                    .buttonStyle(.plain)
            }
        }
    }
}
