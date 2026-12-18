import SwiftUI
import WolfpackKit
import WolfpackUI

struct SavedMessagesView: View {
    struct Row: Identifiable {
        let saved: SavedChatMessage
        let member: WolfpackMember?
        let destination: String?
        let sender: String
        let excerpt: String
        let searchText: String
        var id: SavedChatMessage.Key { saved.id }
    }

    let rows: [Row]
    let palette: WolfpackPalette
    let loading: Bool
    let error: String?
    let changing: Set<SavedChatMessage.Key>
    let close: () -> Void
    let retry: () -> Void
    let open: (SavedChatMessage) -> Void
    let remove: (SavedChatMessage) -> Void

    @State private var query = ""

    var body: some View {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let visible = text.isEmpty ? rows : rows.filter {
            $0.sender.localizedStandardContains(text) ||
            $0.searchText.localizedStandardContains(text) ||
            $0.destination?.localizedStandardContains(text) == true
        }
        VStack(spacing: 0) {
            header
            if !rows.isEmpty { search }
            if loading {
                WolfpackLoadingLine("Opening saved messages", palette: palette)
                    .padding(18)
            } else if let error, rows.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(error).foregroundStyle(palette.quiet)
                    Button("Retry", action: retry).buttonStyle(.plain)
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(18)
            } else if visible.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(text.isEmpty ? "No saved messages yet" : "No matching messages")
                        .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
                    if text.isEmpty {
                        Text("Press and hold a message in this Pack to save it on this iPhone.")
                            .font(WolfpackType.font(14, relativeTo: .subheadline))
                            .foregroundStyle(palette.quiet)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(18)
            } else {
                if let error {
                    Text(error).font(WolfpackType.font(13, relativeTo: .footnote))
                        .foregroundStyle(palette.quiet)
                        .padding(.horizontal, 16).padding(.bottom, 8)
                }
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(visible) { row in
                            if row.id != visible.first?.id {
                                Rectangle().fill(palette.line).frame(height: 1).padding(.leading, 50)
                            }
                            messageRow(row)
                        }
                    }
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 14))
                    .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line).allowsHitTesting(false) }
                    .frame(maxWidth: 520)
                    .padding(14)
                    .frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
        .tint(palette.accent)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Button(action: close) {
                Image(systemName: "chevron.left").font(.system(size: 16, weight: .semibold))
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Back to chats")
            Text("Saved messages")
                .font(WolfpackType.font(21, relativeTo: .title2, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 8).padding(.vertical, 6)
        .frame(minHeight: 55)
        .background(palette.surface)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }
    }

    private var search: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(palette.quiet).accessibilityHidden(true)
            TextField("Find a saved message", text: $query,
                      prompt: Text("Find a saved message").foregroundStyle(palette.quiet))
                .textFieldStyle(.plain)
                .font(WolfpackType.font(15, relativeTo: .body))
                .accessibilityIdentifier("find-saved-message")
            if !query.isEmpty {
                Button("Clear saved message search", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly)
                    .foregroundStyle(palette.quiet)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                    .buttonStyle(.plain)
            }
        }
        .padding(.leading, 11)
        .padding(.trailing, 4)
        .frame(minHeight: 44)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 11))
        .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(palette.line).allowsHitTesting(false) }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }

    private func messageRow(_ row: Row) -> some View {
        HStack(spacing: 0) {
            Button { open(row.saved) } label: { summary(row) }
                .buttonStyle(.plain)
                .disabled(row.destination == nil)
                .accessibilityLabel(row.sender + ", " + row.excerpt)
                .accessibilityIdentifier("saved-message-" + row.id.event)
            Button { remove(row.saved) } label: {
                Image(systemName: "bookmark.slash")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(palette.quiet)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(changing.contains(row.id))
            .accessibilityLabel("Remove saved message")
            .accessibilityValue(row.sender)
            .accessibilityIdentifier("remove-saved-message-" + row.id.event)
            .padding(.trailing, 4)
        }
    }

    private func summary(_ row: Row) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Group {
                if let member = row.member {
                    WolfpackFace(color: member.color, glasses: member.glasses)
                } else {
                    Image(systemName: "bookmark").foregroundStyle(palette.quiet)
                }
            }
            .frame(width: 28, height: 28)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(row.sender)
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                Text(row.excerpt)
                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                    .lineLimit(3)
                    .foregroundStyle(palette.quiet)
                if let destination = row.destination, destination != row.sender {
                    Text(destination)
                        .font(WolfpackType.font(12, relativeTo: .caption))
                        .lineLimit(1)
                        .foregroundStyle(palette.quiet)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(11)
        .frame(minHeight: 58)
        .contentShape(Rectangle())
    }
}
