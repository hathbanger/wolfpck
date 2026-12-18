import SwiftUI
import WolfpackKit
import WolfpackUI

struct WolfpackLoading: View {
    let palette: WolfpackPalette
    let status: String
    var server: URL?
    var actionTitle: String?
    var action: (() -> Void)?

    var body: some View {
        GeometryReader { available in
            ScrollView {
                VStack(spacing: 0) {
                    Spacer(minLength: 24)
                    WolfpackWelcomeMark(palette: palette)
                    stateContent.padding(.top, 16)
                    Spacer(minLength: 28)
                    if let server { security(for: server).padding(.bottom, 28) }
                }
                .padding(.horizontal, 28)
                .frame(maxWidth: .infinity, minHeight: available.size.height)
            }
        }
        .font(WolfpackType.font(15, relativeTo: .body))
        .foregroundStyle(palette.ink)
        .multilineTextAlignment(.center)
        .background { WolfpackWelcomeBackground(palette: palette).ignoresSafeArea() }
        .preferredColorScheme(palette.dark ? .dark : .light)
    }

    @ViewBuilder private var stateContent: some View {
        if let actionTitle, let action {
            VStack(spacing: 12) {
                Text(status).foregroundStyle(palette.quiet)
                Button(actionTitle, action: action)
                    .fontWeight(.semibold)
                    .foregroundStyle(palette.accent)
                    .padding(.horizontal, 18)
                    .frame(minHeight: 44)
                    .background(palette.surface, in: Capsule())
                    .overlay { Capsule().strokeBorder(palette.line) }
                    .buttonStyle(.plain)
            }
        } else {
            WolfpackLoadingLine(status, palette: palette)
        }
    }

    private func security(for server: URL) -> some View {
        VStack(spacing: 6) {
            Label("Protected by iOS Keychain", systemImage: "lock.shield")
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .foregroundStyle(palette.ink)
            if server == ServerConfig.production.api {
                VStack(spacing: 4) {
                    Text("WebAuthn passkeys · SHA-256 token hashes")
                    Text("Server vault · AES-256-GCM")
                    Text("Post-quantum edge TLS on compatible clients")
                    Text("X25519 + ML-KEM-768")
                }
                .font(WolfpackType.font(13, relativeTo: .footnote))
                .foregroundStyle(palette.quiet)
            }
        }
    }
}
