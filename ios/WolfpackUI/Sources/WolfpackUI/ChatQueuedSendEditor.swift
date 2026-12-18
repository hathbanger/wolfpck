import SwiftUI

public struct WolfpackQueuedEdit: Sendable {
    public let id: String
    let text: String
    let allowsEmptyText: Bool

    public init(id: String, text: String, allowsEmptyText: Bool) {
        self.id = id
        self.text = text
        self.allowsEmptyText = allowsEmptyText
    }
}

struct ChatQueuedSendEditor: View {
    let palette: WolfpackPalette
    let close: () -> Void
    let save: (String) async throws -> Void
    let discard: (() async throws -> Void)?
    let edit: WolfpackQueuedEdit

    @State private var text: String
    @State private var saving = false
    @State private var confirmsDiscard = false
    @State private var error: String?
    @FocusState private var focused: Bool

    init(edit: WolfpackQueuedEdit, palette: WolfpackPalette, close: @escaping () -> Void,
         save: @escaping (String) async throws -> Void, discard: (() async throws -> Void)?) {
        self.edit = edit
        self.palette = palette
        self.close = close
        self.save = save
        self.discard = discard
        _text = State(initialValue: edit.text)
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Text("Edit paused message")
                    .font(WolfpackType.font(19, relativeTo: .title3, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button(action: close) {
                    Image(systemName: "xmark")
                        .font(.system(size: 16, weight: .semibold))
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.quiet)
                .disabled(saving)
                .accessibilityLabel("Close queued message editor")
            }
            if confirmsDiscard, let discard {
                discardConfirmation(discard)
            } else {
                editMessage
            }
            if let error {
                Text(error)
                    .font(WolfpackType.font(13, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
            }
        }
        .padding(16)
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(palette.canvas)
        .task { focused = true }
    }

    private var editMessage: some View {
        VStack(spacing: 8) {
            TextEditor(text: $text)
                .font(WolfpackType.font(17, relativeTo: .body))
                .scrollContentBackground(.hidden)
                .frame(minHeight: 110, idealHeight: 160, maxHeight: 220)
                .padding(9)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
                .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
                .focused($focused)
                .disabled(saving)
                .accessibilityLabel("Queued message text")
            Button {
                let revision = trimmed
                perform { try await save(revision) }
            } label: {
                Text(saving ? "Saving…" : "Save changes")
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .background(palette.accent.opacity(0.14), in: Capsule())
            }
            .buttonStyle(.plain)
            .foregroundStyle(palette.accent)
            .disabled(saving || trimmed == edit.text || (trimmed.isEmpty && !edit.allowsEmptyText))
            if discard != nil {
                Button {
                    focused = false
                    error = nil
                    confirmsDiscard = true
                } label: {
                    Text("Discard message")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.quiet)
                .disabled(saving)
            }
        }
        .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
    }

    private func discardConfirmation(_ discard: @escaping () async throws -> Void) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Discard this message?")
                .font(WolfpackType.font(17, relativeTo: .headline, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            Text("It will be removed from the send queue.")
                .font(WolfpackType.font(14, relativeTo: .subheadline))
                .foregroundStyle(palette.quiet)
            VStack(spacing: 4) {
                Button {
                    confirmsDiscard = false
                    error = nil
                } label: {
                    Text("Keep message")
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(palette.accent.opacity(0.14), in: Capsule())
                }
                .foregroundStyle(palette.accent)
                Button(role: .destructive) {
                    perform(discard)
                } label: {
                    Text(saving ? "Discarding…" : "Discard from this iPhone")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .foregroundStyle(palette.ink)
            }
            .buttonStyle(.plain)
            .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
            .disabled(saving)
        }
        .padding(14)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    private func perform(_ action: @escaping () async throws -> Void) {
        saving = true
        error = nil
        Task {
            defer { saving = false }
            do {
                try await action()
                close()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
