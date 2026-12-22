import SwiftUI
import WolfpackKit
import WolfpackUI

/// Routes the session phase to a screen: Face ID unlock, sign-in, or the Packs.
struct SessionGate: View {
    let model: AppModel
    @AppStorage("wolfpack.theme") private var theme = "system"
    @State private var busy = false
    @State private var reconnectAttempt = 0
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var entered = false

    var body: some View {
        let unlocking = model.phase == .locked && !model.unlockCancelled
        let showLaunch = !entered || unlocking
        let animate = scenePhase == .active && !reduceMotion && !ProcessInfo.processInfo.isLowPowerModeEnabled
        ZStack {
            destination
            if showLaunch {
                WolfpackLaunchScreen(status: unlocking ? "Unlocking…" : nil)
                    .allowsHitTesting(false)
                    .accessibilityHidden(!unlocking)
                    .transition(.opacity)
            }
        }
        .animation(animate ? .easeOut(duration: 0.26) : nil, value: showLaunch)
        .onAppear { entered = true }
    }

    @ViewBuilder private var destination: some View {
        let palette = WolfpackPalette.resolve(theme, scheme: colorScheme)
        switch model.phase {
        case .locked:
            if model.unlockCancelled {
                WolfpackLoading(palette: palette, status: "Session locked", server: model.client.config.api,
                                actionTitle: "Unlock with Face ID", action: { Task { await model.unlock() } })
            } else {
                Color("LaunchCanvas").ignoresSafeArea()
            }
        case .reconnecting:
            WolfpackLoading(palette: palette, status: model.error ?? "Reconnecting to Wolfpack…",
                            server: model.client.config.api,
                            actionTitle: "Retry now", action: { reconnectAttempt += 1 })
            .task(id: scenePhase == .background ? nil : reconnectAttempt) {
                guard scenePhase != .background else { return }
                if reconnectAttempt > 0 { await model.connect() }
                var delay = 1
                while model.phase == .reconnecting && model.error == nil {
                    do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                    await model.connect()
                    delay = min(delay * 2, 8)
                }
            }
        case .signedOut:
            WolfpackConnection(
                address: .constant(model.client.config.api.absoluteString), theme: theme, busy: busy,
                allowsCustomServer: false, prefersPasskey: model.prefersPasskey, error: model.error,
                clearError: { model.error = nil },
                unlockSavedSession: model.canUnlockSavedSession ? { act { await model.unlock(fromSignIn: true) } } : nil,
                signIn: { _ in act { await model.signInWithPasskey() } },
                pair: { _, code in act { await model.pair(code: code) } })
        case .signedIn(let session):
            WolfpackRootView(model: model, session: session)
        }
    }

    private func act(_ work: @escaping () async -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            await work()
        }
    }
}
