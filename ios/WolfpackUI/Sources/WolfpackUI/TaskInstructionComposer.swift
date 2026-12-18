import SwiftUI

public enum WolfpackInstructionDelivery: Sendable {
    case saved
    case unconfirmed(check: @MainActor @Sendable () async throws -> Bool)
}

struct TaskInstructionComposer: View {
    let title: String
    let palette: WolfpackPalette
    let dismiss: () -> Void
    let didSave: () -> Void
    let send: (String) async throws -> WolfpackInstructionDelivery

    @State private var draft = ""
    @State private var sending = false
    @State private var check: (@MainActor @Sendable () async throws -> Bool)?
    @State private var error: String?
    @FocusState private var editing: Bool

    var body: some View {
        let instruction = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let enabled = !sending && (check != nil || (!instruction.isEmpty && instruction.utf16.count <= 16_000))
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "text.badge.plus")
                    .foregroundStyle(palette.accent)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Add instruction")
                        .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                        .foregroundStyle(palette.accent)
                        .accessibilityAddTraits(.isHeader)
                    Text(title)
                        .font(WolfpackType.font(13, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                        .lineLimit(1)
                        .accessibilityIdentifier("instruction-task-title")
                }
                Spacer(minLength: 0)
                Button(action: dismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.quiet)
                .disabled(sending)
                .accessibilityLabel("Close instruction")
            }
            .padding(.leading, 14)
            .padding(.trailing, 3)

            Rectangle().fill(palette.line).frame(height: 1).accessibilityHidden(true)

            HStack(alignment: .bottom, spacing: 7) {
                TextField("What should change?", text: $draft, axis: .vertical)
                    .font(WolfpackType.font(16, relativeTo: .body))
                    .lineLimit(1...4)
                    .padding(.vertical, 11)
                    .padding(.leading, 13)
                    .focused($editing)
                    .disabled(sending || check != nil)
                    .accessibilityLabel("Task instruction")
                Button {
                    submit(instruction)
                } label: {
                    Group {
                        if sending {
                            WolfpackLoadingDots(palette: palette)
                        } else if check != nil {
                            Text("Check delivery")
                                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                                .foregroundStyle(palette.accent)
                                .padding(.horizontal, 8)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(palette.surface)
                                .frame(width: 34, height: 34)
                                .background(palette.ink.opacity(enabled ? 1 : 0.28), in: Circle())
                        }
                    }
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!enabled)
                .accessibilityLabel(check == nil ? "Send instruction" : "Check delivery")
            }
            .padding(.trailing, 4)
            if let error {
                Text(error)
                    .font(WolfpackType.font(12, relativeTo: .caption))
                    .foregroundStyle(palette.quiet)
                    .padding(.horizontal, 13)
                    .padding(.bottom, 8)
            }
        }
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 19))
        .overlay { RoundedRectangle(cornerRadius: 19).strokeBorder(palette.line).allowsHitTesting(false) }
        .task {
            await Task.yield()
            editing = true
        }
    }

    private func submit(_ instruction: String) {
        sending = true
        error = nil
        Task {
            defer { sending = false }
            do {
                if let check {
                    guard try await check() else {
                        error = "Delivery hasn’t been confirmed yet."
                        return
                    }
                } else if case .unconfirmed(let verify) = try await send(instruction) {
                    editing = false
                    check = verify
                    error = "Delivery is unconfirmed. Check before sending again."
                    return
                }
                editing = false
                didSave()
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
