import SwiftUI
import WolfpackUI

struct PackHomebaseApproval: View {
    private enum Phase {
        case needsApproval, approving, restored, failed(String)
    }

    let palette: WolfpackPalette
    let check: () async throws -> Bool
    let approve: () async throws -> Void

    @State private var state: Phase?

    var body: some View {
        VStack(spacing: 0) {
            if let state {
                VStack(alignment: .leading, spacing: 4) {
                    switch state {
                    case .needsApproval:
                        repair(detail: "Restore the Pack’s access to this folder.")
                    case .approving:
                        WolfpackLoadingLine("Reapproving…", palette: palette)
                            .frame(minHeight: 44)
                    case .restored:
                        Label("Homebase reapproved", systemImage: "checkmark.circle")
                            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                            .foregroundStyle(palette.accent)
                    case .failed(let reason):
                        repair(detail: reason)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(palette.accent.opacity(0.08), in: RoundedRectangle(cornerRadius: 11))
            }
        }
        .task {
            guard state == nil, (try? await check()) == true, !Task.isCancelled else { return }
            state = .needsApproval
        }
    }

    private func repair(detail: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(detail)
                .font(WolfpackType.font(13, relativeTo: .footnote))
                .foregroundStyle(palette.quiet)
            Button {
                state = .approving
                Task {
                    do {
                        try await approve()
                        state = .restored
                    } catch {
                        state = .failed(error.localizedDescription)
                    }
                }
            } label: {
                Label("Reapprove homebase", systemImage: "checkmark.shield")
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
            .foregroundStyle(palette.accent)
            .buttonStyle(.plain)
        }
    }
}
