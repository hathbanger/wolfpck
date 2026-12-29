import Foundation

/// A message an agent sent for the owner, as the server's receipt records it.
public struct SentMessage: Hashable, Identifiable, Sendable {
    public enum State: Hashable, Sendable {
        case sending, sent, handedOver, unconfirmed, notSent, deleted
    }

    public let id: String
    public let recipient: String
    public let channel: String
    public let text: String
    public let state: State

    init?(_ row: JSONValue, id: String) {
        guard let recipient = row["recipient"]?.string, let channel = row["channel"]?.string else { return nil }
        self.id = id
        self.recipient = recipient
        self.channel = channel
        text = row["text"]?.string ?? ""
        switch row["state"]?.string {
        case "sent": state = .sent
        case "sending": state = .sending
        case "assigned": state = .handedOver
        case "rejected", "unavailable": state = .notSent
        case "deleted": state = .deleted
        // A state this version doesn't know must not read as sent.
        default: state = .unconfirmed
        }
    }

    public var label: String {
        let name = ["telegram": "Telegram", "slack": "Slack"][channel] ?? channel
        let to = (recipient == "me" ? "you" : recipient) + " on " + name
        switch state {
        case .sending: return "Sending to " + to
        case .sent: return "Sent to " + to
        case .handedOver: return "Handed over for " + to + ". Not sent yet."
        case .unconfirmed: return "Not confirmed: message to " + to + ". Check that conversation."
        case .notSent: return "Not sent to " + to
        case .deleted: return "Deleted: message to " + to
        }
    }

    public var isLong: Bool { text.count > 280 || text.split(separator: "\n", omittingEmptySubsequences: false).count > 5 }

    /// The messages to show after each event in one chat. They follow the job's last reply there, or its last event
    /// before it replies. A server that sends no receipts leaves the chat as it was.
    public static func byEvent(tasks: [WorkTask], events: [ChatEvent], thread: String) -> [String: [SentMessage]] {
        var sent: [String: [SentMessage]] = [:]
        for task in tasks where task.thread == thread {
            let messages = (task.sends?.array ?? []).enumerated().compactMap { index, row in
                SentMessage(row, id: "\(task.id)/\(index)")
            }
            if !messages.isEmpty { sent[task.root, default: []] += messages }
        }
        guard !sent.isEmpty else { return [:] }
        let roots = Dictionary(tasks.map { ($0.id, $0.root) }, uniquingKeysWith: { first, _ in first })
        var replies: [String: String] = [:]
        var latest: [String: String] = [:]
        for event in events where event.thread == thread {
            guard let root = event.task.flatMap({ roots[$0] }), sent[root] != nil else { continue }
            latest[root] = event.id
            if !event.isOwner, ["text", "error"].contains(event.kind) { replies[root] = event.id }
        }
        var shown: [String: [SentMessage]] = [:]
        for (root, messages) in sent {
            if let event = replies[root] ?? latest[root] { shown[event, default: []] += messages }
        }
        return shown
    }
}
