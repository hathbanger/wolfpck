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
        let event: String
    }

    private static let preferenceKey = "wolfpack.remoteNotifications"
    private static let removalKey = "wolfpack.removeRemoteNotifications"
    private(set) var enabled = UserDefaults.standard.bool(forKey: preferenceKey)
    private(set) var status = "Off"
    private(set) var denied = false
    var destination: Destination?
    private var client: WolfpackClient?
    private var upload: Task<Void, Never>?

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
            upload?.cancel()
            await upload?.value
            if UserDefaults.standard.bool(forKey: Self.removalKey) { await remove(client) }
        }
    }

    func registered(_ bytes: Data) {
        guard enabled, let client,
              let environment = Bundle.main.object(forInfoDictionaryKey: "WolfpackPushEnvironment") as? String else { return }
        let token = bytes.map { String(format: "%02x", $0) }.joined()
        let prior = upload
        prior?.cancel()
        // Keep cleanup pending even if the response is lost after the server saves the token.
        UserDefaults.standard.set(true, forKey: Self.removalKey)
        upload = Task {
            await prior?.value
            guard !Task.isCancelled, enabled else { return }
            do {
                try await client.registerPush(token: token, environment: environment)
                if !Task.isCancelled, enabled { status = "On" }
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
        } catch WolfpackError.signedOut {
            UserDefaults.standard.removeObject(forKey: Self.removalKey)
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

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        // Reports deserve their own alert even when the owner is in another chat.
        if let data = notification.request.content.userInfo["wolfpack"] as? [String: String], data["kind"] == "report",
           await MainActor.run(body: { RemoteNotifications.shared.enabled }) {
            return [.banner, .list, .sound]
        }
        // Open chats already use the app's in-conversation and cross-chat feedback.
        return []
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let data = response.notification.request.content.userInfo["wolfpack"] as? [String: String],
              let pack = data["pack"], let thread = data["thread"], let event = data["event"] else { return }
        await MainActor.run { RemoteNotifications.shared.destination = .init(pack: pack, thread: thread, event: event) }
    }
}
