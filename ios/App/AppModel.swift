import SwiftUI
import UIKit
import WidgetKit
import WolfpackKit

/// The app's session state. Screens read `phase` and call these actions; they never touch tokens directly.
@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable {
        case locked
        case reconnecting
        case signedOut
        case signedIn(DeviceSession)
    }

    private(set) var phase: Phase
    private(set) var prefersPasskey = UserDefaults.standard.bool(forKey: AppModel.passkeyPreferenceKey)
    private(set) var canUnlockSavedSession = false
    private var preparedSession = false
    private static let passkeyPreferenceKey = "wolfpack.prefersPasskey"
    private static let savedSessionKey = "wolfpack.savedSessionOnThisInstallation"
    private static let agentMessageBannersKey = "wolfpack.agentMessageBanners"
    var agentMessageBanners = UserDefaults.standard.object(forKey: AppModel.agentMessageBannersKey) as? Bool ?? true {
        didSet { UserDefaults.standard.set(agentMessageBanners, forKey: Self.agentMessageBannersKey) }
    }
    var error: String?
    /// Set by a widget tap and consumed once the Packs are on screen.
    var opensActivity: UUID?
    let notifications = RemoteNotifications.shared
    let client: WolfpackClient
    let drafts = ChatDraftStore()
    let outbox = ChatOutboxStore()
    let startupCache = ChatStartupCache()

    init(client: WolfpackClient = WolfpackClient()) {
        self.client = client
        phase = UserDefaults.standard.bool(forKey: Self.savedSessionKey) ? .locked : .signedOut
    }

    var deviceName: String { UIDevice.current.name }

    /// Only a session saved by this installation can prompt for automatic unlock.
    func prepareSession() async {
        guard !preparedSession else { return }
        preparedSession = true
        if phase == .locked {
            await unlock()
        } else if await client.hasSavedSession(), phase == .signedOut {
            canUnlockSavedSession = true
        }
    }

    /// Once the stored credentials are unlocked, a transport error can be retried without another Face ID prompt.
    func unlock(fromSignIn: Bool = false) async {
        error = nil
        unlockCancelled = false
        phase = .locked
        do {
            guard try await client.unlock() else { showSignIn(); return }
            rememberSavedSession()
            await connect()
        } catch TokenStoreError.cancelled {
            if fromSignIn {
                phase = .signedOut
            } else {
                unlockCancelled = true
            }
        } catch WolfpackError.signedOut {
            showSignIn()
        } catch {
            self.error = error.localizedDescription
            showSignIn()
        }
    }

    func connect() async {
        error = nil
        do {
            let session = try await client.deviceSession()
            guard !Task.isCancelled else { return }
            phase = .signedIn(session)
        } catch let problem as WolfpackError where problem.isTransientConnectionFailure {
            if !Task.isCancelled { phase = .reconnecting }
        } catch WolfpackError.signedOut {
            showSignIn()
        } catch {
            guard !Task.isCancelled else { return }
            self.error = error.localizedDescription
            phase = .reconnecting
        }
    }

    private(set) var unlockCancelled = false

    func signInWithPasskey() async {
        await run {
            try await self.client.signInWithPasskey(using: self.authenticator(), deviceName: self.deviceName)
            self.recordPasskeyUse()
            self.rememberSavedSession()
            await self.connect()
        }
    }

    func pair(code: String) async {
        await run {
            try await self.client.pair(code: code.trimmingCharacters(in: .whitespaces).uppercased(), name: self.deviceName)
            self.rememberSavedSession()
            await self.connect()
        }
    }

    /// Adds a passkey for this device at its own role, so the next sign-in needs only Face ID.
    func addPasskey(name: String = "My iPhone") async {
        await run {
            try await self.client.addPasskey(using: self.authenticator(), name: name)
            self.recordPasskeyUse()
        }
    }

    func signOut() async {
        let previous = phase
        showSignIn()
        await client.disableShareHandoff()
        await client.disableWidgets()
        WidgetCenter.shared.reloadAllTimelines()
        await notifications.setEnabled(false, client: client)
        await notifications.setAnswerPreviews(false, client: client)
        notifications.destination = nil
        opensActivity = nil
        await client.signOut()
        if case .signedIn(let session) = previous {
            drafts.clear(server: client.config.api, device: session.device.id)
            await outbox.clear(.init(server: client.config.api, device: session.device.id))
            await startupCache.clear(.init(server: client.config.api, session: session), signingOut: true)
        }
    }

    func open(_ url: URL) {
        switch WidgetLink(url) {
        case .activity: opensActivity = UUID()
        case let .chat(pack, thread, event): notifications.destination = .init(pack: pack, thread: thread, event: event)
        case nil: break
        }
    }

    private func rememberSavedSession() {
        canUnlockSavedSession = false
        UserDefaults.standard.set(true, forKey: Self.savedSessionKey)
    }

    private func showSignIn() {
        UserDefaults.standard.removeObject(forKey: Self.savedSessionKey)
        canUnlockSavedSession = false
        phase = .signedOut
    }

    private func recordPasskeyUse() {
        prefersPasskey = true
        UserDefaults.standard.set(true, forKey: Self.passkeyPreferenceKey)
    }

    private func authenticator() -> PasskeyAuthenticator {
        PasskeyAuthenticator {
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? UIWindow()
        }
    }

    private func run(_ body: () async throws -> Void) async {
        error = nil
        do { try await body() } catch WolfpackError.signedOut {
            showSignIn()
        } catch PasskeyAuthenticator.Failure.cancelled {
        } catch {
            self.error = error.localizedDescription
        }
    }
}
