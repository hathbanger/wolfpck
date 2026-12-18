import SwiftUI

public struct WolfpackChatFailure: Equatable, Sendable {
    public struct Recovery: Equatable, Sendable {
        public enum Kind: Sendable { case reply, task }

        public let kind: Kind
        public let id: String
        public let attempt: Int?

        public init(kind: Kind, id: String, attempt: Int?) {
            self.kind = kind
            self.id = id
            self.attempt = attempt
        }

        var title: String { kind == .reply ? "Retry reply" : "Resume task" }
    }

    public let title: String
    public let detail: String?
    public let recovery: Recovery?

    public init(title: String, detail: String? = nil, recovery: Recovery? = nil) {
        self.title = title
        self.detail = detail
        self.recovery = recovery
    }
}

struct ChatFailureRow: View {
    let failure: WolfpackChatFailure
    let palette: WolfpackPalette
    let retry: ((WolfpackChatFailure.Recovery) async throws -> Void)?

    @State private var sending = false
    @State private var submitted = false
    @State private var error: String?

    var body: some View {
        HStack(alignment: .top, spacing: 9) {
            Image(systemName: "exclamationmark.circle")
                .foregroundStyle(palette.accent)
                .padding(.top, 1)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(failure.title)
                    .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                    .foregroundStyle(palette.ink)
                if let detail = failure.detail {
                    Text(detail)
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let recovery = failure.recovery, let retry {
                    Button {
                        guard !sending, !submitted else { return }
                        sending = true
                        error = nil
                        Task {
                            defer { sending = false }
                            do {
                                try await retry(recovery)
                                submitted = true
                            } catch {
                                self.error = error.localizedDescription
                            }
                        }
                    } label: {
                        Label(sending ? "Requesting…" : submitted ? "Requested" : recovery.title,
                              systemImage: submitted ? "checkmark" : "arrow.clockwise")
                            .font(WolfpackType.font(13, relativeTo: .subheadline, weight: .semibold))
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(palette.surface, in: Capsule())
                            .overlay { Capsule().strokeBorder(palette.line) }
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(palette.accent)
                    .disabled(sending || submitted)
                    .accessibilityIdentifier(recovery.kind == .reply ? "retry-chat-reply" : "resume-chat-task")
                    .padding(.top, 3)
                }
                if let error {
                    Text(error)
                        .font(WolfpackType.font(13, relativeTo: .footnote))
                        .foregroundStyle(palette.quiet)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(palette.accent.opacity(0.06), in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(palette.line) }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }
}
