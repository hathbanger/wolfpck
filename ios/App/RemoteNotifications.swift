import SwiftUI
import UIKit
import UserNotifications
import WolfpackKit

@MainActor
@Observable
final class RemoteNotifications {
    static let shared = RemoteNotifications()

    struct Destination: Equatable {
        let id = UUID()
        let pack: String
        let thread: String
        let event: String?
    }

    private static let preferenceKey = "wolfpack.remoteNotifications"
    private static let removalKey = "wolfpack.removeRemoteNotifications"
    private(set) var enabled = UserDefaults.standard.bool(forKey: preferenceKey)
    private(set) var answerPreviews = AnswerPreviewPreference()
    private(set) var status = "Off"
    private(set) var denied = false
    var destination: Destination?
    private var client: WolfpackClient?
    private var upload: Task<Void, Never>?
    private var registeredToken: Data?

    func sync(_ client: WolfpackClient, requestPermission: Bool = false) async {
        self.client = client
        guard enabled else {
            if UserDefaults.standard.bool(forKey: Self.removalKey) { await remove(client) }
            return
        }
        guard let environment = Bundle.main.object(forInfoDictionaryKey: "WolfpackPushEnvironment") as? String,
              ["development", "production"].contains(environment) else {
            status = "This build needs Apple push signing"
            return
        }
        do {
            status = "Checking…"
            denied = false
            guard try await client.pushConfigured() else { status = "Waiting for server setup"; return }
            let center = UNUserNotificationCenter.current()
            var permission = await center.notificationSettings().authorizationStatus
            if permission == .notDetermined && requestPermission {
                _ = try await center.requestAuthorization(options: [.alert, .sound, .badge])
                permission = await center.notificationSettings().authorizationStatus
            }
            guard enabled, !Task.isCancelled else { return }
            switch permission {
            case .authorized, .provisional, .ephemeral:
                status = "Connecting to Apple…"
                UIApplication.shared.registerForRemoteNotifications()
            case .denied:
                denied = true
                status = "Blocked in iPhone Settings"
                if UserDefaults.standard.bool(forKey: Self.removalKey) { await remove(client) }
            default:
                status = "Permission needed"
            }
        } catch WolfpackError.server(status: 404, code: _) {
            status = "Waiting for server setup"
        } catch {
            if !Task.isCancelled { status = "Couldn’t connect. Try again." }
        }
    }

    func setEnabled(_ next: Bool, client: WolfpackClient) async {
        let wasEnabled = enabled
        enabled = next
        UserDefaults.standard.set(next, forKey: Self.preferenceKey)
        if next {
            await sync(client, requestPermission: true)
        } else {
            status = "Off"
            denied = false
            if wasEnabled { UIApplication.shared.unregisterForRemoteNotifications() }
            registeredToken = nil
            upload?.cancel()
            await upload?.value
            if UserDefaults.standard.bool(forKey: Self.removalKey) { await remove(client) }
        }
    }

    func setAnswerPreviews(_ next: Bool, client: WolfpackClient) async {
        answerPreviews.request(next, mayBeRegistered: UserDefaults.standard.bool(forKey: Self.removalKey))
        guard enabled else { return }
        if let registeredToken {
            status = "Updating…"
            registered(registeredToken)
            await upload?.value
        } else {
            await sync(client)
        }
    }

    func registered(_ bytes: Data) {
        guard enabled, let client,
              let environment = Bundle.main.object(forInfoDictionaryKey: "WolfpackPushEnvironment") as? String else { return }
        registeredToken = bytes
        let token = bytes.map { String(format: "%02x", $0) }.joined()
        let prior = upload
        prior?.cancel()
        // Keep cleanup pending even if the response is lost after the server saves the token.
        UserDefaults.standard.set(true, forKey: Self.removalKey)
        upload = Task {
            await prior?.value
            guard !Task.isCancelled, enabled else { return }
            do {
                let requested = answerPreviews.requested
                try await client.registerPush(token: token, environment: environment, answerPreviews: requested)
                guard !Task.isCancelled, enabled, answerPreviews.uploaded(requested) else { return }
                status = "On"
            } catch {
                if !Task.isCancelled, enabled { status = "Couldn’t register this iPhone. Try again." }
            }
        }
    }

    func registrationFailed() {
        if enabled { status = "Apple push registration failed" }
    }

    private func remove(_ client: WolfpackClient) async {
        do {
            try await client.removePush()
            UserDefaults.standard.removeObject(forKey: Self.removalKey)
            answerPreviews.registrationRemoved()
        } catch WolfpackError.signedOut {
            UserDefaults.standard.removeObject(forKey: Self.removalKey)
            answerPreviews.registrationRemoved()
        } catch { }
    }
}

@MainActor
final class NotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        RemoteNotifications.shared.registered(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        RemoteNotifications.shared.registrationFailed()
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                           withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        let kind = (notification.request.content.userInfo["wolfpack"] as? [String: String])?["kind"]
        DispatchQueue.main.async {
            let show = (kind == "report" || kind == "answer") && RemoteNotifications.shared.enabled
            completionHandler(show ? [.banner, .list, .sound] : [])
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                           withCompletionHandler completionHandler: @escaping () -> Void) {
        let isOpen = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        let data = response.notification.request.content.userInfo["wolfpack"] as? [String: String]
        // UIKit finalizes the scene transition in this completion block. The async
        // Objective-C bridge can invoke it off-main even after a MainActor hop.
        DispatchQueue.main.async {
            defer { completionHandler() }
            guard isOpen, let pack = data?["pack"], let thread = data?["thread"], let event = data?["event"] else { return }
            RemoteNotifications.shared.destination = .init(pack: pack, thread: thread, event: event)
        }
    }
}
