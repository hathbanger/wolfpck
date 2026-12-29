import Foundation

/// Foreground-only cursor over the selected Pack's snapshots. The first snapshot
/// establishes a baseline; reconnects reuse the same cursor.
public struct ForegroundMessages {
    public struct Alert: Identifiable, Equatable {
        public let id: String
        public let member: String
        public let thread: String
        public let sender: String
    }

    private var seen: Set<String>?

    public init() {}

    public mutating func receive(_ snapshot: PackSnapshot, viewing member: String?) -> [Alert] {
        guard var seen else {
            self.seen = Set(snapshot.events.map(\.id))
            return []
        }
        defer { self.seen = seen }

        let threads = personalThreads(in: snapshot)
        let senders = Dictionary(snapshot.agents.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        return snapshot.events.compactMap { event in
            guard seen.insert(event.id).inserted,
                  event.author != member, threads[event.author]?.id == event.thread,
                  let sender = senders[event.author], event.isAgentReply else { return nil }
            return Alert(id: event.id, member: event.author, thread: event.thread, sender: sender)
        }
    }
}

extension ChatEvent {
    var isAgentReply: Bool {
        !isOwner && hidden != 1 && kind == "text" &&
            text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false &&
            body["acknowledgment"]?.bool != true &&
            body["consultationOpening"]?.bool != true &&
            body["forwardedFrom"] == nil &&
            body["heldReceipt"] == nil &&
            body["appBuild"] == nil &&
            operatorLane == nil
    }
}

/// The same owner-facing thread must be used for alert eligibility and chat routing.
public func personalThreads(in snapshot: PackSnapshot) -> [String: ChatThread] {
    let groups = Set(snapshot.raw[.groups]?.array?.compactMap { $0["id"]?.string } ?? [])
    return Dictionary(snapshot.threads.filter { $0.peer == nil && $0.surface == nil && !groups.contains($0.id) }.map { ($0.owner, $0) },
                      uniquingKeysWith: { first, _ in first })
}
