import CryptoKit
import SwiftUI
import WolfpackKit

struct DesignReviewDraft: Identifiable {
    let id = UUID()
    let files: [WolfpackChatAttachment]
    let destination: String
    let recipient: String?

    var request: String {
        let parts = [recipient ?? ""] + files.map(\.id)
        return SHA256.hash(data: Data(parts.joined(separator: "\n").utf8))
            .map { String(format: "%02x", $0) }.joined()
    }
}

struct DesignReviewComposer: View {
    let draft: DesignReviewDraft
    let palette: WolfpackPalette
    let close: () -> Void
    let create: ([WolfpackClient.Upload], String, String?) async throws -> Void

    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var creating = false
    @State private var error: String?

    private var detents: Set<PresentationDetent> {
        typeSize.isAccessibilitySize ? [.large] : [.height(180 + 78 * CGFloat(draft.files.count)), .large]
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Review designs")
                        .font(WolfpackType.font(23, relativeTo: .title2, weight: .semibold))
                        .accessibilityAddTraits(.isHeader)
                    Text(draft.destination)
                        .font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                }
                Spacer(minLength: 0)
                Button("Close design review", systemImage: "xmark", action: close)
                    .labelStyle(.iconOnly)
                    .frame(width: 44, height: 44)
                    .foregroundStyle(palette.quiet)
                    .buttonStyle(.plain)
                    .disabled(creating)
            }
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .padding(.vertical, 10)
            .overlay(alignment: .bottom) { Rectangle().fill(palette.line).frame(height: 1) }

            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(draft.files.enumerated()), id: \.element.id) { index, file in
                        HStack(spacing: 10) {
                            Text(String(UnicodeScalar(65 + index) ?? "A"))
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                                .foregroundStyle(palette.accent)
                                .frame(minWidth: 22)
                            ChatPhotoTile(photo: file, palette: palette, read: nil, compact: true,
                                          previewHeight: 54, open: nil)
                                .frame(width: 68)
                                .accessibilityHidden(true)
                            Text(file.name)
                                .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                                .lineLimit(2)
                                .truncationMode(.middle)
                            Spacer(minLength: 0)
                        }
                        .padding(8)
                        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .scrollBounceBehavior(.basedOnSize)
            VStack(alignment: .leading, spacing: 10) {
                if let error {
                    Text(error).font(WolfpackType.font(14, relativeTo: .subheadline))
                        .foregroundStyle(palette.quiet)
                        .accessibilityIdentifier("design-import-error")
                }
                Button(action: submit) {
                    Group {
                        if creating { WolfpackLoadingLine("Creating review…", palette: palette) }
                        else { Text("Create review").foregroundStyle(palette.canvas) }
                    }
                    .font(WolfpackType.font(15, relativeTo: .body, weight: .semibold))
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(creating ? palette.surface : palette.accent, in: RoundedRectangle(cornerRadius: 14))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(creating)
                .accessibilityIdentifier("create-design-review")
            }
            .padding(16)
        }
        .foregroundStyle(palette.ink)
        .background(palette.canvas)
        .presentationBackground(palette.canvas)
        .presentationDetents(detents)
        .interactiveDismissDisabled(creating)
    }

    private func submit() {
        guard !creating else { return }
        creating = true
        error = nil
        let files = draft.files
        Task {
            defer { creating = false }
            do {
                let uploads = try await Task.detached(priority: .userInitiated) {
                    try files.map { try $0.designUpload() }
                }.value
                try await create(uploads, draft.request, draft.recipient)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
