import SwiftUI

public struct WolfpackConnection: View {
    private enum Method { case pairing, passkey }
    private enum Field { case server, code }

    @Binding private var address: String
    private let theme: String
    private let busy: Bool
    private let allowsCustomServer: Bool
    private let prefersPasskey: Bool
    private let error: String?
    private let clearError: () -> Void
    private let unlockSavedSession: (() -> Void)?
    private let signIn: (String) -> Void
    private let pair: (String, String) -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focus: Field?
    @State private var code = ""
    @State private var selectedMethod: Method?

    public init(
        address: Binding<String>, theme: String = "system", busy: Bool = false, allowsCustomServer: Bool = true,
        prefersPasskey: Bool = false, error: String? = nil, clearError: @escaping () -> Void = {},
        unlockSavedSession: (() -> Void)? = nil,
        signIn: @escaping (String) -> Void, pair: @escaping (String, String) -> Void
    ) {
        self._address = address
        self.theme = theme
        self.busy = busy
        self.allowsCustomServer = allowsCustomServer
        self.prefersPasskey = prefersPasskey
        self.error = error
        self.clearError = clearError
        self.unlockSavedSession = unlockSavedSession
        self.signIn = signIn
        self.pair = pair
    }

    private var method: Method { selectedMethod ?? (prefersPasskey ? .passkey : .pairing) }
    private var server: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var pairingCode: String { code.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canContinue: Bool { !busy && !server.isEmpty && (method == .passkey || !pairingCode.isEmpty) }

    public var body: some View {
        let palette = WolfpackPalette.resolve(theme, scheme: colorScheme)
        GeometryReader { available in
            ScrollView {
                VStack(spacing: 26) {
                    WolfpackWelcomeMark(palette: palette)
                    signInCard(palette)
                    if !allowsCustomServer { serverLabel(palette) }
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 30)
                .frame(maxWidth: 450)
                .frame(maxWidth: .infinity, minHeight: available.size.height)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .font(WolfpackType.font(15, relativeTo: .body))
        .foregroundStyle(palette.ink)
        .tint(palette.accent)
        .background { WolfpackWelcomeBackground(palette: palette).ignoresSafeArea() }
        .preferredColorScheme(theme == "system" ? nil : (palette.dark ? .dark : .light))
    }

    private func signInCard(_ palette: WolfpackPalette) -> some View {
        VStack(alignment: .leading, spacing: 15) {
            VStack(alignment: .leading, spacing: 5) {
                Text(method == .pairing ? "Pair with a one-time code" : "Welcome back")
                    .font(WolfpackType.font(23, relativeTo: .title2, weight: .semibold))
                    .accessibilityAddTraits(.isHeader)
                Text(method == .pairing ? "On your Mac, open Wolfpack Server and choose Pair a Device." :
                        "Use your passkey to return to your Pack.")
                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                    .foregroundStyle(palette.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if allowsCustomServer { serverField(palette) }
            if method == .pairing { codeField(palette) }
            if let error, !busy {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                    .foregroundStyle(palette.ink)
                    .accessibilityIdentifier("wolfpack-sign-in-error")
            }
            primaryButton(palette)
            alternativeButton(palette)
            if let unlockSavedSession {
                Button("Unlock saved session", action: unlockSavedSession)
                    .font(WolfpackType.font(14, relativeTo: .subheadline))
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .disabled(busy)
            }
        }
        .padding(18)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 23))
        .overlay { RoundedRectangle(cornerRadius: 23).strokeBorder(palette.line).allowsHitTesting(false) }
    }

    private func serverField(_ palette: WolfpackPalette) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Server URL").foregroundStyle(palette.quiet)
            TextField("https://wolfpack.example.com", text: $address)
                .textContentType(.URL)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityLabel("Server URL")
                .focused($focus, equals: .server)
                .disabled(busy)
                .padding(12)
                .frame(minHeight: 48)
                .background(palette.canvas, in: RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(focus == .server ? palette.accent : palette.line) }
        }
    }

    private func codeField(_ palette: WolfpackPalette) -> some View {
        SecureField("Pairing code", text: $code)
            .textContentType(.oneTimeCode)
            .textInputAutocapitalization(.characters)
            .autocorrectionDisabled()
            .focused($focus, equals: .code)
            .submitLabel(.go)
            .onSubmit(continueSignIn)
            .onChange(of: code) { _, _ in if !busy { clearError() } }
            .disabled(busy)
            .padding(.horizontal, 13)
            .frame(minHeight: 50)
            .background(palette.canvas, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(focus == .code ? palette.accent : palette.line) }
    }

    private func primaryButton(_ palette: WolfpackPalette) -> some View {
        let title = method == .pairing ? "Pair this iPhone" : "Sign in with a passkey"
        return Button(action: continueSignIn) {
            Group {
                if busy {
                    HStack(spacing: 8) {
                        WolfpackLoadingDots(palette: palette)
                        Text(method == .pairing ? "Pairing…" : "Signing in…")
                    }
                } else {
                    Label(title, systemImage: method == .pairing ? "arrow.right" : "key")
                }
            }
            .font(WolfpackType.font(16, relativeTo: .headline, weight: .semibold))
            .multilineTextAlignment(.center)
            .accessibilityElement(children: .combine)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 48)
            .foregroundStyle(canContinue || busy ? palette.canvas : palette.quiet)
            .background(canContinue || busy ? palette.ink : palette.canvas, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!canContinue)
        .accessibilityIdentifier("wolfpack-sign-in-primary")
    }

    private func alternativeButton(_ palette: WolfpackPalette) -> some View {
        Button {
            guard !busy else { return }
            focus = nil
            clearError()
            let next: Method = method == .pairing ? .passkey : .pairing
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.18)) { selectedMethod = next }
            if next == .passkey && !server.isEmpty { signIn(server) }
        } label: {
            Text(method == .pairing ? "Sign in with a passkey" : "Pair with a one-time code")
                .font(WolfpackType.font(14, relativeTo: .subheadline, weight: .semibold))
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, minHeight: 44)
                .foregroundStyle(palette.accent)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .accessibilityIdentifier("wolfpack-sign-in-alternative")
    }

    private func serverLabel(_ palette: WolfpackPalette) -> some View {
        let url = URL(string: server)
        return VStack(spacing: 6) {
            Label(url?.host ?? server, systemImage: url?.scheme == "https" ? "lock" : "server.rack")
                .font(WolfpackType.font(13, relativeTo: .footnote, weight: .semibold))
                .foregroundStyle(palette.ink)
                .accessibilityLabel("Server \(server)")
            Text("WebAuthn passkeys · iOS Keychain")
                .font(WolfpackType.font(12, relativeTo: .caption))
                .foregroundStyle(palette.quiet)
        }
        .multilineTextAlignment(.center)
    }

    private func continueSignIn() {
        guard canContinue else { return }
        focus = nil
        if method == .pairing { pair(server, pairingCode) }
        else { signIn(server) }
    }
}
