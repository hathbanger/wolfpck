import Intents
import OSLog
import UserNotifications
import WidgetKit
import WolfpackUI

final class NotificationService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var fallback: (() -> Void)?
    private let log = Logger(subsystem: "dev.wolfpck.app", category: "NotificationService")

    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        // An alert means something changed, so refresh the Home Screen now instead of at the next scheduled read.
        WidgetCenter.shared.reloadAllTimelines()
        let original = request.content
        guard let route = original.userInfo["wolfpack"] as? [String: String], route["kind"].map({ ["answer", "report"].contains($0) }) ?? true,
              ["pack", "thread", "event"].allSatisfy({ !(route[$0] ?? "").isEmpty }),
              !original.title.isEmpty, !original.body.isEmpty,
              !original.threadIdentifier.isEmpty, original.attachments.isEmpty,
              let traits = original.userInfo["wolfpackSender"] as? [String: Any],
              let id = traits["id"] as? String, id.utf8.count == 64,
              id.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              let portrait = traits["portrait"] as? Int, let color = traits["color"] as? String,
              let pattern = traits["pattern"] as? String, let glasses = traits["glasses"] as? String,
              let png = WolfpackPortrait.png(portrait: portrait, color: color, pattern: pattern, glasses: glasses) else {
            handler(original)
            return
        }
        lock.withLock { fallback = { handler(original) } }
        let image = INImage(imageData: png)
        let sender = INPerson(personHandle: INPersonHandle(value: id, type: .unknown), nameComponents: nil,
                              displayName: original.title, image: image, contactIdentifier: nil,
                              customIdentifier: id, isMe: false, suggestionType: .none)
        // Donate only the sender identity. The private preview and exact route
        // stay on the original notification, not in the donated Siri interaction.
        let intent = INSendMessageIntent(recipients: nil, outgoingMessageType: .outgoingMessageText,
                                         content: nil, speakableGroupName: nil,
                                         conversationIdentifier: nil, serviceName: nil,
                                         sender: sender, attachments: nil)
        intent.setImage(image, forParameterNamed: \.sender)
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        interaction.donate { error in
            do {
                if let error { throw error }
                let updated = try original.updating(from: intent)
                guard updated.title == original.title, updated.subtitle == original.subtitle,
                      updated.body == original.body, updated.threadIdentifier == original.threadIdentifier,
                      (updated.userInfo["wolfpack"] as? [String: String]) == route,
                      NSDictionary(dictionary: updated.userInfo) == NSDictionary(dictionary: original.userInfo),
                      updated.sound == original.sound, updated.badge == original.badge,
                      updated.categoryIdentifier == original.categoryIdentifier,
                      updated.targetContentIdentifier == original.targetContentIdentifier,
                      updated.attachments.isEmpty else {
                    self.log.notice("Communication update changed protected notification fields; preserving original")
                    self.finish()
                    return
                }
                self.log.notice("Communication sender image prepared")
                self.finish { handler(updated) }
            } catch {
                let reason = error as NSError
                self.log.notice("Communication notification unavailable: \(reason.domain, privacy: .public) (\(reason.code))")
                self.finish()
            }
        }
        // A slow Siri service must not hold up an ordinary Wolfpack alert.
        DispatchQueue.global().asyncAfter(deadline: .now() + 2) { self.finish() }
    }

    override func serviceExtensionTimeWillExpire() { finish() }

    private func finish(_ enriched: (() -> Void)? = nil) {
        let completion = lock.withLock { () -> (() -> Void)? in
            guard let fallback else { return nil }
            self.fallback = nil
            return enriched ?? fallback
        }
        completion?()
    }
}
